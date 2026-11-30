package fi.karpaasi.app;

import android.database.sqlite.SQLiteDatabase;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;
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
public class HeartRateSeriesTest {
    @Test public void pagesResumePerWorkoutAndUseSavedElapsedOrLegacyWallAndActiveTime() throws Exception {
        WorkoutStore store=WorkoutStore.get(RuntimeEnvironment.getApplication());
        SQLiteDatabase db=store.db();
        String id=UUID.randomUUID().toString(), other=UUID.randomUUID().toString();
        long start=100_000;
        db.beginTransaction();
        try {
            store.insert(new JSONObject().put("id",id).put("startMs",start),true);
            store.insert(new JSONObject().put("id",other).put("startMs",start),true);
            store.addHr(id,1,start+10_000,1000,5000,139,new int[]{490,493},true);
            store.addHr(other,1,start,2000,0,222,new int[0],true);
            store.addHr(id,2,start-5000,3000,8000,166,new int[0],false);
            for (int i=2;i<1024;i++)
                store.addHr(id,2,start+999_999,3000L+i*1000L,i*1000L,10_000L+i*1000L,150,new int[0],null);

            JSONObject page=HeartRateSeries.read(db,id,0);
            assertFalse(page.getBoolean("more"));
            store.addHr(id,3,start+55_000,55_000,22_000,1_035_000L,0,new int[0],null);
            page=HeartRateSeries.read(db,id,0);
            assertTrue(page.getBoolean("more"));
            assertTrue(page.getBoolean("reconstructed"));
            JSONArray points=page.getJSONArray("points");
            assertEquals(1024,points.length());
            assertEquals("[10000,139,1,110000]",points.getJSONArray(0).toString());
            assertEquals("[8000,null,2,95000]",points.getJSONArray(1).toString());
            assertEquals("[12000,150,2,1099999]",points.getJSONArray(2).toString());
            assertEquals("[1033000,150,2,1099999]",points.getJSONArray(1023).toString());
            JSONObject tail=HeartRateSeries.read(db,id,page.getLong("next"));
            assertFalse(tail.getBoolean("more"));
            assertFalse(tail.getBoolean("reconstructed"));
            assertEquals("[[1035000,null,3,155000]]",tail.getJSONArray("points").toString());
            assertTrue(tail.getLong("next")>page.getLong("next"));
            JSONObject empty=HeartRateSeries.read(db,id,tail.getLong("next"));
            assertEquals(0,empty.getJSONArray("points").length());
            assertEquals(tail.getLong("next"),empty.getLong("next"));
        } finally { db.endTransaction(); }
    }
}
