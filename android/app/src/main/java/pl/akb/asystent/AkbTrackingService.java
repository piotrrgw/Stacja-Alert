package pl.akb.asystent;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Natywna usługa pierwszoplanowa (Foreground Service typu location) dla aplikacji AKB APK.
 * Utrzymuje stabilny odbiór GPS, najwyższy priorytet powiadomień (również na ekranie blokady),
 * 3-krotny gong zbliżania (ding-dong x3) z opcjonalnym lektorem TTS oraz osobny gong wjazdu
 * na stację w obrębie 500 m od punktu stacji.
 */
public class AkbTrackingService extends Service {

    public static final String ACTION_START = "pl.akb.asystent.TRACKING_START";
    public static final String ACTION_STOP = "pl.akb.asystent.TRACKING_STOP";
    public static final String ACTION_STOP_FROM_NOTIF = "pl.akb.asystent.TRACKING_STOP_NOTIF";
    public static final String ACTION_UPDATE_ALERTS = "pl.akb.asystent.TRACKING_UPDATE_ALERTS";
    public static final String ACTION_UPDATE_TTS = "pl.akb.asystent.TRACKING_UPDATE_TTS";
    public static final String ACTION_MARK_ALERTED = "pl.akb.asystent.TRACKING_MARK_ALERTED";

    public static final String EXTRA_TRAIN_LABEL = "trainLabel";
    public static final String EXTRA_TRAIN_KEY = "trainKey";
    public static final String EXTRA_STOPS_JSON = "stopsJson";
    public static final String EXTRA_ALERTS_ENABLED = "alertsEnabled";
    public static final String EXTRA_TTS_ENABLED = "ttsEnabled";
    public static final String EXTRA_ALERT_KEY = "alertKey";

    // Kanały powiadomień najwyższego priorytetu
    private static final String LEGACY_CHANNEL_TRACKING_ID = "akb_tracking_service_v1";
    private static final String LEGACY_CHANNEL_ALERT_ID = "akb_station_alerts_v1";
    public static final String CHANNEL_TRACKING_ID = "akb_tracking_service_v2";
    public static final String CHANNEL_ALERT_ID = "akb_station_alerts_v2";
    public static final String CHANNEL_ARRIVAL_ID = "akb_station_arrival_v1";

    private static final int NOTIFICATION_ID_TRACKING = 42001;
    public static final int NOTIFICATION_ID_ALERT = 42002;
    public static final int NOTIFICATION_ID_ARRIVAL = 42003;
    private static final double STATION_PROXIMITY_KM = 0.85;
    private static final double STATION_ARRIVAL_KM = 0.50; // 500 m — osobny gong wjazdu na stację
    private static final double KM_PER_DEG = 111.32;
    private static final long MAX_WAKELOCK_MS = 12L * 60L * 60L * 1000L; // max 12 h służby
    public static final long TTS_DELAY_AFTER_APPROACH_CHIME_MS = 2700L;

    private static volatile boolean running = false;
    private static volatile String activeTrainKey = "";
    private static volatile String activeTrainLabel = "";
    private static volatile boolean activeAlertsEnabled = false;
    private static volatile boolean activeTtsEnabled = true;
    private static volatile Location lastKnownFix = null;
    private static volatile boolean lastKnownFixAccurate = false;

    public static boolean isRunning() {
        return running;
    }

    public static String getActiveTrainKey() {
        return activeTrainKey;
    }

    public static String getActiveTrainLabel() {
        return activeTrainLabel;
    }

    public static boolean isActiveAlertsEnabled() {
        return activeAlertsEnabled;
    }

    public static boolean isActiveTtsEnabled() {
        return activeTtsEnabled;
    }

    public static Location getLastLocation() {
        return lastKnownFix;
    }

    public static boolean isLastLocationAccurate() {
        return lastKnownFixAccurate;
    }

    public static Uri getAlertSoundUri(Context ctx) {
        return Uri.parse(
            ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + ctx.getPackageName() + "/" + R.raw.akb_ding_dong_3x
        );
    }

    public static Uri getArrivalSoundUri(Context ctx) {
        return Uri.parse(
            ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + ctx.getPackageName() + "/" + R.raw.akb_station_arrival
        );
    }

    public static void ensureChannels(Context ctx) {
        if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        // Usuń stare kanały v1, aby w ustawieniach Androida nie było duplikatów ze starym dźwiękiem / priorytetem
        try { nm.deleteNotificationChannel(LEGACY_CHANNEL_TRACKING_ID); } catch (Exception ignored) {}
        try { nm.deleteNotificationChannel(LEGACY_CHANNEL_ALERT_ID); } catch (Exception ignored) {}

        // 1. Kanał śledzenia GPS — najwyższy priorytet (IMPORTANCE_HIGH -> ekran blokady i góra paska),
        //    ale bez dźwięku i wibracji przy aktualizacjach odległości co kilka sekund.
        NotificationChannel trackCh = new NotificationChannel(
            CHANNEL_TRACKING_ID,
            "Śledzenie trasy pociągu (GPS w tle)",
            NotificationManager.IMPORTANCE_HIGH
        );
        trackCh.setDescription("Wyświetla bieżącą pozycję pociągu między stacjami na pasku powiadomień i ekranie blokady.");
        trackCh.setSound(null, null);
        trackCh.enableVibration(false);
        trackCh.setShowBadge(false);
        trackCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(trackCh);

        AudioAttributes sonificationAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();

        // 2. Kanał alarmu zbliżania do stacji — najwyższy priorytet + 3-krotny gong PKP (ding-dong x3)
        NotificationChannel alertCh = new NotificationChannel(
            CHANNEL_ALERT_ID,
            "Alarmy zbliżania do stacji (Ding-Dong 3x)",
            NotificationManager.IMPORTANCE_HIGH
        );
        alertCh.setDescription("Głośne powiadomienia z 3-krotnym gongiem kolejowym o zbliżaniu się pociągu do postoju.");
        alertCh.enableVibration(true);
        alertCh.setVibrationPattern(new long[] { 0, 350, 150, 350, 150, 350 });
        alertCh.enableLights(true);
        alertCh.setLightColor(Color.parseColor("#10b981"));
        alertCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        try { alertCh.setBypassDnd(true); } catch (Exception ignored) {}
        alertCh.setSound(getAlertSoundUri(ctx), sonificationAttrs);
        nm.createNotificationChannel(alertCh);

        // 3. Kanał wjazdu na stację (<= 500 m) — najwyższy priorytet + odrębny ciepły gong przyjazdowy
        NotificationChannel arrivalCh = new NotificationChannel(
            CHANNEL_ARRIVAL_ID,
            "Wjazd na stację (500 m)",
            NotificationManager.IMPORTANCE_HIGH
        );
        arrivalCh.setDescription("Odrębny sygnał dźwiękowy po wjeździe w obręb 500 m od punktu stacji.");
        arrivalCh.enableVibration(true);
        arrivalCh.setVibrationPattern(new long[] { 0, 220, 120, 220 });
        arrivalCh.enableLights(true);
        arrivalCh.setLightColor(Color.parseColor("#38bdf8"));
        arrivalCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        try { arrivalCh.setBypassDnd(true); } catch (Exception ignored) {}
        arrivalCh.setSound(getArrivalSoundUri(ctx), sonificationAttrs);
        nm.createNotificationChannel(arrivalCh);
    }

    public static PendingIntent createOpenAppPendingIntent(Context ctx) {
        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(ctx, 1001, openIntent, flags);
    }

    public static void postStationAlertNotification(Context ctx, String title, String body, int notifId) {
        if (ctx == null) return;
        ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        Uri customSound = getAlertSoundUri(ctx);
        Notification notif = new NotificationCompat.Builder(ctx, CHANNEL_ALERT_ID)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#10b981"))
            .setContentTitle(title != null && !title.isEmpty() ? title : "Asystent Kas Biletowych")
            .setContentText(body != null ? body : "")
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body != null ? body : ""))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(customSound)
            .setVibrate(new long[] { 0, 350, 150, 350, 150, 350 })
            .setLights(Color.parseColor("#10b981"), 600, 400)
            .setAutoCancel(true)
            .setContentIntent(createOpenAppPendingIntent(ctx))
            .build();

        nm.notify(notifId, notif);
    }

    public static void postStationArrivalNotification(Context ctx, String stationName, double distanceKm, String trainLbl) {
        if (ctx == null) return;
        ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        int meters = Math.max(0, (int) Math.round(distanceKm * 1000.0));
        String title = "Wjazd na stację: " + stationName;
        String body = String.format(
            Locale.forLanguageTag("pl"),
            "Jesteś w obrębie stacji (~%d m) • %s",
            meters,
            trainLbl != null && !trainLbl.isEmpty() ? trainLbl : "Pociąg PKP IC"
        );

        Uri arrivalSound = getArrivalSoundUri(ctx);
        Notification notif = new NotificationCompat.Builder(ctx, CHANNEL_ARRIVAL_ID)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#38bdf8"))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(arrivalSound)
            .setVibrate(new long[] { 0, 220, 120, 220 })
            .setLights(Color.parseColor("#38bdf8"), 500, 300)
            .setAutoCancel(true)
            .setContentIntent(createOpenAppPendingIntent(ctx))
            .build();

        nm.notify(NOTIFICATION_ID_ARRIVAL, notif);
    }

    private static class StopPoint {
        final String name;
        final double lat;
        final double lng;

        StopPoint(String name, double lat, double lng) {
            this.name = name;
            this.lat = lat;
            this.lng = lng;
        }
    }

    private LocationManager locationManager;
    private PowerManager.WakeLock wakeLock;
    private boolean gpsRegistered = false;

    private String trainLabel = "Pociąg PKP IC";
    private String trainKey = "TRAIN";
    private boolean alertsEnabled = false;
    private boolean ttsEnabled = true;
    private final List<StopPoint> stops = new ArrayList<>();
    private final Set<String> alertedStations = new HashSet<>();
    private final Set<String> arrivedStations = new HashSet<>();
    private boolean initialFixProcessed = false;

    private double lastFixLat = Double.NaN;
    private double lastFixLng = Double.NaN;
    private long lastFixTimeMs = 0L;
    private long lastGpsProviderFixMs = 0L;
    private String lastNotifSignature = "";

    private final LocationListener gpsListener = new LocationListener() {
        @Override
        public void onLocationChanged(Location location) {
            if (location == null) return;
            lastGpsProviderFixMs = System.currentTimeMillis();
            handleNativeLocation(location, true);
        }

        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) {}

        @Override
        public void onProviderEnabled(String provider) {}

        @Override
        public void onProviderDisabled(String provider) {}
    };

    private final LocationListener networkListener = new LocationListener() {
        @Override
        public void onLocationChanged(Location location) {
            if (location == null) return;
            // Jeśli mamy świeży fix z satelitów GPS (< 18 s), nie nadpisuj mniej dokładnym BTS/Wi-Fi
            if (System.currentTimeMillis() - lastGpsProviderFixMs < 18000L) {
                return;
            }
            handleNativeLocation(location, false);
        }

        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) {}

        @Override
        public void onProviderEnabled(String provider) {}

        @Override
        public void onProviderDisabled(String provider) {}
    };

    @Override
    public void onCreate() {
        super.onCreate();
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        ensureChannels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopTrackingAndSelf(false);
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP.equals(action) || ACTION_STOP_FROM_NOTIF.equals(action)) {
            boolean fromNotif = ACTION_STOP_FROM_NOTIF.equals(action);
            stopTrackingAndSelf(fromNotif);
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE_ALERTS.equals(action)) {
            alertsEnabled = intent.getBooleanExtra(EXTRA_ALERTS_ENABLED, alertsEnabled);
            activeAlertsEnabled = alertsEnabled;
            if (!alertsEnabled) {
                cancelStationAlertNotification();
                cancelStationArrivalNotification();
                AkbTtsSpeaker.cancelPending();
            } else if (ttsEnabled) {
                AkbTtsSpeaker.warmup(this);
            }
            if (running && lastKnownFix != null) {
                handleNativeLocation(lastKnownFix, lastKnownFixAccurate);
            } else if (running) {
                String def = buildDefaultStatusText();
                updateTrackingNotification(buildTrackingTitle(""), def, def);
            }
            return START_STICKY;
        }

        if (ACTION_UPDATE_TTS.equals(action)) {
            ttsEnabled = intent.getBooleanExtra(EXTRA_TTS_ENABLED, ttsEnabled);
            activeTtsEnabled = ttsEnabled;
            if (!ttsEnabled) {
                AkbTtsSpeaker.cancelPending();
            } else if (alertsEnabled) {
                AkbTtsSpeaker.warmup(this);
            }
            return START_STICKY;
        }

        if (ACTION_MARK_ALERTED.equals(action)) {
            String key = intent.getStringExtra(EXTRA_ALERT_KEY);
            if (key != null && !key.isEmpty()) {
                alertedStations.add(key);
            }
            return START_STICKY;
        }

        // ACTION_START
        String nextLabel = intent.getStringExtra(EXTRA_TRAIN_LABEL);
        String nextKey = intent.getStringExtra(EXTRA_TRAIN_KEY);
        String stopsJson = intent.getStringExtra(EXTRA_STOPS_JSON);
        boolean nextAlerts = intent.getBooleanExtra(EXTRA_ALERTS_ENABLED, false);
        boolean nextTts = intent.getBooleanExtra(EXTRA_TTS_ENABLED, activeTtsEnabled);

        if (nextLabel != null && !nextLabel.trim().isEmpty()) {
            trainLabel = nextLabel.trim();
        }
        String cleanNextKey = (nextKey != null && !nextKey.trim().isEmpty()) ? nextKey.trim() : "TRAIN";
        boolean sameTrain = running && cleanNextKey.equals(trainKey);
        if (!cleanNextKey.equals(trainKey)) {
            trainKey = cleanNextKey;
            alertedStations.clear();
            arrivedStations.clear();
            initialFixProcessed = false;
            lastFixLat = Double.NaN;
            lastFixLng = Double.NaN;
            lastFixTimeMs = 0L;
        }
        alertsEnabled = nextAlerts;
        ttsEnabled = nextTts;
        parseStops(stopsJson);

        running = true;
        activeTrainKey = trainKey;
        activeTrainLabel = trainLabel;
        activeAlertsEnabled = alertsEnabled;
        activeTtsEnabled = ttsEnabled;

        if (alertsEnabled && ttsEnabled) {
            AkbTtsSpeaker.warmup(this);
        }

        if (!sameTrain || lastKnownFix == null) {
            String def = buildDefaultStatusText();
            startForegroundSafely(buildTrackingNotification(buildTrackingTitle(""), def, def));
        }
        acquireWakeLockSafely();
        startLocationUpdates();

        // Jeśli wracamy np. z history.html i mamy świeży fix GPS, natychmiast prześlij go do WebView
        if (lastKnownFix != null && (System.currentTimeMillis() - lastKnownFix.getTime()) < 60000L) {
            handleNativeLocation(lastKnownFix, lastKnownFixAccurate);
        }

        return START_STICKY;
    }

    private void startForegroundSafely(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID_TRACKING, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIFICATION_ID_TRACKING, notification);
        }
    }

    private void acquireWakeLockSafely() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AKB:TrainTrackingWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(MAX_WAKELOCK_MS);
            }
        } catch (Exception ignored) {}
    }

    private void releaseWakeLockSafely() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void startLocationUpdates() {
        if (locationManager == null || gpsRegistered) return;
        boolean hasFine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!hasFine && !hasCoarse) {
            stopTrackingAndSelf(true);
            return;
        }

        try {
            if (hasFine && locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                locationManager.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER,
                    4000L,
                    15.0f,
                    gpsListener,
                    Looper.getMainLooper()
                );
            }
        } catch (Exception ignored) {}

        try {
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                locationManager.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER,
                    10000L,
                    50.0f,
                    networkListener,
                    Looper.getMainLooper()
                );
            }
        } catch (Exception ignored) {}

        gpsRegistered = true;

        // Natychmiastowy szybki odczyt ostatniej znanej lokalizacji, jeśli jest świeża (< 45 s)
        try {
            Location last = hasFine ? locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER) : null;
            if (last == null) {
                last = locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
            }
            if (last != null && (System.currentTimeMillis() - last.getTime()) < 45000L) {
                handleNativeLocation(last, LocationManager.GPS_PROVIDER.equals(last.getProvider()));
            }
        } catch (Exception ignored) {}
    }

    private void stopLocationUpdates() {
        if (locationManager != null && gpsRegistered) {
            try { locationManager.removeUpdates(gpsListener); } catch (Exception ignored) {}
            try { locationManager.removeUpdates(networkListener); } catch (Exception ignored) {}
        }
        gpsRegistered = false;
    }

    private void stopTrackingAndSelf(boolean notifyJsStopped) {
        running = false;
        activeTrainKey = "";
        activeTrainLabel = "";
        activeAlertsEnabled = false;
        lastNotifSignature = "";
        initialFixProcessed = false;
        stopLocationUpdates();
        releaseWakeLockSafely();
        AkbTtsSpeaker.cancelPending();
        cancelStationAlertNotification();
        cancelStationArrivalNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        if (notifyJsStopped) {
            AkbBackgroundTrackingPlugin.emitTrackingStoppedFromService();
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = false;
        activeTrainKey = "";
        activeTrainLabel = "";
        activeAlertsEnabled = false;
        initialFixProcessed = false;
        stopLocationUpdates();
        releaseWakeLockSafely();
        AkbTtsSpeaker.cancelPending();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void parseStops(String stopsJson) {
        stops.clear();
        if (stopsJson == null || stopsJson.isEmpty()) return;
        try {
            JSONArray arr = new JSONArray(stopsJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String name = obj.optString("name", "").trim();
                double lat = obj.optDouble("lat", Double.NaN);
                double lng = obj.optDouble("lng", Double.NaN);
                if (!name.isEmpty() && !Double.isNaN(lat) && !Double.isNaN(lng)) {
                    stops.add(new StopPoint(name, lat, lng));
                }
            }
        } catch (Exception ignored) {}
    }

    private void handleNativeLocation(Location loc, boolean isAccurate) {
        if (!running) return;
        lastKnownFix = loc;
        lastKnownFixAccurate = isAccurate;

        double userLat = loc.getLatitude();
        double userLng = loc.getLongitude();

        // 1. Przekaż aktualną pozycję z powrotem do WebView (utrzymuje żywą tabelę i prędkościomierz)
        AkbBackgroundTrackingPlugin.emitLocationFromService(loc, isAccurate);

        String speedSuffix = "";
        if (loc.hasSpeed() && loc.getSpeed() >= 0.8f) {
            int kmh = Math.round(loc.getSpeed() * 3.6f);
            if (kmh >= 2 && kmh <= 320) {
                speedSuffix = " • " + kmh + " km/h";
            }
        }
        String title = buildTrackingTitle(speedSuffix);

        if (stops.isEmpty()) {
            String msg = "Aktywny GPS w tle" + (alertsEnabled ? " • Alarm WŁ." : "");
            updateTrackingNotification(title, msg, msg);
            saveLastFix(userLat, userLng);
            return;
        }

        // 2. Znajdź najbliższą stację
        int closestIdx = -1;
        double minDist = Double.POSITIVE_INFINITY;
        double[] dists = new double[stops.size()];

        for (int i = 0; i < stops.size(); i++) {
            StopPoint sp = stops.get(i);
            double d = distanceKm(userLat, userLng, sp.lat, sp.lng);
            dists[i] = d;
            if (d < minDist) {
                minDist = d;
                closestIdx = i;
            }
        }

        if (closestIdx < 0) {
            saveLastFix(userLat, userLng);
            return;
        }

        // Ochrona stacji początkowej: jeśli w momencie włączenia śledzenia GPS już stoimy w obrębie 500 m
        // od stacji, oznaczamy ją jako już odwiedzoną, aby nie grać fałszywego gongu przyjazdowego przed odjazdem.
        boolean wasInitialFix = !initialFixProcessed;
        initialFixProcessed = true;
        if (wasInitialFix && minDist <= STATION_ARRIVAL_KM) {
            String initArrivalKey = trainKey + "_" + stops.get(closestIdx).name.toUpperCase(Locale.ROOT).trim();
            arrivedStations.add(initArrivalKey);
        }

        Locale plLocale = Locale.forLanguageTag("pl");

        // 3. Postój / wjazd w obrębie stacji (<= 0.85 km)
        if (minDist <= STATION_PROXIMITY_KM || stops.size() < 2) {
            StopPoint st = stops.get(closestIdx);
            cancelStationAlertNotification();

            // Osobny gong wjazdu na stację w obrębie 500 m (<= 0.50 km, pod tym samym przełącznikiem alarmu, bez TTS)
            if (alertsEnabled && minDist <= STATION_ARRIVAL_KM) {
                String arrivalKey = trainKey + "_" + st.name.toUpperCase(Locale.ROOT).trim();
                if (!arrivedStations.contains(arrivalKey)) {
                    arrivedStations.add(arrivalKey);
                    AkbTtsSpeaker.cancelPending();
                    postStationArrivalNotification(this, st.name, minDist, trainLabel);
                    AkbBackgroundTrackingPlugin.emitStationArrivalFromService(st.name, minDist, arrivalKey);
                }
            }

            String shortText;
            String bigText;
            if (closestIdx + 1 < stops.size()) {
                StopPoint nextStop = stops.get(closestIdx + 1);
                double nextDist = dists[closestIdx + 1];
                shortText = String.format(
                    plLocale,
                    "Na stacji: %s (%.1f km) • Następna: %s (%.1f km)",
                    st.name, minDist, nextStop.name, nextDist
                );
                bigText = String.format(
                    plLocale,
                    "Na stacji: %s (%.1f km)\nNastępna stacja: %s (%.1f km)",
                    st.name, minDist, nextStop.name, nextDist
                );
            } else {
                shortText = String.format(
                    plLocale,
                    "Na stacji końcowej: %s (%.1f km)",
                    st.name, minDist
                );
                bigText = shortText;
            }
            updateTrackingNotification(title, shortText, bigText);
            saveLastFix(userLat, userLng);
            return;
        }

        // Wyjechaliśmy poza strefę stacji (> 0.85 km) — usuń stare powiadomienie wjazdu 500 m
        cancelStationArrivalNotification();

        // 4. Szlak pomiędzy stacjami — ta sama projekcja geometryczna co w web/js/index.js
        double cosLat = Math.cos(Math.toRadians(userLat));
        double moveUx = Double.NaN;
        double moveUy = Double.NaN;

        if (loc.hasBearing() && (!loc.hasSpeed() || loc.getSpeed() > 1.2f)) {
            double rad = Math.toRadians(loc.getBearing());
            moveUx = Math.sin(rad);
            moveUy = Math.cos(rad);
        } else if (!Double.isNaN(lastFixLat) && (System.currentTimeMillis() - lastFixTimeMs) < 10L * 60L * 1000L) {
            double dxKm = (userLng - lastFixLng) * KM_PER_DEG * cosLat;
            double dyKm = (userLat - lastFixLat) * KM_PER_DEG;
            double movedKm = Math.sqrt(dxKm * dxKm + dyKm * dyKm);
            if (movedKm >= 0.15) {
                moveUx = dxKm / movedKm;
                moveUy = dyKm / movedKm;
            }
        }

        int bestSegIdx = 0;
        double bestScore = Double.POSITIVE_INFINITY;

        for (int k = 0; k < stops.size() - 1; k++) {
            StopPoint a = stops.get(k);
            StopPoint b = stops.get(k + 1);

            double ax = (a.lng - userLng) * KM_PER_DEG * cosLat;
            double ay = (a.lat - userLat) * KM_PER_DEG;
            double bx = (b.lng - userLng) * KM_PER_DEG * cosLat;
            double by = (b.lat - userLat) * KM_PER_DEG;

            double vx = bx - ax;
            double vy = by - ay;
            double l2 = vx * vx + vy * vy;
            double l = Math.sqrt(l2);

            double t = l2 > 0.0001 ? (((-ax) * vx + (-ay) * vy) / l2) : 0.0;
            double tc = Math.max(0.0, Math.min(1.0, t));
            double qx = ax + tc * vx;
            double qy = ay + tc * vy;
            double dPerp = Math.sqrt(qx * qx + qy * qy);

            double dAB = distanceKm(a.lat, a.lng, b.lat, b.lng);
            double dEllipse = Math.max(0.0, dists[k] + dists[k + 1] - dAB);
            double dLongOut = t < 0.0 ? (-t * l) : (t > 1.0 ? ((t - 1.0) * l) : 0.0);

            double headingPenalty = 0.0;
            if (!Double.isNaN(moveUx) && !Double.isNaN(moveUy)) {
                double distB = Math.sqrt(bx * bx + by * by);
                double distA = Math.sqrt(ax * ax + ay * ay);
                if (distB > 0.1) {
                    double cosToB = (moveUx * bx + moveUy * by) / distB;
                    double cosFromA = distA > 0.1 ? ((moveUx * (-ax) + moveUy * (-ay)) / distA) : 0.0;
                    if (dists[k + 1] < 3.5 && cosToB > 0.3) headingPenalty -= 1.5 * cosToB;
                    if (dists[k] < 3.5 && cosFromA < -0.3) headingPenalty += 2.0 * (-cosFromA);
                }
            } else if (dists[k] < 1.8 && k == closestIdx) {
                headingPenalty += 0.9;
            }

            double score = dPerp + 0.75 * dEllipse + 1.25 * dLongOut + headingPenalty;
            if (score < bestScore) {
                bestScore = score;
                bestSegIdx = k;
            }
        }

        StopPoint segStart = stops.get(bestSegIdx);
        StopPoint segEnd = stops.get(bestSegIdx + 1);
        double segStartDist = dists[bestSegIdx];
        double segEndDist = dists[bestSegIdx + 1];

        // 5. Aktualizacja stałego paska powiadomień i ekranu blokady
        String shortText = String.format(
            plLocale,
            "Odjechałeś: %s (%.1f km) • Następna: %s (%.1f km)",
            segStart.name, segStartDist, segEnd.name, segEndDist
        );
        String bigText = String.format(
            plLocale,
            "Odjechałeś ze stacji: %s (%.1f km)\nNastępna stacja: %s (%.1f km)",
            segStart.name, segStartDist, segEnd.name, segEndDist
        );
        updateTrackingNotification(title, shortText, bigText);

        // 6. Natywny alarm zbliżania do stacji: 3-krotny gong PKP + opcjonalny lektor TTS po wybrzmieniu gongu
        double distBetween = distanceKm(segStart.lat, segStart.lng, segEnd.lat, segEnd.lng);
        double approachThresholdKm = Math.min(5.0, distBetween * 0.5);

        if (alertsEnabled && segEndDist <= approachThresholdKm && segEndDist > STATION_PROXIMITY_KM) {
            String alertKey = trainKey + "_" + segEnd.name.toUpperCase(Locale.ROOT).trim();
            if (!alertedStations.contains(alertKey)) {
                alertedStations.add(alertKey);
                String alertTitle = "Zbliżasz się do stacji: " + segEnd.name;
                String alertBody = String.format(
                    plLocale,
                    "Odległość: ~%.1f km (%s). Wygłoś komunikat pożegnalny.",
                    segEndDist,
                    trainLabel
                );
                postStationAlertNotification(this, alertTitle, alertBody, NOTIFICATION_ID_ALERT);
                if (ttsEnabled) {
                    AkbTtsSpeaker.speakApproachAfterChime(this, segEnd.name, TTS_DELAY_AFTER_APPROACH_CHIME_MS);
                }
                AkbBackgroundTrackingPlugin.emitStationAlertFromService(segEnd.name, segEndDist, alertKey);
            }
        } else if (segEndDist <= STATION_PROXIMITY_KM) {
            cancelStationAlertNotification();
        }

        saveLastFix(userLat, userLng);
    }

    private void saveLastFix(double lat, double lng) {
        if (Double.isNaN(lastFixLat) || distanceKm(lastFixLat, lastFixLng, lat, lng) >= 0.08) {
            lastFixLat = lat;
            lastFixLng = lng;
            lastFixTimeMs = System.currentTimeMillis();
        }
    }

    private String buildTrackingTitle(String speedSuffix) {
        return "Śledzenie: " + trainLabel + (speedSuffix != null ? speedSuffix : "");
    }

    private String buildDefaultStatusText() {
        return alertsEnabled
            ? "Śledzenie GPS aktywne w tle • Alarm stacyjny WŁ."
            : "Śledzenie GPS aktywne w tle";
    }

    private PendingIntent createStopTrackingPendingIntent() {
        Intent stopIntent = new Intent(this, AkbTrackingService.class);
        stopIntent.setAction(ACTION_STOP_FROM_NOTIF);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, 1002, stopIntent, flags);
    }

    private Notification buildTrackingNotification(String title, String shortText, String bigText) {
        lastNotifSignature = title + "|" + bigText;
        return new NotificationCompat.Builder(this, CHANNEL_TRACKING_ID)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#38bdf8"))
            .setContentTitle(title)
            .setContentText(shortText)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(bigText))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(createOpenAppPendingIntent(this))
            .addAction(0, "Zatrzymaj", createStopTrackingPendingIntent())
            .build();
    }

    private void updateTrackingNotification(String title, String shortText, String bigText) {
        if (bigText == null) return;
        String sig = title + "|" + bigText;
        if (sig.equals(lastNotifSignature)) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID_TRACKING, buildTrackingNotification(title, shortText, bigText));
        }
    }

    private void cancelStationAlertNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIFICATION_ID_ALERT);
        }
    }

    private void cancelStationArrivalNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIFICATION_ID_ARRIVAL);
        }
    }

    private static double distanceKm(double lat1, double lon1, double lat2, double lon2) {
        double r = 6371.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2.0) * Math.sin(dLat / 2.0)
            + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
            * Math.sin(dLon / 2.0) * Math.sin(dLon / 2.0);
        double c = 2.0 * Math.atan2(Math.sqrt(a), Math.sqrt(1.0 - a));
        return r * c;
    }
}
