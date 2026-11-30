package fi.karpaasi.app

import com.polar.sdk.api.PolarH10OfflineExerciseApi
import com.polar.sdk.api.PolarH10OfflineExerciseApi.RecordingInterval.INTERVAL_1S
import com.polar.sdk.api.PolarH10OfflineExerciseApi.SampleType.HR
import com.polar.sdk.api.model.PolarExerciseData
import com.polar.sdk.api.model.PolarExerciseEntry
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.toList
import org.json.JSONObject
import java.util.UUID

internal interface H10ExerciseLink {
    val sensorId: String
    suspend fun status(): PolarH10OfflineExerciseApi.PolarRecordingStatus
    suspend fun entries(): List<PolarExerciseEntry>
    suspend fun start(exerciseId: String)
    suspend fun stop()
    suspend fun fetch(entry: PolarExerciseEntry): PolarExerciseData
    suspend fun remove(entry: PolarExerciseEntry)
}

/** The H10 exercise API is separate from the general Polar offline stream API. */
internal class SdkH10ExerciseLink(
    override val sensorId: String,
    private val api: PolarH10OfflineExerciseApi,
    private val checkReady: () -> Unit
) : H10ExerciseLink {
    override suspend fun status() = checkReady().let { api.requestRecordingStatus(sensorId) }.also {
        check(it.supported) { "This H10 does not report exercise recording support. Check its firmware in Polar Flow." }
    }
    override suspend fun entries() = checkReady().let { api.listExercises(sensorId).toList() }
    override suspend fun start(exerciseId: String) { checkReady(); api.startRecording(sensorId,exerciseId,INTERVAL_1S,HR) }
    override suspend fun stop() { checkReady(); api.stopRecording(sensorId) }
    override suspend fun fetch(entry: PolarExerciseEntry) = checkReady().let { api.fetchExercise(sensorId,entry) }
    override suspend fun remove(entry: PolarExerciseEntry) { checkReady(); api.removeExercise(sensorId,entry) }
}

/** Serialized by the bridge. A reconnect runs inspect only; only an explicit finish/sync can stop.
 * Every destructive command is preceded by a fresh sensor identity/status check. */
internal class H10MemoryWorkflow(private val journal: H10MemoryJournal) {
    @Volatile var message = ""
        private set
    @Volatile var foreign: JSONObject? = null
        private set
    @Volatile var lastImportedId: String? = null
        private set

    fun error(text: String) { message = text }
    fun requestFinish(args: JSONObject) {
        val job = journal.pending() ?: errorMessage("No H10 workout to finish.")
        if (job.optString("state")=="cleanup") return
        if (job.isNull("finishRequestedMs")) job.put("finishRequestedMs", System.currentTimeMillis())
        if (args.has("notes")) job.put("notes",args.getString("notes"))
        if (args.has("context")) job.put("context",SessionExtras.context(args.getJSONObject("context")))
        if (!args.isNull("rpe")) {
            val effort=args.getInt("rpe")
            require(effort in 0..10) { "Effort must be between 0 and 10." }
            job.put("rpe",effort)
        }
        job.put("state","finish_requested")
        journal.save(job)
        message="Finish requested. Reconnect and sync to send the stop command."
    }
    private fun errorMessage(text:String): Nothing = throw IllegalStateException(text)
    private fun requireSensor(job: JSONObject, link: H10ExerciseLink) {
        check(link.sensorId==job.getString("sensorId")) { "Reconnect the H10 used for this workout." }
    }
    private suspend fun describeForeign(link: H10ExerciseLink,id: String,ongoing: Boolean) {
        val imported=!ongoing && knownImport(link,id)
        foreign=JSONObject().put("sensorId",link.sensorId).put("exerciseId",id)
            .put("ongoing",ongoing).put("imported",imported)
        message=when {
            ongoing -> "Another recording is running on the H10. Finish it with the app that started it."
            imported -> "This sensor recording is already in History. Clear its verified copy to free H10 memory."
            else -> "The H10 contains an earlier exercise. Assign its details to import it, or use the original app."
        }
    }
    private suspend fun knownImport(link: H10ExerciseLink,id: String): Boolean {
        val previous=journal.byExercise(link.sensorId,id) ?: return false
        if(previous.optString("state")!="done") return false
        val entry=link.entries().singleOrNull { it.identifier==id } ?: return false
        val data=link.fetch(entry)
        if(!H10MemoryJournal.matches(previous,data.recordingInterval,data.hrSamples)) return false
        // A deliberately deleted workout can be recovered again from its retained sensor copy.
        return try { journal.verify(previous);true } catch (_: IllegalArgumentException) { false }
    }

    suspend fun inspect(link: H10ExerciseLink) {
        foreign=null
        val job=journal.pending()
        if(job!=null) requireSensor(job,link)
        val status=link.status()
        if(status.ongoing) {
            if(job?.optString("state")=="cleanup") {describeForeign(link,status.entryId,true);return}
            if(job!=null && status.entryId==job.getString("exerciseId") && job.getBoolean("owned")) {
                confirm(job)
            } else {
                if(job!=null && job.isNull("startConfirmedMs") && job.getBoolean("owned")) {
                    job.put("state","unconfirmed");journal.save(job)
                }
                describeForeign(link,status.entryId,true)
            }
            return
        }
        val entries=link.entries()
        if(job==null) {
            if(entries.isEmpty()) message="H10 memory is ready."
            else describeForeign(link,entries.first().identifier,false)
            return
        }
        val match=entries.singleOrNull { it.identifier==job.getString("exerciseId") }
        if(job.optString("state")=="cleanup") {
            if(match==null) {
                journal.verify(job)
                complete(job)
            } else message="Workout saved. Sync to finish clearing its verified sensor copy."
        } else if(match!=null) {
            job.put("state","ready_to_sync"); journal.save(job)
            message="Recording has stopped on the H10. Sync to see your workout."
        } else if(job.isNull("startConfirmedMs") && job.getBoolean("owned")) {
            job.put("state","unconfirmed"); journal.save(job)
            if(entries.isNotEmpty()) describeForeign(link,entries.first().identifier,false)
            else message="H10 shows no matching recording. Retry the start or dismiss this attempt."
        } else {
            message="The H10 has no matching exercise yet. Wear the strap, reconnect and retry."
            if(entries.isNotEmpty()) describeForeign(link,entries.first().identifier,false)
        }
    }

    private fun confirm(job: JSONObject) {
        if(job.isNull("startConfirmedMs")) job.put("startConfirmedMs",System.currentTimeMillis())
        job.put("lastVerifiedRecordingMs",System.currentTimeMillis())
        job.put("state",if(job.isNull("finishRequestedMs")) "recording" else "finish_requested")
        journal.save(job)
        message=if(job.isNull("finishRequestedMs")) "Started recording on H10. You can leave your phone."
            else "The H10 is still recording. Finish & sync to send the stop command."
    }

    suspend fun start(link: H10ExerciseLink,config: JSONObject) {
        if(journal.pending()!=null) { inspect(link); return }
        inspect(link)
        if(foreign!=null) return
        val job=journal.create(link.sensorId,"K"+UUID.randomUUID().toString().replace("-",""),config)
        startOrRecover(link,job)
    }

    private suspend fun startOrRecover(link: H10ExerciseLink,job: JSONObject) {
        requireSensor(job,link)
        inspect(link)
        if(foreign!=null || journal.pending()?.optString("state")!="unconfirmed") return
        check(job.isNull("finishRequestedMs")) { "Finish was requested. No new recording was started." }
        job.put("state","starting").put("startRequestMs",System.currentTimeMillis())
        journal.save(job)
        journal.checkpoint()
        val id=job.getString("exerciseId")
        link.start(id)
        repeat(4) { attempt ->
            val status=link.status()
            if(status.ongoing && status.entryId==id) {confirm(job);return}
            if(status.ongoing) {describeForeign(link,status.entryId,true);return}
            if(attempt<3) delay(250)
        }
        job.put("state","unconfirmed");journal.save(job)
        errorMessage("H10 start was not confirmed. Reconnect and check before leaving.")
    }

    suspend fun retry(link: H10ExerciseLink) {
        inspect(link)
        val job=journal.pending() ?: return
        if(foreign!=null) return
        when(job.getString("state")) {
            "unconfirmed" -> if(job.isNull("finishRequestedMs")) startOrRecover(link,job)
            "finish_requested","ready_to_sync","cleanup" -> sync(link)
        }
    }

    suspend fun dismissUnstarted(link: H10ExerciseLink) {
        val job=journal.pending() ?: return
        requireSensor(job,link)
        val status=link.status()
        check(job.getBoolean("owned") && job.isNull("startConfirmedMs") && job.isNull("sampleCount")
            && (!status.ongoing || (status.entryId.isNotEmpty() && status.entryId!=job.getString("exerciseId")))
            && link.entries().none { it.identifier==job.getString("exerciseId") }) {
            "The start attempt cannot be dismissed until the H10 confirms the exercise is absent."
        }
        journal.forgetUnstarted(job)
        message="Unstarted attempt dismissed."
    }

    suspend fun sync(link: H10ExerciseLink) {
        val job=journal.pending() ?: run { inspect(link);return }
        requireSensor(job,link)
        val id=job.getString("exerciseId")
        var status=link.status()
        if(status.ongoing) {
            if(job.optString("state")=="cleanup") {describeForeign(link,status.entryId,true);return}
            if(status.entryId!=id || !job.getBoolean("owned")) {describeForeign(link,status.entryId,true);return}
            if(job.isNull("finishRequestedMs")) {confirm(job);message="H10 is recording. Use Finish & sync when you are done.";return}
            link.stop()
            status=link.status()
            if(status.ongoing) errorMessage("Stop has not been confirmed. Check the H10 and retry.")
        }
        var entry=link.entries().singleOrNull { it.identifier==id }
        if(job.optString("state")=="cleanup") { cleanup(link,job,entry);return }
        if(entry==null) {
            delay(500)
            entry=link.entries().singleOrNull { it.identifier==id }
                ?: errorMessage("No matching exercise available yet. Wear the strap and retry sync.")
        }
        job.put("state","ready_to_sync");journal.save(job)
        val data=link.fetch(entry)
        journal.import(job,data.recordingInterval,data.hrSamples)
        journal.verify(job)
        lastImportedId=job.getString("id")
        if(job.getBoolean("owned")) cleanup(link,job,entry) else {
            complete(job)
            describeForeign(link,id,false)
        }
    }

    /** Exact identifier, path and sample digest must agree before removing the original recording.
     * On a lost remove acknowledgement the next sync detects the empty slot without deleting twice. */
    private suspend fun cleanup(link: H10ExerciseLink,job: JSONObject,prior: PolarExerciseEntry?) {
        journal.verify(job)
        if(prior!=null) {
            val status=link.status()
            check(!status.ongoing) { "H10 is recording. Its contents were preserved." }
            val current=link.entries().singleOrNull { it.identifier==job.getString("exerciseId") }
            if(current!=null) {
                check(current.path==prior.path) { "The exercise on the sensor changed. Its copy was kept." }
                val data=link.fetch(current)
                check(H10MemoryJournal.matches(job,data.recordingInterval,data.hrSamples)) {
                    "The sensor recording differs from the saved workout. Its copy was kept."
                }
                journal.checkpoint()
                check(!link.status().ongoing) { "A recording started. Its copy was kept." }
                link.remove(current)
                check(link.entries().none { it.identifier==current.identifier }) { "Workout saved. Retry clearing the sensor copy." }
            }
        }
        complete(job)
    }
    private fun complete(job: JSONObject) {
        job.put("state","done")
        journal.save(job,false)
        lastImportedId=job.getString("id")
        foreign=null
        message="H10 workout saved to History."
    }

    suspend fun adopt(link: H10ExerciseLink,args: JSONObject) {
        val id=args.getString("exerciseId")
        require(args.getString("sensorId")==link.sensorId && args.optBoolean("confirmedHr")) {
            "Confirm the source recorded HR samples before importing."
        }
        val start=args.getLong("startMs")
        require(start in 1..System.currentTimeMillis()) { "Assign the workout start time." }
        check(!link.status().ongoing) { "Finish this recording in the original app first." }
        check(link.entries().count { it.identifier==id }==1) { "The selected exercise has changed. Check the sensor again." }
        if(knownImport(link,id)) {describeForeign(link,id,false);return}
        journal.create(link.sensorId,id,args.getJSONObject("config"),start)
        sync(link)
    }
    suspend fun clearImported(link: H10ExerciseLink,args: JSONObject) {
        require(args.optBoolean("confirmed") && args.getString("sensorId")==link.sensorId)
        val id=args.getString("exerciseId")
        val job=journal.byExercise(link.sensorId,id) ?: errorMessage("Import the recording before clearing it.")
        check(job.getString("state")=="done" && !job.getBoolean("owned"))
        val match=link.entries().singleOrNull { it.identifier==id } ?: errorMessage("Exercise unavailable.")
        journal.verify(job)
        check(knownImport(link,id)) { "The sensor holds a different exercise. Check its details before importing." }
        journal.beginVerifiedCleanup(job)
        cleanup(link,job,match)
    }
}
