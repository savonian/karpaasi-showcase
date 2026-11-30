package fi.karpaasi.app;

import android.app.*;
import android.content.*;
import android.os.*;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import org.json.*;
import java.io.*;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** Exposed only to the packaged, offline UI. Workout control requests are acknowledged after persistence. */
public final class RecordingBridge {
    private static final int SAVE_DOCUMENT = 6127;
    private static final int SAVE_WORKOUTS = 6128;
    private static final java.util.concurrent.ExecutorService ARCHIVE_IO=java.util.concurrent.Executors.newSingleThreadExecutor(
            task -> new Thread(task,"Workout archive"));
    private final Activity activity;
    private final WorkoutStore store;
    private final SharedPreferences pendingExport;
    private final SharedPreferences bulkPicker;
    private boolean choosingBulkDestination;
    private JSONObject currentZoneProfiles;
    private final ConcurrentHashMap<String,JSONObject> replies=new ConcurrentHashMap<>();
    public RecordingBridge(Activity activity) {
        this.activity=activity;
        store=WorkoutStore.get(activity);
        pendingExport=activity.getSharedPreferences("document-picker",Context.MODE_PRIVATE);
        bulkPicker=activity.getSharedPreferences("workout-archive-picker",Context.MODE_PRIVATE);
    }

    @JavascriptInterface public String call(String action,String json) {
        try {
            JSONObject args=new JSONObject(json==null || json.isEmpty() ? "{}" : json);
            JSONObject result=new JSONObject().put("ok",true);
            JSONObject profiles=args.optJSONObject("zoneProfiles");
            if (profiles!=null) currentZoneProfiles=profiles;
            else profiles=currentZoneProfiles;
            String id=args.optString("id");
            switch(action) {
                case "annotation": case "deleteAnnotation": case "saveContext":
                    result.put("data",SessionExtras.command(store,action,args));break;
                case "chart":
                    result.put("series",HeartRateSeries.read(store.db(),id,args.optLong("after",0)));
                    break;
                case "live":
                    String active=WorkoutService.liveJson;
                    JSONObject pending=active==null ? store.pending() : null;
                    result.put("workout",active==null ? JSONObject.NULL : HistoryZones.project(new JSONObject(active),store,profiles));
                    result.put("recovery",pending==null ? JSONObject.NULL : HistoryZones.project(pending,store,profiles));
                    if(WorkoutService.lastError!=null) result.put("warning",WorkoutService.lastError);
                    break;
                case "history":
                    JSONArray sessions=store.history();
                    for (int i=0;i<sessions.length();i++) sessions.put(i,HistoryZones.project(sessions.getJSONObject(i),store,profiles));
                    result.put("sessions",sessions);break;
                case "manualEntry":result.put("session",store.manualEntry(args));break;
                case "detail":
                    // The current chart pages the journal into a worker. Older callers can still
                    // request the original detail payload, including its export-compatible graph.
                    JSONObject detail=args.optBoolean("pagedChart") ? store.finished(id).put("gaps",store.gaps(id)) : store.detail(id);
                    result.put("session",HistoryZones.project(detail,store,profiles));break;
                case "reclassify":result.put("session",HistoryZones.reclassify(store,id,args.optJSONObject("profile")));break;
                case "clearReclassification":result.put("session",HistoryZones.clear(store,id));break;
                case "delete":
                    confirmed(args);store.deleteSession(id,true);break;
                case "deleteEcg":
                    confirmed(args);store.deleteEcg(id);break;
                case "export":
                    beginExport(id,args.optString("kind"),profiles);break;
                case "bulkExport":
                    beginBulkExport(args);break;
                case "commandResult":
                    String token=args.optString("token");
                    JSONObject received=replies.remove(token);
                    return received==null ? result.put("pending",token).toString() : received.toString();
                case "start": case "recover": case "pause": case "resume": case "finish": case "discard": case "rawEcg": case "switchTarget":
                    if(action.equals("discard")) confirmed(args);
                    if(action.equals("recover") && profiles!=null) args.put("zoneProfiles",profiles);
                    return control(action,args).toString();
                default:throw new IllegalArgumentException("Unknown recording action");
            }
            return result.toString();
        } catch(Exception ex) {
            return "{\"ok\":false,\"error\":"+JSONObject.quote(ex.getMessage()==null ? "Recording action failed" : ex.getMessage())+"}";
        }
    }
    private static void confirmed(JSONObject args) {
        if(!args.optBoolean("confirmed")) throw new IllegalArgumentException("Please confirm deletion");
    }
    private JSONObject control(String action,JSONObject args) throws Exception {
        boolean starting=action.equals("start") || action.equals("recover");
        if (action.equals("start") && !args.optBoolean("manual")
                && activity.checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT)!=android.content.pm.PackageManager.PERMISSION_GRANTED)
            throw new IllegalStateException("Allow Bluetooth access or start a manual workout.");
        if(!starting && WorkoutService.liveJson==null) throw new IllegalStateException("No active workout");
        String token=UUID.randomUUID().toString();
        ResultReceiver receiver=new ResultReceiver(null) {
            @Override protected void onReceiveResult(int code,Bundle bundle) {
                try {
                    JSONObject reply=new JSONObject().put("ok",code==1);
                    if(bundle.containsKey("error")) reply.put("error",bundle.getString("error"));
                    if(bundle.containsKey("session")) reply.put("session",new JSONObject(bundle.getString("session")));
                    replies.put(token,reply);
                    new Handler(Looper.getMainLooper()).postDelayed(() -> replies.remove(token),60000);
                } catch(JSONException error) { android.util.Log.e("KarpaasiRecorder","Invalid service response",error); }
            }
        };
        Intent intent=new Intent(activity,WorkoutService.class).putExtra(WorkoutService.REQUEST,action)
                .putExtra(WorkoutService.PAYLOAD,args.toString()).putExtra(WorkoutService.REPLY,receiver);
        if(starting) activity.startForegroundService(intent);
        else activity.startService(intent);
        // Chromium may block the Android main thread for this synchronous bridge invocation.
        // Give control back to the WebView before Android dispatches the service lifecycle callback.
        return new JSONObject().put("ok",true).put("pending",token);
    }
    private void beginExport(String id,String kind,JSONObject profiles) throws Exception {
        JSONObject saved=store.finished(id);
        boolean summary=kind.equals("summary");
        if(!summary && !kind.equals("data") && !kind.equals("ecg")) throw new IllegalArgumentException("Choose a supported export format");
        if(kind.equals("ecg") && !store.ecg(id).isFile()) throw new IOException("No raw ECG for this workout");
        String filename="KARPAASI-"+saved.optLong("startMs")+"-"+kind+(summary?".json":".csv");
        Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(summary?"application/json":"text/csv").putExtra(Intent.EXTRA_TITLE,filename);
        pendingExport.edit().putString("id",id).putString("kind",kind)
                .putString("zoneProfiles",profiles==null ? "{}" : profiles.toString()).apply();
        activity.runOnUiThread(() -> {
            try { activity.startActivityForResult(intent,SAVE_DOCUMENT); }
            catch(ActivityNotFoundException ex) { show("No document picker is available"); }
        });
    }
    public boolean onActivityResult(int requestCode,int resultCode,Intent data) {
        if(requestCode==SAVE_WORKOUTS) { finishBulkPicker(resultCode,data);return true; }
        if(requestCode!=SAVE_DOCUMENT) return false;
        String id=pendingExport.getString("id",null),kind=pendingExport.getString("kind",null);
        String profiles=pendingExport.getString("zoneProfiles","{}");
        pendingExport.edit().clear().apply();
        if(resultCode!=Activity.RESULT_OK || data==null || data.getData()==null || id==null || kind==null) return true;
        new Thread(() -> {
            try(OutputStream out=activity.getContentResolver().openOutputStream(data.getData(),"wt")) {
                if(out==null) throw new IOException("Document could not be opened");
                if ("summary".equals(kind)) {
                    JSONObject summary=HistoryZones.project(store.detail(id),store,new JSONObject(profiles));
                    out.write(summary.toString(2).getBytes(java.nio.charset.StandardCharsets.UTF_8));
                } else store.export(id,kind,out);
                show("Workout export saved");
            } catch(Exception ex){ show("Export failed. Check the destination and retry."); }
        },"Workout export").start();
        return true;
    }
    private synchronized void beginBulkExport(JSONObject args) {
        if(choosingBulkDestination) return;
        String from=args.isNull("from") ? "" : args.optString("from");
        String to=args.isNull("to") ? "" : args.optString("to");
        new BulkWorkoutExport.Period(from,to);
        String filename="karpaasi-workouts-"+java.time.LocalDate.now(BulkWorkoutExport.HELSINKI)+".json";
        Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/json").putExtra(Intent.EXTRA_TITLE,filename);
        if(!bulkPicker.edit().putString("from",from).putString("to",to).commit())
            throw new IllegalStateException("Could not save the selected dates. Please retry.");
        choosingBulkDestination=true;
        activity.runOnUiThread(() -> {
            try { activity.startActivityForResult(intent,SAVE_WORKOUTS); }
            catch(RuntimeException ex) {
                finishBulkPicker(Activity.RESULT_CANCELED,null);
                show("Could not open the Android file picker");
            }
        });
    }
    private synchronized void finishBulkPicker(int resultCode,Intent data) {
        choosingBulkDestination=false;
        String from=bulkPicker.getString("from",null),to=bulkPicker.getString("to",null);
        bulkPicker.edit().clear().apply();
        if(resultCode!=Activity.RESULT_OK || data==null || data.getData()==null) return;
        if(from==null || to==null) { show("Choose the report dates and download again.");return; }
        writeArchive(activity.getApplicationContext(),store,data.getData(),new BulkWorkoutExport.Period(from,to));
    }
    private static void writeArchive(Context app,WorkoutStore store,android.net.Uri destination,BulkWorkoutExport.Period period) {
        Handler main=new Handler(Looper.getMainLooper());
        Toast.makeText(app,"Saving workout data…",Toast.LENGTH_SHORT).show();
        ARCHIVE_IO.execute(() -> {
            try {
                int count;
                try(OutputStream out=app.getContentResolver().openOutputStream(destination,"wt")) {
                    if(out==null) throw new IOException("Could not open the selected file");
                    count=BulkWorkoutExport.write(store,period,out);
                }
                main.post(() -> Toast.makeText(app,count+" completed workout"+(count==1 ? "" : "s")+" saved",Toast.LENGTH_LONG).show());
            } catch(Exception ex) {
                android.util.Log.w("KarpaasiExport","Workout archive could not be completed",ex);
                main.post(() -> Toast.makeText(app,"Export interrupted. The file may be incomplete. Choose a destination and retry.",Toast.LENGTH_LONG).show());
            }
        });
    }
    private void show(String text) { activity.runOnUiThread(() -> Toast.makeText(activity,text,Toast.LENGTH_LONG).show()); }
}
