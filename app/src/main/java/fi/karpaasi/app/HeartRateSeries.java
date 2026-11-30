package fi.karpaasi.app;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Pages of recorded observations, independent of the active Activity and the ECG buffer. */
final class HeartRateSeries {
    private static final int PAGE_SIZE = 1024;

    static JSONObject read(SQLiteDatabase db, String id, long after) throws JSONException {
        if (id.isEmpty() || after < 0) throw new IllegalArgumentException("Invalid chart cursor");
        JSONArray points = new JSONArray();
        long next = after;
        boolean reconstructed = false, more = false;
        String query = "SELECT h.rowid,h.elapsed_ms,h.wall-s.start_ms,h.active,h.bpm,h.contact,h.segment,h.wall " +
                "FROM hr h JOIN sessions s ON s.id=h.session " +
                "WHERE h.session=? AND h.rowid>? ORDER BY h.rowid LIMIT " + (PAGE_SIZE+1);
        try (Cursor c = db.rawQuery(query, new String[]{id, Long.toString(after)})) {
            while (c.moveToNext()) {
                if (points.length()==PAGE_SIZE) { more=true; break; }
                next = c.getLong(0);
                long elapsed;
                if (c.isNull(1)) {
                    // v1 retained host UTC and active time only. Never rewrite its original rows.
                    elapsed = Math.max(c.getLong(3), c.getLong(2));
                    reconstructed = true;
                } else elapsed = c.getLong(1);
                boolean measured = !c.isNull(4) && c.getInt(4)>0 && (c.isNull(5) || c.getInt(5)!=0);
                points.put(new JSONArray().put(elapsed).put(measured ? c.getInt(4) : JSONObject.NULL)
                        .put(c.getInt(6)).put(c.isNull(7) ? JSONObject.NULL : c.getLong(7)));
            }
        }
        return new JSONObject().put("points",points).put("next",next)
                .put("more",more).put("reconstructed",reconstructed);
    }
}
