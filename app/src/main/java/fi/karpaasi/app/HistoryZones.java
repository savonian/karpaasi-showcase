package fi.karpaasi.app;

import android.content.ContentValues;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Attach display metadata to a detached copy. The journal, summary, target and settings stay original. */
final class HistoryZones {
    private HistoryZones() {}

    static JSONObject recordedProfile(JSONObject session) throws JSONException {
        JSONObject config=SessionMetrics.child(session,"config");
        // Some v1 workouts recovered by v2 have a five-zone original config and a saved
        // three-zone summary. The recovery snapshot describes the bins actually calculated.
        JSONObject recovery=session.optJSONObject("recoveryZoneProfile");
        if (recovery!=null) return recovery;
        JSONObject profile=config.optJSONObject("zoneProfile");
        if (profile!=null && profile.optJSONArray("bounds")!=null) return profile;
        JSONObject result=profile==null ? new JSONObject() : new JSONObject(profile.toString());
        JSONArray legacy=config.optJSONArray("zoneBoundaries");
        return result.put("bounds",legacy==null ? new JSONArray() : legacy);
    }

    static JSONObject project(JSONObject original,WorkoutStore store,JSONObject ignoredCurrentProfiles) throws JSONException {
        JSONObject result=new JSONObject(original.toString());
        JSONObject profile=recordedProfile(result);
        JSONArray bounds=profile.optJSONArray("bounds");
        boolean configured=false;
        if (bounds!=null) for (int i=0;i<bounds.length();i++) configured|=!bounds.isNull(i);
        String attribution;
        if (!configured) attribution="No zone boundaries recorded";
        else if (result.has("recoveryZoneProfile")) attribution="Zone profile saved at workout recovery";
        else attribution=bounds.length()==2 ? "Original three-zone profile" : "Original five-zone profile";
        result.put("zoneDisplayProfile",profile).put("zoneNote",attribution);
        result.put("combinedZoneMs",SessionMetrics.combined(result.optJSONArray("zoneMs")));
        String id=result.optString("id");
        if (store!=null && !id.isEmpty()) {
            try (Cursor c=store.db().rawQuery("SELECT json FROM zone_reclassifications WHERE session=?",new String[]{id})) {
                if(c.moveToFirst()) result.put("reclassifiedZones",new JSONObject(c.getString(0)));
            }
            SessionExtras.decorate(store,result);
        }
        return result;
    }

    static JSONObject reclassify(WorkoutStore store,String id,JSONObject profile) throws JSONException {
        if (profile==null) throw new IllegalArgumentException("Choose a five-zone profile.");
        JSONArray bounds=profile.optJSONArray("bounds");
        if (bounds==null || bounds.length()!=4) throw new IllegalArgumentException("Choose a five-zone profile.");
        int previous=0;
        for (int i=0;i<4;i++) {
            int next=bounds.optInt(i);
            if (next<=previous || bounds.optDouble(i)!=next)
                throw new IllegalArgumentException("The profile needs four increasing whole-bpm boundaries.");
            previous=next;
        }
        SQLiteDatabase db=store.db();
        db.beginTransaction();
        try {
            JSONObject original=store.finished(id);
            SessionMetrics stats=new SessionMetrics(new JSONObject().put("zoneProfile",profile));
            if ("h10-memory".equals(original.optString("entryType"))) {
                long slotMs=original.getLong("sampleIntervalSeconds")*1000;
                try (Cursor c=db.rawQuery("SELECT active,segment,bpm FROM hr WHERE session=? ORDER BY rowid",new String[]{id})) {
                    while (c.moveToNext()) stats.sampledInterval(c.getLong(0),c.getInt(1),c.getInt(2),slotMs,c.getInt(2)>0);
                }
            } else {
                store.rebuild(id,stats);
            }
            JSONObject calculated=new JSONObject();
            stats.addTo(calculated,original.optLong("activeMs"));
            if (calculated.getLong("coverageMs")==0) throw new IllegalArgumentException("No covered heart-rate intervals in this workout.");
            JSONObject derived=new JSONObject().put("profile",profile).put("calculatedAtMs",System.currentTimeMillis())
                    .put("method","Explicit reclassification of recorded HR")
                    .put("zoneMs",calculated.getJSONArray("zoneMs")).put("combinedZoneMs",calculated.getJSONArray("combinedZoneMs"))
                    .put("coverageMs",calculated.getLong("coverageMs")).put("unclassifiedMs",calculated.getLong("unclassifiedMs"));
            ContentValues row=new ContentValues();
            row.put("session",id);row.put("json",derived.toString());
            db.replaceOrThrow("zone_reclassifications",null,row);
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
        return project(store.detail(id),store,null);
    }

    static JSONObject clear(WorkoutStore store,String id) throws JSONException {
        store.finished(id);
        store.db().delete("zone_reclassifications","session=?",new String[]{id});
        return project(store.detail(id),store,null);
    }
}
