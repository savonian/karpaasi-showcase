package fi.karpaasi.app;

import android.content.Intent;
import android.os.Bundle;
import android.os.ResultReceiver;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.android.controller.ServiceController;
import org.robolectric.shadows.ShadowSystemClock;
import java.time.Duration;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk={34,35},manifest=Config.NONE)
public class WorkoutServiceTest {
    private int startId=0;
    private Bundle command(WorkoutService service,String action,JSONObject args) throws Exception {
        CountDownLatch done=new CountDownLatch(1);
        AtomicReference<Bundle> response=new AtomicReference<>();
        ResultReceiver reply=new ResultReceiver(null) {
            @Override protected void onReceiveResult(int result,Bundle data) { response.set(data);done.countDown(); }
        };
        Intent intent=new Intent().putExtra(WorkoutService.REQUEST,action)
                .putExtra(WorkoutService.PAYLOAD,args.toString()).putExtra(WorkoutService.REPLY,reply);
        service.onStartCommand(intent,0,++startId);
        assertTrue("Recorder acknowledged "+action,done.await(5,TimeUnit.SECONDS));
        Bundle result=response.get();
        assertNull(action+" failed: "+result.getString("error"),result.getString("error"));
        return result;
    }
    @Test public void manualWorkoutCanPauseAndRestoreFromTheDatabaseAfterServiceShutdown() throws Exception {
        android.provider.Settings.Global.putInt(RuntimeEnvironment.getApplication().getContentResolver(),
                android.provider.Settings.Global.BOOT_COUNT,17);
        JSONObject config=new JSONObject().put("manual",true).put("title","Bike").put("sport","cycling")
                .put("schemaVersion",1).put("zoneProfile",new JSONObject().put("bounds",new JSONArray("[null,null,null,null]")))
                .put("target",new JSONObject().put("type","zone").put("from","PK1").put("to","PK1").put("resolved",false))
                .put("profile",new JSONObject().put("weightKg",72))
                .put("calorie",new JSONObject().put("mode","activity").put("met",4));
        String originalConfig=config.toString();
        ServiceController<WorkoutService> first=Robolectric.buildService(WorkoutService.class).create();
        command(first.get(),"start",config);
        ShadowSystemClock.advanceBy(Duration.ofSeconds(5));
        command(first.get(),"pause",new JSONObject());
        long paused=new JSONObject(WorkoutService.liveJson).getLong("activeMs");
        assertTrue(paused>=5000);
        String workoutId=new JSONObject(WorkoutService.liveJson).getString("id");
        command(first.get(),"switchTarget",new JSONObject().put("id",workoutId).put("choice","custom").put("min",114).put("max",127));
        ShadowSystemClock.advanceBy(Duration.ofSeconds(20));
        command(first.get(),"resume",new JSONObject());
        assertEquals(paused,new JSONObject(WorkoutService.liveJson).getLong("activeMs"));
        first.destroy();
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);
        while(WorkoutService.liveJson!=null && System.nanoTime()<deadline) Thread.sleep(5);
        assertNull(WorkoutService.liveJson);
        ShadowSystemClock.advanceBy(Duration.ofMinutes(1));
        ServiceController<WorkoutService> second=Robolectric.buildService(WorkoutService.class).create();
        JSONObject profiles=new JSONObject().put("cycling",new JSONObject().put("bounds",new JSONArray("[144,171]")).put("source","user"));
        command(second.get(),"recover",new JSONObject().put("zoneProfiles",profiles));
        JSONObject restored=new JSONObject(WorkoutService.liveJson);
        assertEquals(originalConfig,restored.getJSONObject("config").toString());
        assertEquals(114,restored.getJSONObject("currentTarget").getInt("min"));
        assertEquals(1,restored.getJSONArray("targetChanges").length());
        assertEquals(paused,restored.getJSONArray("targetChanges").getJSONObject(0).getLong("activeMs"));
        assertFalse(restored.has("recoveryZoneProfile"));
        assertTrue(restored.getBoolean("paused"));
        assertEquals(paused,restored.getLong("activeMs"));
        assertTrue(restored.getLong("elapsedMs")>=85000);
        Bundle reply=command(second.get(),"finish",new JSONObject().put("notes","Test note").put("rpe",4));
        JSONObject finished=new JSONObject(reply.getString("session"));
        WorkoutStore store=WorkoutStore.get(RuntimeEnvironment.getApplication());
        assertNull(store.pending());
        assertTrue(finished.getBoolean("manual"));
        JSONObject details=store.detail(finished.getString("id"));
        assertEquals(originalConfig,details.getJSONObject("config").toString());
        profiles.getJSONObject("cycling").put("bounds",new JSONArray("[148,175]"));
        JSONObject view=HistoryZones.project(details,store,profiles);
        assertEquals("[null,null,null,null]",view.getJSONObject("zoneDisplayProfile").getJSONArray("bounds").toString());
        assertEquals("PK1",view.getJSONObject("config").getJSONObject("target").getString("from"));
        assertEquals("Test note",details.getString("notes"));
        assertEquals(4,details.getInt("rpe"));
        assertTrue(details.getJSONArray("gaps").toString().contains("process_interruption"));
        store.deleteSession(finished.getString("id"),true);
        second.destroy();
    }

    @Test public void syntheticSensorCallbacksKeepHrRrAndEcgThroughPauseAndDisconnect() throws Exception {
        Shadows.shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(
                android.Manifest.permission.BLUETOOTH_SCAN, android.Manifest.permission.BLUETOOTH_CONNECT);
        ServiceController<WorkoutService> controller=Robolectric.buildService(WorkoutService.class).create();
        WorkoutService service=controller.get();
        JSONObject config=new JSONObject().put("title","Synthetic test").put("sport","cycling").put("rawEcg",true)
                .put("schemaVersion",3).put("zoneProfile",new JSONObject().put("bounds",new JSONArray("[125,140,155,170]")))
                .put("target",new JSONObject().put("type","zone").put("from","PK1").put("to","PK1")
                        .put("resolved",true).put("max",124));
        command(service,"start",config);
        long mono=WorkoutStore.clock(),wall=1700000000100L,stamp=800000000000000001L;
        service.onHr(1,wall,mono,118,new int[]{499,513},true);
        service.onEcg(1,wall,mono,new long[]{stamp,stamp+7692307},new int[]{-534,98});
        ShadowSystemClock.advanceBy(Duration.ofMillis(500));
        command(service,"switchTarget",new JSONObject().put("choice","PK2").put("id",new JSONObject(WorkoutService.liveJson).getString("id")));
        ShadowSystemClock.advanceBy(Duration.ofMillis(500));
        service.onHr(1,wall+1000,WorkoutStore.clock(),125,new int[]{480},true);
        command(service,"pause",new JSONObject());
        service.onHr(1,wall+2000,WorkoutStore.clock(),191,new int[]{321},true);
        service.onEcg(1,wall+2000,WorkoutStore.clock(),new long[]{stamp+999999999},new int[]{9999});
        ShadowSystemClock.advanceBy(Duration.ofSeconds(12));
        command(service,"resume",new JSONObject());
        service.onHr(1,wall+13000,WorkoutStore.clock(),116,new int[]{},null);
        service.onGap(1,wall+13000,WorkoutStore.clock(),"disconnected");
        ShadowSystemClock.advanceBy(Duration.ofSeconds(3));
        JSONObject saved=new JSONObject(command(service,"finish",new JSONObject()).getString("session"));
        assertEquals(1000,saved.getLong("coverageMs"));
        assertEquals(118,saved.getInt("avgHr"));
        assertEquals(125,saved.getInt("maxHr"));
        assertEquals(500,saved.getLong("timeInTargetMs"));
        assertEquals(0,saved.getLong("currentTargetTimeMs"));
        assertEquals("PK1",saved.getJSONObject("config").getJSONObject("target").getString("from"));
        assertEquals("PK2",saved.getJSONObject("currentTarget").getString("from"));
        assertEquals(4000,saved.getLong("activeMs"));assertEquals(16000,saved.getLong("elapsedMs"));
        assertEquals(48,saved.getLong("rawEcgBytes"));assertFalse(saved.getBoolean("manual"));
        WorkoutStore store=WorkoutStore.get(RuntimeEnvironment.getApplication());String id=saved.getString("id");
        assertTrue(store.detail(id).getJSONArray("gaps").toString().contains("disconnected"));
        ByteArrayOutputStream out=new ByteArrayOutputStream();store.export(id,"data",out);
        String csv=out.toString(StandardCharsets.UTF_8);
        assertTrue(csv.contains(",118,true,1,513\n"));assertFalse(csv.contains(",191,"));
        out.reset();store.export(id,"ecg",out);csv=out.toString(StandardCharsets.UTF_8);
        assertTrue(csv.contains(stamp+",-534\n"));assertFalse(csv.contains(",9999"));
        store.deleteSession(id,true);controller.destroy();
    }
}
