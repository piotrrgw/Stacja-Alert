package pl.stacjaalert.app;

import android.Manifest;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.webkit.GeolocationPermissions;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.List;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static volatile boolean crashHandlerInstalled = false;
    private static final String PREFS_DIAG = "sa_diag_prefs";
    private static final String KEY_LAST_EXIT_TS = "last_reported_exit_ts";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        installCrashReporterOnce(getApplicationContext());
        reportHistoricalProcessExits(getApplicationContext());

        registerPlugin(StationTrackingPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        StationTrackingService.ensureChannels(this);

        // Jeśli istnieje zweryfikowana paczka OTA z GitHub Releases, przełącz bazę WebView na nią
        // (z automatycznym rollbackiem po 2 nieudanych startach bez potwierdzenia confirmOtaBoot).
        String otaPath = AppUpdaterPlugin.resolveOtaServerPath(this);
        if (otaPath != null && this.bridge != null) {
            this.bridge.setServerBasePath(otaPath);
        }

        configureWebView();
    }

    private static void installCrashReporterOnce(final Context appCtx) {
        if (crashHandlerInstalled || appCtx == null) return;
        crashHandlerInstalled = true;
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            try {
                JSONObject d = new JSONObject();
                d.put("thread", thread != null ? String.valueOf(thread.getName()) : "unknown");
                d.put("cls", throwable != null ? throwable.getClass().getName() : "Throwable");
                d.put("msg", throwable != null && throwable.getMessage() != null
                    ? throwable.getMessage().substring(0, Math.min(throwable.getMessage().length(), 220))
                    : "");
                if (throwable != null) {
                    StringWriter sw = new StringWriter();
                    throwable.printStackTrace(new PrintWriter(sw));
                    String trace = sw.toString();
                    d.put("stack", trace.length() > 650 ? trace.substring(0, 650) : trace);
                }
                BetaLogStore.log(appCtx, "fatal", "crash", "java_uncaught_exception", d);
            } catch (Exception ignored) {}
            if (previous != null) {
                previous.uncaughtException(thread, throwable);
            }
        });
    }

    private static void reportHistoricalProcessExits(Context appCtx) {
        if (appCtx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        try {
            ActivityManager am = (ActivityManager) appCtx.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return;
            List<ApplicationExitInfo> reasons = am.getHistoricalProcessExitReasons(appCtx.getPackageName(), 0, 5);
            if (reasons == null || reasons.isEmpty()) return;

            SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_DIAG, Context.MODE_PRIVATE);
            long lastReportedTs = prefs.getLong(KEY_LAST_EXIT_TS, 0L);
            long maxTs = lastReportedTs;

            for (int i = reasons.size() - 1; i >= 0; i--) {
                ApplicationExitInfo info = reasons.get(i);
                if (info == null) continue;
                long ts = info.getTimestamp();
                if (ts <= lastReportedTs) continue;
                if (ts > maxTs) maxTs = ts;

                int reasonCode = info.getReason();
                String reasonName = mapExitReasonName(reasonCode);
                String level = "info";
                if (reasonCode == ApplicationExitInfo.REASON_CRASH
                    || reasonCode == ApplicationExitInfo.REASON_CRASH_NATIVE
                    || reasonCode == ApplicationExitInfo.REASON_ANR) {
                    level = "error";
                } else if (reasonCode == ApplicationExitInfo.REASON_LOW_MEMORY
                    || reasonCode == ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE
                    || reasonCode == ApplicationExitInfo.REASON_SIGNALED) {
                    level = "warn";
                }

                JSONObject d = new JSONObject();
                d.put("reason", reasonName);
                d.put("code", reasonCode);
                d.put("imp", info.getImportance());
                d.put("pssMb", Math.round(info.getPss() / 1024.0));
                d.put("rssMb", Math.round(info.getRss() / 1024.0));
                d.put("exitTs", ts);
                String desc = info.getDescription();
                if (desc != null && !desc.trim().isEmpty()) {
                    String clean = desc.trim();
                    d.put("desc", clean.length() > 220 ? clean.substring(0, 220) : clean);
                }
                BetaLogStore.log(appCtx, level, "crash", "app_process_exit", d);
            }
            if (maxTs > lastReportedTs) {
                prefs.edit().putLong(KEY_LAST_EXIT_TS, maxTs).apply();
            }
        } catch (Exception ignored) {}
    }

    private static String mapExitReasonName(int code) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return String.valueOf(code);
        switch (code) {
            case ApplicationExitInfo.REASON_EXIT_SELF: return "EXIT_SELF";
            case ApplicationExitInfo.REASON_SIGNALED: return "SIGNALED";
            case ApplicationExitInfo.REASON_LOW_MEMORY: return "LOW_MEMORY";
            case ApplicationExitInfo.REASON_CRASH: return "CRASH";
            case ApplicationExitInfo.REASON_CRASH_NATIVE: return "CRASH_NATIVE";
            case ApplicationExitInfo.REASON_ANR: return "ANR";
            case ApplicationExitInfo.REASON_INITIALIZATION_FAILURE: return "INIT_FAILURE";
            case ApplicationExitInfo.REASON_PERMISSION_CHANGE: return "PERMISSION_CHANGE";
            case ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE: return "EXCESSIVE_RESOURCE";
            case ApplicationExitInfo.REASON_USER_REQUESTED: return "USER_REQUESTED";
            case ApplicationExitInfo.REASON_USER_STOPPED: return "USER_STOPPED";
            case ApplicationExitInfo.REASON_DEPENDENCY_DIED: return "DEPENDENCY_DIED";
            case ApplicationExitInfo.REASON_OTHER: return "OTHER";
            default: return "CODE_" + code;
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        configureWebView();
    }

    @Override
    public void onResume() {
        super.onResume();
        syncWebViewGeolocationGrant();
    }

    private void syncWebViewGeolocationGrant() {
        boolean hasFine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (hasFine || hasCoarse) {
            try {
                GeolocationPermissions.getInstance().allow("https://localhost/");
            } catch (Exception ignored) {}
        }
    }

    private void configureWebView() {
        syncWebViewGeolocationGrant();
        if (this.bridge == null) return;
        WebView webView = this.bridge.getWebView();
        if (webView == null) return;
        webView.setBackgroundColor(Color.parseColor("#070d1a"));
        WebSettings settings = webView.getSettings();
        if (settings != null) {
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setGeolocationEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
        }
    }
}
