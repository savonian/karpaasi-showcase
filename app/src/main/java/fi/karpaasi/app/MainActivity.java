package fi.karpaasi.app;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.FrameLayout;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final String HOST = "app.karpaasi.local";
    private static final int BLE_REQUEST = 71, NOTIFICATION_REQUEST = 72, SAVE_REQUEST = 73;
    private static final ExecutorService EXPORT_IO = Executors.newSingleThreadExecutor();
    private WebView web;
    private RecordingBridge recorder;
    private H10MemoryBridge memory;
    private PolarSensor sensor;
    private String pendingSave;
    private boolean scanAfterGrant;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        sensor = PolarSensor.get(getApplicationContext());
        recorder = new RecordingBridge(this);
        memory = new H10MemoryBridge(this);
        web = new WebView(this);
        web.setBackgroundColor(0xfff6f6ef);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setSupportMultipleWindows(false);
        web.addJavascriptInterface(new DeviceBridge(), "Karpaasi");
        web.addJavascriptInterface(recorder, "Recorder");
        web.addJavascriptInterface(memory, "H10Memory");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url.getPath();
                if ("https".equals(url.getScheme()) && HOST.equals(url.getHost()) && path != null && path.matches("/[a-zA-Z0-9_./-]+") && !path.contains("..")) {
                    try {
                        InputStream stream = getAssets().open(path.substring(1));
                        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(url.toString()));
                        if (path.endsWith(".js")) mime = "application/javascript";
                        if (path.endsWith(".ttf")) mime = "font/ttf";
                        return new WebResourceResponse(mime, null, stream);
                    } catch (IOException ignored) { }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Missing", null, new ByteArrayInputStream(new byte[0]));
            }
        });
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setNavigationBarContrastEnforced(false);
        FrameLayout surface = new FrameLayout(this);
        surface.setBackgroundColor(0xff173e32);
        surface.addView(web, new FrameLayout.LayoutParams(-1, -1));
        surface.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(surface);
        surface.requestApplyInsets();
        if (saved != null) {
            pendingSave = saved.getString("pendingSave");
            scanAfterGrant = saved.getBoolean("scanAfterGrant");
        }
        web.loadUrl("https://" + HOST + "/index.html");
        if (bleGranted()) sensor.reconnectRemembered();
    }

    private boolean bleGranted() {
        return checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
            && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == BLE_REQUEST && scanAfterGrant) {
            scanAfterGrant = false;
            if (bleGranted()) sensor.scan();
            else toast("Allow Nearby devices in app settings to connect your H10.");
        }
        if (code == NOTIFICATION_REQUEST && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            toast("Recording continues. Enable notifications for lock-screen controls.");
    }

    private void toast(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
    }

    public final class DeviceBridge {
        @JavascriptInterface public String status() { return sensor.status().toString(); }
        @JavascriptInterface public String ecgWindow() { return sensor.ecgWindow().toString(); }
        @JavascriptInterface public void ecg(boolean show) { sensor.setViewingEcg(show); }
        @JavascriptInterface public void scan() {
            runOnUiThread(() -> {
                if (bleGranted()) sensor.scan();
                else {
                    scanAfterGrant = true;
                    requestPermissions(new String[]{Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT}, BLE_REQUEST);
                }
            });
        }
        @JavascriptInterface public void bluetooth() {
            runOnUiThread(() -> {
                try {
                    if (checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED)
                        startActivity(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE));
                    else scan();
                } catch (SecurityException | android.content.ActivityNotFoundException e) { toast("Open Bluetooth in Android settings."); }
            });
        }
        @JavascriptInterface public void settings() {
            runOnUiThread(() -> startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))));
        }
        @JavascriptInterface public void stopScan() { sensor.stopScan(); }
        @JavascriptInterface public void connect(String id) { sensor.connect(id); }
        @JavascriptInterface public void disconnect() { sensor.disconnect(); }
        @JavascriptInterface public void notifications() {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST);
            });
        }
        @JavascriptInterface public void awake(boolean enabled) {
            runOnUiThread(() -> {
                if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
        @JavascriptInterface public boolean copyWorkoutReport(String text) {
            if (text == null || text.isEmpty() || text.length() > 16000) return false;
            try {
                ClipData clip = ClipData.newPlainText("KARPAASI workout report", text);
                PersistableBundle extras = new PersistableBundle();
                extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
                clip.getDescription().setExtras(extras);
                getSystemService(ClipboardManager.class).setPrimaryClip(clip);
                return true;
            } catch (RuntimeException e) {
                return false;
            }
        }
        @JavascriptInterface public void saveWorkoutReport(String text) {
            stageExport(text, false, true);
        }
        @JavascriptInterface public void exportProgress(String json, boolean share) {
            stageExport(json, share, false);
        }
        private void stageExport(String content, boolean share, boolean report) {
            EXPORT_IO.execute(() -> {
                try {
                    if (!report) new JSONObject(content);
                    String extension = report ? ".txt" : ".json";
                    String mime = report ? "text/plain" : "application/json";
                    File dir = new File(getCacheDir(), "shared");
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
                    String date = java.time.LocalDate.now(java.time.ZoneId.of("Europe/Helsinki")).toString();
                    File file = File.createTempFile("karpaasi-" + date + "-", extension, dir);
                    try (FileOutputStream out = new FileOutputStream(file)) { out.write(content.getBytes(StandardCharsets.UTF_8)); }
                    File[] old = dir.listFiles();
                    if (old != null) for (File entry : old)
                        if (entry.lastModified() < System.currentTimeMillis() - 86_400_000L) entry.delete();
                    runOnUiThread(() -> {
                        if (share) {
                            Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".exports", file);
                            Intent send = new Intent(Intent.ACTION_SEND).setType(mime)
                                .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            send.setClipData(ClipData.newRawUri("Training progress", uri));
                            startActivity(Intent.createChooser(send, "Share training progress"));
                        } else {
                            if (pendingSave != null || isFinishing() || isDestroyed()) {
                                file.delete();
                                return;
                            }
                            pendingSave = file.getAbsolutePath();
                            try {
                                startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                                    .setType(mime).putExtra(Intent.EXTRA_TITLE, (report ? "karpaasi-report-" : "karpaasi-progress-") + date + extension), SAVE_REQUEST);
                            } catch (RuntimeException e) {
                                pendingSave = null;
                                file.delete();
                                toast("Could not open the Android file picker.");
                            }
                        }
                    });
                } catch (Exception e) { toast("Could not prepare export. Please retry."); }
            });
        }
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString("pendingSave", pendingSave);
        out.putBoolean("scanAfterGrant", scanAfterGrant);
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != SAVE_REQUEST) { recorder.onActivityResult(code, result, data); return; }
        String path = pendingSave;
        pendingSave = null;
        if (path == null) return;
        if (result != RESULT_OK || data == null || data.getData() == null) {
            new File(path).delete();
            return;
        }
        Uri uri = data.getData();
        EXPORT_IO.execute(() -> {
            try (InputStream input = new java.io.FileInputStream(path);
                 OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
                if (output == null) throw new IOException();
                byte[] buffer = new byte[16384];
                int read;
                while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
            } catch (IOException | RuntimeException e) {
                toast("Could not save the export. Please retry.");
                return;
            } finally {
                new File(path).delete();
            }
            toast("Export saved.");
        });
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("window.handleBack ? window.handleBack() : false", result -> {
            if (!"true".equals(result)) super.onBackPressed();
        });
    }
    @Override protected void onStart() {
        super.onStart();
        sensor.foregroundEntered();
        memory.onForeground();
    }
    @Override protected void onStop() {
        sensor.setViewingEcg(false);
        sensor.stopScan();
        super.onStop();
    }
    @Override protected void onDestroy() {
        web.removeJavascriptInterface("Karpaasi");
        web.removeJavascriptInterface("Recorder");
        web.removeJavascriptInterface("H10Memory");
        web.destroy();
        super.onDestroy();
    }
}
