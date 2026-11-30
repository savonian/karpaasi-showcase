package fi.karpaasi.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.SQLiteMode;
import java.io.File;
import java.nio.file.Files;
import java.util.UUID;
import static org.junit.Assert.*;

/** Construct the released schemas in isolated Robolectric app storage and exercise SQLiteOpenHelper upgrades. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk=34,manifest=Config.NONE)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
public class WorkoutUpgradeTest {
    @Test public void versionOneFiveZoneWorkoutSurvivesUpgrade() throws Exception { verifyUpgrade(1); }
    @Test public void versionTwoThreeZoneWorkoutAndPendingMemorySyncSurviveUpgrade() throws Exception { verifyUpgrade(2); }

    private void verifyUpgrade(int version) throws Exception {
        Context context=RuntimeEnvironment.getApplication().createDeviceProtectedStorageContext();
        context.deleteDatabase("training.db");
        String id=UUID.randomUUID().toString(),memoryId=UUID.randomUUID().toString();
        JSONArray bounds=new JSONArray(version==1?"[113,143,157,172]":"[143,172]");
        JSONArray bins=new JSONArray(version==1?"[0,0,0,0,2000]":"[0,0,2000]");
        JSONObject profile=new JSONObject().put("source","measured").put("bounds",bounds);
        String original=new JSONObject().put("id",id).put("schemaVersion",version).put("startMs",1000)
                .put("config",new JSONObject().put("zoneProfile",profile).put("sport","cycling"))
                .put("zoneMs",bins).put("avgHr",182).put("elapsedMs",2000).put("activeMs",2000)
                .put("notes","Existing workout").put("kcal",8).toString();
        File ecg=new File(context.getFilesDir(),"ecg-"+id+".bin");
        try (RawEcg samples=new RawEcg(ecg)) { samples.append(7,1080,720,new long[]{802000000000000000L},new int[]{-456}); }
        byte[] savedEcg=Files.readAllBytes(ecg.toPath());
        String memoryJson=new JSONObject().put("id",memoryId).put("state","ready_to_sync").put("exerciseId","owned").toString();
        try (SQLiteDatabase old=context.openOrCreateDatabase("training.db",Context.MODE_PRIVATE,null)) {
            old.execSQL("CREATE TABLE sessions(id TEXT PRIMARY KEY,start_ms INTEGER NOT NULL,finished INTEGER NOT NULL DEFAULT 0,json TEXT NOT NULL)");
            old.execSQL("CREATE UNIQUE INDEX one_unfinished ON sessions(finished) WHERE finished=0");
            old.execSQL("CREATE TABLE hr(session TEXT REFERENCES sessions(id) ON DELETE CASCADE,segment INTEGER,wall INTEGER,mono INTEGER,active INTEGER,bpm INTEGER,rr TEXT,contact INTEGER)");
            old.execSQL("CREATE INDEX hr_session ON hr(session)");
            old.execSQL("CREATE TABLE gaps(session TEXT REFERENCES sessions(id) ON DELETE CASCADE,segment INTEGER,wall INTEGER,mono INTEGER,active INTEGER,reason TEXT,until_wall INTEGER)");
            old.execSQL("CREATE INDEX gaps_session ON gaps(session)");
            old.execSQL("INSERT INTO sessions VALUES (?,1000,1,?)",new Object[]{id,original});
            old.execSQL("INSERT INTO hr VALUES (?,7,1080,720,80,182,'[324,335]',1)",new Object[]{id});
            old.execSQL("INSERT INTO gaps VALUES (?,8,1100,740,100,'disconnected',1200)",new Object[]{id});
            if (version==2) {
                old.execSQL("ALTER TABLE hr ADD COLUMN elapsed_ms INTEGER");
                old.execSQL("ALTER TABLE hr ADD COLUMN sensor_raw INTEGER");
                old.execSQL("CREATE INDEX hr_session_elapsed ON hr(session,elapsed_ms)");
                old.execSQL("UPDATE hr SET elapsed_ms=80,sensor_raw=182 WHERE session=?",new Object[]{id});
                old.execSQL("CREATE TABLE h10_memory(id TEXT PRIMARY KEY,sensor TEXT NOT NULL,exercise TEXT NOT NULL,open INTEGER NOT NULL,json TEXT NOT NULL)");
                old.execSQL("CREATE INDEX h10_memory_identity ON h10_memory(sensor,exercise)");
                old.execSQL("CREATE UNIQUE INDEX one_memory_operation ON h10_memory(open) WHERE open=1");
                old.execSQL("INSERT INTO h10_memory VALUES (?,'device','owned',1,?)",new Object[]{memoryId,memoryJson});
            }
            old.setVersion(version);
        }
        try (WorkoutStore upgraded=new WorkoutStore(context)) {
            SQLiteDatabase db=upgraded.db();assertEquals(3,db.getVersion());
            try(Cursor c=db.rawQuery("SELECT json FROM sessions WHERE id=?",new String[]{id})) {
                assertTrue(c.moveToFirst());assertEquals(original,c.getString(0));
            }
            try(Cursor c=db.rawQuery("SELECT segment,wall,mono,active,bpm,rr,contact,elapsed_ms,sensor_raw FROM hr WHERE session=?",new String[]{id})) {
                assertTrue(c.moveToFirst());assertEquals(7,c.getInt(0));assertEquals(1080,c.getLong(1));assertEquals(720,c.getLong(2));
                assertEquals(80,c.getLong(3));assertEquals(182,c.getInt(4));assertEquals("[324,335]",c.getString(5));assertEquals(1,c.getInt(6));
                if (version==1) { assertTrue(c.isNull(7));assertTrue(c.isNull(8)); }
                else { assertEquals(80,c.getLong(7));assertEquals(182,c.getInt(8)); }
                assertFalse(c.moveToNext());
            }
            assertEquals("disconnected",upgraded.gaps(id).getJSONObject(0).getString("reason"));
            assertEquals(version==2,upgraded.hasUnfinishedWorkout());
            if (version==2) {
                try(Cursor c=db.rawQuery("SELECT json FROM h10_memory WHERE id=? AND open=1",new String[]{memoryId})) {
                    assertTrue(c.moveToFirst());assertEquals(memoryJson,c.getString(0));
                }
            }
            JSONObject visible=HistoryZones.project(upgraded.finished(id),upgraded,null);
            assertEquals(bounds.toString(),visible.getJSONObject("zoneDisplayProfile").getJSONArray("bounds").toString());
            assertEquals(bins.toString(),visible.getJSONArray("zoneMs").toString());assertFalse(visible.has("reclassifiedZones"));
            assertArrayEquals(savedEcg,Files.readAllBytes(upgraded.ecg(id).toPath()));
            for(String table:new String[]{"session_context","annotations","zone_reclassifications"})
                assertEquals(0,android.database.DatabaseUtils.queryNumEntries(db,table));
            SessionExtras.command(upgraded,"annotation",new JSONObject().put("id",id).put("label","Drills").put("startMs",75));
            assertEquals(1,android.database.DatabaseUtils.queryNumEntries(db,"annotations"));
        }
    }
}
