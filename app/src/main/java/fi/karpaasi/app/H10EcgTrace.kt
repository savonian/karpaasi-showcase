package fi.karpaasi.app

import com.polar.sdk.api.model.EcgSample
import com.polar.sdk.api.model.PolarEcgData
import org.json.JSONArray

/** Full-resolution raw packets and a separate bounded eight-second display strip. */
internal class H10EcgTrace {
    private val ns = LongArray(130 * 8)
    private val uv = IntArray(ns.size)
    private var next = 0
    private var count = 0
    private var previousNs: Long? = null
    private var inGap = false

    @Synchronized fun clear() {
        count = 0
        next = 0
        previousNs = null
        inGap = false
    }

    @Synchronized fun receive(
        packet: PolarEcgData,
        sampleRateHz: Int,
        onGap: (String) -> Unit,
        onBatch: (LongArray, IntArray) -> Unit
    ): Boolean {
        // Keep Long precision until the last display conversion. Device nanoseconds commonly exceed 2^53.
        val maxSpacing = 1_000_000_000L / sampleRateHz * 3 / 2
        val stamps = LongArray(packet.samples.size)
        val volts = IntArray(stamps.size)
        var start = 0
        var valid = false
        fun flush(end: Int) {
            if (end <= start) return
            if (start == 0 && end == stamps.size) onBatch(stamps, volts)
            else onBatch(stamps.copyOfRange(start, end), volts.copyOfRange(start, end))
        }

        for ((index, sample) in packet.samples.withIndex()) {
            if (sample !is EcgSample) {
                flush(index)
                start = index + 1
                onGap("ecg_unexpected_sample")
                clear()
                continue
            }
            val delta = previousNs?.let { sample.timeStamp - it }
            if (delta != null && (delta <= 0 || delta > maxSpacing)) {
                flush(index)
                start = index
                if (delta <= 0) onGap("sensor_clock_reset")
                else if (!inGap) onGap("ecg_timestamp_gap")
                count = 0
                inGap = true
            } else inGap = false
            stamps[index] = sample.timeStamp
            volts[index] = sample.voltage
            previousNs = sample.timeStamp
            ns[next] = sample.timeStamp
            uv[next] = sample.voltage
            next = (next + 1) % ns.size
            if (count < ns.size) count++
            valid = true
        }
        flush(stamps.size)
        return valid
    }

    @Synchronized fun snapshot(): JSONArray {
        val result = JSONArray()
        if (count == 0) return result
        val latest = ns[(next - 1 + ns.size) % ns.size]
        for (offset in 0 until count) {
            val i = (next - count + offset + ns.size) % ns.size
            result.put(JSONArray().put((ns[i] - latest) / 1_000_000_000.0).put(uv[i]))
        }
        return result
    }
}
