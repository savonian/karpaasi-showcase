package fi.karpaasi.app;

import org.json.*;
import org.junit.Test;
import org.junit.Rule;
import org.junit.rules.TemporaryFolder;
import java.io.*;
import static org.junit.Assert.*;

public class RecordingTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();

    private JSONObject config(String method) throws Exception {
        return new JSONObject().put("sport","cycling")
                .put("profile",new JSONObject().put("age",30).put("sex","female").put("weightKg",75))
                .put("calorie",new JSONObject().put("mode",method).put("steady",true).put("met",4))
                .put("zoneProfile",new JSONObject().put("bounds",new JSONArray("[130,160]")))
                .put("target",new JSONObject().put("resolved",true).put("min",110).put("max",129));
    }
    @Test public void fourTransitionsAreLowerInclusiveAndLegacyThreeStillUsesItsOwnTwoEdges() throws Exception {
        int[] hr={90,124,125,139,140,154,155,169,170,205};
        for(int i=0;i<hr.length;i++) assertEquals("hr "+hr[i],i/2,SessionMetrics.zone(hr[i],new JSONArray("[125,140,155,170]")));
        assertEquals(1,SessionMetrics.zone(140,new JSONArray("[140,170]")));
        assertEquals(-1,SessionMetrics.zone(124,new JSONArray("[null,140,null,170]")));
        assertEquals(4,SessionMetrics.zone(172,new JSONArray("[null,140,null,170]")));
        assertEquals(-1,SessionMetrics.zone(140,new JSONArray("[null,170]")));
        assertEquals(2,SessionMetrics.zone(180,new JSONArray("[null,170]")));
        assertEquals(-1,SessionMetrics.zone(120,new JSONArray("[170,140]")));
        assertEquals(-1,SessionMetrics.zone(0,new JSONArray("[140,170]")));
    }
    @Test public void targetChangesSplitMeasuredIntervalsWithoutCountingGapsOrOverwritingThePlan() throws Exception {
        JSONObject c=config("off");c.put("zoneProfile",new JSONObject().put("bounds",new JSONArray("[125,140,155,170]")));
        String planned=c.getJSONObject("target").toString();
        JSONArray events=new JSONArray();
        SessionMetrics m=new SessionMetrics(c,events);
        m.sample(0,1,124,true);
        JSONObject pk2=m.targetForSwitch(new JSONObject().put("choice","PK2"));
        assertEquals(125,pk2.getInt("min"));assertEquals(139,pk2.getInt("max"));
        events.put(new JSONObject().put("activeMs",1500).put("choice","PK2").put("target",pk2));
        m.sample(3000,1,132,true);
        m.sample(4000,1,123,true);
        JSONObject s=new JSONObject();m.addTo(s,4000);
        assertEquals(2500,s.getLong("timeInTargetMs"));assertEquals(1000,s.getLong("currentTargetTimeMs"));
        events.put(new JSONObject().put("activeMs",4500).put("choice","custom")
                .put("target",m.targetForSwitch(new JSONObject().put("choice","custom").put("min",100).put("max",125))));
        m.sample(5000,2,124,true);m.sample(6000,2,135,true);
        m.addTo(s,6000);
        assertEquals(3500,s.getLong("timeInTargetMs"));assertEquals(1000,s.getLong("currentTargetTimeMs"));
        events.put(new JSONObject().put("activeMs",6000).put("choice","planned"));
        m.addTo(s,6000);assertEquals(0,s.getLong("currentTargetTimeMs"));
        assertEquals(planned,m.effectiveTarget(6000).target.toString());assertEquals(planned,c.getJSONObject("target").toString());
        assertEquals("[4000,1000,0,0,0]",s.getJSONArray("zoneMs").toString());
        assertEquals("[5000,0,0]",s.getJSONArray("combinedZoneMs").toString());
    }

    @Test public void easyAlertsRespectDirectionDelayCooldownAndMissingSignal() throws Exception {
        JSONObject target=new JSONObject().put("type","zone").put("from","PK2").put("resolved",true).put("min",125).put("max",139);
        SessionMetrics.Phase main=new SessionMetrics.Phase("Main",0,1000000,target,true);
        ZoneAlert alert=new ZoneAlert();
        for(int sec=0;sec<40;sec++) assertFalse(alert.due(main,target,true,102,sec*1000L,7));
        assertFalse(alert.due(main,target,true,145,40000,7));
        assertFalse(alert.due(main,target,true,145,45000,7));
        assertFalse(alert.due(main,target,false,0,46000,7));
        assertFalse(alert.due(main,target,true,145,47000,7));
        assertFalse(alert.due(main,target,true,140,52000,7));
        assertTrue(alert.due(main,target,true,141,54000,7));
        assertFalse(alert.due(main,target,true,148,125000,7));
        alert.reset();
        assertFalse(alert.due(main,target,true,148,145000,7));
        assertTrue(alert.due(main,target,true,148,152000,7));
    }
    @Test public void averagesUseCoveredTimeAndBreakAtGapsPausesAndLostContact() throws Exception {
        SessionMetrics m=new SessionMetrics(config("hr"));
        m.sample(0,1,110,true);m.sample(3000,1,140,true);m.sample(4000,1,120,true);
        m.sample(9000,1,120,true);           // Missing interval >4s.
        m.sample(10000,2,120,true);          // Reconnection.
        m.sample(11000,2,100,false);         // Contact lost.
        m.sample(12000,2,130,true);          // First good reading.
        m.sample(13000,2,128,true);
        JSONObject s=new JSONObject();m.addTo(s,14000);
        assertEquals(5000,s.getLong("coverageMs"));
        assertEquals(9000,s.getLong("missingMs"));
        assertEquals(120,s.getLong("avgHr"));
        assertEquals(3000,s.getLong("timeInTargetMs"));
        assertEquals(3000,s.getJSONArray("zoneMs").getLong(0));
        assertEquals(2000,s.getJSONArray("zoneMs").getLong(1));
        assertEquals(5000,s.getLong("calorieCoverageMs"));
    }
    @Test public void onboardSamplesCoverTheirActualSlotsIncludingTheFinalSlot() throws Exception {
        SessionMetrics m=new SessionMetrics(config("off"));
        m.sampledInterval(0,1,129,5000,true);m.sampledInterval(5000,1,150,5000,true);
        m.sampledInterval(10000,1,0,5000,false);m.sampledInterval(15000,1,202,5000,true);
        JSONObject result=new JSONObject();m.addTo(result,20000);
        assertEquals("[5000,5000,5000]",result.getJSONArray("zoneMs").toString());
        assertEquals(160,result.getInt("avgHr"));assertEquals(202,result.getInt("maxHr"));
        assertEquals(15000,result.getLong("coverageMs"));assertEquals(5000,result.getLong("missingMs"));
    }
    @Test public void energyUnitsAndEligibility() throws Exception {
        SessionMetrics activity=new SessionMetrics(config("activity"));
        JSONObject result=new JSONObject();
        activity.addTo(result,3600000);
        assertEquals(300,result.getLong("kcal"));
        assertEquals(3600000,result.getLong("calorieCoverageMs"));
        assertEquals(5.147538,SessionMetrics.hrKcal(110,60000,75,30,"female"),0.001);
        assertEquals(8.428083,SessionMetrics.hrKcal(110,60000,75,30,"male"),0.001);
        assertTrue(Double.isNaN(SessionMetrics.hrKcal(110,60000,75,0,"female")));
        assertTrue(Double.isNaN(SessionMetrics.hrKcal(110,60000,75,30,"")));
        assertTrue(Double.isNaN(SessionMetrics.hrKcal(77,60000,75,30,"female")));
        SessionMetrics noData=new SessionMetrics(config("hr"));
        noData.addTo(result,3600000);assertTrue(result.isNull("kcal"));assertEquals(0,result.getLong("calorieCoverageMs"));
        SessionMetrics tennis=new SessionMetrics(config("hr").put("sport","tennis"));
        assertEquals("activity",tennis.method);
    }
    @Test public void phaseChangeDividesObservedIntervalAndUsesInclusiveTarget() throws Exception {
        JSONObject cfg=config("activity");
        cfg.put("phases",new JSONArray()
                .put(new JSONObject().put("name","Warm-up").put("minutes",1).put("target",new JSONObject().put("resolved",false)))
                .put(new JSONObject().put("name","Main").put("minutes",5).put("target",cfg.getJSONObject("target"))));
        SessionMetrics m=new SessionMetrics(cfg);
        m.sample(59000,1,129,true);m.sample(62000,1,130,true);m.sample(63000,1,100,true);
        JSONObject s=new JSONObject();m.addTo(s,63000);
        assertEquals(2000,s.getLong("timeInTargetMs"));assertEquals(4000,s.getLong("coverageMs"));
        assertFalse(m.phase(59000).allowAlerts);
        assertEquals("Main",m.phase(60000).name);
        assertTrue(m.phase(60000).allowAlerts);
    }
    @Test public void recoveryKeepsOutagesAndPausesOutOfActiveTime() {
        WorkoutClock c=new WorkoutClock(1000);
        c.pause(6000);
        assertEquals(5000,c.active(16000));assertEquals(15000,c.elapsed(16000));
        c.resume(16000);
        assertFalse(c.accepts(15999));assertEquals(6000,c.active(17000));
        WorkoutClock recovered=WorkoutClock.recovered(22000,80000,17000,50000,2,2,c.elapsed(17000),c.active(17000));
        assertEquals(21000,recovered.elapsed(22000)); // wall clock jumped, same-boot monotonic wins
        assertEquals(6000,recovered.active(30000));assertFalse(recovered.accepts(30000));
        recovered.resume(30000);
        assertEquals(7000,recovered.active(31000));
        WorkoutClock reboot=WorkoutClock.recovered(1000,80000,17000,50000,3,2,16000,6000);
        assertEquals(46000,reboot.elapsed(1000));assertEquals(6000,reboot.active(1000));
    }
    @Test public void rawExportPreservesLongSensorTimeSignedVoltageAndRepairsIncompleteTail() throws Exception {
        File file=folder.newFile("ecg-first.bin");
        long stamp=730000000123456789L;
        try(RawEcg ecg=new RawEcg(file)){
            ecg.append(3,1700000000000L,9000,new long[]{stamp,stamp+7692307},new int[]{-321,456});
            ecg.sync();
        }
        try(DataOutputStream trailing=new DataOutputStream(new FileOutputStream(file,true))){trailing.writeInt(2);trailing.writeInt(4);}
        assertEquals(8,RawEcg.repairTail(file));
        StringWriter csv=new StringWriter();RawEcg.export(file,csv);
        assertTrue(csv.toString().contains("polar_timestamp_ns_since_2000,sample_uv"));
        assertTrue(csv.toString().contains("1,3,1700000000000,9000,"+stamp+",-321\n"));
        assertTrue(csv.toString().contains((stamp+7692307)+",456\n"));
        assertEquals(3,csv.toString().split("\n").length);
    }
}
