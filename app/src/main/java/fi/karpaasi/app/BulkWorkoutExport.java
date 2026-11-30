package fi.karpaasi.app;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.JsonWriter;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Iterator;

/** A streaming, lossless HR/RR archive. Reads completed SQLite workouts, never the ECG file store. */
final class BulkWorkoutExport {
    static final ZoneId HELSINKI=ZoneId.of("Europe/Helsinki");
    private BulkWorkoutExport() {}

    static final class Period {
        final LocalDate from,to;
        Period(String first,String last) {
            from=date(first);to=date(last);
            if (from!=null && to!=null && from.isAfter(to)) throw new IllegalArgumentException("The end date must be on or after the start date.");
        }
        private static LocalDate date(String text) {
            if (text==null || text.trim().isEmpty()) return null;
            if (text.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
                try { return LocalDate.parse(text); } catch(DateTimeParseException ignored) {}
            }
            throw new IllegalArgumentException("Enter a date in YYYY-MM-DD format.");
        }
        private Cursor sessions(SQLiteDatabase db) {
            // Legacy stores have no date index. Sort only keys; session JSON and sensor
            // journals must not accumulate in SQLite's temporary sort buffer.
            StringBuilder sql=new StringBuilder("SELECT s.id FROM archive.sessions s WHERE s.finished=1");
            ArrayList<String> bind=new ArrayList<>();
            if(from!=null) {
                sql.append(" AND s.start_ms>=?");
                bind.add(Long.toString(from.atStartOfDay(HELSINKI).toInstant().toEpochMilli()));
            }
            if(to!=null) {
                sql.append(" AND s.start_ms<?");
                bind.add(Long.toString(to.plusDays(1).atStartOfDay(HELSINKI).toInstant().toEpochMilli()));
            }
            sql.append(" ORDER BY s.start_ms,s.id");
            return db.rawQuery(sql.toString(),bind.toArray(new String[0]));
        }
    }

    static int write(WorkoutStore store,Period period,OutputStream output) throws IOException,JSONException {
        // An in-memory Android database uses one connection. A deferred savepoint on that
        // dedicated connection gives all attached-table reads one WAL snapshot on API 33+,
        // without taking the workout recorder's writer lock.
        // An exporter must never invoke Android's default corruption handler, which may
        // delete attached databases. Surface the read failure to the document picker flow.
        SQLiteDatabase.OpenParams params=new SQLiteDatabase.OpenParams.Builder()
                .setErrorHandler(db -> android.util.Log.e("KarpaasiExport","The workout database could not be read."))
                .build();
        try (SQLiteDatabase reader=SQLiteDatabase.createInMemory(params)) {
            reader.execSQL("ATTACH DATABASE ? AS archive",new Object[]{store.db().getPath()});
            reader.execSQL("PRAGMA query_only=ON");
            reader.execSQL("SAVEPOINT bulk_workouts");
            int count=0;
            JsonWriter json=new JsonWriter(new BufferedWriter(new OutputStreamWriter(output,StandardCharsets.UTF_8),32768));
            try (Cursor sessions=period.sessions(reader)) {
                // Stepping the first SELECT establishes the snapshot before generating the header.
                boolean hasRow=sessions.moveToFirst();
                json.beginObject().name("format").value("karpaasi.workouts").name("schemaVersion").value(1)
                        .name("exportedAtUtc").value(Instant.now().toString()).name("timeZone").value(HELSINKI.getId())
                        .name("from").value(period.from==null ? null : period.from.toString())
                        .name("to").value(period.to==null ? null : period.to.toString())
                        .name("dateFilter").value("Inclusive local date of workout start. Null endpoints are open.")
                        .name("includesEcgWaveforms").value(false);
                json.name("columns").beginObject();
                columns(json,"liveHr","segment","hostReceiveUtcMs","hostReceiveElapsedRealtimeMs","activeMs","elapsedMs","hrBpm","contact","rrMs");
                columns(json,"memoryHr","elapsedMs","rawSensorValue","hrBpm");
                columns(json,"gaps","segment","hostUtcMs","hostElapsedRealtimeMs","activeMs","reason","untilHostUtcMs");
                json.endObject();
                json.name("readingGuide").beginObject()
                        .name("summary").value("Original saved workout, including its config and targets. When present, editedContext supersedes the recorded notes and effort.")
                        .name("liveHr").value("One row per received HR measurement in acquisition order. RR is the complete reported interval list in milliseconds. Null contact is unknown, false is lost contact. Null elapsedMs means the older recorder did not store this clock.")
                        .name("memoryHr").value("One row per H10 memory sampling slot in sensor order, including missing values. The first index is 0. Use summary.sampleIntervalSeconds and summary.startTimeSource. A stored HR of 0 is unusable. This mode supplies no RR or packet receive timestamps.")
                        .name("time").value("UTC millisecond fields use Unix time. Active time excludes pauses. Elapsed and host monotonic fields use milliseconds. Gaps and segment changes mark discontinuities.")
                        .endObject().name("workouts").beginArray();
                while(hasRow) {
                    writeWorkout(reader,sessions.getString(0),json);
                    count++;hasRow=sessions.moveToNext();
                }
                json.endArray().name("workoutCount").value(count).endObject();
            }
            reader.execSQL("RELEASE bulk_workouts");
            json.flush();
            return count;
        }
    }

    private static void columns(JsonWriter out,String name,String... fields) throws IOException {
        out.name(name).beginArray();
        for(String field:fields) out.value(field);
        out.endArray();
    }
    private static void writeWorkout(SQLiteDatabase db,String sessionId,JsonWriter out) throws IOException,JSONException {
        String[] id={sessionId};
        boolean memory,manual;
        String metadata="SELECT s.json,c.json,z.json FROM archive.sessions s "
                +"LEFT JOIN archive.session_context c ON c.session=s.id "
                +"LEFT JOIN archive.zone_reclassifications z ON z.session=s.id WHERE s.id=?";
        try(Cursor session=db.rawQuery(metadata,id)) {
            if(!session.moveToFirst()) throw new IOException("Workout snapshot unavailable");
            JSONObject summary=new JSONObject(session.getString(0));
            memory="h10-memory".equals(summary.optString("entryType"));
            manual=summary.optBoolean("manual");
            out.beginObject().name("summary");
            tree(out,summary);
            if(!session.isNull(1)) { out.name("editedContext"); tree(out,new JSONObject(session.getString(1))); }
            if(!session.isNull(2)) { out.name("reclassifiedZones"); tree(out,new JSONObject(session.getString(2))); }
        }
        out.name("annotations").beginArray();
        try(Cursor c=db.rawQuery("SELECT id,start_ms,end_ms,label FROM archive.annotations WHERE session=? ORDER BY start_ms,id",id)) {
            while(c.moveToNext()) {
                out.beginObject().name("id").value(c.getString(0)).name("startMs").value(c.getLong(1)).name("endMs");
                number(out,c,2);
                out.name("label").value(c.getString(3)).endObject();
            }
        }
        out.endArray().name("gaps").beginArray();
        try(Cursor c=db.rawQuery("SELECT segment,wall,mono,active,reason,until_wall FROM archive.gaps WHERE session=? ORDER BY rowid",id)) {
            while(c.moveToNext()) {
                out.beginArray();
                for(int i=0;i<4;i++) number(out,c,i);
                out.value(c.getString(4)); number(out,c,5);out.endArray();
            }
        }
        out.endArray().name("hrFormat").value(memory ? "memoryHr" : manual ? "manual" : "liveHr");
        out.name("hr").beginArray();
        if(memory) {
            try(Cursor c=db.rawQuery("SELECT elapsed_ms,sensor_raw,bpm FROM archive.hr WHERE session=? ORDER BY rowid",id)) {
                while(c.moveToNext()) {
                    out.beginArray();
                    for(int i=0;i<3;i++) number(out,c,i);
                    out.endArray();
                }
            }
        } else {
            try(Cursor c=db.rawQuery("SELECT segment,wall,mono,active,elapsed_ms,bpm,contact,rr FROM archive.hr WHERE session=? ORDER BY rowid",id)) {
                while(c.moveToNext()) {
                    out.beginArray();
                    for(int i=0;i<6;i++) number(out,c,i);
                    if(c.isNull(6)) out.nullValue(); else out.value(c.getInt(6)!=0);
                    if(c.isNull(7)) out.nullValue(); else tree(out,new JSONArray(c.getString(7)));
                    out.endArray();
                }
            }
        }
        out.endArray().endObject();
    }
    private static void number(JsonWriter out,Cursor cursor,int column) throws IOException {
        if(cursor.isNull(column)) out.nullValue(); else out.value(cursor.getLong(column));
    }
    private static void tree(JsonWriter out,Object value) throws IOException,JSONException {
        if(value==null || value==JSONObject.NULL) out.nullValue();
        else if(value instanceof JSONObject obj) {
            out.beginObject();
            Iterator<String> keys=obj.keys();
            while(keys.hasNext()) {
                String key=keys.next();out.name(key);tree(out,obj.get(key));
            }
            out.endObject();
        } else if(value instanceof JSONArray array) {
            out.beginArray();
            for(int i=0;i<array.length();i++) tree(out,array.get(i));
            out.endArray();
        } else if(value instanceof Number number) out.value(number);
        else if(value instanceof Boolean flag) out.value(flag.booleanValue());
        else out.value(value.toString());
    }
}
