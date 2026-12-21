package pl.akb.asystent;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Mostek Capacitor łączący JavaScript (AKB Client APK) z natywną usługą AkbTrackingService,
 * natywnym odczytem GPS LocationManager, powiadomieniami alarmu 3x ding-dong i wjazdu 500 m,
 * syntezatorem mowy TTS (AkbTtsSpeaker) oraz wyjątkiem optymalizacji baterii Androida.
 */
@CapacitorPlugin(name = "AkbBackgroundTracking")
public class AkbBackgroundTrackingPlugin extends Plugin {

    private static volatile AkbBackgroundTrackingPlugin activeInstance;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        AkbTrackingService.ensureChannels(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    private static JSObject locationToJsObject(Location loc, boolean isAccurate) {
        if (loc == null) return null;
        JSObject data = new JSObject();
        data.put("latitude", loc.getLatitude());
        data.put("longitude", loc.getLongitude());
        data.put("accuracy", loc.hasAccuracy() ? loc.getAccuracy() : 50.0);
        data.put("speed", loc.hasSpeed() ? loc.getSpeed() : null);
        data.put("heading", loc.hasBearing() ? loc.getBearing() : null);
        data.put("timestamp", loc.getTime());
        data.put("isAccurate", isAccurate);
        return data;
    }

    public static void emitLocationFromService(Location loc, boolean isAccurate) {
        AkbBackgroundTrackingPlugin inst = activeInstance;
        if (inst == null || loc == null) return;
        inst.notifyListeners("locationUpdate", locationToJsObject(loc, isAccurate));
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

    public static void emitStationArrivalFromService(String stationName, double distanceKm, String arrivalKey) {
        AkbBackgroundTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("stationName", stationName);
        data.put("distanceKm", distanceKm);
        data.put("arrivalKey", arrivalKey);
        inst.notifyListeners("stationArrivalFired", data);
    }

    public static void emitTrackingStoppedFromService() {
        AkbBackgroundTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("reason", "notification_action");
        inst.notifyListeners("trackingStopped", data);
    }

    @PluginMethod
    public void checkLocationPermission(PluginCall call) {
        Context ctx = getContext();
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        JSObject res = new JSObject();
        res.put("granted", hasFine || hasCoarse);
        res.put("fine", hasFine);
        res.put("coarse", hasCoarse);
        call.resolve(res);
    }

    @PluginMethod
    public void getCurrentPosition(PluginCall call) {
        Context ctx = getContext();
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!hasFine && !hasCoarse) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("reason", "permission_denied");
            call.resolve(res);
            return;
        }

        boolean enableHighAccuracy = Boolean.TRUE.equals(call.getBoolean("enableHighAccuracy", true));
        int timeoutMs = call.getInt("timeoutMs", 9000);
        int maximumAgeMs = call.getInt("maximumAgeMs", 15000);
        long now = System.currentTimeMillis();

        // 1. Jeśli usługa śledzenia w tle ma świeży fix GPS, zwróć go natychmiast
        Location svcLoc = AkbTrackingService.getLastLocation();
        if (svcLoc != null && (now - svcLoc.getTime()) <= maximumAgeMs) {
            boolean acc = AkbTrackingService.isLastLocationAccurate();
            if (!enableHighAccuracy || acc) {
                JSObject res = locationToJsObject(svcLoc, acc);
                res.put("ok", true);
                call.resolve(res);
                return;
            }
        }

        LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("reason", "no_location_manager");
            call.resolve(res);
            return;
        }

        // 2. Sprawdź świeżą ostatnią znaną lokalizację w Android LocationManager
        try {
            Location lastGps = hasFine ? lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) : null;
            if (lastGps != null && (now - lastGps.getTime()) <= maximumAgeMs) {
                JSObject res = locationToJsObject(lastGps, true);
                res.put("ok", true);
                call.resolve(res);
                return;
            }
            if (!enableHighAccuracy) {
                Location lastNet = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                if (lastNet != null && (now - lastNet.getTime()) <= maximumAgeMs) {
                    JSObject res = locationToJsObject(lastNet, false);
                    res.put("ok", true);
                    call.resolve(res);
                    return;
                }
            }
        } catch (Exception ignored) {}

        // 3. Jednorazowe nasłuchiwanie natywne na głównym Looperze z bezpiecznym timeoutem
        Handler mainHandler = new Handler(Looper.getMainLooper());
        AtomicBoolean finished = new AtomicBoolean(false);
        final Location[] networkFallbackHolder = new Location[] { null };
        final LocationListener[] listenerRef = new LocationListener[2];

        Runnable cleanupAndFinish = () -> {
            try { if (listenerRef[0] != null) lm.removeUpdates(listenerRef[0]); } catch (Exception ignored) {}
            try { if (listenerRef[1] != null) lm.removeUpdates(listenerRef[1]); } catch (Exception ignored) {}
        };

        Runnable timeoutRunnable = () -> {
            if (!finished.compareAndSet(false, true)) return;
            cleanupAndFinish.run();
            if (networkFallbackHolder[0] != null) {
                JSObject res = locationToJsObject(networkFallbackHolder[0], false);
                res.put("ok", true);
                call.resolve(res);
                return;
            }
            try {
                Location fallback = hasFine ? lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) : null;
                if (fallback == null) fallback = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                if (fallback != null && (System.currentTimeMillis() - fallback.getTime()) < 120000L) {
                    JSObject res = locationToJsObject(fallback, LocationManager.GPS_PROVIDER.equals(fallback.getProvider()));
                    res.put("ok", true);
                    call.resolve(res);
                    return;
                }
            } catch (Exception ignored) {}
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("reason", "timeout");
            call.resolve(res);
        };

        LocationListener gpsOneShot = new LocationListener() {
            @Override
            public void onLocationChanged(Location loc) {
                if (loc == null) return;
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutRunnable);
                cleanupAndFinish.run();
                JSObject res = locationToJsObject(loc, true);
                res.put("ok", true);
                call.resolve(res);
            }
            @Override public void onStatusChanged(String p, int s, Bundle e) {}
            @Override public void onProviderEnabled(String p) {}
            @Override public void onProviderDisabled(String p) {}
        };

        LocationListener netOneShot = new LocationListener() {
            @Override
            public void onLocationChanged(Location loc) {
                if (loc == null) return;
                if (!enableHighAccuracy) {
                    if (!finished.compareAndSet(false, true)) return;
                    mainHandler.removeCallbacks(timeoutRunnable);
                    cleanupAndFinish.run();
                    JSObject res = locationToJsObject(loc, false);
                    res.put("ok", true);
                    call.resolve(res);
                } else {
                    networkFallbackHolder[0] = loc;
                    mainHandler.postDelayed(() -> {
                        if (!finished.compareAndSet(false, true)) return;
                        mainHandler.removeCallbacks(timeoutRunnable);
                        cleanupAndFinish.run();
                        JSObject res = locationToJsObject(networkFallbackHolder[0], false);
                        res.put("ok", true);
                        call.resolve(res);
                    }, 2000L);
                }
            }
            @Override public void onStatusChanged(String p, int s, Bundle e) {}
            @Override public void onProviderEnabled(String p) {}
            @Override public void onProviderDisabled(String p) {}
        };

        listenerRef[0] = gpsOneShot;
        listenerRef[1] = netOneShot;

        mainHandler.post(() -> {
            boolean anyProvider = false;
            try {
                if (hasFine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0L, 0f, gpsOneShot, Looper.getMainLooper());
                    anyProvider = true;
                }
            } catch (Exception ignored) {}
            try {
                if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0L, 0f, netOneShot, Looper.getMainLooper());
                    anyProvider = true;
                }
            } catch (Exception ignored) {}

            if (!anyProvider) {
                if (finished.compareAndSet(false, true)) {
                    JSObject res = new JSObject();
                    res.put("ok", false);
                    res.put("reason", "providers_disabled");
                    call.resolve(res);
                }
                return;
            }
            mainHandler.postDelayed(timeoutRunnable, Math.max(2000, timeoutMs));
        });
    }

    @PluginMethod
    public void postStationAlert(PluginCall call) {
        Context ctx = getContext();
        String title = call.getString("title", "Asystent Kas Biletowych");
        String body = call.getString("body", "");
        Integer numId = call.getInt("numericId", AkbTrackingService.NOTIFICATION_ID_ALERT);
        int notifId = (numId != null && numId > 0) ? numId : AkbTrackingService.NOTIFICATION_ID_ALERT;
        try {
            AkbTrackingService.postStationAlertNotification(ctx, title, body, notifId);
            JSObject res = new JSObject();
            res.put("posted", true);
            call.resolve(res);
        } catch (Exception e) {
            JSObject res = new JSObject();
            res.put("posted", false);
            res.put("error", e.getMessage());
            call.resolve(res);
        }
    }

    @PluginMethod
    public void postStationArrival(PluginCall call) {
        Context ctx = getContext();
        String stationName = call.getString("stationName", "STACJA TESTOWA");
        Double distKm = call.getDouble("distanceKm", 0.25);
        String trainLabel = call.getString("trainLabel", "Pociąg PKP IC");
        try {
            AkbTrackingService.postStationArrivalNotification(
                ctx,
                stationName,
                distKm != null ? distKm : 0.25,
                trainLabel
            );
            JSObject res = new JSObject();
            res.put("posted", true);
            call.resolve(res);
        } catch (Exception e) {
            JSObject res = new JSObject();
            res.put("posted", false);
            res.put("error", e.getMessage());
            call.resolve(res);
        }
    }

    @PluginMethod
    public void checkTtsStatus(PluginCall call) {
        AkbTtsSpeaker.checkAvailability(getContext(), (available, status) -> {
            JSObject res = new JSObject();
            res.put("available", available);
            res.put("status", status);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void openTtsInstall(PluginCall call) {
        boolean opened = AkbTtsSpeaker.openInstallVoiceData(getContext());
        JSObject res = new JSObject();
        res.put("opened", opened);
        call.resolve(res);
    }

    @PluginMethod
    public void speakApproachTest(PluginCall call) {
        String stationName = call.getString("stationName", "Stacja Testowa");
        Integer delayObj = call.getInt("delayMs", (int) AkbTrackingService.TTS_DELAY_AFTER_APPROACH_CHIME_MS);
        long delayMs = delayObj != null ? Math.max(0L, delayObj.longValue()) : AkbTrackingService.TTS_DELAY_AFTER_APPROACH_CHIME_MS;
        AkbTtsSpeaker.speakApproachAfterChime(getContext(), stationName, delayMs);
        JSObject res = new JSObject();
        res.put("scheduled", true);
        call.resolve(res);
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
        boolean ttsEnabled = Boolean.TRUE.equals(call.getBoolean("ttsEnabled", true));
        JSArray stopsArr = call.getArray("stops");
        String stopsJson = stopsArr != null ? stopsArr.toString() : "[]";

        Intent intent = new Intent(ctx, AkbTrackingService.class);
        intent.setAction(AkbTrackingService.ACTION_START);
        intent.putExtra(AkbTrackingService.EXTRA_TRAIN_LABEL, trainLabel);
        intent.putExtra(AkbTrackingService.EXTRA_TRAIN_KEY, trainKey);
        intent.putExtra(AkbTrackingService.EXTRA_STOPS_JSON, stopsJson);
        intent.putExtra(AkbTrackingService.EXTRA_ALERTS_ENABLED, alertsEnabled);
        intent.putExtra(AkbTrackingService.EXTRA_TTS_ENABLED, ttsEnabled);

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
    public void setTtsEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        if (!AkbTrackingService.isRunning()) {
            if (!enabled) {
                AkbTtsSpeaker.cancelPending();
            }
            call.resolve();
            return;
        }
        Context ctx = getContext();
        try {
            Intent intent = new Intent(ctx, AkbTrackingService.class);
            intent.setAction(AkbTrackingService.ACTION_UPDATE_TTS);
            intent.putExtra(AkbTrackingService.EXTRA_TTS_ENABLED, enabled);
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
        Context ctx = getContext();
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        JSObject res = new JSObject();
        res.put("running", AkbTrackingService.isRunning());
        res.put("trainKey", AkbTrackingService.getActiveTrainKey());
        res.put("trainLabel", AkbTrackingService.getActiveTrainLabel());
        res.put("alertsEnabled", AkbTrackingService.isActiveAlertsEnabled());
        res.put("ttsEnabled", AkbTrackingService.isActiveTtsEnabled());
        res.put("ignoringBatteryOptimizations", checkIgnoringBattery());
        res.put("hasLocationPermission", hasFine || hasCoarse);
        Location last = AkbTrackingService.getLastLocation();
        if (last != null) {
            res.put("lastLocation", locationToJsObject(last, AkbTrackingService.isLastLocationAccurate()));
        }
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
