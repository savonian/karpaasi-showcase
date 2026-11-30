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
import java.io.ByteArrayOutputStream;
import java.util.UUID;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=34,manifest=Config.NONE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
public class SessionExtrasTest {
    private WorkoutStore store;
    @Before public void setup() {
        Context context=RuntimeEnvironment.getApplication().createDeviceProtectedStorageContext();
        context.deleteDatabase("training.db");
        store=new WorkoutStore(context);
    }
    @After public void close() { WorkoutService.liveJson=null;store.close(); }
    private JSONObject session(boolean completed) throws Exception {
        JSONObject row=new JSONObject().put("id",UUID.randomUUID().toString()).put("startMs",1000)
                .put("elapsedMs",60000).put("activeMs",50000).put("notes","Original").put("rpe",2)
                .put("config",new JSONObject().put("sport","tennis"));
        store.insert(row,completed);
        return row;
    }
    private JSONObject annotation(JSONObject s,String label,long start,Long end) throws Exception {
        return new JSONObject().put("id",s.getString("id")).put("startMs",start).put("label",label)
                .put("endMs",end==null ? JSONObject.NULL : end);
    }
    private JSONArray annotations(JSONObject s) throws Exception {
        return SessionExtras.decorate(store,new JSONObject(s.toString())).getJSONArray("annotations");
    }
    @Test public void contextIsOptionalValidatesScoresAndKeepsComparableWorkloadAsEntered() throws Exception {
        assertEquals(0,SessionExtras.context(new JSONObject()).length());
        JSONObject values=new JSONObject().put("rpe",0).put("breathing",3).put("legs",10)
                .put("rpm",89).put("bikeId"," Bike 3 ").put("resistance","L7").put("notes"," Morning ")
                .put("tags",new JSONArray("[\" early \",\"early\",\"\",\"indoor\"]"));
        JSONObject ctx=SessionExtras.context(values);
        assertEquals(0,ctx.getInt("rpe"));assertEquals(10,ctx.getInt("legs"));assertEquals(3,ctx.getInt("breathing"));
        assertEquals("Bike 3",ctx.getString("bikeId"));assertEquals("L7",ctx.getString("resistance"));assertEquals(89,ctx.getInt("rpm"));
        assertEquals("Morning",ctx.getString("notes"));assertEquals("[\"early\",\"indoor\"]",ctx.getJSONArray("tags").toString());
        for (String field:new String[]{"rpe","breathing","legs"}) {
            for (double invalid:new double[]{-1,2.5,11}) assertThrows(IllegalArgumentException.class,()->
                    SessionExtras.context(new JSONObject().put(field,invalid)));
        }
        assertThrows(IllegalArgumentException.class,()->SessionExtras.context(new JSONObject().put("rpm",401)));
    }

    @Test public void contextEditChangesDisplayAndExportWhileOriginalAndSensorPacketsStayIdentical() throws Exception {
        JSONObject s=session(true);String id=s.getString("id");
        store.addHr(id,1,1100,200,0,145,new int[]{401,405},true);
        ByteArrayOutputStream before=new ByteArrayOutputStream();store.export(id,"data",before);
        SessionExtras.command(store,"saveContext",new JSONObject().put("id",id).put("context",
                new JSONObject().put("rpe",8).put("legs",9).put("notes","Court 2")));
        JSONObject view=HistoryZones.project(store.finished(id),store,null);
        assertEquals("Court 2",view.getString("notes"));assertEquals(8,view.getInt("rpe"));
        assertEquals(9,view.getJSONObject("context").getInt("legs"));
        ByteArrayOutputStream summary=new ByteArrayOutputStream();store.export(id,"summary",summary);
        assertEquals(9,new JSONObject(summary.toString("UTF-8")).getJSONObject("context").getInt("legs"));
        assertEquals(s.toString(),store.finished(id).toString());
        ByteArrayOutputStream after=new ByteArrayOutputStream();store.export(id,"data",after);
        assertArrayEquals(before.toByteArray(),after.toByteArray());
        store.deleteSession(id,true);
        assertEquals(0,android.database.DatabaseUtils.queryNumEntries(store.db(),"session_context"));
    }

    @Test public void markAndEditRangesAndPointsOnTheSessionElapsedTimeline() throws Exception {
        JSONObject done=session(true),open=session(false);
        JSONObject point=annotation(done,"Warm-up",500L,null);
        String pointId=SessionExtras.command(store,"annotation",point).getString("id");
        JSONObject range=annotation(done,"Match play",20000L,40000L);
        String rangeId=SessionExtras.command(store,"annotation",range).getString("id");
        assertEquals(2,annotations(done).length());
        SessionExtras.command(store,"annotation",range.put("annotationId",rangeId).put("endMs",57000L).put("label","Points"));
        assertEquals("Points",annotations(done).getJSONObject(1).getString("label"));
        assertEquals(57000,annotations(done).getJSONObject(1).getLong("endMs"));
        for (long[] edges:new long[][]{{-1,10},{10,10},{20,10},{40000,62000}}) {
            assertThrows(IllegalArgumentException.class,()->SessionExtras.command(store,"annotation",
                    annotation(done,"Invalid",edges[0],edges[1])));
        }
        assertThrows(IllegalArgumentException.class,()->SessionExtras.command(store,"annotation",annotation(done,"",0,null)));
        // A fresh live checkpoint can be ahead of the periodic SQLite checkpoint.
        WorkoutService.liveJson=new JSONObject(open.toString()).put("elapsedMs",64000).toString();
        SessionExtras.command(store,"annotation",annotation(open,"Live point",63000,null));
        assertEquals(1,annotations(open).length());
        assertThrows(IllegalArgumentException.class,()->SessionExtras.command(store,"annotation",
                annotation(open,"Wrong workout",10,20L).put("annotationId",rangeId)));
        JSONObject wrongDelete=new JSONObject().put("id",open.getString("id")).put("annotationId",pointId);
        SessionExtras.command(store,"deleteAnnotation",wrongDelete);
        assertEquals(2,annotations(done).length());assertEquals(1,annotations(open).length());
        SessionExtras.command(store,"deleteAnnotation",wrongDelete.put("id",done.getString("id")));
        assertEquals(1,annotations(done).length());assertEquals(rangeId,annotations(done).getJSONObject(0).getString("id"));
        assertEquals(done.toString(),store.finished(done.getString("id")).toString());
        store.deleteSession(done.getString("id"),true);
        assertEquals(1,android.database.DatabaseUtils.queryNumEntries(store.db(),"annotations"));
    }
}
