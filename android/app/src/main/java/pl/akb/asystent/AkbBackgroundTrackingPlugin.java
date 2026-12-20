package pl.akb.asystent;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Mostek Capacitor łączący JavaScript (AKB Client APK) z natywną usługą AkbTrackingService
 * oraz systemowymi ustawieniami wyjątku optymalizacji baterii Androida.
 */
@CapacitorPlugin(name = "AkbBackgroundTracking")
public class AkbBackgroundTrackingPlugin extends Plugin {

    private static volatile AkbBackgroundTrackingPlugin activeInstance;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    public static void emitLocationFromService(Location loc, boolean isAccurate) {
        AkbBackgroundTrackingPlugin inst = activeInstance;
        if (inst == null || loc == null) return;
        JSObject data = new JSObject();
        data.put("latitude", loc.getLatitude());
        data.put("longitude", loc.getLongitude());
        data.put("accuracy", loc.hasAccuracy() ? loc.getAccuracy() : 50.0);
        data.put("speed", loc.hasSpeed() ? loc.getSpeed() : null);
        data.put("heading", loc.hasBearing() ? loc.getBearing() : null);
        data.put("timestamp", loc.getTime());
        data.put("isAccurate", isAccurate);
        inst.notifyListeners("locationUpdate", data);
    }

    public static void emitStationAlertFromService(String stationName, double distanceKm, String alertKey) {
        AkbBackgroundTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("stationName", stationName);
        data.put("distanceKm", distanceKm);
        data.put("alertKey", alertKey);
        inst.notifyListeners("stationAlertFired", data);
    }

    public static void emitTrackingStoppedFromService() {
        AkbBackgroundTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("reason", "notification_action");
        inst.notifyListeners("trackingStopped", data);
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        Context ctx = getContext();
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!hasFine && !hasCoarse) {
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("reason", "permission_denied");
            call.resolve(res);
            return;
        }

        String trainLabel = call.getString("trainLabel", "Pociąg PKP IC");
        String trainKey = call.getString("trainKey", "TRAIN");
        boolean alertsEnabled = Boolean.TRUE.equals(call.getBoolean("alertsEnabled", false));
        JSArray stopsArr = call.getArray("stops");
        String stopsJson = stopsArr != null ? stopsArr.toString() : "[]";

        Intent intent = new Intent(ctx, AkbTrackingService.class);
        intent.setAction(AkbTrackingService.ACTION_START);
        intent.putExtra(AkbTrackingService.EXTRA_TRAIN_LABEL, trainLabel);
        intent.putExtra(AkbTrackingService.EXTRA_TRAIN_KEY, trainKey);
        intent.putExtra(AkbTrackingService.EXTRA_STOPS_JSON, stopsJson);
        intent.putExtra(AkbTrackingService.EXTRA_ALERTS_ENABLED, alertsEnabled);

        try {
            ContextCompat.startForegroundService(ctx, intent);
            JSObject res = new JSObject();
            res.put("started", true);
            call.resolve(res);
        } catch (Exception e) {
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("error", e.getMessage());
            call.resolve(res);
        }
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent intent = new Intent(ctx, AkbTrackingService.class);
            intent.setAction(AkbTrackingService.ACTION_STOP);
            if (AkbTrackingService.isRunning()) {
                ctx.startService(intent);
            } else {
                ctx.stopService(intent);
            }
        } catch (Exception ignored) {}
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    @PluginMethod
    public void setAlertsEnabled(PluginCall call) {
        if (!AkbTrackingService.isRunning()) {
            call.resolve();
            return;
        }
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Context ctx = getContext();
        try {
            Intent intent = new Intent(ctx, AkbTrackingService.class);
            intent.setAction(AkbTrackingService.ACTION_UPDATE_ALERTS);
            intent.putExtra(AkbTrackingService.EXTRA_ALERTS_ENABLED, enabled);
            ctx.startService(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void markStationAlerted(PluginCall call) {
        if (!AkbTrackingService.isRunning()) {
            call.resolve();
            return;
        }
        String alertKey = call.getString("alertKey", "");
        if (alertKey != null && !alertKey.isEmpty()) {
            Context ctx = getContext();
            try {
                Intent intent = new Intent(ctx, AkbTrackingService.class);
                intent.setAction(AkbTrackingService.ACTION_MARK_ALERTED);
                intent.putExtra(AkbTrackingService.EXTRA_ALERT_KEY, alertKey);
                ctx.startService(intent);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject res = new JSObject();
        res.put("running", AkbTrackingService.isRunning());
        res.put("ignoringBatteryOptimizations", checkIgnoringBattery());
        call.resolve(res);
    }

    @PluginMethod
    public void isIgnoringBatteryOptimizations(PluginCall call) {
        JSObject res = new JSObject();
        res.put("ignoring", checkIgnoringBattery());
        call.resolve(res);
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        boolean alreadyIgnoring = checkIgnoringBattery();
        if (alreadyIgnoring) {
            JSObject res = new JSObject();
            res.put("opened", false);
            res.put("ignoring", true);
            call.resolve(res);
            return;
        }

        Context ctx = getContext();
        boolean opened = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent direct = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                direct.setData(Uri.parse("package:" + ctx.getPackageName()));
                direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(direct);
                opened = true;
            } catch (Exception e) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                    opened = true;
                } catch (Exception ignored) {}
            }
        }
        JSObject res = new JSObject();
        res.put("opened", opened);
        res.put("ignoring", checkIgnoringBattery());
        call.resolve(res);
    }

    private boolean checkIgnoringBattery() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return true;
        }
        try {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        } catch (Exception e) {
            return false;
        }
    }
}
