package fi.karpaasi.app

import android.Manifest
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import com.polar.androidcommunications.api.ble.model.DisInfo
import com.polar.sdk.api.PolarBleApi
import com.polar.sdk.api.PolarBleApi.PolarBleSdkFeature
import com.polar.sdk.api.PolarBleApi.PolarDeviceDataType
import com.polar.sdk.api.PolarBleApiCallback
import com.polar.sdk.api.PolarBleApiDefaultImpl
import com.polar.sdk.api.PolarBleDisconnectInfo
import com.polar.sdk.api.PolarBleRecoveryAction
import com.polar.sdk.api.model.PolarDeviceInfo
import com.polar.sdk.api.model.PolarEcgData
import com.polar.sdk.api.model.PolarHealthThermometerData
import com.polar.sdk.api.model.PolarSensorSetting.SettingType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max

/** A process-wide connection. UI polling never drives the acquisition clocks or stream lifecycle. */
class PolarSensor private constructor(private val app: Context) {
    interface Listener {
        fun onHr(segment: Int, hostUtcMs: Long, hostElapsedMs: Long, bpm: Int, rrMs: IntArray, contact: Boolean?)
        fun onEcg(segment: Int, hostUtcMs: Long, hostElapsedMs: Long, polarNs: LongArray, microvolts: IntArray)
        fun onGap(segment: Int, hostUtcMs: Long, hostElapsedMs: Long, reason: String)
    }

    companion object {
        private const val HR_STALE_MS = 4000L
        private const val ECG_STALE_MS = 2500L
        @Volatile private var instance: PolarSensor? = null
        @JvmStatic fun get(context: Context): PolarSensor = instance ?: synchronized(this) {
            instance ?: PolarSensor(context.applicationContext).also { instance = it }
        }
    }

    // SDK callbacks may originate on multiple threads. A single looper orders them with user actions.
    private val worker = HandlerThread("KARPAASI H10").apply { start() }
    private val scope = CoroutineScope(SupervisorJob() + Handler(worker.looper).asCoroutineDispatcher())
    private val commands = Channel<suspend () -> Unit>(Channel.UNLIMITED)
    private val prefs = app.getSharedPreferences("h10", Context.MODE_PRIVATE)
    private val supportsBle = app.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)
    private val devices = linkedMapOf<String, PolarDeviceInfo>()
    private val window = H10EcgTrace()
    @Volatile private var api: PolarBleApi? = null
    private var scanJob: Job? = null
    private var hrJob: Job? = null
    private var ecgJob: Job? = null
    private var pmdReady = false
    private var memoryReady = false
    private var independentRecording = false
    private var ecgRequested = false
    private var viewing = false
    private var raw = false
    private var wanted: String? = null
    private var connected: String? = null
    private var remembered: String? = prefs.getString("remembered", null)
    private var segment = prefs.getInt("segment", 0)
    private var state = "disconnected"
    private var message = "H10 disconnected"
    private var ecgState = "off"
    private var ecgMessage = "ECG off"
    private var sampleRate: Int? = null
    private var lastEcgMs: Long? = null
    private var lastHrMs: Long? = null
    private var bpm: Int? = null
    private var contact: Boolean? = null
    private var battery: Int? = null
    @Volatile private var listener: Listener? = null
    @Volatile private var published = buildStatus()

    init {
        scope.launch {
            for (command in commands) {
                try {
                    command()
                } catch (e: Exception) {
                    Log.w("KARPAASI", "H10 action failed", e)
                    setState("error", "H10 unavailable. Check Bluetooth and try again.")
                }
            }
        }
    }

    private fun enqueue(action: suspend () -> Unit) { commands.trySend(action) }
    fun setListener(value: Listener?) { listener = value }
    fun ecgWindow(): JSONArray = window.snapshot()

    private fun requirements(): Pair<String, String>? {
        if (!supportsBle) {
            return "bluetooth_unavailable" to "Bluetooth Low Energy is unavailable on this device."
        }
        val permissions = arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        if (permissions.any { app.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }) {
            return "permission_needed" to "Allow Bluetooth access to connect the H10."
        }
        val adapter = app.getSystemService(BluetoothManager::class.java)?.adapter
            ?: return "bluetooth_unavailable" to "This device has no Bluetooth adapter."
        return try {
            if (adapter.isEnabled) null else "bluetooth_off" to "Turn on Bluetooth to connect."
        } catch (_: SecurityException) {
            "permission_needed" to "Allow Bluetooth access to connect the H10."
        }
    }

    fun status(): JSONObject {
        val copy = JSONObject(published)
        val now = SystemClock.elapsedRealtime()
        val issue = requirements()
        val hrAge = if (copy.isNull("lastHrElapsedMs")) null else max(0L, now - copy.getLong("lastHrElapsedMs"))
        val ecgAge = if (copy.isNull("lastEcgElapsedMs")) null else max(0L, now - copy.getLong("lastEcgElapsedMs"))
        copy.put("hrAgeMs", hrAge ?: JSONObject.NULL)
        if (issue != null) {
            copy.put("state", issue.first).put("message", issue.second).put("bpm", JSONObject.NULL).put("memoryReady",false)
            if (copy.optString("ecgState") != "off") copy.put("ecgState", "disconnected")
        } else if (copy.optString("state") in setOf("bluetooth_off", "permission_needed", "bluetooth_unavailable")) {
            // A user can enable Bluetooth before the SDK exists to send its power-on callback.
            copy.put("state", "disconnected").put("message", "Ready to scan for your H10.")
        } else if (hrAge != null && hrAge > HR_STALE_MS && copy.optString("state") == "receiving") {
            copy.put("state", "stale").put("message", "HR signal stale. Check the strap.").put("bpm", JSONObject.NULL)
        }
        if (copy.optString("ecgState") == "live" && ecgAge != null && ecgAge > ECG_STALE_MS) {
            copy.put("ecgState", "stale").put("ecgMessage", "ECG signal stale")
        }
        return copy
    }

    private fun buildStatus(): String = JSONObject().apply {
        put("state", state)
        put("message", message)
        put("deviceId", connected ?: JSONObject.NULL)
        put("rememberedId", remembered ?: JSONObject.NULL)
        put("battery", battery ?: JSONObject.NULL)
        put("bpm", bpm ?: JSONObject.NULL)
        put("contact", contact ?: JSONObject.NULL)
        put("ecgState", ecgState)
        put("ecgMessage", ecgMessage)
        put("sampleRateHz", sampleRate ?: JSONObject.NULL)
        put("memoryReady", memoryReady)
        put("lastHrElapsedMs", lastHrMs ?: JSONObject.NULL)
        put("lastEcgElapsedMs", lastEcgMs ?: JSONObject.NULL)
        put("searching", scanJob?.isActive == true)
        put("devices", JSONArray().apply {
            devices.values.sortedByDescending { it.rssi }.forEach {
                put(JSONObject().put("id", it.deviceId).put("name", it.name).put("rssi", it.rssi))
            }
        })
    }.toString()

    private fun publish() { published = buildStatus() }
    private fun setState(code: String, label: String) {
        state = code
        message = label
        publish()
    }

    private suspend fun readyApi(): PolarBleApi? {
        requirements()?.let { setState(it.first, it.second); return null }
        return api ?: withContext(Dispatchers.Main.immediate) {
            PolarBleApiDefaultImpl.defaultImplementation(app, setOf(
                PolarBleSdkFeature.FEATURE_HR,
                PolarBleSdkFeature.FEATURE_BATTERY_INFO,
                PolarBleSdkFeature.FEATURE_POLAR_ONLINE_STREAMING,
                PolarBleSdkFeature.FEATURE_POLAR_H10_EXERCISE_RECORDING
            )).apply {
                setAutomaticReconnection(!independentRecording)
                setApiCallback(callbacks)
            }
        }.also { api = it }
    }

    fun scan() = enqueue {
        val sdk = readyApi() ?: return@enqueue
        scanJob?.cancelAndJoin()
        devices.clear()
        scanJob = scope.launch {
            try {
                withTimeoutOrNull(20_000L) {
                    sdk.searchForDevice("Polar H10").collect { info ->
                        if (info.isConnectable && info.deviceId.isNotBlank()) {
                            devices[info.deviceId] = info
                            publish()
                        }
                    }
                }
                if (state == "searching") setState("disconnected", if (devices.isEmpty())
                    "No H10 found. Wear the strap and scan again." else "Select your H10.")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("KARPAASI", "H10 discovery", e)
                setState("error", "Scan failed. Check Bluetooth and try again.")
            } finally { scanJob = null; publish() }
        }
        if (wanted == null) setState("searching", "Searching for a Polar H10…") else publish()
    }

    fun stopScan() = enqueue {
        scanJob?.cancelAndJoin()
        if (state == "searching") setState("disconnected", "H10 disconnected")
    }

    fun connect(id: String) = enqueue {
        if (id != remembered && !devices.containsKey(id)) {
            setState("error", "Scan for your H10 and select it.")
            return@enqueue
        }
        startConnection(id)
    }

    fun reconnectRemembered() = enqueue {
        if (wanted == null) remembered?.let { startConnection(it) }
    }

    internal fun connectForMemory(id: String) = enqueue {
        if(connected != id && wanted != id) startConnection(id)
    }

    internal fun setMemoryPolicy(independent: Boolean) = enqueue {
        independentRecording = independent
        api?.setAutomaticReconnection(!independent)
    }

    internal fun memoryLink(): H10ExerciseLink? {
        val status = status()
        val id = status.optString("deviceId")
        if(status.isNull("deviceId") || !status.optBoolean("memoryReady")) return null
        val sdk = api ?: return null
        return SdkH10ExerciseLink(id,sdk) {
            val current=status()
            check(current.optString("deviceId")==id && current.optBoolean("memoryReady")) {
                "H10 disconnected. Reconnect and retry."
            }
        }
    }

    fun foregroundEntered() = enqueue {
        if (requirements() == null) api?.foregroundEntered()
    }

    private suspend fun startConnection(id: String) {
        val sdk = readyApi() ?: return
        scanJob?.cancelAndJoin()
        if (id == connected) return
        if (wanted != null && wanted != id) releaseLink()
        wanted = id
        setState("connecting", "Connecting to H10…")
        sdk.connectToDevice(id)
    }

    fun disconnect() = enqueue {
        scanJob?.cancelAndJoin()
        releaseLink()
        setState("disconnected", "H10 disconnected")
    }

    private suspend fun releaseLink() {
        val id = wanted
        if (connected != null) gap("disconnected")
        wanted = null
        stopEcg()
        hrJob?.cancelAndJoin()
        hrJob = null
        if (id != null) api?.disconnectFromDevice(id)
        clearConnection()
    }

    private fun clearConnection() {
        connected = null
        pmdReady = false
        memoryReady = false
        hrJob?.cancel(); hrJob = null
        ecgJob?.cancel(); ecgJob = null
        ecgRequested = false
        lastEcgMs = null; lastHrMs = null
        bpm = null; battery = null; contact = null; sampleRate = null
        window.clear()
        ecgState = if (viewing || raw) "disconnected" else "off"
        ecgMessage = if (viewing || raw) "Connect your H10 for ECG." else "ECG off"
    }

    private fun newSegment() {
        segment++
        prefs.edit().putInt("segment", segment).apply()
        window.clear()
    }

    private fun gap(reason: String, utc: Long = System.currentTimeMillis(), mono: Long = SystemClock.elapsedRealtime()) {
        listener?.onGap(segment, utc, mono, reason)
    }

    private val callbacks = object : PolarBleApiCallback() {
        override fun disInformationReceived(identifier: String, disInfo: DisInfo) = Unit
        override fun htsNotificationReceived(identifier: String, data: PolarHealthThermometerData) = Unit

        override fun deviceConnecting(polarDeviceInfo: PolarDeviceInfo) = enqueue {
            if (wanted == polarDeviceInfo.deviceId && state != "reconnecting")
                setState("connecting", "Connecting to H10…")
        }

        override fun deviceConnected(polarDeviceInfo: PolarDeviceInfo) = enqueue {
            val id = polarDeviceInfo.deviceId
            if (wanted != id) return@enqueue
            // The SDK can return directly from a parked BLE connection without a closed callback.
            if (connected != null) { gap("reconnected"); clearConnection() }
            newSegment()
            connected = id
            remembered = id
            prefs.edit().putString("remembered", id).apply()
            setState("connected", "Connected · waiting for heart rate")
            // A parked GATT connection can already have PSFTP ready when connected is delivered.
            if (api?.isFeatureReady(id, PolarBleSdkFeature.FEATURE_POLAR_H10_EXERCISE_RECORDING) == true) {
                onMemoryReady()
            }
            updateEcg()
        }

        override fun deviceDisconnected(polarDeviceInfo: PolarDeviceInfo, info: PolarBleDisconnectInfo) = enqueue {
            if (wanted != polarDeviceInfo.deviceId) return@enqueue
            gap("connection_lost")
            clearConnection()
            if (independentRecording) {
                wanted = null
                setState("disconnected","H10 disconnected · check memory when you return")
            } else if (info.recoveryAction == PolarBleRecoveryAction.REMOVE_PAIRING_AND_PAIR_AGAIN) {
                wanted = null
                setState("error", "Remove the old Bluetooth pairing and reconnect.")
            } else {
                setState("reconnecting", "Signal lost · reconnecting")
                // A closed session is safe to reopen. An already opening session is ignored by the SDK.
                if (requirements() == null) api?.connectToDevice(polarDeviceInfo.deviceId)
            }
        }

        override fun blePowerStateChanged(powered: Boolean) = enqueue {
            if (!powered) {
                scanJob?.cancelAndJoin()
                if (connected != null) gap("bluetooth_off")
                clearConnection()
                if(independentRecording) wanted=null
                setState("bluetooth_off", "Turn on Bluetooth to connect.")
            } else if (state == "bluetooth_off") {
                val id = wanted
                if (id == null) setState("disconnected", "H10 disconnected") else startConnection(id)
            }
        }

        override fun batteryLevelReceived(identifier: String, level: Int) = enqueue {
            if (connected == identifier && level in 0..100) { battery = level; publish() }
        }

        override fun bleSdkFeatureReady(identifier: String, feature: PolarBleSdkFeature) = enqueue {
            if (identifier != connected) return@enqueue
            when (feature) {
                PolarBleSdkFeature.FEATURE_HR -> startHr(identifier)
                PolarBleSdkFeature.FEATURE_POLAR_ONLINE_STREAMING -> { pmdReady = true; updateEcg() }
                PolarBleSdkFeature.FEATURE_POLAR_H10_EXERCISE_RECORDING -> onMemoryReady()
                else -> Unit
            }
        }
    }

    private fun onMemoryReady() {
        if (memoryReady) return
        memoryReady = true
        publish()
        H10MemoryBridge.featureReady(app)
    }

    private fun startHr(id: String) {
        if (hrJob?.isActive == true) return
        val sdk = api ?: return
        hrJob = scope.launch {
            while (isActive && connected == id && wanted == id) {
                try {
                    // Exactly one Flow collector. Do not also consume hrNotificationReceived.
                    sdk.startHrStreaming(id).collect { packet ->
                        val utc = System.currentTimeMillis()
                        val mono = SystemClock.elapsedRealtime()
                        if (wanted == id && connected == id) {
                            if (lastHrMs?.let { mono - it > HR_STALE_MS } == true) gap("hr_signal_gap", utc, mono)
                            for (sample in packet.samples) {
                                contact = sample.contactStatus.takeIf { sample.contactStatusSupported }
                                bpm = sample.hr.takeIf { it > 0 && contact != false }
                                lastHrMs = mono
                                listener?.onHr(segment, utc, mono, sample.hr, sample.rrsMs.toIntArray(), contact)
                            }
                            setState("receiving", when {
                                contact == false -> "H10 connected · check strap contact"
                                bpm == null -> "Waiting for a valid heart rate"
                                else -> "Receiving heart rate"
                            })
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.w("KARPAASI", "H10 HR stream", e)
                }
                if (connected == id && wanted == id) {
                    gap("hr_stream_interrupted")
                    bpm = null
                    setState("connected", "Waiting for H10 measurements")
                    delay(1500L)
                }
            }
        }
    }

    fun setViewingEcg(enabled: Boolean) = enqueue { viewing = enabled; updateEcg() }
    fun setRecordingEcg(enabled: Boolean) = enqueue { raw = enabled; updateEcg() }

    private suspend fun updateEcg() {
        if (!viewing && !raw) { stopEcg(); return }
        if (ecgJob?.isActive == true) return
        val id = connected
        val sdk = api
        if (!pmdReady || id == null || sdk == null) {
            ecgState = if (id == null) "disconnected" else "waiting"
            ecgMessage = if (id == null) "Connect your H10 for ECG." else "Waiting for ECG service"
            publish()
            return
        }
        ecgState = "starting"
        ecgMessage = "Starting ECG…"
        publish()
        ecgJob = scope.launch {
            try {
                val selected = sdk.requestStreamSettings(id, PolarDeviceDataType.ECG).maxSettings()
                sampleRate = requireNotNull(selected.settings[SettingType.SAMPLE_RATE]?.singleOrNull())
                window.clear()
                ecgRequested = true
                sdk.startEcgStreaming(id, selected).collect { packet ->
                    if (wanted == id && connected == id && (viewing || raw)) acceptEcg(packet)
                }
                if (isActive) throw IllegalStateException("ECG stream ended")
            } catch (e: CancellationException) {
                if (!isActive) throw e
                ecgFailure(e)
            } catch (e: Exception) { ecgFailure(e) }
        }
    }

    private fun ecgFailure(e: Exception) {
        Log.w("KARPAASI", "H10 ECG stream", e)
        gap("ecg_stream_interrupted")
        ecgState = "error"
        ecgMessage = "ECG interrupted. Reopen the ECG view to retry."
        publish()
    }

    private suspend fun stopEcg() {
        val stream = ecgJob
        ecgJob = null
        stream?.cancelAndJoin()
        // Polar 8.6 queues STOP_MEASUREMENT in the flow's finally block. Use a control-point
        // round-trip before closing GATT or starting a new stream; the SDK serializes PMD commands.
        if (ecgRequested && connected != null) {
            withTimeoutOrNull(3000L) {
                delay(250L)
                try { api?.requestStreamSettings(connected!!, PolarDeviceDataType.ECG) }
                catch (e: CancellationException) { throw e }
                catch (e: Exception) { Log.w("KARPAASI", "H10 stop barrier", e) }
            }
        }
        ecgRequested = false
        lastEcgMs = null; sampleRate = null
        window.clear()
        ecgState = "off"
        ecgMessage = "ECG off"
        publish()
    }

    private fun acceptEcg(packet: PolarEcgData) {
        val utc = System.currentTimeMillis()
        val mono = SystemClock.elapsedRealtime()
        val hz = sampleRate ?: return
        val valid = window.receive(packet, hz, { reason ->
            gap(reason, utc, mono)
            if (reason == "sensor_clock_reset") newSegment()
        }, { stamps, volts ->
            if (raw) listener?.onEcg(segment, utc, mono, stamps, volts)
        })
        if (valid) {
            lastEcgMs = mono
            ecgState = "live"
            ecgMessage = "Live ECG"
            publish()
        }
    }
}
