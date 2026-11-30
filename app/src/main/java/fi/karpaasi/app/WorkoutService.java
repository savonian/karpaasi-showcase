package fi.karpaasi.app;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.database.sqlite.SQLiteDatabase;
import android.os.*;
import android.util.Log;
import org.json.*;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/** One writer owns the clocks, journal, and all changes to an active workout. */
public final class WorkoutService extends Service implements PolarSensor.Listener {
    static final String CHANNEL = "workout", REQUEST = "request", PAYLOAD = "payload", REPLY = "reply";
    static volatile String liveJson, lastError;
    private static final int NOTICE = 210;
    private final AtomicInteger queuedEcg = new AtomicInteger();
    private final AtomicBoolean lostEcg = new AtomicBoolean();
    private HandlerThread thread;
    private Handler worker;
    private WorkoutStore store;
    private PolarSensor sensor;
    private PowerManager.WakeLock wake;
    private long renewWakeAt;
    private SessionMetrics metrics;
    private RawEcg raw;
    private JSONObject session;
    private String id;
    private WorkoutClock clock;
    private long lastCheckpoint,lastRawSync,lastHrMono=-1;
    private final ZoneAlert zoneAlert=new ZoneAlert();
    private int segment,sourceSegment=-1;
    private boolean paused,manual,rawEnabled;

    @Override public void onCreate() {
        super.onCreate();
        store = WorkoutStore.get(this);
        thread = new HandlerThread("Workout journal");
        thread.start();
        worker = new Handler(thread.getLooper());
        PowerManager power = (PowerManager)getSystemService(POWER_SERVICE);
        wake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"karpaasi:workout");
        wake.setReferenceCounted(false);
        NotificationChannel channel = new NotificationChannel(CHANNEL,"Workout recording",NotificationManager.IMPORTANCE_LOW);
        channel.setSound(null,null);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        if (intent == null) { stopSelf(startId); return START_NOT_STICKY; }
        String command = intent.getStringExtra(REQUEST);
        ResultReceiver reply = intent.getParcelableExtra(REPLY);
        if (command == null) { stopSelf(startId); return START_NOT_STICKY; }
        String data=intent.getStringExtra(PAYLOAD);
        try {
            if (command.equals("start") || command.equals("recover")) {
                boolean useManual = command.equals("recover") || new JSONObject(data == null ? "{}" : data).optBoolean("manual");
                if (!useManual && !bluetoothGranted()) throw new IllegalStateException("Allow Bluetooth access or start a manual workout.");
                foreground(notice("KARPAASI",false),useManual);
            }
            worker.post(() -> execute(command,data,reply,startId,intent.getStringExtra("sessionId")));
        } catch (Exception ex) {
            respond(reply, null, ex);
            if (liveJson==null) stopSelf(startId);
        }
        return START_NOT_STICKY;
    }
    private boolean bluetoothGranted() {
        return checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }
    private void foreground(Notification n,boolean manualMode) {
        if (Build.VERSION.SDK_INT>=34) startForeground(NOTICE,n, manualMode ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        else startForeground(NOTICE,n, manualMode ? 0 : ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
    }
    private Notification notice(String title,boolean isPaused) {
        Intent open = new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent dashboard = PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = new Notification.Builder(this,CHANNEL);
        builder.setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title)
                .setContentText(isPaused ? "Workout paused. Tap to open." : "Recording. Tap to open.")
                .setContentIntent(dashboard).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE).setVisibility(Notification.VISIBILITY_PRIVATE);
        if (id!=null) {
            Intent control = new Intent(this,WorkoutService.class).putExtra(REQUEST,isPaused?"resume":"pause").putExtra("sessionId",id);
            PendingIntent action=PendingIntent.getService(this,isPaused?1:2,control,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
            builder.addAction(new Notification.Action.Builder(null,isPaused?"Resume":"Pause",action).build());
            builder.addAction(new Notification.Action.Builder(null,"Open workout",dashboard).build());
        }
        return builder.build();
    }
    private void refreshNotice() {
        getSystemService(NotificationManager.class).notify(NOTICE,notice(session.optString("title"),paused));
    }
    private void execute(String command,String json,ResultReceiver reply,int startId,String expectedId) {
        try {
            JSONObject options = new JSONObject(json==null?"{}":json);
            long now=WorkoutStore.clock(), wall=System.currentTimeMillis();
            if (expectedId!=null && !expectedId.equals(id)) throw new IllegalStateException("Workout has ended");
            if (command.equals("start") || command.equals("recover")) {
                if (session!=null) throw new IllegalStateException("A workout is already open");
                if (command.equals("start")) begin(options,now,wall); else recover(now,wall);
                worker.removeCallbacks(tick);
                worker.post(tick);
            } else {
                if (session==null) throw new IllegalStateException("Open the interrupted workout to continue");
                switch(command) {
                    case "switchTarget":
                        if (!id.equals(options.optString("id"))) throw new IllegalStateException("This workout is no longer active.");
                        if (!"cycling".equalsIgnoreCase(session.optString("sport"))) throw new IllegalArgumentException("Quick targets are available for cycling.");
                        JSONObject selected=metrics.targetForSwitch(options);
                        JSONArray changes=session.getJSONArray("targetChanges");
                        JSONObject previous=changes.optJSONObject(changes.length()-1);
                        String choice=options.getString("choice");
                        if (previous!=null && choice.equals(previous.optString("choice")) &&
                                (!"custom".equals(choice) || (previous.getJSONObject("target").getInt("min")==selected.getInt("min")
                                        && previous.getJSONObject("target").getInt("max")==selected.getInt("max")))) break;
                        if (previous==null && "planned".equals(choice)) break;
                        changes.put(new JSONObject().put("activeMs",activeAt(now)).put("elapsedMs",clock.elapsed(now))
                                .put("utcMs",wall).put("choice",choice).put("target",selected==null ? JSONObject.NULL : selected));
                        zoneAlert.reset();
                        break;
                    case "pause":
                        if (!paused) {
                            clock.pause(now); paused=true; boundary("paused",wall,now);
                            if (raw!=null) raw.sync();
                            if (sensor!=null) sensor.setRecordingEcg(false);
                            setWake(false);
                        }
                        break;
                    case "resume":
                        if (paused) {
                            manageSensor();
                            if (!manual) foreground(notice(session.optString("title"),false),false);
                            clock.resume(now); paused=false; boundary("resumed",wall,now);
                            if (sensor!=null) sensor.setRecordingEcg(rawEnabled);
                            setWake(!manual);
                        }
                        break;
                    case "rawEcg":
                        if (manual && options.optBoolean("enabled")) throw new IllegalStateException("Manual workouts have no sensor recording");
                        boolean enabled=options.optBoolean("enabled");
                        if (enabled!=rawEnabled) {
                            if (enabled) openRaw(); else closeRaw();
                            rawEnabled=enabled;
                            if (sensor!=null) sensor.setRecordingEcg(enabled && !paused);
                            store.gap(id,segment,wall,now,activeAt(now),enabled?"ecg_saving_enabled":"ecg_saving_disabled",null);
                        }
                        break;
                    case "finish":
                        JSONObject context=options.has("context") ? SessionExtras.context(options.getJSONObject("context")) : null;
                        if (!options.isNull("rpe")) {
                            int rpe = options.getInt("rpe");
                            if (rpe<0 || rpe>10) throw new IllegalArgumentException("Perceived effort must be between 0 and 10");
                            session.put("rpe",rpe);
                        }
                        if (options.has("notes")) session.put("notes",options.optString("notes"));
                        if (context!=null) session.put("context",context);
                        closeRaw();
                        session.put("endMs",wall);
                        persist(now,wall,true);
                        JSONObject finished=new JSONObject(liveJson);
                        end(startId);
                        respond(reply,finished,null);
                        return;
                    case "discard":
                        if (!options.optBoolean("confirmed")) throw new IllegalArgumentException("Confirm discard first");
                        closeRaw(); store.deleteSession(id,false); end(startId); respond(reply,null,null); return;
                    default: throw new IllegalArgumentException("Unknown recording command");
                }
            }
            persist(now,wall,false); refreshNotice(); respond(reply,null,null);
        } catch (Exception ex) {
            respond(reply,null,ex);
            if (session==null || liveJson==null) { end(startId); }
        }
    }
    private void begin(JSONObject config,long now,long wall) throws Exception {
        if (store.pending()!=null) throw new IllegalStateException("Recover the unfinished workout first");
        id=UUID.randomUUID().toString();
        session=new JSONObject().put("schemaVersion",config.optInt("schemaVersion",3)).put("id",id).put("config",config)
                .put("targetChanges",new JSONArray())
                .put("title",config.optString("title","Workout")).put("sport",config.optString("sport"))
                .put("entryType",config.optBoolean("manual") ? "manual-timer" : "sensor-workout")
                .put("startMs",wall).put("planId",config.opt("planId")==null ? JSONObject.NULL : config.opt("planId"))
                .put("notes",config.optString("notes","")).put("rpe",JSONObject.NULL)
                .put("zoneTimeRule","lower inclusive, upper exclusive; custom target endpoints inclusive")
                .put("coverageRule","Between valid consecutive readings within 4000 ms in one active acquisition segment")
                .put("clockNote","Host times mark packet receipt. Polar ECG timestamps use nanoseconds from 2000. HR packets do not provide a Polar timestamp.");
        manual=config.optBoolean("manual"); paused=false; rawEnabled=!manual && config.optBoolean("rawEcg");
        clock=new WorkoutClock(now); segment=1; sourceSegment=-1;
        metrics=new SessionMetrics(config,session.getJSONArray("targetChanges"));
        if (rawEnabled) openRaw();
        snapshot(now,wall);
        store.insert(session);
        manageSensor();
        if (sensor!=null) sensor.setRecordingEcg(rawEnabled);
        setWake(!manual); lastError=null;
    }
    private void recover(long now,long wall) throws Exception {
        JSONObject saved=store.pending();
        if (saved==null) throw new IllegalStateException("No interrupted workout");
        session=saved;
        id=saved.getString("id");
        manual=saved.optBoolean("manual"); paused=true;
        rawEnabled=saved.optBoolean("rawEcgEnabled");
        long savedActive=saved.getLong("activeMs");
        long lastWall=saved.getLong("checkpointUtcMs"), lastMono=saved.getLong("checkpointElapsedMs");
        int currentBoot=store.boot();
        clock=WorkoutClock.recovered(now,wall,lastMono,lastWall,currentBoot,saved.optInt("bootCount",-2),
                saved.getLong("elapsedMs"),savedActive);
        segment=saved.optInt("segment")+1;sourceSegment=-1;
        JSONObject recordedConfig=saved.getJSONObject("config");
        JSONObject metricsConfig=new JSONObject(recordedConfig.toString()).put("zoneProfile",HistoryZones.recordedProfile(saved));
        if (saved.optJSONArray("targetChanges")==null) saved.put("targetChanges",new JSONArray());
        metrics=new SessionMetrics(metricsConfig,saved.getJSONArray("targetChanges"));store.rebuild(id,metrics);
        SQLiteDatabase db=store.db();
        db.beginTransaction();
        try {
            store.gap(id,segment,lastWall,lastMono,savedActive,"process_interruption",wall);
            if (RawEcg.repairTail(store.ecg(id))>0) store.gap(id,segment,wall,now,savedActive,"ecg_incomplete_packet",null);
            saved.put("recovered",true);
            persist(now,wall,false);
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
        if (rawEnabled) openRaw();
        setWake(false); lastError=null;
    }
    private void manageSensor() {
        if (manual) return;
        if (!bluetoothGranted()) throw new IllegalStateException("Allow Bluetooth access to resume sensor recording");
        sensor=PolarSensor.get(this); sensor.setListener(this); sensor.reconnectRemembered();
    }
    private void setWake(boolean enabled) {
        long now=SystemClock.elapsedRealtime();
        if (enabled && (!wake.isHeld() || now>=renewWakeAt)) {
            wake.acquire(600_000L);
            renewWakeAt=now+300_000L;
        }
        if (!enabled && wake.isHeld()) wake.release();
    }
    private long activeAt(long mono) { return clock.active(mono); }
    private void snapshot(long now,long wall) throws JSONException {
        long active=activeAt(now);
        session.put("activeMs",active).put("elapsedMs",clock.elapsed(now))
                .put("paused",paused).put("manual",manual).put("segment",segment)
                .put("rawEcgEnabled",rawEnabled).put("rawEcgBytes",store.ecg(id).length())
                .put("checkpointUtcMs",wall).put("checkpointElapsedMs",now).put("bootCount",store.boot());
        metrics.addTo(session,active);
        SessionMetrics.Phase phase=metrics.phase(active);
        JSONObject effective=metrics.effectiveTarget(active).target;
        session.put("phaseName",phase.name).put("phaseRemainingMs",phase.end==Long.MAX_VALUE ? JSONObject.NULL : phase.end-active)
                .put("currentTarget",effective==null ? JSONObject.NULL : effective);
    }
    private void persist(long now,long wall,boolean finish) throws JSONException {
        snapshot(now,wall);store.save(session,finish);lastCheckpoint=now;liveJson=session.toString();
    }
    private final Runnable tick=new Runnable() {
        public void run() {
            if (session==null) return;
            long now=WorkoutStore.clock(),wall=System.currentTimeMillis();
            try {
                setWake(!paused && !manual);
                if (raw!=null && now-lastRawSync>=5000) { raw.sync(); lastRawSync=now; }
                if (now-lastCheckpoint>=5000) persist(now,wall,false);
                else { snapshot(now,wall);liveJson=session.toString(); }
            } catch (Exception ex) { haltOnError(ex); return; }
            worker.postDelayed(this,1000);
        }
    };
    private void boundary(String reason,long wall,long mono) {
        segment++; lastHrMono=-1;zoneAlert.reset();
        store.gap(id,segment,wall,mono,activeAt(mono),reason,null);
    }
    private void source(int from,long wall,long mono) {
        if (sourceSegment!=-1 && sourceSegment!=from) boundary("acquisition_segment",wall,mono);
        sourceSegment=from;
    }
    @Override public void onHr(int from,long wall,long mono,int bpm,int[] rr,Boolean contact) {
        worker.post(() -> {
            if (session==null || manual || !clock.accepts(mono)) return;
            try {
                source(from,wall,mono);
                if (lastHrMono>=0 && mono-lastHrMono>SessionMetrics.MAX_HR_INTERVAL_MS) {
                    store.gap(id,segment,wall-(mono-lastHrMono),lastHrMono,activeAt(lastHrMono),"hr_missing_interval",wall);
                    segment++;zoneAlert.reset();
                }
                lastHrMono=mono;
                boolean valid=bpm>0 && !Boolean.FALSE.equals(contact);
                long active=activeAt(mono);
                SQLiteDatabase db=store.db();db.beginTransaction();
                try {
                    store.addHr(id,segment,wall,mono,active,clock.elapsed(mono),bpm,rr,contact);
                    metrics.sample(active,segment,bpm,valid);
                    persist(Math.max(mono,WorkoutStore.clock()),System.currentTimeMillis(),false);
                    db.setTransactionSuccessful();
                } finally { db.endTransaction(); }
                alert(valid,bpm,active,mono);
            } catch(Exception ex) { haltOnError(ex); }
        });
    }
    private void alert(boolean valid,int hr,long active,long mono) {
        JSONObject config=session.optJSONObject("config");
        JSONObject prefs=SessionMetrics.child(config,"profile");
        if (!config.optBoolean("zoneAlerts",prefs.optBoolean("zoneAlerts"))) return;
        if ("strength".equalsIgnoreCase(config.optString("sport"))) return;
        SessionMetrics.Phase phase=metrics.effectiveTarget(active);
        int seconds=config.optInt("zoneAlertSeconds",prefs.optInt("zoneAlertSeconds",20));
        if (zoneAlert.due(phase,config.optJSONObject("target"),valid,hr,mono,seconds)) {
            Vibrator vibrator=(Vibrator)getSystemService(VIBRATOR_SERVICE);
            if(vibrator!=null && vibrator.hasVibrator()) vibrator.vibrate(VibrationEffect.createOneShot(180,VibrationEffect.DEFAULT_AMPLITUDE));
        }
    }
    @Override public void onGap(int from,long wall,long mono,String reason) {
        worker.post(() -> {
            if (session==null || manual || !clock.accepts(mono)) return;
            try {
                if (reason.startsWith("ecg_")) store.gap(id,segment,wall,mono,activeAt(mono),reason,null);
                else { boundary(reason,wall,mono);sourceSegment=from; }
            } catch(Exception ex) { haltOnError(ex); }
        });
    }
    @Override public void onEcg(int from,long wall,long mono,long[] ns,int[] uv) {
        if (queuedEcg.incrementAndGet()>100) { queuedEcg.decrementAndGet();lostEcg.set(true);return; }
        worker.post(() -> {
            queuedEcg.decrementAndGet();
            if (session==null || !rawEnabled || raw==null || !clock.accepts(mono)) return;
            try {
                if (lostEcg.getAndSet(false)) store.gap(id,segment,wall,mono,activeAt(mono),"ecg_writer_overrun",null);
                source(from,wall,mono);raw.append(segment,wall,mono,ns,uv);
            } catch(IOException ex) {
                try {
                    rawEnabled=false;closeRaw();
                    if(sensor!=null) sensor.setRecordingEcg(false);
                    store.gap(id,segment,wall,mono,activeAt(mono),"ecg_storage_stopped",null);
                    session.put("ecgWarning",ex.getMessage());persist(WorkoutStore.clock(),System.currentTimeMillis(),false);
                } catch(Exception nested) { haltOnError(nested); }
            } catch(Exception ex) { haltOnError(ex); }
        });
    }
    private void openRaw() throws IOException { if (raw==null) raw=new RawEcg(store.ecg(id)); }
    private void closeRaw() throws IOException {
        if (raw!=null) {
            try (RawEcg closing=raw) { closing.sync(); } finally { raw=null; }
        }
    }
    private void haltOnError(Exception ex) {
        Log.e("KarpaasiRecorder","Workout journal interrupted",ex);
        lastError="Recording interrupted. Check free storage, then recover your workout.";
        end(0);
    }
    private void end(int startId) {
        worker.removeCallbacks(tick);
        if(sensor!=null) {
            sensor.setListener(null);sensor.setRecordingEcg(false);sensor.setViewingEcg(false);sensor.disconnect();sensor=null;
        }
        try { closeRaw(); } catch(IOException ex) { Log.w("KarpaasiRecorder","Closing ECG file",ex); }
        session=null;id=null;liveJson=null;setWake(false);
        stopForeground(STOP_FOREGROUND_REMOVE);
        if (startId==0) stopSelf(); else stopSelf(startId);
    }
    private static void respond(ResultReceiver reply,JSONObject session,Exception error) {
        if(reply==null) return;
        Bundle b=new Bundle();
        if(session!=null) b.putString("session",session.toString());
        if(error!=null) { Log.w("KarpaasiRecorder","Recording command failed",error); b.putString("error",error.getMessage()==null?"Recording action failed":error.getMessage()); }
        reply.send(error==null ? 1 : 0,b);
    }
    @Override public void onDestroy() {
        worker.post(() -> {
            if(session!=null) {
                try { persist(WorkoutStore.clock(),System.currentTimeMillis(),false); } catch(Exception ex){ Log.w("KarpaasiRecorder","Final checkpoint",ex); }
                end(0);
            }
            thread.quitSafely();
        });
        super.onDestroy();
    }
}
