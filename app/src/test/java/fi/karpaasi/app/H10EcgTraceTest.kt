package fi.karpaasi.app

import com.polar.sdk.api.model.EcgSample
import com.polar.sdk.api.model.PolarEcgData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Synthetic SDK packets are test inputs only. No app history or hardware connection is involved. */
class H10EcgTraceTest {
    private val start = 599616023171427291L
    private val period = 7_692_308L

    @Test fun rawSamplesSurviveDisplayEvictionWithTheirExactTimestamps() {
        val trace = H10EcgTrace()
        val samples = (0..1200).map { EcgSample(start + period * it, it - 600) }
        val captured = mutableListOf<Pair<Long, Int>>()
        trace.receive(PolarEcgData(samples), 130, { error(it) }) { times, voltages ->
            times.indices.forEach { captured += times[it] to voltages[it] }
        }
        assertEquals(samples.map { it.timeStamp to it.voltage }, captured)
        val window = trace.snapshot()
        assertEquals(1040, window.length())
        assertEquals(-1039 * period / 1e9, window.getJSONArray(0).getDouble(0), 1e-10)
        assertEquals(600, window.getJSONArray(1039).getInt(1))
    }

    @Test fun missingSamplesAndDeviceResetsBreakTheTraceAtPacketBoundaries() {
        val trace = H10EcgTrace()
        val events = mutableListOf<String>()
        fun receive(vararg stamps: Long) {
            val samples = stamps.mapIndexed { i, stamp -> EcgSample(stamp, i) }
            assertTrue(trace.receive(PolarEcgData(samples), 130, events::add) { ns, _ ->
                events.add(ns.joinToString(","))
            })
        }
        receive(start, start + period)
        receive(start + 5 * period, start + 6 * period, 10L, 10L + period)
        assertEquals(listOf(
            listOf(start, start + period).joinToString(","),
            "ecg_timestamp_gap",
            listOf(start + 5 * period, start + 6 * period).joinToString(","),
            "sensor_clock_reset",
            listOf(10L, 10L + period).joinToString(",")
        ), events)
        assertEquals(2, trace.snapshot().length())
        trace.clear()
        assertEquals(0, trace.snapshot().length())
    }
}
