package fi.karpaasi.app;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.os.SystemClock;
import android.provider.Settings;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** SQLite holds the atomic workout checkpoint and HR journal. ECG is stored in framed private files. */
final class WorkoutStore extends SQLiteOpenHelper {
    private static WorkoutStore instance;
    // Serialize the open-session check and insert across live and H10 memory recordings.
    static final Object SESSION_LOCK = new Object();
    private final Context context;
    static synchronized WorkoutStore get(Context context) {
        if (instance == null) instance = new WorkoutStore(context.getApplicationContext());
        return instance;
    }
    WorkoutStore(Context context) {
        super(context, "training.db", null, 3);
        this.context = context;
        setWriteAheadLoggingEnabled(true);
    }
    @Override public void onConfigure(SQLiteDatabase db) { db.setForeignKeyConstraintsEnabled(true); }
    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE sessions(id TEXT PRIMARY KEY, start_ms INTEGER NOT NULL, finished INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL)");
        db.execSQL("CREATE UNIQUE INDEX one_unfinished ON sessions(finished) WHERE finished=0");
        db.execSQL("CREATE TABLE hr(session TEXT REFERENCES sessions(id) ON DELETE CASCADE, segment INTEGER, wall INTEGER, mono INTEGER, active INTEGER, bpm INTEGER, rr TEXT, contact INTEGER)");
        db.execSQL("CREATE INDEX hr_session ON hr(session)");
        db.execSQL("CREATE TABLE gaps(session TEXT REFERENCES sessions(id) ON DELETE CASCADE, segment INTEGER, wall INTEGER, mono INTEGER, active INTEGER, reason TEXT, until_wall INTEGER)");
        db.execSQL("CREATE INDEX gaps_session ON gaps(session)");
        addMemorySchema(db);
        SessionExtras.createTables(db);
    }
    private static void addMemorySchema(SQLiteDatabase db) {
        db.execSQL("ALTER TABLE hr ADD COLUMN elapsed_ms INTEGER");
        db.execSQL("ALTER TABLE hr ADD COLUMN sensor_raw INTEGER");
        db.execSQL("CREATE INDEX hr_session_elapsed ON hr(session,elapsed_ms)");
        db.execSQL("CREATE TABLE h10_memory(id TEXT PRIMARY KEY,sensor TEXT NOT NULL,exercise TEXT NOT NULL,open INTEGER NOT NULL,json TEXT NOT NULL)");
        db.execSQL("CREATE INDEX h10_memory_identity ON h10_memory(sensor,exercise)");
        db.execSQL("CREATE UNIQUE INDEX one_memory_operation ON h10_memory(open) WHERE open=1");
    }
    @Override public void onUpgrade(SQLiteDatabase db, int from, int to) {
        if (from < 1 || to > 3) throw new IllegalStateException("Unsupported data version");
        if (from < 2 && to >= 2) addMemorySchema(db);
        if (from < 3 && to >= 3) SessionExtras.createTables(db);
    }
    boolean hasUnfinishedWorkout() {
        try (Cursor c = db().rawQuery("SELECT EXISTS(SELECT 1 FROM sessions WHERE finished=0) OR EXISTS(SELECT 1 FROM h10_memory WHERE open=1)", null)) {
            c.moveToFirst();
            return c.getInt(0) != 0;
        }
    }
    SQLiteDatabase db() { return getWritableDatabase(); }
    int boot() { return Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT, -1); }
    static long clock() { return SystemClock.elapsedRealtime(); }
    File ecg(String id) {
        String valid = UUID.fromString(id).toString();
        if (!valid.equals(id)) throw new IllegalArgumentException("Invalid session ID");
        return new File(context.getFilesDir(), "ecg-" + valid + ".bin");
    }

    JSONObject pending() throws JSONException {
        try (Cursor c = db().rawQuery("SELECT json FROM sessions WHERE finished=0 LIMIT 1", null)) {
            return c.moveToFirst() ? new JSONObject(c.getString(0)) : null;
        }
    }
    JSONArray history() throws JSONException {
        JSONArray list = new JSONArray();
        try (Cursor c = db().rawQuery("SELECT json FROM sessions WHERE finished=1 ORDER BY start_ms DESC", null)) {
            while (c.moveToNext()) list.put(new JSONObject(c.getString(0)));
        }
        return list;
    }
    JSONObject finished(String id) throws JSONException {
        try (Cursor c = db().rawQuery("SELECT json FROM sessions WHERE id=? AND finished=1", new String[]{id})) {
            if (!c.moveToFirst()) throw new IllegalArgumentException("Workout is unavailable");
            return new JSONObject(c.getString(0));
        }
    }
    void insert(JSONObject session) throws JSONException {
        synchronized (SESSION_LOCK) {
            if (hasUnfinishedWorkout()) throw new IllegalStateException("Finish or sync the open workout first.");
            insert(session,false);
        }
    }
    void insert(JSONObject session,boolean finished) throws JSONException {
        ContentValues v = new ContentValues();
        v.put("id",session.getString("id")); v.put("start_ms",session.getLong("startMs")); v.put("json",session.toString());
        v.put("finished",finished ? 1 : 0);
        db().insertOrThrow("sessions", null, v);
    }
    JSONObject manualEntry(JSONObject args) throws JSONException {
        JSONObject config=new JSONObject(args.getJSONObject("config").toString());
        config.put("manual",true).put("rawEcg",false);
        long start=args.getLong("startMs"),minutes=args.getLong("durationMin");
        if (start<=0 || minutes<=0 || args.getDouble("durationMin")!=minutes)
            throw new IllegalArgumentException("Enter the session date and a positive whole-minute duration");
        long duration=Math.multiplyExact(minutes,60000L),end=Math.addExact(start,duration);
        if (end>System.currentTimeMillis()) throw new IllegalArgumentException("Choose a workout that has already finished");
        Object effort=JSONObject.NULL;
        if (!args.isNull("rpe")) {
            int rpe=args.getInt("rpe");
            if (rpe<0 || rpe>10 || args.getDouble("rpe")!=rpe) throw new IllegalArgumentException("Perceived effort must be a whole number from 0 to 10");
            effort=rpe;
        }
        JSONObject entry=new JSONObject().put("schemaVersion",config.optInt("schemaVersion",2)).put("id",UUID.randomUUID().toString())
                .put("title",config.getString("title")).put("sport",config.getString("sport"))
                .put("planId",config.has("planId") ? config.get("planId") : JSONObject.NULL)
                .put("config",config).put("startMs",start).put("endMs",end).put("activeMs",duration).put("elapsedMs",duration)
                .put("paused",false).put("manual",true).put("entryType","manual-entry")
                .put("notes",args.optString("notes","")).put("rpe",effort)
                .put("rawEcgBytes",0).put("rawEcgEnabled",false);
        new SessionMetrics(config).addTo(entry,duration);
        if (args.has("context")) entry.put("context",SessionExtras.context(args.getJSONObject("context")));
        insert(entry,true);
        return entry;
    }
    void save(JSONObject session, boolean finished) throws JSONException {
        ContentValues v = new ContentValues();
        v.put("json",session.toString()); v.put("finished", finished ? 1 : 0);
        if (db().update("sessions", v, "id=?", new String[]{session.getString("id")}) != 1)
            throw new IllegalStateException("Workout is unavailable");
    }
    void addHr(String id, int segment, long wall, long mono, long active, int bpm, int[] rr, Boolean contact) {
        addHr(id,segment,wall,mono,active,null,bpm,rr,contact);
    }
    void addHr(String id, int segment, long wall, long mono, long active, Long elapsedMs, int bpm, int[] rr, Boolean contact) {
        JSONArray intervals = new JSONArray();
        for (int value : rr) intervals.put(value);
        db().execSQL("INSERT INTO hr(session,segment,wall,mono,active,bpm,rr,contact,elapsed_ms) VALUES (?,?,?,?,?,?,?,?,?)", new Object[]{id,segment,wall,mono,active,bpm,
                intervals.toString(),contact == null ? null : contact ? 1 : 0,elapsedMs});
    }
    void gap(String id, int segment, long wall, long mono, long active, String reason, Long untilWall) {
        db().execSQL("INSERT INTO gaps VALUES (?,?,?,?,?,?,?)",new Object[]{id,segment,wall,mono,active,reason,untilWall});
    }
    JSONArray gaps(String id) throws JSONException {
        JSONArray result = new JSONArray();
        try (Cursor c = db().rawQuery("SELECT segment,wall,mono,active,reason,until_wall FROM gaps WHERE session=? ORDER BY rowid",new String[]{id})) {
            while (c.moveToNext()) result.put(new JSONObject().put("segment",c.getInt(0)).put("hostUtcMs",c.getLong(1))
                    .put("hostElapsedMs",c.getLong(2)).put("activeMs",c.getLong(3)).put("reason",c.getString(4))
                    .put("untilHostUtcMs",c.isNull(5) ? JSONObject.NULL : c.getLong(5)));
        }
        return result;
    }
    private Cursor samples(String id) {
        return db().rawQuery("SELECT segment,wall,mono,active,bpm,rr,contact FROM hr WHERE session=? ORDER BY rowid", new String[]{id});
    }
    void rebuild(String id, SessionMetrics metrics) {
        try (Cursor c = samples(id)) {
            while (c.moveToNext()) metrics.sample(c.getLong(3),c.getInt(0),c.getInt(4),
                    c.getInt(4)>0 && (c.isNull(6) || c.getInt(6)!=0));
        }
    }
    JSONObject detail(String id) throws JSONException {
        JSONObject result = finished(id);
        JSONArray graph = new JSONArray();
        JSONArray missing = new JSONArray();
        long coveredUntil = 0;
        long slotMs = "h10-memory".equals(result.optString("entryType")) ? result.optLong("sampleIntervalSeconds")*1000L : 0;
        try (Cursor c = samples(id)) {
            int stride = Math.max(1, c.getCount()/800);
            int lastSegment = -1, chartSegment = 0, count = 0;
            long lastActive = -1;
            while (c.moveToNext()) {
                long active = c.getLong(3);
                int segment = c.getInt(0), bpm = c.getInt(4);
                boolean valid = bpm > 0 && (c.isNull(6) || c.getInt(6)!=0);
                if (!valid) { lastSegment = -1; continue; }
                boolean split = segment != lastSegment || active-lastActive > (slotMs>0 ? slotMs : SessionMetrics.MAX_HR_INTERVAL_MS);
                if (split) chartSegment++;
                if (slotMs>0) {
                    if (active>coveredUntil) missing.put(new JSONArray().put(coveredUntil).put(active));
                    coveredUntil=active+slotMs;
                } else if (!split && active>lastActive) {
                    if (lastActive>coveredUntil) missing.put(new JSONArray().put(coveredUntil).put(lastActive));
                    coveredUntil=active;
                }
                if (split || count++ % stride == 0 || c.isLast()) graph.put(new JSONArray().put(active).put(bpm).put(chartSegment));
                lastSegment = segment; lastActive = active;
            }
        }
        long end=result.getLong("activeMs");
        if (end>coveredUntil) missing.put(new JSONArray().put(coveredUntil).put(end));
        return result.put("graph",graph).put("gaps",gaps(id)).put("missingHrRangesActiveMs",missing);
    }
    void deleteSession(String id, boolean requireFinished) throws Exception {
        synchronized (SESSION_LOCK) {
            try (Cursor c = db().rawQuery("SELECT 1 FROM h10_memory WHERE id=? AND open=1",new String[]{id})) {
                if (c.moveToFirst()) throw new IllegalStateException("Finish syncing your H10 before deleting this workout.");
            }
            if (requireFinished) finished(id);
            File file = ecg(id);
            if (file.exists() && !file.delete()) throw new IOException("Could not delete the ECG file");
            db().delete("sessions","id=? AND finished=?", new String[]{id,requireFinished ? "1" : "0"});
        }
    }
    void deleteEcg(String id) throws Exception {
        JSONObject session = finished(id);
        File file = ecg(id);
        if (file.exists() && !file.delete()) throw new IOException("Could not delete the ECG file");
        session.put("rawEcgBytes",0).put("rawEcgDeleted",true);
        save(session,true);
    }

    void export(String id, String kind, OutputStream out) throws Exception {
        BufferedWriter writer = new BufferedWriter(new OutputStreamWriter(out, StandardCharsets.UTF_8));
        if (!kind.equals("summary")) finished(id);
        switch (kind) {
            case "summary":
                writer.write(HistoryZones.project(detail(id),this,null).toString(2));
                break;
            case "data":
                if ("h10-memory".equals(finished(id).optString("entryType"))) {
                    writer.write("schema_version,source,sample_index,elapsed_ms,raw_sensor_value,hr_bpm,sampling_mode\n");
                    try (Cursor c=db().rawQuery("SELECT elapsed_ms,sensor_raw,bpm FROM hr WHERE session=? ORDER BY elapsed_ms",new String[]{id})) {
                        while (c.moveToNext()) writer.write("2,H10 memory,"+c.getPosition()+","+c.getLong(0)+","+c.getInt(1)+","+(c.getInt(2)>0 ? c.getString(2) : "")+",HR\n");
                    }
                    break;
                }
                writer.write("schema_version,packet,segment,host_receive_utc_ms,host_receive_elapsed_ms,active_ms,hr_bpm,contact,rr_index,rr_ms\n");
                int packet = 0;
                try (Cursor c = samples(id)) {
                    while (c.moveToNext()) {
                        String prefix = "1," + (++packet) + "," + c.getInt(0) + "," + c.getLong(1) + "," + c.getLong(2)
                                + "," + c.getLong(3) + "," + c.getInt(4) + "," + (c.isNull(6) ? "unknown" : c.getInt(6)!=0 ? "true" : "false") + ",";
                        JSONArray rr = new JSONArray(c.getString(5));
                        if (rr.length()==0) writer.write(prefix + ",\n");
                        for (int i=0; i<rr.length(); i++) writer.write(prefix + i + "," + rr.getInt(i) + "\n");
                    }
                }
                break;
            case "ecg":
                RawEcg.export(ecg(id),writer);
                break;
            default: throw new IllegalArgumentException("Choose a supported export format");
        }
        writer.flush();
    }
}
