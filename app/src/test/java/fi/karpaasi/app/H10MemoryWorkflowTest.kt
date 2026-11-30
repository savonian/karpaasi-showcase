package fi.karpaasi.app

import com.polar.sdk.api.PolarH10OfflineExerciseApi.PolarRecordingStatus
import com.polar.sdk.api.model.PolarExerciseData
import com.polar.sdk.api.model.PolarExerciseEntry
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.After
import org.junit.Before
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.SQLiteMode
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.time.LocalDateTime

@RunWith(RobolectricTestRunner::class)
@Config(sdk=[34], manifest=Config.NONE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
class H10MemoryWorkflowTest {
    /** Test-only strap transport. The device and app keep independent recording state. */
    private class Strap(override val sensorId: String="H10-A") : H10ExerciseLink {
        var id: String?=null
        var running=false
        var starts=0; var stops=0; var removals=0
        var loseStartAck=false; var failDownload=false; var loseRemoveAck=false; var failRemove=false
        var samples=listOf(139,140,169,170,0,999,-1,171)
        var interval=1
        override suspend fun status()=PolarRecordingStatus(running,id.orEmpty(),true)
        override suspend fun entries()=if(running || id==null) emptyList()
            else listOf(PolarExerciseEntry("/"+id+"/SAMPLES.BPB",LocalDateTime.MIN,id!!))
        override suspend fun start(exerciseId: String) {
            check(!running && id==null); starts++;id=exerciseId;running=true
            if(loseStartAck) throw IOException("Lost response")
        }
        override suspend fun stop() { check(running);stops++;running=false }
        override suspend fun fetch(entry: PolarExerciseEntry): PolarExerciseData {
            check(!running && entry.identifier==id)
            if(failDownload) throw IOException("Transfer interrupted")
            return PolarExerciseData(interval,samples)
        }
        override suspend fun remove(entry: PolarExerciseEntry) {
            check(!running && entry.identifier==id)
            if(failRemove) throw IOException("Sensor busy")
            removals++;id=null
            if(loseRemoveAck) throw IOException("Remove acknowledgement lost")
        }
    }
    private val config get()=JSONObject().put("title","Court practice").put("sport","tennis")
        .put("recordingMode","h10-memory").put("zoneProfile",JSONObject().put("bounds",JSONArray("[140,170]")))
    private lateinit var store: WorkoutStore
    @Before fun openTestDatabase() {
        val app=RuntimeEnvironment.getApplication()
        app.deleteDatabase("training.db")
        store=WorkoutStore(app)
    }
    @After fun closeTestDatabase() { store.close() }

    @Test fun liveAndMemoryRecordingsShareOneOpenWorkout() {
        val journal = H10MemoryJournal(store)
        val memory = journal.create("sample-strap", "sample-exercise", config)
        val live = JSONObject().put("id", java.util.UUID.randomUUID().toString()).put("startMs", 1000L)
        assertThrows(IllegalStateException::class.java) { store.insert(live) }
        journal.forgetUnstarted(memory)
        store.insert(live)
        assertThrows(IllegalStateException::class.java) {
            journal.create("sample-strap", "another-exercise", config)
        }
        assertNull(journal.pending())
        assertEquals(live.getString("id"), store.pending().getString("id"))
    }

    @Test fun phoneFreeStopRecoversStartAssociationAndImportsExactlyOneWorkout()=runBlocking {
        val journal=H10MemoryJournal(store);val strap=Strap();val first=H10MemoryWorkflow(journal)
        strap.loseStartAck=true
        assertThrows(IOException::class.java) {runBlocking {first.start(strap,config)}}
        val waiting=journal.pending()!!
        assertEquals("starting",waiting.getString("state"))
        assertTrue(waiting.isNull("startConfirmedMs"))
        assertTrue(waiting.getString("exerciseId").length<=64)
        assertTrue(store.hasUnfinishedWorkout())
        // A second process must inspect the same exercise, never issue start a second time.
        store.close()
        val restarted=H10MemoryWorkflow(H10MemoryJournal(store))
        restarted.start(strap,config); restarted.sync(strap)
        assertEquals("recording",journal.pending()!!.getString("state"))
        assertEquals(1,strap.starts); assertEquals(0,strap.stops)
        strap.running=false // H10 connector removed while phone was away
        restarted.inspect(strap)
        assertEquals("ready_to_sync",journal.pending()!!.getString("state"))
        strap.failDownload=true
        assertThrows(IOException::class.java){runBlocking {restarted.sync(strap)}}
        assertEquals(0,store.history().length());assertEquals(0,strap.removals)
        strap.failDownload=false;strap.loseRemoveAck=true
        assertThrows(IOException::class.java){runBlocking {restarted.sync(strap)}}
        assertEquals(1,store.history().length());assertEquals("cleanup",journal.pending()!!.getString("state"))
        assertTrue(store.hasUnfinishedWorkout())
        store.close()
        val afterDownload=H10MemoryWorkflow(H10MemoryJournal(store))
        afterDownload.sync(strap);afterDownload.sync(strap)
        assertNull(journal.pending());assertFalse(store.hasUnfinishedWorkout())
        assertEquals(1,strap.removals);assertEquals(1,store.history().length())
        val result=store.finished(waiting.getString("id"))
        assertEquals("app-start-request",result.getString("startTimeSource"))
        assertEquals(waiting.getLong("startRequestMs"),result.getLong("startMs"))
        assertEquals(8_000,result.getLong("elapsedMs"));assertEquals(5_000,result.getLong("coverageMs"))
        assertEquals(3_000,result.getLong("missingMs"));assertEquals(171,result.getInt("maxHr"))
        assertEquals("[1000,2000,2000]",result.getJSONArray("zoneMs").toString())
        val csv=ByteArrayOutputStream().also { store.export(waiting.getString("id"),"data",it) }.toString("UTF-8")
        assertTrue(csv.contains(",5000,999,,HR"))
        assertTrue(csv.contains(",6000,-1,,HR"))
        assertFalse(csv.contains("host_receive"))
    }

    @Test fun onlyExplicitFinishStopsOwnedSessionAndWrongSensorCannotChangeIt()=runBlocking {
        val journal=H10MemoryJournal(store);val strap=Strap();val workflow=H10MemoryWorkflow(journal)
        workflow.start(strap,config); workflow.requestFinish(JSONObject().put("notes","Great tennis").put("rpe",7))
        assertTrue(journal.pending()!!.getLong("finishRequestedMs")>0)
        assertThrows(IllegalStateException::class.java) { runBlocking { workflow.sync(Strap("H10-B")) } }
        workflow.inspect(strap);assertEquals(0,strap.stops)
        strap.failRemove=true;strap.interval=5
        assertThrows(IOException::class.java){runBlocking {workflow.sync(strap)}}
        assertEquals(1,strap.stops);assertEquals(0,strap.removals)
        val result=store.history().getJSONObject(0);assertEquals(40_000,result.getLong("activeMs"))
        assertEquals(25_000,result.getLong("coverageMs"));assertEquals("Great tennis",result.getString("notes"))
        // Replaced content under an identical identifier is protected.
        strap.failRemove=false;strap.samples=listOf(109)
        assertThrows(IllegalStateException::class.java){runBlocking {workflow.sync(strap)}}
        assertEquals(0,strap.removals);assertTrue(store.hasUnfinishedWorkout())
    }

    @Test fun foreignRecordingRequiresConfirmedHrAndUserTimeAndSeparateConsentToClear()=runBlocking {
        val j=H10MemoryJournal(store);val w=H10MemoryWorkflow(j);val strap=Strap()
        strap.id="some-other-app";strap.running=true
        w.start(strap,config);assertEquals(0,strap.starts);assertNull(j.pending())
        assertTrue(w.foreign!!.getBoolean("ongoing"));w.sync(strap);assertEquals(0,strap.stops)
        strap.running=false;w.start(strap,config);assertFalse(w.foreign!!.getBoolean("ongoing"))
        val args=JSONObject().put("exerciseId",strap.id).put("sensorId",strap.sensorId).put("config",config)
            .put("startMs",1_700_000_000_000L)
        assertThrows(IllegalArgumentException::class.java){runBlocking {w.adopt(strap,args)}}
        args.put("confirmedHr",true);w.adopt(strap,args);w.adopt(strap,args)
        assertEquals(1,store.history().length());assertEquals(0,strap.removals)
        assertTrue(w.foreign!!.getBoolean("imported"));assertNull(j.pending())
        val entry=store.history().getJSONObject(0);assertEquals(1_700_000_000_000L,entry.getLong("startMs"))
        assertEquals("user-assigned",entry.getString("startTimeSource"))
        assertThrows(IllegalArgumentException::class.java){runBlocking {w.clearImported(strap,args)}}
        args.put("confirmed",true);w.clearImported(strap,args);assertEquals(1,strap.removals)
    }

    @Test fun invalidOrEmptyDownloadsRemainRetryableAndNeverClearSensor()=runBlocking {
        val j=H10MemoryJournal(store);val w=H10MemoryWorkflow(j);val strap=Strap()
        w.start(strap,config);w.requestFinish(JSONObject())
        strap.samples=emptyList()
        assertThrows(IllegalArgumentException::class.java){runBlocking {w.sync(strap)}}
        strap.samples=listOf(0,-1,999)
        assertThrows(IllegalArgumentException::class.java){runBlocking {w.sync(strap)}}
        strap.interval=0;strap.samples=listOf(156)
        assertThrows(IllegalArgumentException::class.java){runBlocking {w.sync(strap)}}
        assertEquals(0,store.history().length());assertEquals(0,strap.removals)
        assertTrue(store.hasUnfinishedWorkout())
    }

    @Test fun detachedBeforeStartAcknowledgementRetainsOriginalAssociation()=runBlocking {
        val journal=H10MemoryJournal(store)
        val strap=Strap().apply { loseStartAck=true }
        assertThrows(IOException::class.java) { runBlocking { H10MemoryWorkflow(journal).start(strap,config) } }
        val before=journal.pending()!!
        strap.running=false
        val restarted=H10MemoryWorkflow(journal)
        restarted.start(strap,config)
        assertEquals("ready_to_sync",journal.pending()!!.getString("state"))
        restarted.sync(strap)
        val after=store.finished(before.getString("id"))
        assertTrue(after.isNull("startConfirmedMs"))
        assertEquals(before.getLong("startRequestMs"),after.getLong("startMs"))
        assertEquals(1,strap.starts)
        assertEquals(0,strap.stops)
        assertEquals(1,strap.removals)
    }

    @Test fun foreignAppMayReuseAnExerciseIdForDifferentData()=runBlocking {
        val workflow=H10MemoryWorkflow(H10MemoryJournal(store))
        val strap=Strap().apply { id="reused-name" }
        val args=JSONObject().put("sensorId",strap.sensorId).put("exerciseId",strap.id)
            .put("config",config).put("startMs",1_700_000_000_000L).put("confirmedHr",true)
        workflow.adopt(strap,args)
        strap.samples=listOf(179,180)
        workflow.inspect(strap)
        assertFalse(workflow.foreign!!.getBoolean("imported"))
        workflow.adopt(strap,args.put("startMs",1_700_100_000_000L))
        assertEquals(2,store.history().length())
        assertEquals(0,strap.removals)
    }
}
