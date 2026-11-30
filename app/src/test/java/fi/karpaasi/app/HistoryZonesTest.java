package fi.karpaasi.app;

import java.util.UUID;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.SQLiteMode;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=34,manifest=Config.NONE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
public class HistoryZonesTest {
    @Test public void unknownZonesRequireExplicitReclassificationAndOriginalPacketsAndSnapshotStayUntouched() throws Exception {
        WorkoutStore store=WorkoutStore.get(RuntimeEnvironment.getApplication());
        String id=UUID.randomUUID().toString();
        JSONObject config=new JSONObject().put("schemaVersion",1).put("sport","cycling")
                .put("zoneProfile",new JSONObject().put("bounds",new JSONArray("[null,null,null,null]")))
                .put("target",new JSONObject().put("type","zone").put("from","PK1").put("to","PK1").put("resolved",false))
                .put("phases",new JSONArray().put(new JSONObject().put("name","VK1 work")
                        .put("target",new JSONObject().put("type","custom").put("min",130).put("max",148))));
        JSONObject raw=new JSONObject().put("id",id).put("startMs",1000).put("config",config).put("coverageMs",3000)
                .put("unclassifiedMs",3000).put("zoneMs",new JSONArray("[0,0,0,0,0]")).put("activeMs",10000);
        store.insert(raw);
        store.addHr(id,1,1000,1000,0,139,new int[]{650,620},true);
        store.addHr(id,1,2000,2000,1000,140,new int[]{600},true);
        store.addHr(id,1,3000,3000,2000,175,new int[]{500},true);
        store.addHr(id,1,9000,9000,8000,170,new int[]{600},true);
        store.addHr(id,1,10000,10000,9000,174,new int[]{600},true);
        store.save(raw,true);
        String original=store.finished(id).toString();
        JSONObject profile=new JSONObject().put("bounds",new JSONArray("[125,140,155,170]")).put("source","estimated");
        JSONObject profiles=new JSONObject().put("cycling",profile);
        JSONObject result=HistoryZones.project(store.finished(id),store,profiles);
        assertEquals("No zone boundaries recorded",result.getString("zoneNote"));
        assertEquals("[0,0,0,0,0]",result.getJSONArray("zoneMs").toString());
        assertEquals(3000,result.getLong("unclassifiedMs"));
        assertFalse(result.has("reclassifiedZones"));
        assertEquals("PK1",result.getJSONObject("config").getJSONObject("target").getString("from"));
        assertEquals(148,result.getJSONObject("config").getJSONArray("phases").getJSONObject(0).getJSONObject("target").getInt("max"));
        assertEquals("VK1 work",result.getJSONObject("config").getJSONArray("phases").getJSONObject(0).getString("name"));
        assertEquals(original,store.finished(id).toString());
        java.io.ByteArrayOutputStream hrBefore=new java.io.ByteArrayOutputStream();store.export(id,"data",hrBefore);
        JSONObject shown=HistoryZones.reclassify(store,id,profile);
        assertEquals("[0,1000,1000,0,1000]",shown.getJSONObject("reclassifiedZones").getJSONArray("zoneMs").toString());
        assertEquals("[0,0,0,0,0]",shown.getJSONArray("zoneMs").toString());
        assertEquals(original,store.finished(id).toString());
        profile.put("bounds",new JSONArray("[100,120,150,180]"));
        JSONObject later=HistoryZones.project(store.finished(id),store,profiles);
        assertEquals("[125,140,155,170]",later.getJSONObject("reclassifiedZones").getJSONObject("profile").getJSONArray("bounds").toString());
        assertFalse(HistoryZones.clear(store,id).has("reclassifiedZones"));
        java.io.ByteArrayOutputStream hrAfter=new java.io.ByteArrayOutputStream();store.export(id,"data",hrAfter);
        assertArrayEquals(hrBefore.toByteArray(),hrAfter.toByteArray());

        JSONObject rawMeasured=new JSONObject(raw.toString());
        rawMeasured.getJSONObject("config").getJSONObject("zoneProfile").put("bounds",new JSONArray("[100,135,157,170]")).put("source","test");
        rawMeasured.put("zoneMs",new JSONArray("[100,900,1100,700,200]")).put("unclassifiedMs",0);
        JSONObject measured=HistoryZones.project(rawMeasured,store,profiles);
        assertEquals("[100,900,1100,700,200]",measured.getJSONArray("zoneMs").toString());
        assertEquals("[1000,1800,200]",measured.getJSONArray("combinedZoneMs").toString());
        assertEquals("[100,135,157,170]",measured.getJSONObject("zoneDisplayProfile").getJSONArray("bounds").toString());
        assertEquals("test",measured.getJSONObject("zoneDisplayProfile").getString("source"));
        assertEquals("[100,135,157,170]",rawMeasured.getJSONObject("config").getJSONObject("zoneProfile").getJSONArray("bounds").toString());
        store.deleteSession(id,true);
    }

    @Test public void importedThreeZoneSessionRetainsMeasuredCutoffsAndReclassifiesUsingAllMemorySlots() throws Exception {
        WorkoutStore store=WorkoutStore.get(RuntimeEnvironment.getApplication());
        String id=UUID.randomUUID().toString();
        JSONObject previous=new JSONObject().put("bounds",new JSONArray("[144,173]")).put("source","measured");
        JSONObject original=new JSONObject().put("id",id).put("schemaVersion",2).put("startMs",1000)
                .put("entryType","h10-memory").put("sampleIntervalSeconds",5).put("coverageMs",15000)
                .put("zoneMs",new JSONArray("[5000,5000,5000]")).put("activeMs",20000)
                .put("config",new JSONObject().put("sport","tennis").put("zoneProfile",previous));
        store.insert(original,true);
        for (int i=0;i<4;i++) store.addHr(id,1,1000+5000*i,5000*i,5000*i,new int[]{124,0,164,191}[i],new int[]{},null);
        JSONObject projection=HistoryZones.reclassify(store,id,new JSONObject().put("bounds",new JSONArray("[128,144,158,173]")));
        assertEquals(2,projection.getInt("schemaVersion"));
        assertEquals("[5000,5000,5000]",projection.getJSONArray("zoneMs").toString());
        assertEquals("[144,173]",projection.getJSONObject("zoneDisplayProfile").getJSONArray("bounds").toString());
        assertEquals("[5000,0,0,5000,5000]",projection.getJSONObject("reclassifiedZones").getJSONArray("zoneMs").toString());
        assertEquals(original.toString(),store.finished(id).toString());
        store.deleteSession(id,true);
    }
}
