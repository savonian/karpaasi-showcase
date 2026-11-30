package fi.karpaasi.app;

import android.content.Context;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.SQLiteMode;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {34,35}, manifest = Config.NONE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
public class WorkoutStoreTest {
    @Test public void checkpointReopensAndHistoryKeepsConfigAndAllReportedRrIntervals() throws Exception {
        Context context=RuntimeEnvironment.getApplication();
        context.deleteDatabase("training.db");
        WorkoutStore store=new WorkoutStore(context);
        String id=UUID.randomUUID().toString();
        JSONObject cfg=new JSONObject().put("title","Bike").put("profile",new JSONObject().put("weightKg",72));
        JSONObject starting=new JSONObject().put("id",id).put("startMs",1000).put("config",cfg)
                .put("activeMs",4000).put("elapsedMs",5000);
        store.insert(starting);
        store.addHr(id,1,2000,90000,1000,120,new int[]{493,507},true);
        store.addHr(id,1,3000,91000,2000,130,new int[]{},null);
        store.gap(id,2,3500,91500,2500,"connection_lost",null);
        store.addHr(id,2,4000,92000,3000,111,new int[]{540},true);
        store.close();
        JSONObject recovered=store.pending();
        assertEquals(id,recovered.getString("id"));assertEquals(4000,recovered.getLong("activeMs"));
        assertEquals(0,store.history().length());
        JSONObject manualConfig=new JSONObject().put("title","Tennis practice").put("sport","tennis")
                .put("profile",new JSONObject().put("weightKg",72))
                .put("calorie",new JSONObject().put("mode","activity").put("met",5));
        JSONObject manual=store.manualEntry(new JSONObject().put("config",manualConfig)
                .put("startMs",1700000000000L).put("durationMin",60).put("notes","Indoor court").put("rpe",6));
        assertEquals("manual-entry",manual.getString("entryType"));
        assertTrue(manual.getBoolean("manual"));assertEquals(360,manual.getLong("kcal"));
        assertTrue(manual.isNull("avgHr"));assertEquals(3600000,manual.getLong("missingMs"));
        assertEquals(6,manual.getInt("rpe"));assertEquals(id,store.pending().getString("id"));
        assertEquals(1,store.history().length());
        store.deleteSession(manual.getString("id"),true);
        cfg.getJSONObject("profile").put("weightKg",77);
        cfg.put("title","Rescheduled ride");
        SessionMetrics metrics=new SessionMetrics(recovered.getJSONObject("config"));store.rebuild(id,metrics);
        metrics.addTo(recovered,4000);
        store.save(recovered,true);
        assertNull(store.pending());assertEquals(1,store.history().length());
        JSONObject detail=store.detail(id);
        assertEquals("Bike",detail.getJSONObject("config").getString("title"));
        assertEquals(72,detail.getJSONObject("config").getJSONObject("profile").getInt("weightKg"));
        assertEquals(1000,detail.getLong("coverageMs"));
        assertEquals(120,detail.getInt("avgHr"));
        assertEquals("[[0,1000],[2000,4000]]",detail.getJSONArray("missingHrRangesActiveMs").toString());
        JSONArray graph=detail.getJSONArray("graph");
        assertNotEquals(graph.getJSONArray(1).getInt(2),graph.getJSONArray(2).getInt(2));
        ByteArrayOutputStream csv=new ByteArrayOutputStream();store.export(id,"data",csv);
        String data=csv.toString(StandardCharsets.UTF_8);
        assertTrue(data.contains("1,1,1,2000,90000,1000,120,true,0,493\n"));
        assertTrue(data.contains("1,1,1,2000,90000,1000,120,true,1,507\n"));
        assertTrue(data.contains("1,2,1,3000,91000,2000,130,unknown,,\n"));
        assertTrue(data.contains("1,3,2,4000,92000,3000,111,true,0,540\n"));
        try (RawEcg raw=new RawEcg(store.ecg(id))) { raw.append(1,1,1,new long[]{42},new int[]{-411}); }
        store.deleteEcg(id);
        assertFalse(store.ecg(id).exists());assertEquals(1,store.history().length());
        store.deleteSession(id,true);assertEquals(0,store.history().length());store.close();
    }
}
