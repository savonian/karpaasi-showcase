package fi.karpaasi.app;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.SQLiteMode;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.LocalDate;
import java.util.UUID;
import java.util.concurrent.*;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk={34,35},manifest=Config.NONE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
public class BulkWorkoutExportTest {
    private static final BulkWorkoutExport.Period ALL=new BulkWorkoutExport.Period(null,"");
    private WorkoutStore store;
    @Before public void setup() {
        Context context=RuntimeEnvironment.getApplication().createDeviceProtectedStorageContext();
        context.deleteDatabase("training.db");
        store=new WorkoutStore(context);store.db();
    }
    @After public void close(){ store.close(); }
    private JSONObject workout(String type,long start) throws Exception {
        return new JSONObject().put("id",UUID.randomUUID().toString()).put("startMs",start).put("endMs",start+10000)
                .put("entryType",type).put("elapsedMs",10000).put("activeMs",10000).put("notes","Original notes")
                .put("config",new JSONObject().put("sport","tennis")).put("manual",type.startsWith("manual"));
    }
    private JSONObject archive(BulkWorkoutExport.Period period) throws Exception {
        ByteArrayOutputStream document=new ByteArrayOutputStream();
        int count=BulkWorkoutExport.write(store,period,document);
        JSONObject json=new JSONObject(document.toString("UTF-8"));
        assertEquals(count,json.getInt("workoutCount"));assertEquals(count,json.getJSONArray("workouts").length());
        return json;
    }
    @Test public void archiveContainsEveryRealPacketContextAndSourceWithoutWaveforms() throws Exception {
        JSONObject live=workout("sensor-workout",1000).put("rawEcgBytes",12345).put("targetChanges",new JSONArray("[{\"activeMs\":123,\"choice\":\"PK2\"}]"));
        JSONObject memory=workout("h10-memory",2000).put("startTimeSource","user-assigned")
                .put("sampleIntervalSeconds",5).put("deviceId","H10-TEST").put("sensorExerciseId","123TEST");
        JSONObject manual=workout("manual-entry",3000),pending=workout("sensor-workout",4000);
        for(JSONObject s:new JSONObject[]{memory,manual,live}) store.insert(s,true);
        store.insert(pending,false);
        String id=live.getString("id");
        Files.write(store.ecg(id).toPath(),"waveform-sentinel-do-not-include".getBytes(StandardCharsets.UTF_8));
        store.addHr(id,7,1790000000123L,321L,31L,null,185,new int[]{325,321},null);
        store.addHr(id,8,1790000002999L,3197L,411L,2999L,0,new int[]{},false);
        store.gap(id,7,1790000001000L,1198L,81L,"disconnected",1790000002000L);
        store.db().execSQL("INSERT INTO hr(session,segment,active,elapsed_ms,bpm,rr,sensor_raw) VALUES (?,1,0,0,200,'[]',200),(?,1,5000,5000,0,'[]',347)",
                new Object[]{memory.getString("id"),memory.getString("id")});
        SessionExtras.command(store,"saveContext",new JSONObject().put("id",id).put("context",new JSONObject()
                .put("notes","Court 7\nA \"tie\"").put("rpe",8).put("tags",new JSONArray("[\"match\"]"))));
        SessionExtras.command(store,"annotation",new JSONObject().put("id",id).put("startMs",20).put("endMs",80).put("label","Points"));
        store.db().execSQL("INSERT INTO zone_reclassifications(session,json) VALUES (?,?)",new Object[]{id,"{\"coverageMs\":300}"});
        JSONObject result=archive(ALL);
        assertEquals("karpaasi.workouts",result.getString("format"));assertEquals(1,result.getInt("schemaVersion"));
        assertFalse(result.getBoolean("includesEcgWaveforms"));assertFalse(result.toString().contains("waveform-sentinel"));
        JSONArray workouts=result.getJSONArray("workouts");assertEquals(3,workouts.length());
        JSONObject connected=workouts.getJSONObject(0),synced=workouts.getJSONObject(1);
        assertEquals(id,connected.getJSONObject("summary").getString("id"));assertEquals("liveHr",connected.getString("hrFormat"));
        assertEquals("PK2",connected.getJSONObject("summary").getJSONArray("targetChanges").getJSONObject(0).getString("choice"));
        assertEquals("Court 7\nA \"tie\"",connected.getJSONObject("editedContext").getString("notes"));
        assertEquals("Original notes",connected.getJSONObject("summary").getString("notes"));
        assertEquals(8,connected.getJSONObject("editedContext").getInt("rpe"));
        assertEquals("Points",connected.getJSONArray("annotations").getJSONObject(0).getString("label"));
        assertEquals(300,connected.getJSONObject("reclassifiedZones").getInt("coverageMs"));
        assertEquals("[7,1790000001000,1198,81,\"disconnected\",1790000002000]",connected.getJSONArray("gaps").getJSONArray(0).toString());
        assertEquals("[[7,1790000000123,321,31,null,185,null,[325,321]],[8,1790000002999,3197,411,2999,0,false,[]]]",
                connected.getJSONArray("hr").toString());
        assertEquals("memoryHr",synced.getString("hrFormat"));
        assertEquals("user-assigned",synced.getJSONObject("summary").getString("startTimeSource"));
        assertEquals("[[0,200,200],[5000,347,0]]",synced.getJSONArray("hr").toString());
        assertEquals("manual",workouts.getJSONObject(2).getString("hrFormat"));assertEquals(0,workouts.getJSONObject(2).getJSONArray("hr").length());
        assertEquals(0,archive(new BulkWorkoutExport.Period("2030-01-01",null)).getInt("workoutCount"));
    }

    @Test public void inclusiveHelsinkiStartDatesHandleMidnightSpringAndAutumnDates() throws Exception {
        String[] dates={"2026-03-29","2026-10-25"};
        for (int d=0;d<dates.length;d++) {
            LocalDate date=LocalDate.parse(dates[d]);
            long start=date.atStartOfDay(BulkWorkoutExport.HELSINKI).toInstant().toEpochMilli();
            long end=date.plusDays(1).atStartOfDay(BulkWorkoutExport.HELSINKI).toInstant().toEpochMilli();
            assertEquals((d==0?23:25)*3600000L,end-start);
            for(long time:new long[]{start-1,start,end-1,end}) store.insert(workout("manual-entry",time),true);
            JSONArray rows=archive(new BulkWorkoutExport.Period(dates[d],dates[d])).getJSONArray("workouts");
            assertEquals(2,rows.length());assertEquals(start,rows.getJSONObject(0).getJSONObject("summary").getLong("startMs"));
            assertEquals(end-1,rows.getJSONObject(1).getJSONObject("summary").getLong("startMs"));
        }
        assertEquals(8,archive(ALL).getInt("workoutCount"));
        assertEquals(7,archive(new BulkWorkoutExport.Period(null,dates[1])).getInt("workoutCount"));
        assertEquals(3,archive(new BulkWorkoutExport.Period(dates[1],null)).getInt("workoutCount"));
        assertThrows(IllegalArgumentException.class,()->new BulkWorkoutExport.Period("2026-02-31",null));
        assertThrows(IllegalArgumentException.class,()->new BulkWorkoutExport.Period("2026-05-11","2026-05-01"));
    }

    @Test public void aSlowDestinationKeepsOneSnapshotWhileTheRecorderCommits() throws Exception {
        JSONObject first=workout("sensor-workout",1000),second=workout("sensor-workout",2000);
        store.insert(first,true);store.insert(second,true);
        String id=first.getString("id");
        store.db().beginTransaction();
        try {
            for(int i=0;i<2200;i++) store.addHr(id,1,1790000000000L+i*1000L,100000L+i*1000L,i*1000L,
                    i*1000L,125,new int[]{480,482},true);
            store.db().setTransactionSuccessful();
        } finally { store.db().endTransaction(); }
        store.addHr(second.getString("id"),2,2900,1500,900,100,new int[]{599},true);
        ByteArrayOutputStream destination=new ByteArrayOutputStream();
        CountDownLatch reading=new CountDownLatch(1),resume=new CountDownLatch(1);
        OutputStream slow=new FilterOutputStream(destination) {
            @Override public void write(byte[] bytes,int off,int len) throws IOException {
                if(reading.getCount()!=0) {
                    reading.countDown();
                    try { if(!resume.await(12,TimeUnit.SECONDS)) throw new IOException("Export stalled"); }
                    catch(InterruptedException interrupted){throw new IOException(interrupted);}
                }
                out.write(bytes,off,len);
            }
        };
        ExecutorService pool=Executors.newFixedThreadPool(2);
        try {
            Future<Integer> export=pool.submit(()->BulkWorkoutExport.write(store,ALL,slow));
            assertTrue("Export reaches output while the snapshot is open",reading.await(8,TimeUnit.SECONDS));
            Future<Void> writer=pool.submit(()->{
                JSONObject active=workout("sensor-workout",3000);store.insert(active,false);
                store.addHr(active.getString("id"),3,3010,1010,10,120,new int[]{499},true);
                store.save(active.put("elapsedMs",20),false);
                store.deleteSession(second.getString("id"),true);
                store.insert(workout("manual-entry",4000),true);
                return null;
            });
            writer.get(5,TimeUnit.SECONDS);
            resume.countDown();
            assertEquals(2,export.get(8,TimeUnit.SECONDS).intValue());
            JSONArray rows=new JSONObject(destination.toString("UTF-8")).getJSONArray("workouts");
            assertEquals(2200,rows.getJSONObject(0).getJSONArray("hr").length());
            assertEquals(second.getString("id"),rows.getJSONObject(1).getJSONObject("summary").getString("id"));
            assertEquals(1,rows.getJSONObject(1).getJSONArray("hr").length());
            assertEquals(20,store.pending().getLong("elapsedMs"));
        } finally { resume.countDown();pool.shutdownNow(); }
    }
}
