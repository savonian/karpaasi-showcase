package fi.karpaasi.app

import android.content.Context
import android.util.Log
import android.webkit.JavascriptInterface
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/** Commands outlive the WebView. The database owns any recovery needed across process death. */
class H10MemoryBridge(context: Context) {
    private val owner=get(context)
    @JavascriptInterface fun status(): String = owner.status().toString()
    @JavascriptInterface fun command(action: String,json: String): String = try {
        if(owner.enqueue(action,JSONObject(json))) JSONObject().put("ok",true).toString()
        else JSONObject().put("ok",false).put("error","Wait for the current sensor operation to finish.").toString()
    } catch(e:Exception) { JSONObject().put("ok",false).put("error",e.message).toString() }

    fun onForeground() = owner.foreground()
    companion object {
        @Volatile private var singleton: MemoryOwner?=null
        private fun get(context: Context): MemoryOwner = singleton ?: synchronized(this) {
            singleton ?: MemoryOwner(context.applicationContext).also { singleton=it }
        }
        internal fun featureReady(context: Context) {
            get(context).inspectPending()
        }
    }
}

private class MemoryOwner(context: Context) {
    private val journal=H10MemoryJournal(WorkoutStore.get(context))
    private val workflow=H10MemoryWorkflow(journal)
    private val sensor=PolarSensor.get(context)
    private val worker=CoroutineScope(Dispatchers.IO + SupervisorJob())
    private val busy=AtomicBoolean()
    private val sequence=AtomicLong()
    @Volatile private var failure: String?=null
    @Volatile private var inProgress: String?=null
    private var offlineFinish = false

    init { sensor.setMemoryPolicy(journal.pending()!=null) }
    fun status(): JSONObject {
        val state=sensor.status()
        val pending=journal.pending()
        return JSONObject().put("busy",busy.get()).put("operation",inProgress ?: JSONObject.NULL)
            .put("sequence",sequence.get()).put("error",failure ?: JSONObject.NULL)
            .put("message",workflow.message).put("ready",state.optBoolean("memoryReady"))
            .put("deviceId",state.opt("deviceId")).put("pending",pending ?: JSONObject.NULL)
            .put("lastImportedId",workflow.lastImportedId ?: JSONObject.NULL)
            .put("foreign",workflow.foreign?.takeIf { it.optString("sensorId")==state.optString("deviceId") } ?: JSONObject.NULL)
    }
    fun foreground() {
        val pending=journal.pending() ?: return
        sensor.setMemoryPolicy(true)
        if(sensor.memoryLink()==null) sensor.connectForMemory(pending.getString("sensorId"))
        else inspectPending()
    }
    fun inspectPending() {
        if(journal.pending()!=null) enqueue("inspect",JSONObject())
    }

    fun enqueue(action: String,args: JSONObject): Boolean {
        require(action in setOf("start","finish","inspect","sync","retry","adopt","dismissUnstarted","clearImported"))
        if(!busy.compareAndSet(false,true)) return false
        failure=null
        inProgress=action
        worker.launch {
            try {
                withTimeout(180_000L) { execute(action,args) }
            } catch(e:Exception) {
                Log.w("KARPAASI","H10 memory "+action+" did not complete",e)
                failure = when(e) {
                    is TimeoutCancellationException -> "H10 timed out. Reconnect and check the recording."
                    is IllegalStateException, is IllegalArgumentException -> e.message?.take(220) ?: "Check the H10 and retry."
                    else -> "H10 transfer did not complete. Wear the strap, reconnect and retry."
                }
                workflow.error(failure!!)
            } finally {
                val inspectReconnected = offlineFinish
                offlineFinish = false
                sensor.setMemoryPolicy(journal.pending()!=null)
                inProgress=null
                sequence.incrementAndGet()
                busy.set(false)
                // A fast reconnect can deliver featureReady while Finish still owns the queue.
                // Only inspect on reconnection. The user can then explicitly stop and download.
                if (inspectReconnected && sensor.memoryLink()!=null) inspectPending()
            }
        }
        return true
    }

    private suspend fun execute(action: String,args: JSONObject) {
        if(action=="finish") workflow.requestFinish(args)
        val pending=journal.pending()
        val current=sensor.status()
        if(pending!=null && current.isNull("deviceId") && action=="finish") {
            offlineFinish = true
            sensor.connectForMemory(pending.getString("sensorId"))
            return
        }
        if(current.isNull("deviceId") && pending==null)
            throw IllegalStateException("Connect your H10 before using its memory.")
        if(pending!=null && current.isNull("deviceId")) sensor.connectForMemory(pending.getString("sensorId"))
        var link=sensor.memoryLink()
        repeat(60) { if(link==null) { delay(200); link=sensor.memoryLink() } }
        val connected=link ?: throw IllegalStateException("H10 memory is unavailable. Wear the strap and reconnect.")
        when(action) {
            "start" -> {
                sensor.setMemoryPolicy(true)
                workflow.start(connected,args)
                if(journal.pending()?.optString("state")=="recording") sensor.disconnect()
            }
            "inspect" -> workflow.inspect(connected)
            "sync","finish" -> workflow.sync(connected)
            "retry" -> {
                workflow.retry(connected)
                if(journal.pending()?.optString("state")=="recording") sensor.disconnect()
            }
            "adopt" -> workflow.adopt(connected,args)
            "clearImported" -> workflow.clearImported(connected,args)
            "dismissUnstarted" -> workflow.dismissUnstarted(connected)
        }
    }
}
