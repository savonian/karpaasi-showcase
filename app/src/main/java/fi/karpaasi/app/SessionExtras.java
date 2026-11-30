package fi.karpaasi.app;

import android.content.ContentValues;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.LinkedHashSet;
import java.util.UUID;

/** User edits live beside the original recording and disappear when that workout is deleted. */
final class SessionExtras {
    static void createTables(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE session_context(session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,json TEXT NOT NULL)");
        db.execSQL("CREATE TABLE annotations(id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,start_ms INTEGER NOT NULL,end_ms INTEGER,label TEXT NOT NULL)");
        db.execSQL("CREATE INDEX annotations_session ON annotations(session,start_ms)");
        db.execSQL("CREATE TABLE zone_reclassifications(session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,json TEXT NOT NULL)");
    }

    static JSONObject context(JSONObject input) throws JSONException {
        JSONObject out=new JSONObject();
        for (String field:new String[]{"rpe","breathing","legs","rpm"}) {
            if (input.isNull(field)) continue;
            double n=input.getDouble(field);
            if (!Double.isFinite(n) || n!=Math.rint(n) || n<0 || n>(field.equals("rpm")?400:10))
                throw new IllegalArgumentException("Enter a valid whole number for "+field);
            out.put(field,(int)n);
        }
        for (String field:new String[]{"notes","bikeId","resistance"}) {
            String value=input.isNull(field)?"":input.getString(field).trim();
            if (value.length()>(field.equals("notes")?16000:160)) throw new IllegalArgumentException("Shorten "+field);
            if (!value.isEmpty()) out.put(field,value);
        }
        LinkedHashSet<String> tags=new LinkedHashSet<>();
        JSONArray items=input.optJSONArray("tags");
        if(items!=null) for(int i=0;i<items.length();i++) {
            String tag=items.getString(i).trim();
            if(tag.length()>80) throw new IllegalArgumentException("Shorten the tag");
            if(!tag.isEmpty()) tags.add(tag);
        }
        if(tags.size()>40) throw new IllegalArgumentException("Use up to 40 tags");
        if(!tags.isEmpty()) out.put("tags",new JSONArray(tags));
        return out;
    }

    static JSONObject decorate(WorkoutStore store,JSONObject view) throws JSONException {
        if(store==null || !view.has("id")) return view;
        String[] key={view.getString("id")};
        try(Cursor c=store.db().rawQuery("SELECT json FROM session_context WHERE session=?",key)) {
            if(c.moveToFirst()) {
                JSONObject ctx=new JSONObject(c.getString(0));
                view.put("context",ctx).put("rpe",ctx.opt("rpe")==null?JSONObject.NULL:ctx.get("rpe"))
                        .put("notes",ctx.optString("notes",""));
            }
        }
        JSONArray annotations=new JSONArray();
        try(Cursor c=store.db().rawQuery("SELECT id,start_ms,end_ms,label FROM annotations WHERE session=? ORDER BY start_ms,id",key)) {
            while(c.moveToNext()) annotations.put(new JSONObject().put("id",c.getString(0)).put("startMs",c.getLong(1))
                    .put("endMs",c.isNull(2)?JSONObject.NULL:c.getLong(2)).put("label",c.getString(3)));
        }
        return view.put("annotations",annotations);
    }

    static JSONObject command(WorkoutStore store,String action,JSONObject args) throws JSONException {
        String id=args.getString("id");
        SQLiteDatabase db=store.db();
        if(action.equals("saveContext")) {
            store.finished(id);
            JSONObject ctx=context(args.getJSONObject("context"));
            ContentValues row=new ContentValues();row.put("session",id);row.put("json",ctx.toString());
            if(db.insertWithOnConflict("session_context",null,row,SQLiteDatabase.CONFLICT_REPLACE)<0)
                throw new IllegalStateException("Could not save workout context");
            return ctx;
        }
        if(action.equals("deleteAnnotation")) {
            db.delete("annotations","session=? AND id=?",new String[]{id,args.getString("annotationId")});
            return new JSONObject();
        }
        long elapsed;
        try(Cursor c=db.rawQuery("SELECT json FROM sessions WHERE id=?",new String[]{id})) {
            if(!c.moveToFirst()) throw new IllegalArgumentException("Workout is unavailable");
            elapsed=new JSONObject(c.getString(0)).optLong("elapsedMs");
        }
        String live=WorkoutService.liveJson;
        if(live!=null) {
            JSONObject current=new JSONObject(live);
            if(id.equals(current.optString("id"))) elapsed=Math.max(elapsed,current.optLong("elapsedMs"));
        }
        String label=args.getString("label").trim();
        long start=args.getLong("startMs");
        Long end=args.isNull("endMs")?null:args.getLong("endMs");
        if(label.isEmpty() || label.length()>120 || start<0 || start>elapsed || (end!=null && (end<=start || end>elapsed)))
            throw new IllegalArgumentException("Choose a label and times inside this workout");
        String annotationId=args.optString("annotationId","");
        ContentValues row=new ContentValues();
        row.put("start_ms",start);row.put("end_ms",end);row.put("label",label);
        if(annotationId.isEmpty()) {
            annotationId=UUID.randomUUID().toString();
            row.put("session",id);row.put("id",annotationId);db.insertOrThrow("annotations",null,row);
        } else if(db.update("annotations",row,"session=? AND id=?",new String[]{id,annotationId})!=1)
            throw new IllegalArgumentException("Annotation is unavailable");
        return new JSONObject().put("id",annotationId);
    }
}
