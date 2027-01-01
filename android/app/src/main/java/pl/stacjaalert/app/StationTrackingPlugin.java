package pl.stacjaalert.app;

import android.Manifest;
import android.app.NotificationManager;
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
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Mostek Capacitor łączący warstwę webową Stacja Alert z:
 * - natywną usługą śledzenia GPS i hybrydowym zakończeniem obsługi (StationTrackingService),
 * - natywnym odczytem LocationManager,
 * - kanałami krytycznymi (DND bypass + USAGE_ALARM) i wyjątkiem optymalizacji baterii,
 * - syntezatorem mowy TTS (StationTtsSpeaker).
 */
@CapacitorPlugin(name = "StationTracking")
public class StationTrackingPlugin extends Plugin {

    private static volatile StationTrackingPlugin activeInstance;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        StationTrackingService.ensureChannels(getContext());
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
        StationTrackingPlugin inst = activeInstance;
        if (inst == null || loc == null) return;
        inst.notifyListeners("locationUpdate", locationToJsObject(loc, isAccurate));
    }

    public static void emitStationAlertFromService(String stationName, double distanceKm, String alertKey) {
        StationTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("stationName", stationName);
        data.put("distanceKm", distanceKm);
        data.put("alertKey", alertKey);
        inst.notifyListeners("stationAlertFired", data);
    }

    public static void emitStationArrivalFromService(String stationName, double distanceKm, String arrivalKey) {
        StationTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("stationName", stationName);
        data.put("distanceKm", distanceKm);
        data.put("arrivalKey", arrivalKey);
        inst.notifyListeners("stationArrivalFired", data);
    }

    public static void emitDutyCompletedFromService(String trainKey, String toStation, String reason) {
        StationTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("trainKey", trainKey);
        data.put("toStation", toStation);
        data.put("reason", reason);
        inst.notifyListeners("dutyCompleted", data);
    }

    public static void emitTrackingStoppedFromService() {
        StationTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("reason", "notification_action");
        inst.notifyListeners("trackingStopped", data);
    }

    public static void emitDutyQueueChangedFromNative() {
        StationTrackingPlugin inst = activeInstance;
        if (inst == null) return;
        Context ctx = inst.getContext();
        JSObject data = new JSObject();
        data.put("queueJson", DutyQueueStore.getQueue(ctx).toString());
        data.put("wakeLeadMin", DutyQueueStore.getWakeLeadMin(ctx));
        data.put("smartDelaySleep", DutyQueueStore.isSmartDelaySleepEnabled(ctx));
        data.put("nextWakeAtMs", DutyQueueStore.getNextWakeAtMs(ctx));
        data.put("nextWakeDutyId", DutyQueueStore.getNextWakeDutyId(ctx));
        inst.notifyListeners("dutyQueueChanged", data);
    }

    public static void emitDutyAutoStartedFromNative(JSONObject duty) {
        StationTrackingPlugin inst = activeInstance;
        if (inst == null || duty == null) return;
        JSObject data = new JSObject();
        data.put("dutyJson", duty.toString());
        inst.notifyListeners("dutyAutoStarted", data);
    }

    @PluginMethod
    public void getPermissionsStatus(PluginCall call) {
        Context ctx = getContext();
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasBgLoc = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            hasBgLoc = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
        }
        boolean hasNotif = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            hasNotif = ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        }
        boolean dndAccess = checkDndAccess();
        boolean ignoringBattery = checkIgnoringBattery();
        boolean canInstall = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ctx.getPackageManager().canRequestPackageInstalls();

        JSObject res = new JSObject();
        res.put("locationGranted", hasFine || hasCoarse);
        res.put("locationFine", hasFine);
        res.put("locationBackground", hasBgLoc);
        res.put("notifications", hasNotif);
        res.put("ignoringBatteryOptimizations", ignoringBattery);
        res.put("dndAccess", dndAccess);
        res.put("canInstallPackages", canInstall);
        call.resolve(res);
    }

    @PluginMethod
    public void requestBackgroundLocation(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        boolean already = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (already) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        try {
            if (getActivity() != null && Build.VERSION.SDK_INT == Build.VERSION_CODES.Q) {
                ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.ACCESS_BACKGROUND_LOCATION }, 9012);
            } else {
                // Od Androida 11+ system wymaga otwarcia ekranu uprawnień aplikacji ("Lokalizacja -> Zezwalaj zawsze")
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + ctx.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            }
            JSObject res = new JSObject();
            res.put("opened", true);
            res.put("granted", false);
            call.resolve(res);
        } catch (Exception e) {
            JSObject res = new JSObject();
            res.put("opened", false);
            res.put("granted", false);
            call.resolve(res);
        }
    }

    @PluginMethod
    public void requestDndPolicyAccess(PluginCall call) {
        if (checkDndAccess()) {
            JSObject res = new JSObject();
            res.put("granted", true);
            res.put("opened", false);
            call.resolve(res);
            return;
        }
        boolean opened = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent i = new Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                opened = true;
            } catch (Exception ignored) {}
        }
        JSObject res = new JSObject();
        res.put("granted", checkDndAccess());
        res.put("opened", opened);
        call.resolve(res);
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

        Location svcLoc = StationTrackingService.getLastLocation();
        if (svcLoc != null && (now - svcLoc.getTime()) <= maximumAgeMs) {
            boolean acc = StationTrackingService.isLastLocationAccurate();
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

        Handler mainHandler = new Handler(Looper.getMainLooper());
        AtomicBoolean finished = new AtomicBoolean(false);
        final Location[] networkFallbackHolder = new Location[] { null };
        final LocationListener[] listenerRef = new LocationListener[2];

        Runnable cleanup = () -> {
            try { if (listenerRef[0] != null) lm.removeUpdates(listenerRef[0]); } catch (Exception ignored) {}
            try { if (listenerRef[1] != null) lm.removeUpdates(listenerRef[1]); } catch (Exception ignored) {}
        };

        Runnable timeoutRunnable = () -> {
            if (!finished.compareAndSet(false, true)) return;
            cleanup.run();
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
                cleanup.run();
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
                    cleanup.run();
                    JSObject res = locationToJsObject(loc, false);
                    res.put("ok", true);
                    call.resolve(res);
                } else {
                    networkFallbackHolder[0] = loc;
                    mainHandler.postDelayed(() -> {
                        if (!finished.compareAndSet(false, true)) return;
                        mainHandler.removeCallbacks(timeoutRunnable);
                        cleanup.run();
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
        String title = call.getString("title", "Stacja Alert");
        String body = call.getString("body", "");
        boolean critical = Boolean.TRUE.equals(call.getBoolean("criticalMode", StationTrackingService.isActiveCriticalMode()));
        Integer numId = call.getInt("numericId", StationTrackingService.NOTIFICATION_ID_ALERT);
        int notifId = (numId != null && numId > 0) ? numId : StationTrackingService.NOTIFICATION_ID_ALERT;
        try {
            StationTrackingService.postStationAlertNotification(ctx, title, body, notifId, critical);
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
        boolean critical = Boolean.TRUE.equals(call.getBoolean("criticalMode", StationTrackingService.isActiveCriticalMode()));
        boolean isDutyEnd = Boolean.TRUE.equals(call.getBoolean("isDutyEnd", false));
        try {
            StationTrackingService.postStationArrivalNotification(
                ctx, stationName, distKm != null ? distKm : 0.25, trainLabel, critical, isDutyEnd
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
        StationTtsSpeaker.checkAvailability(getContext(), (available, status) -> {
            JSObject res = new JSObject();
            res.put("available", available);
            res.put("status", status);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void openTtsInstall(PluginCall call) {
        boolean opened = StationTtsSpeaker.openInstallVoiceData(getContext());
        JSObject res = new JSObject();
        res.put("opened", opened);
        call.resolve(res);
    }

    @PluginMethod
    public void speakApproachTest(PluginCall call) {
        String stationName = call.getString("stationName", "Stacja Testowa");
        Integer delayObj = call.getInt("delayMs", (int) StationTrackingService.TTS_DELAY_AFTER_APPROACH_CHIME_MS);
        boolean critical = Boolean.TRUE.equals(call.getBoolean("criticalMode", StationTrackingService.isActiveCriticalMode()));
        long delayMs = delayObj != null ? Math.max(0L, delayObj.longValue()) : StationTrackingService.TTS_DELAY_AFTER_APPROACH_CHIME_MS;
        StationTtsSpeaker.speakApproachAfterChime(getContext(), stationName, delayMs, critical);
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
        String trainNumber = call.getString("trainNumber", "");
        String operatingDate = call.getString("operatingDate", "");
        String fromStation = call.getString("fromStation", "");
        String toStation = call.getString("toStation", "");
        boolean toIsTerminal = Boolean.TRUE.equals(call.getBoolean("toStationIsTerminal", true));
        Long toPlannedArrMs = call.getLong("toStationPlannedArrivalMs", 0L);
        boolean alertsEnabled = Boolean.TRUE.equals(call.getBoolean("alertsEnabled", true));
        boolean ttsEnabled = Boolean.TRUE.equals(call.getBoolean("ttsEnabled", true));
        boolean criticalMode = Boolean.TRUE.equals(call.getBoolean("criticalMode", true));
        JSArray stopsArr = call.getArray("stops");
        String stopsJson = stopsArr != null ? stopsArr.toString() : "[]";

        Intent intent = new Intent(ctx, StationTrackingService.class);
        intent.setAction(StationTrackingService.ACTION_START);
        intent.putExtra(StationTrackingService.EXTRA_TRAIN_LABEL, trainLabel);
        intent.putExtra(StationTrackingService.EXTRA_TRAIN_KEY, trainKey);
        intent.putExtra(StationTrackingService.EXTRA_TRAIN_NUMBER, trainNumber);
        intent.putExtra(StationTrackingService.EXTRA_OPERATING_DATE, operatingDate);
        intent.putExtra(StationTrackingService.EXTRA_FROM_STATION, fromStation);
        intent.putExtra(StationTrackingService.EXTRA_TO_STATION, toStation);
        intent.putExtra(StationTrackingService.EXTRA_TO_IS_TERMINAL, toIsTerminal);
        intent.putExtra(StationTrackingService.EXTRA_TO_PLANNED_ARR_MS, toPlannedArrMs != null ? toPlannedArrMs : 0L);
        intent.putExtra(StationTrackingService.EXTRA_STOPS_JSON, stopsJson);
        intent.putExtra(StationTrackingService.EXTRA_ALERTS_ENABLED, alertsEnabled);
        intent.putExtra(StationTrackingService.EXTRA_TTS_ENABLED, ttsEnabled);
        intent.putExtra(StationTrackingService.EXTRA_CRITICAL_MODE, criticalMode);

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
        StationTrackingService.requestStopNow(getContext());
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    @PluginMethod
    public void setAlertsEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        if (!StationTrackingService.isRunning()) {
            call.resolve();
            return;
        }
        try {
            Intent intent = new Intent(getContext(), StationTrackingService.class);
            intent.setAction(StationTrackingService.ACTION_UPDATE_ALERTS);
            intent.putExtra(StationTrackingService.EXTRA_ALERTS_ENABLED, enabled);
            getContext().startService(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void setTtsEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        if (!StationTrackingService.isRunning()) {
            if (!enabled) StationTtsSpeaker.cancelPending();
            call.resolve();
            return;
        }
        try {
            Intent intent = new Intent(getContext(), StationTrackingService.class);
            intent.setAction(StationTrackingService.ACTION_UPDATE_TTS);
            intent.putExtra(StationTrackingService.EXTRA_TTS_ENABLED, enabled);
            getContext().startService(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void setCriticalMode(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        if (!StationTrackingService.isRunning()) {
            call.resolve();
            return;
        }
        try {
            Intent intent = new Intent(getContext(), StationTrackingService.class);
            intent.setAction(StationTrackingService.ACTION_UPDATE_CRITICAL);
            intent.putExtra(StationTrackingService.EXTRA_CRITICAL_MODE, enabled);
            getContext().startService(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void markStationAlerted(PluginCall call) {
        if (!StationTrackingService.isRunning()) {
            call.resolve();
            return;
        }
        String alertKey = call.getString("alertKey", "");
        if (alertKey != null && !alertKey.isEmpty()) {
            try {
                Intent intent = new Intent(getContext(), StationTrackingService.class);
                intent.setAction(StationTrackingService.ACTION_MARK_ALERTED);
                intent.putExtra(StationTrackingService.EXTRA_ALERT_KEY, alertKey);
                getContext().startService(intent);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void clearCompletedDuty(PluginCall call) {
        StationTrackingService.clearLastCompletedDuty();
        call.resolve();
    }

    @PluginMethod
    public void peekNativeLogs(PluginCall call) {
        int maxItems = call.getInt("maxItems", 100);
        BetaLogStore.PeekResult res = BetaLogStore.peek(getContext(), maxItems);
        JSObject out = new JSObject();
        try {
            out.put("entries", new JSArray(res.entries.toString()));
        } catch (Exception e) {
            out.put("entries", new JSArray());
        }
        out.put("count", res.count);
        out.put("totalBuffered", res.totalBuffered);
        out.put("androidSdk", BetaLogStore.getAndroidSdk());
        out.put("deviceModel", BetaLogStore.getDeviceModel());
        call.resolve(out);
    }

    @PluginMethod
    public void ackNativeLogs(PluginCall call) {
        int count = call.getInt("count", 0);
        int remaining = BetaLogStore.ack(getContext(), count);
        JSObject out = new JSObject();
        out.put("remaining", remaining);
        call.resolve(out);
    }

    @PluginMethod
    public void clearNativeLogs(PluginCall call) {
        BetaLogStore.clear(getContext());
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context ctx = getContext();
        boolean hasFine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        JSObject res = new JSObject();
        res.put("running", StationTrackingService.isRunning());
        res.put("trainKey", StationTrackingService.getActiveTrainKey());
        res.put("trainLabel", StationTrackingService.getActiveTrainLabel());
        res.put("fromStation", StationTrackingService.getActiveFromStation());
        res.put("toStation", StationTrackingService.getActiveToStation());
        res.put("alertsEnabled", StationTrackingService.isActiveAlertsEnabled());
        res.put("ttsEnabled", StationTrackingService.isActiveTtsEnabled());
        res.put("criticalMode", StationTrackingService.isActiveCriticalMode());
        res.put("ignoringBatteryOptimizations", checkIgnoringBattery());
        res.put("dndAccess", checkDndAccess());
        res.put("hasLocationPermission", hasFine || hasCoarse);
        res.put("lastCompletedDutyKey", StationTrackingService.getLastCompletedDutyKey());
        res.put("lastCompletedDutyToStation", StationTrackingService.getLastCompletedDutyToStation());
        res.put("lastCompletedDutyReason", StationTrackingService.getLastCompletedDutyReason());
        res.put("lastCompletedDutyAtMs", StationTrackingService.getLastCompletedDutyAtMs());
        Location last = StationTrackingService.getLastLocation();
        if (last != null) {
            res.put("lastLocation", locationToJsObject(last, StationTrackingService.isLastLocationAccurate()));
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

    @PluginMethod
    public void getDutyQueue(PluginCall call) {
        Context ctx = getContext();
        JSObject res = new JSObject();
        res.put("queueJson", DutyQueueStore.getQueue(ctx).toString());
        res.put("wakeLeadMin", DutyQueueStore.getWakeLeadMin(ctx));
        res.put("smartDelaySleep", DutyQueueStore.isSmartDelaySleepEnabled(ctx));
        res.put("nextWakeAtMs", DutyQueueStore.getNextWakeAtMs(ctx));
        res.put("nextWakeDutyId", DutyQueueStore.getNextWakeDutyId(ctx));
        JSONObject lastAuto = DutyQueueStore.getLastAutoStarted(ctx);
        res.put("lastAutoStartedJson", lastAuto != null ? lastAuto.toString() : "");
        call.resolve(res);
    }

    @PluginMethod
    public void setDutyQueue(PluginCall call) {
        Context ctx = getContext();
        String queueJson = call.getString("queueJson", "[]");
        boolean scheduleStandby = call.getBoolean("scheduleStandby", false);
        try {
            JSONArray arr = new JSONArray(queueJson != null ? queueJson : "[]");
            DutyQueueStore.setQueue(ctx, arr);
            long wakeAtMs = DutyQueueStore.getNextWakeAtMs(ctx);
            if (arr.length() == 0) {
                DutyWakeReceiver.cancelScheduledWakeup(ctx);
                wakeAtMs = 0L;
            } else if (!StationTrackingService.isRunning() && (scheduleStandby || wakeAtMs > 0L)) {
                wakeAtMs = DutyWakeReceiver.scheduleNextWakeup(ctx, 0L, null, false);
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("count", arr.length());
            res.put("nextWakeAtMs", wakeAtMs);
            call.resolve(res);
        } catch (Exception e) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("error", String.valueOf(e.getMessage()));
            call.resolve(res);
        }
    }

    @PluginMethod
    public void setQueuePrefs(PluginCall call) {
        Context ctx = getContext();
        Integer leadMin = call.getInt("wakeLeadMin");
        Boolean smartDelay = call.getBoolean("smartDelaySleep");
        if (leadMin != null) {
            DutyQueueStore.setWakeLeadMin(ctx, leadMin);
        }
        if (smartDelay != null) {
            DutyQueueStore.setSmartDelaySleepEnabled(ctx, smartDelay);
        }
        long wakeAtMs = DutyQueueStore.getNextWakeAtMs(ctx);
        if (!StationTrackingService.isRunning() && wakeAtMs > 0L && DutyQueueStore.peekNext(ctx) != null) {
            wakeAtMs = DutyWakeReceiver.scheduleNextWakeup(ctx, 0L, null, false);
        }
        JSObject res = new JSObject();
        res.put("wakeLeadMin", DutyQueueStore.getWakeLeadMin(ctx));
        res.put("smartDelaySleep", DutyQueueStore.isSmartDelaySleepEnabled(ctx));
        res.put("nextWakeAtMs", wakeAtMs);
        call.resolve(res);
    }

    @PluginMethod
    public void wakeNextDutyNow(PluginCall call) {
        Context ctx = getContext();
        boolean started = DutyWakeReceiver.startNextDutyFromQueue(ctx, false);
        JSObject res = new JSObject();
        res.put("started", started);
        call.resolve(res);
    }

    @PluginMethod
    public void clearDutyQueue(PluginCall call) {
        Context ctx = getContext();
        DutyQueueStore.clearQueue(ctx);
        DutyWakeReceiver.cancelScheduledWakeup(ctx);
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void clearLastAutoStarted(PluginCall call) {
        DutyQueueStore.clearLastAutoStarted(getContext());
        call.resolve();
    }

    private boolean checkIgnoringBattery() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    private boolean checkDndAccess() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.isNotificationPolicyAccessGranted();
        } catch (Exception e) {
            return false;
        }
    }
}
