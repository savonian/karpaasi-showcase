package fi.karpaasi.app

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

/** Durable association between a sensor's exercise ID and a local workout. Only new tables/columns
 * are used; the v1 journal, settings and raw ECG files remain readable throughout the upgrade. */
internal class H10MemoryJournal(private val store: WorkoutStore) {
    private val db get() = store.db()

    fun pending(): JSONObject? = one("open=1", emptyArray())
    fun byExercise(sensor: String, exercise: String): JSONObject? =
        one("sensor=? AND exercise=?", arrayOf(sensor, exercise))

    private fun one(where: String, args: Array<String>): JSONObject? =
        db.rawQuery("SELECT json FROM h10_memory WHERE " + where + " ORDER BY rowid DESC LIMIT 1", args).use {
            if (it.moveToFirst()) JSONObject(it.getString(0)) else null
        }

    fun create(sensor: String, exercise: String, config: JSONObject, assignedStart: Long? = null): JSONObject {
        val now = System.currentTimeMillis()
        val job = JSONObject().put("id", UUID.randomUUID().toString()).put("sensorId", sensor)
            .put("exerciseId", exercise).put("state", if (assignedStart == null) "starting" else "ready_to_sync")
            .put("config", config).put("title", config.getString("title")).put("sport", config.getString("sport"))
            .put("recordingMode", "h10-memory").put("sampleType","HR")
            .put("requestedIntervalSeconds", if (assignedStart == null) 1 else JSONObject.NULL)
            .put("startRequestMs", if (assignedStart == null) now else JSONObject.NULL)
            .put("startConfirmedMs", JSONObject.NULL).put("finishRequestedMs", JSONObject.NULL)
            .put("assignedStartMs", assignedStart ?: JSONObject.NULL).put("owned", assignedStart == null)
        synchronized(WorkoutStore.SESSION_LOCK) {
            check(!store.hasUnfinishedWorkout()) { "Finish or sync the open workout first." }
            db.insertOrThrow("h10_memory", null, ContentValues().apply {
                put("id", job.getString("id")); put("sensor", sensor); put("exercise", exercise)
                put("open", 1); put("json", job.toString())
            })
        }
        return job
    }

    fun save(job: JSONObject, open: Boolean = true) {
        val changed = db.update("h10_memory", ContentValues().apply {
            put("open", if (open) 1 else 0); put("json", job.toString())
        }, "id=?", arrayOf(job.getString("id")))
        check(changed == 1) { "The local H10 session is unavailable." }
    }

    fun forgetUnstarted(job: JSONObject) {
        check(job.isNull("startConfirmedMs") && job.isNull("sampleCount"))
        db.delete("h10_memory", "id=? AND open=1", arrayOf(job.getString("id")))
    }
    fun beginVerifiedCleanup(job: JSONObject) {
        synchronized(WorkoutStore.SESSION_LOCK) {
            check(!store.hasUnfinishedWorkout()) { "Finish the open workout first." }
            store.finished(job.getString("id"))
            job.put("state","cleanup")
            save(job)
        }
    }

    /** The exact received integers, derived journal, summary and cleanup intent commit together.
     * A failed transfer or transaction cannot authorize deleting anything on the strap. */
    fun import(job: JSONObject, interval: Int, samples: List<Int>) {
        require(interval == 1 || interval == 5) { "Unexpected H10 interval. The sensor recording was kept." }
        require(samples.isNotEmpty()) { "The H10 returned an empty recording. Reconnect and try again." }
        require(samples.any { it in 1..255 }) { "No usable HR samples returned. The sensor recording was kept." }
        val config = job.getJSONObject("config")
        val metrics = SessionMetrics(config)
        val step = interval * 1000L
        val duration = samples.size * step
        val start = if (job.getBoolean("owned")) job.getLong("startRequestMs") else job.getLong("assignedStartMs")
        val session = JSONObject().put("schemaVersion",config.optInt("schemaVersion",2)).put("id", job.getString("id")).put("entryType","h10-memory")
            .put("recordingMode","h10-memory").put("config", config).put("planId",config.opt("planId") ?: JSONObject.NULL)
            .put("sport", config.getString("sport")).put("title", config.getString("title"))
            .put("startMs", start).put("endMs", start + duration).put("activeMs", duration).put("elapsedMs", duration)
            .put("startTimeSource", if (job.getBoolean("owned")) "app-start-request" else "user-assigned")
            .put("timeAxisSource", "sensor-sample-index").put("deviceId",job.getString("sensorId"))
            .put("sensorExerciseId",job.getString("exerciseId")).put("sampleType","HR")
            .put("sampleTypeSource",if(job.getBoolean("owned")) "KARPAASI start request" else "user-confirmed")
            .put("sampleIntervalSeconds", interval).put("sampleCount", samples.size)
            .put("startRequestMs",job.get("startRequestMs")).put("startConfirmedMs",job.get("startConfirmedMs"))
            .put("finishRequestedMs",job.get("finishRequestedMs")).put("importedAtMs", System.currentTimeMillis())
            .put("manual",false).put("paused",false).put("rawEcgEnabled",false).put("rawEcgBytes",0)
            .put("notes",job.optString("notes","")).put("rpe",job.opt("rpe") ?: JSONObject.NULL)
        val id = session.getString("id")
        job.optJSONObject("context")?.let { session.put("context",it) }
        val digest = MessageDigest.getInstance("SHA-256")
        db.beginTransaction()
        try {
            store.insert(session,true)
            db.compileStatement("INSERT INTO hr(session,segment,active,elapsed_ms,bpm,rr,sensor_raw) VALUES (?,1,?,?,?,'[]',?)").use { insert ->
                insert.bindString(1,id)
                for ((index,raw) in samples.withIndex()) {
                    val elapsed = index * step
                    val valid = raw in 1..255
                    insert.bindLong(2,elapsed); insert.bindLong(3,elapsed)
                    insert.bindLong(4,if(valid) raw.toLong() else 0); insert.bindLong(5,raw.toLong())
                    insert.executeInsert()
                    digest.updateInt(raw)
                    metrics.sampledInterval(elapsed,1,raw,step,valid)
                }
            }
            metrics.addTo(session,duration)
            val sha = digest.digest().hex()
            session.put("sampleSha256",sha)
            store.save(session,true)
            job.put("state","cleanup").put("sampleCount",samples.size).put("sampleIntervalSeconds",interval)
                .put("sampleSha256",sha).put("importedAtMs",session.getLong("importedAtMs"))
            save(job)
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    /** Re-open the saved workout and hash actual SQLite rows, including missing readings. */
    fun verify(job: JSONObject) {
        val id = job.getString("id")
        val summary = store.finished(id)
        val digest = MessageDigest.getInstance("SHA-256")
        val count = job.getInt("sampleCount")
        val step = job.getInt("sampleIntervalSeconds") * 1000L
        check(summary.getString("sensorExerciseId")==job.getString("exerciseId") &&
            summary.getString("deviceId")==job.getString("sensorId") && summary.getInt("sampleCount")==count &&
            summary.getInt("sampleIntervalSeconds")==job.getInt("sampleIntervalSeconds") &&
            summary.getLong("elapsedMs")==count*step && summary.getString("sampleSha256")==job.getString("sampleSha256"))
        db.rawQuery("SELECT elapsed_ms,sensor_raw,bpm FROM hr WHERE session=? ORDER BY rowid",arrayOf(id)).use { rows ->
            check(rows.count==count && count>0)
            while(rows.moveToNext()) {
                check(!rows.isNull(0) && !rows.isNull(1) && !rows.isNull(2) && rows.getLong(0)==rows.position*step)
                val value = rows.getInt(1)
                check(rows.getInt(2)==if(value in 1..255) value else 0)
                digest.updateInt(value)
            }
        }
        check(digest.digest().hex()==job.getString("sampleSha256")) { "Local import could not be verified. The sensor copy was kept." }
    }

    fun checkpoint() {
        db.rawQuery("PRAGMA wal_checkpoint(FULL)",null).use {
            check(it.moveToFirst() && it.getInt(0)==0 && it.getInt(1)==it.getInt(2)) {
                "Local storage is busy. Retry when the workout journal is available."
            }
        }
    }

    companion object {
        fun matches(job: JSONObject, interval: Int, samples: List<Int>): Boolean {
            if(interval!=job.optInt("sampleIntervalSeconds") || samples.size!=job.optInt("sampleCount")) return false
            val digest=MessageDigest.getInstance("SHA-256")
            samples.forEach { digest.updateInt(it) }
            return digest.digest().hex()==job.optString("sampleSha256")
        }
        private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
        private fun MessageDigest.updateInt(value: Int) {
            update((value ushr 24).toByte()); update((value ushr 16).toByte()); update((value ushr 8).toByte()); update(value.toByte())
        }
    }
}
