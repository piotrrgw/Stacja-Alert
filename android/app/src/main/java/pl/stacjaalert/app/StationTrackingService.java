package pl.stacjaalert.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.view.View;
import android.widget.RemoteViews;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Natywna usługa pierwszoplanowa (Foreground Service typu location) dla Stacja Alert.
 * - Śledzi wyłącznie skonfigurowany odcinek obsługi (OD -> DO),
 * - Obsługuje kanały krytyczne (USAGE_ALARM + bypass DND) oraz tryb standardowy,
 * - Zachowuje sprawdzony 3x gong zbliżania + lektor TTS oraz 2x gong wjazdu 500 m,
 * - Hybrydowo wykrywa zakończenie obsługi (GPS + odhaczenia wykonania PLK w train-delay-ic).
 */
public class StationTrackingService extends Service {

    public static final String ACTION_START = "pl.stacjaalert.app.TRACKING_START";
    public static final String ACTION_STOP = "pl.stacjaalert.app.TRACKING_STOP";
    public static final String ACTION_STOP_FROM_NOTIF = "pl.stacjaalert.app.TRACKING_STOP_NOTIF";
    public static final String ACTION_FINISH_DUTY_FROM_NOTIF = "pl.stacjaalert.app.TRACKING_FINISH_DUTY_NOTIF";
    public static final String ACTION_UPDATE_ALERTS = "pl.stacjaalert.app.TRACKING_UPDATE_ALERTS";
    public static final String ACTION_UPDATE_TTS = "pl.stacjaalert.app.TRACKING_UPDATE_TTS";
    public static final String ACTION_UPDATE_CRITICAL = "pl.stacjaalert.app.TRACKING_UPDATE_CRITICAL";
    public static final String ACTION_MARK_ALERTED = "pl.stacjaalert.app.TRACKING_MARK_ALERTED";

    public static final String EXTRA_TRAIN_LABEL = "trainLabel";
    public static final String EXTRA_TRAIN_KEY = "trainKey";
    public static final String EXTRA_TRAIN_NUMBER = "trainNumber";
    public static final String EXTRA_OPERATING_DATE = "operatingDate";
    public static final String EXTRA_FROM_STATION = "fromStation";
    public static final String EXTRA_TO_STATION = "toStation";
    public static final String EXTRA_TO_IS_TERMINAL = "toStationIsTerminal";
    public static final String EXTRA_TO_PLANNED_ARR_MS = "toStationPlannedArrivalMs";
    public static final String EXTRA_STOPS_JSON = "stopsJson";
    public static final String EXTRA_ALERTS_ENABLED = "alertsEnabled";
    public static final String EXTRA_TTS_ENABLED = "ttsEnabled";
    public static final String EXTRA_CRITICAL_MODE = "criticalMode";
    public static final String EXTRA_ALERT_KEY = "alertKey";

    // Kanały powiadomień (osobne dla trybu krytycznego ALARM/DND i zwykłego NOTIFICATION)
    public static final String CHANNEL_TRACKING_ID = "stacja_alert_tracking_v1";
    public static final String CHANNEL_APPROACH_CRITICAL_ID = "stacja_alert_approach_critical_v1";
    public static final String CHANNEL_APPROACH_NORMAL_ID = "stacja_alert_approach_normal_v1";
    public static final String CHANNEL_ARRIVAL_CRITICAL_ID = "stacja_alert_arrival_critical_v1";
    public static final String CHANNEL_ARRIVAL_NORMAL_ID = "stacja_alert_arrival_normal_v1";
    public static final String CHANNEL_DUTY_DONE_ID = "stacja_alert_duty_done_v1";
    public static final String CHANNEL_LOW_BATTERY_ID = "stacja_alert_low_battery_v1";

    private static final int NOTIFICATION_ID_TRACKING = 52001;
    public static final int NOTIFICATION_ID_ALERT = 52002;
    public static final int NOTIFICATION_ID_ARRIVAL = 52003;
    private static final int NOTIFICATION_ID_DUTY_DONE = 52004;
    private static final int NOTIFICATION_ID_LOW_BATTERY = 52007;

    private static final int BATTERY_WARN_PCT = 15;
    private static final int BATTERY_CRIT_PCT = 7;

    private static final double STATION_PROXIMITY_KM = 0.85;
    private static final double STATION_ARRIVAL_KM = 0.50;
    private static final float MAX_ARRIVAL_ACCURACY_M = 350.0f;
    private static final float MAX_APPROACH_ACCURACY_M = 1200.0f;
    private static final double KM_PER_DEG = 111.32;
    private static final long MAX_WAKELOCK_MS = 12L * 60L * 60L * 1000L;
    private static final long END_ZONE_WAKELOCK_MS = 10L * 60L * 1000L;
    private static final long PLK_HTTP_WAKELOCK_MS = 15_000L;
    private static final long NOTIF_MIN_UPDATE_INTERVAL_MS = 8_000L;
    private static final Pattern FIRST_DIGITS_PATTERN = Pattern.compile("(\\d+)");
    public static final long TTS_DELAY_AFTER_APPROACH_CHIME_MS = 2700L;

    // Progi hybrydowego wykrywania zakończenia obsługi
    private static final double PLK_POLL_DISTANCE_KM = 15.0;
    private static final long PLK_POLL_INTERVAL_MS = 90_000L;
    private static final long HYBRID_DWELL_GRACE_MS = 75_000L;
    private static final long OFFLINE_GPS_DWELL_MS = 300_000L; // 5 min postoju na stacji końcowej offline
    private static final long PLK_ONLY_ARRIVAL_GRACE_MS = 360_000L; // 6 min po samym actualArrival z PLK (pod dachem dworca)
    private static final String DELAY_DB_REST_BASE =
        "https://firestore.googleapis.com/v1/projects/train-delay-ic/databases/(default)/documents/delays_live/";

    private static volatile boolean running = false;
    private static volatile String activeTrainKey = "";
    private static volatile String activeTrainLabel = "";
    private static volatile String activeFromStation = "";
    private static volatile String activeToStation = "";
    private static volatile boolean activeAlertsEnabled = true;
    private static volatile boolean activeTtsEnabled = true;
    private static volatile boolean activeCriticalMode = true;
    private static volatile Location lastKnownFix = null;
    private static volatile boolean lastKnownFixAccurate = false;

    // Zapis ostatniego automatycznego zakończenia obsługi (gdy WebView było uśpione/zamknięte)
    private static volatile String lastCompletedDutyKey = "";
    private static volatile String lastCompletedDutyToStation = "";
    private static volatile String lastCompletedDutyReason = "";
    private static volatile long lastCompletedDutyAtMs = 0L;

    public static boolean isRunning() { return running; }
    public static String getActiveTrainKey() { return activeTrainKey; }
    public static String getActiveTrainLabel() { return activeTrainLabel; }
    public static String getActiveFromStation() { return activeFromStation; }
    public static String getActiveToStation() { return activeToStation; }
    public static boolean isActiveAlertsEnabled() { return activeAlertsEnabled; }
    public static boolean isActiveTtsEnabled() { return activeTtsEnabled; }
    public static boolean isActiveCriticalMode() { return activeCriticalMode; }
    public static Location getLastLocation() { return lastKnownFix; }
    public static boolean isLastLocationAccurate() { return lastKnownFixAccurate; }
    public static String getLastCompletedDutyKey() { return lastCompletedDutyKey; }
    public static String getLastCompletedDutyToStation() { return lastCompletedDutyToStation; }
    public static String getLastCompletedDutyReason() { return lastCompletedDutyReason; }
    public static long getLastCompletedDutyAtMs() { return lastCompletedDutyAtMs; }

    public static void clearLastCompletedDuty() {
        lastCompletedDutyKey = "";
        lastCompletedDutyToStation = "";
        lastCompletedDutyReason = "";
        lastCompletedDutyAtMs = 0L;
    }

    public static Uri getAlertSoundUri(Context ctx) {
        return Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + ctx.getPackageName() + "/" + R.raw.akb_ding_dong_3x);
    }

    public static Uri getArrivalSoundUri(Context ctx) {
        return Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + ctx.getPackageName() + "/" + R.raw.akb_station_arrival);
    }

    public static void ensureChannels(Context ctx) {
        if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        // 1. Stały pasek śledzenia (najwyższy priorytet, ekran blokady, cichy przy aktualizacjach km)
        NotificationChannel trackCh = new NotificationChannel(
            CHANNEL_TRACKING_ID,
            "Śledzenie trasy pociągu (ekran blokady)",
            NotificationManager.IMPORTANCE_HIGH
        );
        trackCh.setDescription("Pokazuje na ekranie blokady ostatnią i następną stację oraz prędkość pociągu.");
        trackCh.setSound(null, null);
        trackCh.enableVibration(false);
        trackCh.setShowBadge(false);
        trackCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(trackCh);

        AudioAttributes alarmAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        AudioAttributes normalAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();

        // 2A. Alarm zbliżania KRYTYCZNY (USAGE_ALARM + DND bypass + 3x ding-dong)
        NotificationChannel appCrit = new NotificationChannel(
            CHANNEL_APPROACH_CRITICAL_ID,
            "Alarm zbliżania — KRYTYCZNY (Ding-Dong 3x)",
            NotificationManager.IMPORTANCE_HIGH
        );
        appCrit.setDescription("Krytyczny 3-krotny gong zbliżania do stacji — przebija Nie przeszkadzać i wyciszenie.");
        appCrit.enableVibration(true);
        appCrit.setVibrationPattern(new long[] { 0, 350, 150, 350, 150, 350 });
        appCrit.enableLights(true);
        appCrit.setLightColor(Color.parseColor("#10b981"));
        appCrit.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        try { appCrit.setBypassDnd(true); } catch (Exception ignored) {}
        appCrit.setSound(getAlertSoundUri(ctx), alarmAttrs);
        nm.createNotificationChannel(appCrit);

        // 2B. Alarm zbliżania STANDARDOWY (szanuje wyciszenie telefonu)
        NotificationChannel appNorm = new NotificationChannel(
            CHANNEL_APPROACH_NORMAL_ID,
            "Alarm zbliżania — Standardowy (Ding-Dong 3x)",
            NotificationManager.IMPORTANCE_HIGH
        );
        appNorm.setDescription("3-krotny gong zbliżania do stacji zgodny z głośnością powiadomień.");
        appNorm.enableVibration(true);
        appNorm.setVibrationPattern(new long[] { 0, 350, 150, 350, 150, 350 });
        appNorm.enableLights(true);
        appNorm.setLightColor(Color.parseColor("#10b981"));
        appNorm.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        appNorm.setSound(getAlertSoundUri(ctx), normalAttrs);
        nm.createNotificationChannel(appNorm);

        // 3A. Wjazd 500 m KRYTYCZNY (USAGE_ALARM + DND bypass + 2x gong opadający)
        NotificationChannel arrCrit = new NotificationChannel(
            CHANNEL_ARRIVAL_CRITICAL_ID,
            "Wjazd na stację 500 m — KRYTYCZNY",
            NotificationManager.IMPORTANCE_HIGH
        );
        arrCrit.setDescription("Krytyczny gong wjazdu w obręb 500 m od stacji — przebija Nie przeszkadzać i wyciszenie.");
        arrCrit.enableVibration(true);
        arrCrit.setVibrationPattern(new long[] { 0, 220, 120, 220 });
        arrCrit.enableLights(true);
        arrCrit.setLightColor(Color.parseColor("#38bdf8"));
        arrCrit.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        try { arrCrit.setBypassDnd(true); } catch (Exception ignored) {}
        arrCrit.setSound(getArrivalSoundUri(ctx), alarmAttrs);
        nm.createNotificationChannel(arrCrit);

        // 3B. Wjazd 500 m STANDARDOWY
        NotificationChannel arrNorm = new NotificationChannel(
            CHANNEL_ARRIVAL_NORMAL_ID,
            "Wjazd na stację 500 m — Standardowy",
            NotificationManager.IMPORTANCE_HIGH
        );
        arrNorm.setDescription("Gong wjazdu w obręb 500 m od stacji zgodny z głośnością powiadomień.");
        arrNorm.enableVibration(true);
        arrNorm.setVibrationPattern(new long[] { 0, 220, 120, 220 });
        arrNorm.enableLights(true);
        arrNorm.setLightColor(Color.parseColor("#38bdf8"));
        arrNorm.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        arrNorm.setSound(getArrivalSoundUri(ctx), normalAttrs);
        nm.createNotificationChannel(arrNorm);

        // 4. Informacja o zakończeniu obsługi pociągu
        NotificationChannel doneCh = new NotificationChannel(
            CHANNEL_DUTY_DONE_ID,
            "Zakończenie obsługi pociągu",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        doneCh.setDescription("Potwierdzenie automatycznego zakończenia obsługi i wyłączenia GPS.");
        doneCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(doneCh);

        // 5. Ostrzeżenie o niskim poziomie baterii podczas służby
        NotificationChannel battCh = new NotificationChannel(
            CHANNEL_LOW_BATTERY_ID,
            "Niski poziom baterii telefonu",
            NotificationManager.IMPORTANCE_HIGH
        );
        battCh.setDescription("Ostrzega o niskim poziomie baterii podczas aktywnej obsługi pociągu (≤ 15% i ≤ 7%).");
        battCh.enableVibration(true);
        battCh.setVibrationPattern(new long[] { 0, 260, 140, 260 });
        battCh.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(battCh);
    }

    public static PendingIntent createOpenAppPendingIntent(Context ctx) {
        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(ctx, 2001, openIntent, flags);
    }

    public static void postStationAlertNotification(Context ctx, String title, String body, int notifId, boolean criticalMode) {
        if (ctx == null) return;
        ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        String chId = criticalMode ? CHANNEL_APPROACH_CRITICAL_ID : CHANNEL_APPROACH_NORMAL_ID;
        Notification notif = new NotificationCompat.Builder(ctx, chId)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#10b981"))
            .setContentTitle(title != null && !title.isEmpty() ? title : "Stacja Alert")
            .setContentText(body != null ? body : "")
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body != null ? body : ""))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(getAlertSoundUri(ctx))
            .setVibrate(new long[] { 0, 350, 150, 350, 150, 350 })
            .setLights(Color.parseColor("#10b981"), 600, 400)
            .setAutoCancel(true)
            .setContentIntent(createOpenAppPendingIntent(ctx))
            .build();

        nm.notify(notifId, notif);
    }

    public static void postStationArrivalNotification(
        Context ctx,
        String stationName,
        double distanceKm,
        String trainLbl,
        boolean criticalMode,
        boolean isDutyEndStation
    ) {
        if (ctx == null) return;
        ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        int meters = Math.max(0, (int) Math.round(distanceKm * 1000.0));
        String title = isDutyEndStation
            ? ("Stacja końcowa obsługi: " + stationName)
            : ("Wjazd na stację: " + stationName);
        String body = String.format(
            Locale.forLanguageTag("pl"),
            isDutyEndStation
                ? "Wjazd w obręb stacji (~%d m) • %s. Obsługa zakończy się automatycznie po postoju."
                : "Jesteś w obrębie stacji (~%d m) • %s",
            meters,
            trainLbl != null && !trainLbl.isEmpty() ? trainLbl : "Pociąg PKP IC"
        );

        String chId = criticalMode ? CHANNEL_ARRIVAL_CRITICAL_ID : CHANNEL_ARRIVAL_NORMAL_ID;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, chId)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#38bdf8"))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(getArrivalSoundUri(ctx))
            .setVibrate(new long[] { 0, 220, 120, 220 })
            .setLights(Color.parseColor("#38bdf8"), 500, 300)
            .setAutoCancel(true)
            .setContentIntent(createOpenAppPendingIntent(ctx));

        if (isDutyEndStation) {
            Intent finishIntent = new Intent(ctx, StationTrackingService.class);
            finishIntent.setAction(ACTION_FINISH_DUTY_FROM_NOTIF);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent piFinish = PendingIntent.getService(ctx, 2003, finishIntent, flags);
            builder.addAction(0, "Zakończ obsługę teraz", piFinish);
        }

        nm.notify(NOTIFICATION_ID_ARRIVAL, builder.build());
    }

    private static class StopPoint {
        final String name;
        final double lat;
        final double lng;
        final String platform;
        final String radio;
        final boolean gsmR;
        final String planTime;
        final String delay;

        StopPoint(String name, double lat, double lng, String platform, String radio, boolean gsmR, String planTime, String delay) {
            this.name = name;
            this.lat = lat;
            this.lng = lng;
            this.platform = platform != null ? platform : "";
            this.radio = radio != null ? radio : "";
            this.gsmR = gsmR;
            this.planTime = planTime != null ? planTime : "";
            this.delay = delay != null ? delay : "";
        }
    }

    private static class NotifVisualState {
        final String mode; // "normal", "approach", "arrival"
        final String kicker;
        final String stationName;
        final String subtitle;
        final int upcomingStartIdx;
        final String badgeText;

        NotifVisualState(String mode, String kicker, String stationName, String subtitle, int upcomingStartIdx, String badgeText) {
            this.mode = mode;
            this.kicker = kicker;
            this.stationName = stationName;
            this.subtitle = subtitle;
            this.upcomingStartIdx = upcomingStartIdx;
            this.badgeText = badgeText;
        }
    }

    private LocationManager locationManager;
    private PowerManager.WakeLock wakeLock;
    private PowerManager.WakeLock plkWakeLock;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService plkExecutor = Executors.newSingleThreadExecutor();
    private boolean gpsRegistered = false;

    private String trainLabel = "Pociąg PKP IC";
    private String trainKey = "TRAIN";
    private String trainNumber = "";
    private String operatingDate = "";
    private String fromStation = "";
    private String toStation = "";
    private boolean toStationIsTerminal = true;
    private long toStationPlannedArrivalMs = 0L;
    private boolean alertsEnabled = true;
    private boolean ttsEnabled = true;
    private boolean criticalMode = true;

    private final List<StopPoint> stops = new ArrayList<>();
    private final Set<String> alertedStations = new HashSet<>();
    private final Set<String> arrivedStations = new HashSet<>();
    private boolean initialFixProcessed = false;

    private static volatile StationTrackingService activeServiceInstance = null;

    public static void requestStopNow(Context ctx) {
        StationTrackingService inst = activeServiceInstance;
        if (inst != null) {
            inst.mainHandler.post(() -> inst.stopTrackingAndSelf(false));
        }
        running = false;
        activeTrainKey = "";
        activeTrainLabel = "";
        activeFromStation = "";
        activeToStation = "";
        if (ctx != null) {
            try {
                ctx.stopService(new Intent(ctx, StationTrackingService.class));
            } catch (Exception ignored) {}
            try {
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(NOTIFICATION_ID_TRACKING);
                    nm.cancel(NOTIFICATION_ID_ALERT);
                    nm.cancel(NOTIFICATION_ID_ARRIVAL);
                }
            } catch (Exception ignored) {}
        }
    }

    // Stan hybrydowego zakończenia obsługi
    private boolean arrivedAtDutyEnd = false;
    private long arrivedAtDutyEndMs = 0L;
    private long stationaryAtDutyEndSinceMs = 0L;
    private long lastPlkCheckMs = 0L;
    private boolean plkCheckInFlight = false;
    private boolean plkEndActualArrival = false;
    private long plkEndActualArrivalDetectedMs = 0L;
    private boolean plkEndActualDeparture = false;
    private boolean plkTrainCompleted = false;
    private long plkTrainCompletedDetectedMs = 0L;
    private double lastKnownDistToDutyEndKm = Double.NaN;
    private long lastKnownDistToDutyEndMs = 0L;

    private double lastFixLat = Double.NaN;
    private double lastFixLng = Double.NaN;
    private long lastFixTimeMs = 0L;
    private long lastGpsProviderFixMs = 0L;
    private long lastAnyFixMs = 0L;
    private long lastHeartbeatLogMs = 0L;
    private long lastLowAccLogMs = 0L;
    private long lastPlkVetoLogMs = 0L;
    private boolean gpsStaleLogged = false;
    private String lastNotifSignature = "";
    private String lastNotifStateKey = "";
    private long lastNotifUpdateMs = 0L;
    private Notification lastTrackingNotification = null;
    private boolean batteryWarn15Notified = false;
    private boolean batteryCrit7Notified = false;

    private final Runnable hybridHeartbeatRunnable = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            long now = System.currentTimeMillis();
            if (lastAnyFixMs > 0L && (now - lastAnyFixMs) >= 45_000L && !gpsStaleLogged) {
                gpsStaleLogged = true;
                try {
                    JSONObject d = new JSONObject();
                    d.put("ageSec", (now - lastAnyFixMs) / 1000L);
                    if (!Double.isNaN(lastKnownDistToDutyEndKm)) {
                        d.put("distEndKm", BetaLogStore.round1(lastKnownDistToDutyEndKm));
                    }
                    if (lastKnownFix != null) {
                        d.put("lat4", BetaLogStore.roundCoord4(lastKnownFix.getLatitude()));
                        d.put("lon4", BetaLogStore.roundCoord4(lastKnownFix.getLongitude()));
                        if (lastKnownFix.hasAccuracy()) d.put("lastAcc", Math.round(lastKnownFix.getAccuracy()));
                    }
                    BetaLogStore.log(StationTrackingService.this, "warn", "gps", "gps_stale", d);
                } catch (Exception ignored) {}
            }
            if ((now - lastHeartbeatLogMs) >= 300_000L) {
                lastHeartbeatLogMs = now;
                try {
                    JSONObject d = new JSONObject();
                    d.put("train", trainNumber);
                    d.put("to", toStation);
                    if (!Double.isNaN(lastKnownDistToDutyEndKm)) {
                        d.put("distEndKm", BetaLogStore.round1(lastKnownDistToDutyEndKm));
                    }
                    d.put("arrivedEnd", arrivedAtDutyEnd);
                    if (lastKnownFix != null) {
                        d.put("lat4", BetaLogStore.roundCoord4(lastKnownFix.getLatitude()));
                        d.put("lon4", BetaLogStore.roundCoord4(lastKnownFix.getLongitude()));
                        if (lastKnownFix.hasAccuracy()) d.put("acc", Math.round(lastKnownFix.getAccuracy()));
                        if (lastKnownFix.hasSpeed()) d.put("kmh", Math.round(lastKnownFix.getSpeed() * 3.6f));
                    }
                    int[] battState = readBatteryState();
                    if (battState[0] >= 0) {
                        d.put("batt", battState[0]);
                        d.put("chg", battState[1] == 1);
                    }
                    BetaLogStore.log(StationTrackingService.this, "info", "gps", "gps_heartbeat", d);
                } catch (Exception ignored) {}
            }
            checkDeviceLowBattery();
            evaluateHybridDutyCompletion(Double.NaN, Float.NaN);
            mainHandler.postDelayed(this, 30_000L);
        }
    };

    private int[] readBatteryState() {
        try {
            Intent bi = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (bi != null) {
                int level = bi.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bi.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                int status = bi.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                boolean charging = (status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL);
                int pct = (level >= 0 && scale > 0) ? Math.round((level * 100.0f) / scale) : -1;
                return new int[] { pct, charging ? 1 : 0 };
            }
        } catch (Exception ignored) {}
        return new int[] { -1, 0 };
    }

    private void checkDeviceLowBattery() {
        int[] st = readBatteryState();
        int pct = st[0];
        boolean charging = (st[1] == 1);
        if (pct < 0) return;

        if (charging || pct > BATTERY_WARN_PCT + 5) {
            batteryWarn15Notified = false;
            batteryCrit7Notified = false;
            return;
        }
        if (pct > BATTERY_CRIT_PCT + 4) {
            batteryCrit7Notified = false;
        }

        if (pct <= BATTERY_CRIT_PCT && !batteryCrit7Notified) {
            batteryCrit7Notified = true;
            batteryWarn15Notified = true;
            postLowBatteryNotification(pct, true);
            if (alertsEnabled && ttsEnabled) {
                StationTtsSpeaker.speakPhraseAfterDelay(this, "Uwaga, krytycznie niski poziom baterii telefonu, pozostało " + pct + " procent", 600L, criticalMode);
            }
            try {
                BetaLogStore.log(this, "warn", "batt", "battery_low_critical", new JSONObject().put("pct", pct));
            } catch (Exception ignored) {}
        } else if (pct <= BATTERY_WARN_PCT && !batteryWarn15Notified) {
            batteryWarn15Notified = true;
            postLowBatteryNotification(pct, false);
            try {
                BetaLogStore.log(this, "warn", "batt", "battery_low_warn", new JSONObject().put("pct", pct));
            } catch (Exception ignored) {}
        }
    }

    private void postLowBatteryNotification(int pct, boolean isCritical) {
        ensureChannels(this);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        String title = isCritical
            ? ("KRYTYCZNIE NISKA BATERIA (" + pct + "%)")
            : ("Niski poziom baterii (" + pct + "%)");
        String body = isCritical
            ? "Podłącz telefon do ładowarki natychmiast — grozi wyłączenie alarmów stacyjnych!"
            : "Podłącz ładowarkę lub powerbank, aby utrzymać ciągłość alarmów GPS podczas obsługi.";
        Notification notif = new NotificationCompat.Builder(this, CHANNEL_LOW_BATTERY_ID)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor(isCritical ? "#f43f5e" : "#f59e0b"))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(createOpenAppPendingIntent(this))
            .build();
        nm.notify(NOTIFICATION_ID_LOW_BATTERY, notif);
    }

    private final LocationListener gpsListener = new LocationListener() {
        @Override
        public void onLocationChanged(Location location) {
            if (location == null) return;
            lastGpsProviderFixMs = System.currentTimeMillis();
            handleNativeLocation(location, true);
        }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
        @Override public void onProviderEnabled(String provider) {
            try {
                BetaLogStore.log(StationTrackingService.this, "info", "gps", "gps_provider_enabled", new JSONObject().put("provider", String.valueOf(provider)));
            } catch (Exception ignored) {}
        }
        @Override public void onProviderDisabled(String provider) {
            try {
                BetaLogStore.log(StationTrackingService.this, "warn", "gps", "gps_provider_disabled", new JSONObject().put("provider", String.valueOf(provider)));
            } catch (Exception ignored) {}
        }
    };

    private final LocationListener networkListener = new LocationListener() {
        @Override
        public void onLocationChanged(Location location) {
            if (location == null) return;
            if (System.currentTimeMillis() - lastGpsProviderFixMs < 18000L) return;
            handleNativeLocation(location, false);
        }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
        @Override public void onProviderEnabled(String provider) {}
        @Override public void onProviderDisabled(String provider) {}
    };

    @Override
    public void onCreate() {
        super.onCreate();
        activeServiceInstance = this;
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
            stopTrackingAndSelf(ACTION_STOP_FROM_NOTIF.equals(action));
            return START_NOT_STICKY;
        }

        if (ACTION_FINISH_DUTY_FROM_NOTIF.equals(action)) {
            completeDutyAndStop("manual_notification");
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE_ALERTS.equals(action)) {
            alertsEnabled = intent.getBooleanExtra(EXTRA_ALERTS_ENABLED, alertsEnabled);
            activeAlertsEnabled = alertsEnabled;
            if (!alertsEnabled) {
                cancelStationAlertNotification();
                cancelStationArrivalNotification();
                StationTtsSpeaker.cancelPending();
            } else if (ttsEnabled) {
                StationTtsSpeaker.warmup(this);
            }
            return START_STICKY;
        }

        if (ACTION_UPDATE_TTS.equals(action)) {
            ttsEnabled = intent.getBooleanExtra(EXTRA_TTS_ENABLED, ttsEnabled);
            activeTtsEnabled = ttsEnabled;
            if (!ttsEnabled) {
                StationTtsSpeaker.cancelPending();
            } else if (alertsEnabled) {
                StationTtsSpeaker.warmup(this);
            }
            return START_STICKY;
        }

        if (ACTION_UPDATE_CRITICAL.equals(action)) {
            criticalMode = intent.getBooleanExtra(EXTRA_CRITICAL_MODE, criticalMode);
            activeCriticalMode = criticalMode;
            return START_STICKY;
        }

        if (ACTION_MARK_ALERTED.equals(action)) {
            String key = intent.getStringExtra(EXTRA_ALERT_KEY);
            if (key != null && !key.isEmpty()) {
                alertedStations.add(key);
            }
            return START_STICKY;
        }

        // ACTION_START — sprawdź uprawnienia lokalizacji zanim wywołamy startForeground (wymóg Android 14+ targetSdk 34+)
        boolean hasFinePerm = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarsePerm = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!hasFinePerm && !hasCoarsePerm) {
            BetaLogStore.log(this, "error", "gps", "gps_no_permission_on_start", null);
            stopTrackingAndSelf(true);
            return START_NOT_STICKY;
        }

        String nextLabel = intent.getStringExtra(EXTRA_TRAIN_LABEL);
        String nextKey = intent.getStringExtra(EXTRA_TRAIN_KEY);
        String nextNum = intent.getStringExtra(EXTRA_TRAIN_NUMBER);
        String nextOpDate = intent.getStringExtra(EXTRA_OPERATING_DATE);
        String nextFrom = intent.getStringExtra(EXTRA_FROM_STATION);
        String nextTo = intent.getStringExtra(EXTRA_TO_STATION);
        boolean nextToTerminal = intent.getBooleanExtra(EXTRA_TO_IS_TERMINAL, true);
        long nextToPlannedArrMs = intent.getLongExtra(EXTRA_TO_PLANNED_ARR_MS, 0L);
        String stopsJson = intent.getStringExtra(EXTRA_STOPS_JSON);
        boolean nextAlerts = intent.getBooleanExtra(EXTRA_ALERTS_ENABLED, true);
        boolean nextTts = intent.getBooleanExtra(EXTRA_TTS_ENABLED, activeTtsEnabled);
        boolean nextCritical = intent.getBooleanExtra(EXTRA_CRITICAL_MODE, activeCriticalMode);

        if (nextLabel != null && !nextLabel.trim().isEmpty()) {
            trainLabel = nextLabel.trim();
        }
        String cleanNextKey = (nextKey != null && !nextKey.trim().isEmpty()) ? nextKey.trim() : "TRAIN";
        String cleanNextTo = (nextTo != null) ? nextTo.trim() : "";
        boolean sameDuty = running && cleanNextKey.equals(trainKey) && cleanNextTo.equalsIgnoreCase(toStation);

        if (!sameDuty) {
            trainKey = cleanNextKey;
            alertedStations.clear();
            arrivedStations.clear();
            initialFixProcessed = false;
            resetHybridCompletionState();
            lastFixLat = Double.NaN;
            lastFixLng = Double.NaN;
            lastFixTimeMs = 0L;
            lastNotifSignature = "";
            lastNotifStateKey = "";
            lastNotifUpdateMs = 0L;
            lastTrackingNotification = null;
            clearLastCompletedDuty();
        }

        trainNumber = (nextNum != null) ? nextNum.trim() : "";
        operatingDate = (nextOpDate != null) ? nextOpDate.trim() : "";
        fromStation = (nextFrom != null) ? nextFrom.trim() : "";
        toStation = cleanNextTo;
        toStationIsTerminal = nextToTerminal;
        toStationPlannedArrivalMs = nextToPlannedArrMs;
        alertsEnabled = nextAlerts;
        ttsEnabled = nextTts;
        criticalMode = nextCritical;
        parseStops(stopsJson);

        running = true;
        activeTrainKey = trainKey;
        activeTrainLabel = trainLabel;
        activeFromStation = fromStation;
        activeToStation = toStation;
        activeAlertsEnabled = alertsEnabled;
        activeTtsEnabled = ttsEnabled;
        activeCriticalMode = criticalMode;

        if (alertsEnabled && ttsEnabled) {
            StationTtsSpeaker.warmup(this);
        }

        // Anuluj ewentualne powiadomienie uśpienia kolejki po uruchomieniu pociągu
        DutyWakeReceiver.cancelScheduledWakeup(this);

        // KRYTYCZNE Android 8+: każde wywołanie ContextCompat.startForegroundService() MUSI zakończyć się
        // wywołaniem startForeground() w onStartCommand — nawet przy aktualizacji tej samej obsługi (sameDuty).
        Notification fgNotif = (sameDuty && lastTrackingNotification != null)
            ? lastTrackingNotification
            : buildTrackingNotification(
                buildTrackingTitle(""),
                buildDefaultStatusText(),
                buildDefaultStatusText(),
                buildDefaultVisualState()
            );
        if (!startForegroundSafely(fgNotif)) {
            stopTrackingAndSelf(true);
            return START_NOT_STICKY;
        }
        syncAdaptiveWakeLock(Double.NaN);
        startLocationUpdates();

        try {
            JSONObject d = new JSONObject();
            d.put("train", trainNumber);
            d.put("label", trainLabel);
            d.put("from", fromStation);
            d.put("to", toStation);
            d.put("stops", stops.size());
            d.put("sameDuty", sameDuty);
            d.put("alerts", alertsEnabled);
            d.put("tts", ttsEnabled);
            d.put("critical", criticalMode);
            d.put("terminal", toStationIsTerminal);
            BetaLogStore.log(this, "info", "duty", sameDuty ? "duty_updated" : "duty_start", d);
        } catch (Exception ignored) {}

        mainHandler.removeCallbacks(hybridHeartbeatRunnable);
        mainHandler.postDelayed(hybridHeartbeatRunnable, 30_000L);

        if (lastKnownFix != null && (System.currentTimeMillis() - lastKnownFix.getTime()) < 60000L) {
            handleNativeLocation(lastKnownFix, lastKnownFixAccurate);
        }

        return START_STICKY;
    }

    private void resetHybridCompletionState() {
        arrivedAtDutyEnd = false;
        arrivedAtDutyEndMs = 0L;
        stationaryAtDutyEndSinceMs = 0L;
        lastPlkCheckMs = 0L;
        plkCheckInFlight = false;
        plkEndActualArrival = false;
        plkEndActualArrivalDetectedMs = 0L;
        plkEndActualDeparture = false;
        plkTrainCompleted = false;
        plkTrainCompletedDetectedMs = 0L;
        lastKnownDistToDutyEndKm = Double.NaN;
        lastKnownDistToDutyEndMs = 0L;
    }

    private boolean startForegroundSafely(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID_TRACKING, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIFICATION_ID_TRACKING, notification);
            }
            return true;
        } catch (Exception e) {
            try {
                BetaLogStore.log(this, "error", "sys", "start_foreground_failed", new JSONObject().put("msg", String.valueOf(e.getMessage())));
            } catch (Exception ignored) {}
            return false;
        }
    }

    private boolean isBatteryOptimizationIgnored() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Adaptacyjne zarządzanie WakeLockiem dla oszczędności baterii:
     * - Gdy aplikacja ma wyjątek optymalizacji baterii i pociąg jedzie na otwartym szlaku (> 3 km od stacji DO),
     *   zwalniamy ciągły PARTIAL_WAKE_LOCK — procesor śpi pomiędzy sprzętowymi przerwaniami GNSS co 4 s.
     * - W strefie końcowej (<= 3 km od stacji DO lub po wjeździe <= 500 m, np. pod dachem dworca bez GPS)
     *   oraz gdy użytkownik nie wyłączył optymalizacji baterii, utrzymujemy WakeLock dla niezawodnych timerów.
     */
    private void syncAdaptiveWakeLock(double distToEndKm) {
        boolean inFinalZone = arrivedAtDutyEnd || (!Double.isNaN(distToEndKm) && distToEndKm <= 3.0);
        boolean needsContinuousGuard = !isBatteryOptimizationIgnored();
        if (inFinalZone || needsContinuousGuard) {
            acquireWakeLockSafely(inFinalZone ? END_ZONE_WAKELOCK_MS : MAX_WAKELOCK_MS);
        } else {
            releaseWakeLockSafely();
        }
    }

    private void acquireWakeLockSafely(long timeoutMs) {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StacjaAlert:TrainTrackingWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(timeoutMs);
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

    private void acquirePlkWakeLockSafely() {
        try {
            if (plkWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    plkWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StacjaAlert:PlkPollWakeLock");
                    plkWakeLock.setReferenceCounted(false);
                }
            }
            if (plkWakeLock != null) {
                plkWakeLock.acquire(PLK_HTTP_WAKELOCK_MS);
            }
        } catch (Exception ignored) {}
    }

    private void releasePlkWakeLockSafely() {
        try {
            if (plkWakeLock != null && plkWakeLock.isHeld()) {
                plkWakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void startLocationUpdates() {
        if (locationManager == null || gpsRegistered) return;
        boolean hasFine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean hasCoarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!hasFine && !hasCoarse) {
            BetaLogStore.log(this, "error", "gps", "gps_no_permission", null);
            stopTrackingAndSelf(true);
            return;
        }

        boolean gpsEnabled = false;
        boolean netEnabled = false;
        try {
            gpsEnabled = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
            if (hasFine && gpsEnabled) {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 4000L, 15.0f, gpsListener, Looper.getMainLooper());
            }
        } catch (Exception e) {
            try { BetaLogStore.log(this, "error", "gps", "gps_register_err", new JSONObject().put("msg", String.valueOf(e.getMessage()))); } catch (Exception ignored) {}
        }

        try {
            netEnabled = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
            if (netEnabled) {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 15000L, 75.0f, networkListener, Looper.getMainLooper());
            }
        } catch (Exception e) {
            try { BetaLogStore.log(this, "warn", "gps", "net_register_err", new JSONObject().put("msg", String.valueOf(e.getMessage()))); } catch (Exception ignored) {}
        }

        try {
            JSONObject d = new JSONObject();
            d.put("fine", hasFine);
            d.put("coarse", hasCoarse);
            d.put("gpsOn", gpsEnabled);
            d.put("netOn", netEnabled);
            BetaLogStore.log(this, (!gpsEnabled ? "warn" : "info"), "gps", "gps_providers_started", d);
        } catch (Exception ignored) {}

        gpsRegistered = true;

        try {
            Location last = hasFine ? locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER) : null;
            if (last == null) last = locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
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

    private void completeDutyAndStop(String reason) {
        if (!running) return;
        String doneKey = trainKey;
        String doneTo = toStation;
        String doneLabel = trainLabel;

        lastCompletedDutyKey = doneKey;
        lastCompletedDutyToStation = doneTo;
        lastCompletedDutyReason = reason;
        lastCompletedDutyAtMs = System.currentTimeMillis();

        try {
            JSONObject d = new JSONObject();
            d.put("reason", reason);
            d.put("train", trainNumber);
            d.put("to", doneTo);
            if (!Double.isNaN(lastKnownDistToDutyEndKm)) {
                d.put("distEndKm", BetaLogStore.round1(lastKnownDistToDutyEndKm));
            }
            d.put("arrivedEnd", arrivedAtDutyEnd);
            d.put("plkArr", plkEndActualArrival);
            d.put("plkDep", plkEndActualDeparture);
            d.put("plkComp", plkTrainCompleted);
            if (lastKnownFix != null) {
                d.put("lat4", BetaLogStore.roundCoord4(lastKnownFix.getLatitude()));
                d.put("lon4", BetaLogStore.roundCoord4(lastKnownFix.getLongitude()));
            }
            BetaLogStore.log(this, "info", "duty", "duty_completed", d);
        } catch (Exception ignored) {}

        postDutyCompletedNotification(doneLabel, doneTo, reason);
        StationTrackingPlugin.emitDutyCompletedFromService(doneKey, doneTo, reason);
        stopTrackingAndSelf(false);
        // Jeśli w Planie zmiany czekają kolejne pociągi -> przejdź w tryb uśpienia (GPS WYŁ.) i zaplanuj budzik
        if (DutyQueueStore.peekNext(this) != null) {
            DutyWakeReceiver.scheduleNextWakeup(this, 0L, null);
        }
    }

    private void postDutyCompletedNotification(String lbl, String endSt, String reason) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        String reasonText;
        if ("hybrid_gps_plk".equals(reason)) {
            reasonText = "Potwierdzono przez GPS i wykonanie PLK.";
        } else if ("plk_departed_end".equals(reason) || "plk_completed".equals(reason) || "plk_arrived_grace".equals(reason)) {
            reasonText = "Potwierdzono na podstawie wykonania PLK.";
        } else if ("gps_offline_dwell".equals(reason)) {
            reasonText = "Potwierdzono na podstawie postoju GPS na stacji końcowej.";
        } else {
            reasonText = "Zakończono ręcznie z powiadomienia.";
        }
        String title = "Zakończono obsługę: " + lbl;
        String body = "Stacja końcowa: " + (endSt != null && !endSt.isEmpty() ? endSt : "docelowa") + " • " + reasonText;

        Notification notif = new NotificationCompat.Builder(this, CHANNEL_DUTY_DONE_ID)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#10b981"))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(createOpenAppPendingIntent(this))
            .build();
        nm.notify(NOTIFICATION_ID_DUTY_DONE, notif);
    }

    private void stopTrackingAndSelf(boolean notifyJsStopped) {
        if (running) {
            try {
                JSONObject d = new JSONObject();
                d.put("train", trainNumber);
                d.put("notifyJs", notifyJsStopped);
                BetaLogStore.log(this, "info", "sys", "service_stopped", d);
            } catch (Exception ignored) {}
        }
        running = false;
        activeTrainKey = "";
        activeTrainLabel = "";
        activeFromStation = "";
        activeToStation = "";
        lastNotifSignature = "";
        lastNotifStateKey = "";
        lastNotifUpdateMs = 0L;
        lastTrackingNotification = null;
        initialFixProcessed = false;
        mainHandler.removeCallbacks(hybridHeartbeatRunnable);
        stopLocationUpdates();
        releaseWakeLockSafely();
        releasePlkWakeLockSafely();
        StationTtsSpeaker.cancelPending();
        cancelStationAlertNotification();
        cancelStationArrivalNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        if (notifyJsStopped) {
            StationTrackingPlugin.emitTrackingStoppedFromService();
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (activeServiceInstance == this) {
            activeServiceInstance = null;
        }
        running = false;
        activeTrainKey = "";
        activeTrainLabel = "";
        activeFromStation = "";
        activeToStation = "";
        initialFixProcessed = false;
        mainHandler.removeCallbacks(hybridHeartbeatRunnable);
        stopLocationUpdates();
        releaseWakeLockSafely();
        releasePlkWakeLockSafely();
        StationTtsSpeaker.cancelPending();
        plkExecutor.shutdownNow();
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
                String platform = obj.optString("platform", "").trim();
                String radio = obj.optString("radio", "").trim();
                boolean gsmR = obj.optBoolean("gsmR", false);
                String planTime = obj.optString("planTime", "").trim();
                String delay = obj.optString("delay", "").trim();
                if (!name.isEmpty() && !Double.isNaN(lat) && !Double.isNaN(lng)) {
                    stops.add(new StopPoint(name, lat, lng, platform, radio, gsmR, planTime, delay));
                }
            }
        } catch (Exception ignored) {}
    }

    private boolean isDutyEndStop(StopPoint sp) {
        if (sp == null) return false;
        if (toStation != null && !toStation.isEmpty()) {
            return normalizeStationName(sp.name).equals(normalizeStationName(toStation));
        }
        return !stops.isEmpty() && sp == stops.get(stops.size() - 1);
    }

    private void handleNativeLocation(Location loc, boolean isAccurate) {
        if (!running) return;
        long nowMs = System.currentTimeMillis();
        if (gpsStaleLogged) {
            gpsStaleLogged = false;
            try {
                JSONObject d = new JSONObject();
                d.put("provider", String.valueOf(loc.getProvider()));
                d.put("acc", loc.hasAccuracy() ? Math.round(loc.getAccuracy()) : -1);
                d.put("lat4", BetaLogStore.roundCoord4(loc.getLatitude()));
                d.put("lon4", BetaLogStore.roundCoord4(loc.getLongitude()));
                BetaLogStore.log(this, "info", "gps", "gps_recovered", d);
            } catch (Exception ignored) {}
        }
        lastAnyFixMs = nowMs;

        double userLat = loc.getLatitude();
        double userLng = loc.getLongitude();

        if (loc.hasAccuracy() && loc.getAccuracy() > 150.0f && (nowMs - lastLowAccLogMs) >= 60_000L) {
            lastLowAccLogMs = nowMs;
            try {
                JSONObject d = new JSONObject();
                d.put("acc", Math.round(loc.getAccuracy()));
                d.put("provider", String.valueOf(loc.getProvider()));
                d.put("lat4", BetaLogStore.roundCoord4(userLat));
                d.put("lon4", BetaLogStore.roundCoord4(userLng));
                BetaLogStore.log(this, "warn", "gps", "gps_low_accuracy", d);
            } catch (Exception ignored) {}
        }

        if (!Double.isNaN(lastFixLat) && lastFixTimeMs > 0L) {
            long dtMs = nowMs - lastFixTimeMs;
            if (dtMs > 0L && dtMs <= 15_000L) {
                double jumpKm = distanceKm(lastFixLat, lastFixLng, userLat, userLng);
                if (jumpKm > 5.0) {
                    try {
                        JSONObject d = new JSONObject();
                        d.put("jumpKm", BetaLogStore.round1(jumpKm));
                        d.put("dtSec", BetaLogStore.round1(dtMs / 1000.0));
                        d.put("provider", String.valueOf(loc.getProvider()));
                        d.put("acc", loc.hasAccuracy() ? Math.round(loc.getAccuracy()) : -1);
                        d.put("lat4", BetaLogStore.roundCoord4(userLat));
                        d.put("lon4", BetaLogStore.roundCoord4(userLng));
                        BetaLogStore.log(this, "warn", "gps", "gps_jump", d);
                    } catch (Exception ignored) {}
                }
            }
        }

        lastKnownFix = loc;
        lastKnownFixAccurate = isAccurate;

        StationTrackingPlugin.emitLocationFromService(loc, isAccurate);

        float speedKmh = Float.NaN;
        String speedSuffix = "";
        if (loc.hasSpeed() && loc.getSpeed() >= 0.0f) {
            speedKmh = loc.getSpeed() * 3.6f;
            if (speedKmh >= 2.0f && speedKmh <= 320.0f) {
                speedSuffix = " • " + Math.round(speedKmh) + " km/h";
            }
        }
        String title = buildTrackingTitle(speedSuffix);

        if (stops.isEmpty()) {
            String msg = "Aktywny GPS w tle" + (alertsEnabled ? " • Alarm WŁ." : "");
            updateTrackingNotification(title, msg, msg, "empty", buildDefaultVisualState());
            saveLastFix(userLat, userLng);
            return;
        }

        // Odrzuć skrajnie niedokładne skoki z masztów GSM (> 1200 m), jeśli mieliśmy niedawno lepszy odczyt (< 2 min),
        // aby w tunelu lub przy zmianie BTS nie wyzwolić fałszywego alarmu 5 km ani fałszywego wjazdu.
        float fixAccuracyM = loc.hasAccuracy() ? loc.getAccuracy() : -1.0f;
        if (fixAccuracyM > MAX_APPROACH_ACCURACY_M && lastFixTimeMs > 0L && (nowMs - lastFixTimeMs) < 120_000L) {
            return;
        }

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

        double distToDutyEnd = dists[stops.size() - 1];
        syncAdaptiveWakeLock(distToDutyEnd);

        // Ochrona stacji początkowej: nigdy nie graj gongu przyjazdowego na stacji początkowej obsługi (indeks 0 przy >= 2 stacjach)
        // ani na pierwszej próbce po starcie usługi.
        boolean wasInitialFix = !initialFixProcessed;
        initialFixProcessed = true;
        if (stops.size() >= 2) {
            String originKey = trainKey + "_" + stops.get(0).name.toUpperCase(Locale.ROOT).trim();
            arrivedStations.add(originKey);
            if (!normalizeStationName(stops.get(0).name).equals(normalizeStationName(stops.get(stops.size() - 1).name))) {
                alertedStations.add(originKey);
            }
        }
        if (wasInitialFix && minDist <= STATION_ARRIVAL_KM) {
            String initArrivalKey = trainKey + "_" + stops.get(closestIdx).name.toUpperCase(Locale.ROOT).trim();
            arrivedStations.add(initArrivalKey);
        }

        Locale plLocale = Locale.forLanguageTag("pl");
        boolean isOriginDepartureStop = (closestIdx == 0 && stops.size() >= 2);
        boolean accuracyReliableForArrival = (fixAccuracyM <= 0.0f || fixAccuracyM <= MAX_ARRIVAL_ACCURACY_M);

        // 3. Postój / wjazd w obrębie stacji (<= 0.85 km)
        if (minDist <= STATION_PROXIMITY_KM || stops.size() < 2) {
            StopPoint st = stops.get(closestIdx);
            boolean atDutyEnd = isDutyEndStop(st) && !isOriginDepartureStop;
            cancelStationAlertNotification();

            if (minDist <= STATION_ARRIVAL_KM && accuracyReliableForArrival && !isOriginDepartureStop) {
                if (atDutyEnd && !arrivedAtDutyEnd && (!wasInitialFix || stops.size() == 1)) {
                    arrivedAtDutyEnd = true;
                    arrivedAtDutyEndMs = System.currentTimeMillis();
                    syncAdaptiveWakeLock(distToDutyEnd);
                }

                if (alertsEnabled) {
                    String arrivalKey = trainKey + "_" + st.name.toUpperCase(Locale.ROOT).trim();
                    if (!arrivedStations.contains(arrivalKey)) {
                        arrivedStations.add(arrivalKey);
                        StationTtsSpeaker.cancelPending();
                        postStationArrivalNotification(this, st.name, minDist, trainLabel, criticalMode, atDutyEnd);
                        StationTrackingPlugin.emitStationArrivalFromService(st.name, minDist, arrivalKey);
                        try {
                            JSONObject d = new JSONObject();
                            d.put("station", st.name);
                            d.put("distKm", BetaLogStore.round1(minDist));
                            d.put("acc", loc.hasAccuracy() ? Math.round(loc.getAccuracy()) : -1);
                            d.put("critical", criticalMode);
                            d.put("isEnd", atDutyEnd);
                            d.put("lat4", BetaLogStore.roundCoord4(userLat));
                            d.put("lon4", BetaLogStore.roundCoord4(userLng));
                            BetaLogStore.log(this, "info", "alert", "alert_arrival", d);
                        } catch (Exception ignored) {}
                    }
                }
            }

            String shortText;
            String bigText;
            boolean inArrivalRing = (minDist <= STATION_ARRIVAL_KM && !isOriginDepartureStop);
            int metersNow = Math.max(0, (int) Math.round(minDist * 1000.0));
            String kickerAtStation = inArrivalRing
                ? "WJAZD NA STACJĘ • GONG 500 M"
                : (atDutyEnd ? "STACJA KOŃCOWA OBSŁUGI" : "POSTÓJ NA STACJI");
            String subAtStation;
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
                subAtStation = String.format(
                    plLocale,
                    "W obrębie stacji (~%d m) • Następna: %s",
                    metersNow, nextStop.name
                );
            } else {
                shortText = String.format(plLocale, "Stacja końcowa obsługi: %s (%.1f km)", st.name, minDist);
                bigText = shortText;
                subAtStation = String.format(
                    plLocale,
                    "Stacja końcowa (~%d m) • Obsługa zakończy się automatycznie",
                    metersNow
                );
            }
            NotifVisualState atStationVisual = new NotifVisualState(
                inArrivalRing ? "arrival" : "normal",
                kickerAtStation,
                st.name,
                subAtStation,
                closestIdx,
                inArrivalRing ? "500 M" : "GPS + PLK"
            );
            updateTrackingNotification(title, shortText, bigText, (inArrivalRing ? "arr:" : "st:") + closestIdx, atStationVisual);
            evaluateHybridDutyCompletion(distToDutyEnd, speedKmh);
            saveLastFix(userLat, userLng);
            return;
        }

        // Wyjechaliśmy poza strefę stacji (> 0.85 km)
        cancelStationArrivalNotification();

        // 4. Projekcja geometryczna na szlaku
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
        boolean nextIsEnd = isDutyEndStop(segEnd);

        // 5. Oblicz próg zbliżania i zaktualizuj bogate powiadomienie na pasku oraz ekranie blokady
        double distBetween = distanceKm(segStart.lat, segStart.lng, segEnd.lat, segEnd.lng);
        double approachThresholdKm = Math.min(5.0, distBetween * 0.5);
        boolean inApproachZone = (segEndDist <= approachThresholdKm && segEndDist > STATION_PROXIMITY_KM);

        String nextPrefix = nextIsEnd ? "Koniec obsługi: " : "Następna stacja: ";
        String shortText = String.format(
            plLocale,
            "Odjechałeś: %s (%.1f km) • %s%s (%.1f km)",
            segStart.name, segStartDist, nextIsEnd ? "Koniec: " : "Następna: ", segEnd.name, segEndDist
        );
        String bigText = String.format(
            plLocale,
            "Odjechałeś ze stacji: %s (%.1f km)\n%s%s (%.1f km)",
            segStart.name, segStartDist, nextPrefix, segEnd.name, segEndDist
        );
        String segKicker = inApproachZone
            ? (ttsEnabled ? "ALARM ZBLIŻANIA • 3× GONG + TTS" : "ALARM ZBLIŻANIA • 3× GONG")
            : ((nextIsEnd ? "STACJA KOŃCOWA" : "NASTĘPNA STACJA") + (speedSuffix.isEmpty() ? "" : speedSuffix));
        String segSub = inApproachZone
            ? String.format(plLocale, "Pozostało ~%.1f km • Wygłoś komunikat pożegnalny", segEndDist)
            : String.format(plLocale, "Pozostało ~%.1f km • Odjechałeś: %s", segEndDist, segStart.name);
        NotifVisualState segVisual = new NotifVisualState(
            inApproachZone ? "approach" : "normal",
            segKicker,
            segEnd.name,
            segSub,
            bestSegIdx + 1,
            inApproachZone ? "ALARM 5 KM" : "GPS + PLK"
        );
        updateTrackingNotification(title, shortText, bigText, (inApproachZone ? "app:" : "seg:") + bestSegIdx, segVisual);

        // 6. Alarm zbliżania: 3x ding-dong + lektor TTS (tylko na zbliżaniu!)
        if (alertsEnabled && inApproachZone) {
            String alertKey = trainKey + "_" + segEnd.name.toUpperCase(Locale.ROOT).trim();
            if (!alertedStations.contains(alertKey)) {
                alertedStations.add(alertKey);
                String alertTitle = nextIsEnd
                    ? ("Zbliżasz się do stacji końcowej: " + segEnd.name)
                    : ("Zbliżasz się do stacji: " + segEnd.name);
                String alertBody = String.format(
                    plLocale,
                    "Odległość: ~%.1f km (%s). Wygłoś komunikat pożegnalny.",
                    segEndDist,
                    trainLabel
                );
                postStationAlertNotification(this, alertTitle, alertBody, NOTIFICATION_ID_ALERT, criticalMode);
                if (ttsEnabled) {
                    StationTtsSpeaker.speakApproachAfterChime(this, segEnd.name, TTS_DELAY_AFTER_APPROACH_CHIME_MS, criticalMode);
                }
                StationTrackingPlugin.emitStationAlertFromService(segEnd.name, segEndDist, alertKey);
                try {
                    JSONObject d = new JSONObject();
                    d.put("station", segEnd.name);
                    d.put("distKm", BetaLogStore.round1(segEndDist));
                    d.put("thrKm", BetaLogStore.round1(approachThresholdKm));
                    d.put("acc", loc.hasAccuracy() ? Math.round(loc.getAccuracy()) : -1);
                    d.put("critical", criticalMode);
                    d.put("tts", ttsEnabled);
                    d.put("isEnd", nextIsEnd);
                    d.put("lat4", BetaLogStore.roundCoord4(userLat));
                    d.put("lon4", BetaLogStore.roundCoord4(userLng));
                    BetaLogStore.log(this, "info", "alert", "alert_approach", d);
                } catch (Exception ignored) {}
            }
        } else if (segEndDist <= STATION_PROXIMITY_KM) {
            cancelStationAlertNotification();
        }

        evaluateHybridDutyCompletion(distToDutyEnd, speedKmh);
        saveLastFix(userLat, userLng);
    }

    /**
     * Hybrydowa maszyna stanów zakończenia obsługi pociągu (GPS + odhaczenia w wykonaniu PLK).
     */
    private void evaluateHybridDutyCompletion(double distToDutyEndKm, float speedKmh) {
        if (!running || toStation == null || toStation.isEmpty()) return;
        long now = System.currentTimeMillis();

        if (!Double.isNaN(distToDutyEndKm)) {
            lastKnownDistToDutyEndKm = distToDutyEndKm;
            lastKnownDistToDutyEndMs = now;
        }

        double effectiveDistKm = !Double.isNaN(distToDutyEndKm)
            ? distToDutyEndKm
            : ((now - lastKnownDistToDutyEndMs) <= 180_000L ? lastKnownDistToDutyEndKm : Double.NaN);

        // Veto GPS: jeśli mamy świeży odczyt GPS i jesteśmy ponad 3 km od stacji DO (i jeszcze na nią nie wjechaliśmy),
        // NIE wolno automatycznie kończyć obsługi na podstawie samego PLK (chroni przed błędem/prognozą z PLK).
        boolean gpsVetoesPlkOnly = !arrivedAtDutyEnd && !Double.isNaN(effectiveDistKm) && effectiveDistKm > 3.0;
        if (gpsVetoesPlkOnly && (plkEndActualArrival || plkEndActualDeparture || plkTrainCompleted) && (now - lastPlkVetoLogMs) >= 180_000L) {
            lastPlkVetoLogMs = now;
            try {
                JSONObject d = new JSONObject();
                d.put("distEndKm", BetaLogStore.round1(effectiveDistKm));
                d.put("plkArr", plkEndActualArrival);
                d.put("plkDep", plkEndActualDeparture);
                d.put("plkComp", plkTrainCompleted);
                if (lastKnownFix != null) {
                    d.put("lat4", BetaLogStore.roundCoord4(lastKnownFix.getLatitude()));
                    d.put("lon4", BetaLogStore.roundCoord4(lastKnownFix.getLongitude()));
                }
                BetaLogStore.log(this, "warn", "plk", "plk_vetoed_by_gps", d);
            } catch (Exception ignored) {}
        }

        // Śledź postój / oddalenie po wjeździe na stację końcową obsługi
        if (arrivedAtDutyEnd) {
            boolean isSlowOrUnknown = Float.isNaN(speedKmh) || speedKmh < 5.0f;
            boolean leftEndStationAfterArrival = !Double.isNaN(effectiveDistKm) && effectiveDistKm > 1.2;
            if (isSlowOrUnknown || leftEndStationAfterArrival) {
                if (stationaryAtDutyEndSinceMs == 0L) {
                    stationaryAtDutyEndSinceMs = now;
                }
            } else {
                stationaryAtDutyEndSinceMs = 0L;
            }
        }

        // 1. Hybryda GPS + PLK (najpewniejszy sygnał): wjazd <= 500 m + potwierdzone (cf=1) actualArrival w PLK + 75s bufor na wyhamowanie
        if (arrivedAtDutyEnd && plkEndActualArrival && (now - arrivedAtDutyEndMs) >= HYBRID_DWELL_GRACE_MS) {
            completeDutyAndStop("hybrid_gps_plk");
            return;
        }

        // 2. Tylko PLK (dworzec podziemny / brak GPS — wyłączone gdy świeży GPS mówi, że jesteśmy > 3 km przed stacją DO!):
        if (!gpsVetoesPlkOnly) {
            if (!toStationIsTerminal && plkEndActualDeparture) {
                completeDutyAndStop("plk_departed_end");
                return;
            }
            if (toStationIsTerminal && plkTrainCompleted && plkTrainCompletedDetectedMs > 0L && (now - plkTrainCompletedDetectedMs) >= 90_000L) {
                completeDutyAndStop("plk_completed");
                return;
            }
            if (plkEndActualArrival && plkEndActualArrivalDetectedMs > 0L && (now - plkEndActualArrivalDetectedMs) >= PLK_ONLY_ARRIVAL_GRACE_MS) {
                completeDutyAndStop("plk_arrived_grace");
                return;
            }
        }

        // 3. Tylko GPS offline (brak sieci / awaria PLK): 5 min postoju na stacji końcowej po wjeździe <= 500 m
        if (arrivedAtDutyEnd && stationaryAtDutyEndSinceMs > 0L && (now - stationaryAtDutyEndSinceMs) >= OFFLINE_GPS_DWELL_MS) {
            completeDutyAndStop("gps_offline_dwell");
            return;
        }

        // Odpytuj lekki dokument PLK tylko w strefie końcowej (< 15 km od stacji DO lub blisko planowego przyjazdu,
        // ale NIE odpytuj co 90 s z powodu samego czasu, jeśli świeży GPS potwierdza, że do stacji DO jest > 20 km).
        boolean inEndZoneByGps = arrivedAtDutyEnd || (!Double.isNaN(effectiveDistKm) && effectiveDistKm <= PLK_POLL_DISTANCE_KM);
        boolean freshGpsFarFromEnd = !arrivedAtDutyEnd && !Double.isNaN(effectiveDistKm) && effectiveDistKm > 20.0;
        boolean inEndZoneByTime = !freshGpsFarFromEnd && toStationPlannedArrivalMs > 0L && now >= (toStationPlannedArrivalMs - 10L * 60L * 1000L);
        if ((inEndZoneByGps || inEndZoneByTime) && !plkCheckInFlight && (now - lastPlkCheckMs) >= PLK_POLL_INTERVAL_MS) {
            triggerBackgroundPlkExecutionCheck();
        }
    }

    private void triggerBackgroundPlkExecutionCheck() {
        if (trainNumber == null || trainNumber.isEmpty() || operatingDate == null || operatingDate.isEmpty()) return;
        final String primaryDigits = extractPrimaryTrainDigits(trainNumber);
        if (primaryDigits.isEmpty()) return;
        int bucket = computeDelayBucket(primaryDigits);
        if (bucket <= 0) return;

        plkCheckInFlight = true;
        lastPlkCheckMs = System.currentTimeMillis();
        final String docId = operatingDate + "_" + bucket;
        final String parityTwinDigits = computeParityTwinDigits(primaryDigits);
        final String strippedPrimary = stripLeadingZeros(primaryDigits);
        final String strippedTwin = stripLeadingZeros(parityTwinDigits);
        final String targetEndNorm = normalizeStationName(toStation);

        acquirePlkWakeLockSafely();
        plkExecutor.execute(() -> {
            boolean foundArr = false;
            boolean foundDep = false;
            boolean foundCompleted = false;
            int httpCode = -1;
            String errMsg = null;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(DELAY_DB_REST_BASE + docId);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                httpCode = conn.getResponseCode();
                if (httpCode == 200) {
                    StringBuilder sb = new StringBuilder();
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                    }
                    JSONObject root = new JSONObject(sb.toString());
                    JSONObject fields = root.optJSONObject("fields");
                    JSONObject trainsField = fields != null ? fields.optJSONObject("trains") : null;
                    JSONObject trainsMap = trainsField != null ? trainsField.optJSONObject("mapValue") : null;
                    JSONObject trainEntries = trainsMap != null ? trainsMap.optJSONObject("fields") : null;

                    if (trainEntries != null) {
                        Iterator<String> keys = trainEntries.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            JSONObject entry = trainEntries.optJSONObject(k);
                            JSONObject mv = entry != null ? entry.optJSONObject("mapValue") : null;
                            JSONObject tf = mv != null ? mv.optJSONObject("fields") : null;
                            if (tf == null) continue;

                            String nr = stripLeadingZeros(extractPrimaryTrainDigits(readFirestoreString(tf, "nr")));
                            String anr = stripLeadingZeros(extractPrimaryTrainDigits(readFirestoreString(tf, "anr")));
                            boolean matchesPrimary = !strippedPrimary.isEmpty() && (strippedPrimary.equals(nr) || strippedPrimary.equals(anr));
                            boolean matchesTwin = !strippedTwin.isEmpty() && (strippedTwin.equals(nr) || strippedTwin.equals(anr));
                            if (!matchesPrimary && !matchesTwin) continue;

                            String sc = readFirestoreString(tf, "sc").toLowerCase(Locale.ROOT);
                            if ("completed".equals(sc) || "terminated".equals(sc) || "finished".equals(sc) || "c".equals(sc)) {
                                foundCompleted = true;
                            }

                            JSONObject stField = tf.optJSONObject("st");
                            JSONObject av = stField != null ? stField.optJSONObject("arrayValue") : null;
                            JSONArray vals = av != null ? av.optJSONArray("values") : null;
                            if (vals != null) {
                                for (int i = 0; i < vals.length(); i++) {
                                    JSONObject item = vals.optJSONObject(i);
                                    JSONObject smv = item != null ? item.optJSONObject("mapValue") : null;
                                    JSONObject sf = smv != null ? smv.optJSONObject("fields") : null;
                                    if (sf == null) continue;
                                    String stName = normalizeStationName(readFirestoreString(sf, "n"));
                                    if (stName.equals(targetEndNorm)) {
                                        // KRYTYCZNE: PLK wypełnia aa/ad również prognozami dla PRZYSZŁYCH stacji!
                                        // Wyłącznie cf == 1 (isConfirmed) oznacza faktycznie potwierdzone wykonanie stacji.
                                        boolean isConfirmed = readFirestoreBoolOrOne(sf, "cf");
                                        if (isConfirmed) {
                                            String aa = readFirestoreString(sf, "aa");
                                            String ad = readFirestoreString(sf, "ad");
                                            if (!aa.isEmpty()) foundArr = true;
                                            if (!ad.isEmpty()) foundDep = true;
                                            if (aa.isEmpty() && ad.isEmpty()) foundArr = true;
                                        }
                                    }
                                }
                            }
                            break;
                        }
                    }
                }
            } catch (Exception e) {
                errMsg = e.getClass().getSimpleName() + ": " + String.valueOf(e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
                releasePlkWakeLockSafely();
            }

            try {
                JSONObject d = new JSONObject();
                d.put("doc", docId);
                d.put("http", httpCode);
                d.put("arr", foundArr);
                d.put("dep", foundDep);
                d.put("comp", foundCompleted);
                if (!Double.isNaN(lastKnownDistToDutyEndKm)) {
                    d.put("distEndKm", BetaLogStore.round1(lastKnownDistToDutyEndKm));
                }
                if (errMsg != null) {
                    d.put("err", errMsg);
                }
                BetaLogStore.log(StationTrackingService.this, errMsg != null || (httpCode > 0 && httpCode != 200) ? "warn" : "info", "plk", "plk_poll", d);
            } catch (Exception ignored) {}

            final boolean fArr = foundArr;
            final boolean fDep = foundDep;
            final boolean fComp = foundCompleted;
            mainHandler.post(() -> {
                plkCheckInFlight = false;
                if (!running) return;
                long nowTs = System.currentTimeMillis();
                if (fArr && !plkEndActualArrival) {
                    plkEndActualArrival = true;
                    plkEndActualArrivalDetectedMs = nowTs;
                }
                if (fDep) {
                    plkEndActualDeparture = true;
                }
                if (fComp && !plkTrainCompleted) {
                    plkTrainCompleted = true;
                    plkTrainCompletedDetectedMs = nowTs;
                }
                evaluateHybridDutyCompletion(Double.NaN, Float.NaN);
            });
        });
    }

    private static String readFirestoreString(JSONObject fields, String key) {
        if (fields == null) return "";
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return "";
        if (f.has("stringValue")) return f.optString("stringValue", "").trim();
        if (f.has("integerValue")) return f.optString("integerValue", "").trim();
        return "";
    }

    private static boolean readFirestoreBoolOrOne(JSONObject fields, String key) {
        if (fields == null) return false;
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return false;
        if (f.has("booleanValue")) return f.optBoolean("booleanValue", false);
        if (f.has("integerValue")) {
            String iv = f.optString("integerValue", "").trim();
            return "1".equals(iv);
        }
        if (f.has("stringValue")) {
            String sv = f.optString("stringValue", "").trim().toLowerCase(Locale.ROOT);
            return "1".equals(sv) || "true".equals(sv);
        }
        return false;
    }

    public static String extractPrimaryTrainDigitsPublic(String trainNumRaw) {
        return extractPrimaryTrainDigits(trainNumRaw);
    }

    public static String stripLeadingZerosPublic(String digits) {
        return stripLeadingZeros(digits);
    }

    public static String computeParityTwinDigitsPublic(String primaryDigits) {
        return computeParityTwinDigits(primaryDigits);
    }

    public static int computeDelayBucketPublic(String trainNumRaw) {
        return computeDelayBucket(trainNumRaw);
    }

    public static String normalizeStationNamePublic(String raw) {
        return normalizeStationName(raw);
    }

    private static String extractPrimaryTrainDigits(String trainNumRaw) {
        if (trainNumRaw == null) return "";
        Matcher m = FIRST_DIGITS_PATTERN.matcher(trainNumRaw.trim());
        return m.find() ? m.group(1) : "";
    }

    private static String stripLeadingZeros(String digits) {
        if (digits == null || digits.isEmpty()) return "";
        String s = digits.replaceFirst("^0+", "");
        return s.isEmpty() ? digits : s;
    }

    private static String computeParityTwinDigits(String primaryDigits) {
        if (primaryDigits == null || primaryDigits.length() < 3 || primaryDigits.length() > 6) return "";
        try {
            int n = Integer.parseInt(primaryDigits);
            int twin = (n % 2 == 0) ? (n + 1) : (n - 1);
            return twin >= 0 ? String.valueOf(twin) : "";
        } catch (Exception e) {
            return "";
        }
    }

    private static int computeDelayBucket(String trainNumRaw) {
        String digits = extractPrimaryTrainDigits(trainNumRaw);
        if (digits.isEmpty()) return -1;
        try {
            int nr = Integer.parseInt(digits);
            return (Math.floorDiv(nr, 2) % 10) + 1;
        } catch (Exception e) {
            return -1;
        }
    }

    private static String normalizeStationName(String raw) {
        if (raw == null) return "";
        String s = raw.trim().toUpperCase(Locale.forLanguageTag("pl"))
            .replaceAll("\\s+", " ");
        s = s.replaceAll("\\bGŁÓWNY\\b|\\bGŁÓWNA\\b|\\bGŁÓWNE\\b|\\bGŁ\\.(?=\\s|$)|\\bGŁ(?=\\s|$)", "GL")
            .replaceAll("\\bCENTRALNY\\b|\\bCENTRALNA\\b|\\bCENTRALNE\\b|\\bCENTR\\.(?=\\s|$)|\\bCENTR(?=\\s|$)", "CENTR")
            .replaceAll("\\bWSCHODNI\\b|\\bWSCHODNIA\\b|\\bWSCH\\.(?=\\s|$)|\\bWSCH(?=\\s|$)", "WSCH")
            .replaceAll("\\bZACHODNI\\b|\\bZACHODNIA\\b|\\bZACH\\.(?=\\s|$)|\\bZACH(?=\\s|$)", "ZACH")
            .replaceAll("\\bPÓŁNOCNY\\b|\\bPÓŁNOCNA\\b|\\bPŁN\\.(?=\\s|$)|\\bPŁN(?=\\s|$)", "PLN")
            .replaceAll("\\bPOŁUDNIOWY\\b|\\bPOŁUDNIOWA\\b|\\bPŁD\\.(?=\\s|$)|\\bPOŁ\\.(?=\\s|$)", "PLD")
            .replaceAll("\\bOSOBOWY\\b|\\bOSOBOWA\\b|\\bOSOB\\.(?=\\s|$)", "OSOB")
            .replaceAll("\\bFABRYCZNA\\b|\\bFABRYCZNY\\b|\\bFABR\\.(?=\\s|$)", "FABR")
            .replaceAll("\\bKALISKA\\b|\\bKALISKI\\b|\\bKAL\\.(?=\\s|$)", "KAL")
            .replaceAll("\\bOSIEDLE\\b|\\bOS\\.(?=\\s|$)", "OS")
            .replaceAll("\\bMIASTO\\b|\\bM\\.(?=\\s|$)", "M")
            .replaceAll("\\bZDRÓJ\\b|\\bZDR\\.(?=\\s|$)", "ZDR");
        s = s.replace('Ł', 'L');
        s = Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{InCombiningDiacriticalMarks}+", "");
        return s.replace(".", " ").replaceAll("\\s+", " ").trim();
    }

    private void saveLastFix(double lat, double lng) {
        if (Double.isNaN(lastFixLat) || distanceKm(lastFixLat, lastFixLng, lat, lng) >= 0.08) {
            lastFixLat = lat;
            lastFixLng = lng;
            lastFixTimeMs = System.currentTimeMillis();
        }
    }

    private String buildTrackingTitle(String speedSuffix) {
        return "Stacja Alert • " + trainLabel + (speedSuffix != null ? speedSuffix : "");
    }

    private String buildDefaultStatusText() {
        String seg = (!fromStation.isEmpty() && !toStation.isEmpty())
            ? ("Obsługa: " + fromStation + " → " + toStation)
            : "Śledzenie GPS aktywne w tle";
        return seg + (alertsEnabled ? " • Alarm WŁ." : "");
    }

    private PendingIntent createStopTrackingPendingIntent() {
        Intent stopIntent = new Intent(this, StationTrackingService.class);
        stopIntent.setAction(ACTION_STOP_FROM_NOTIF);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, 2002, stopIntent, flags);
    }

    private NotifVisualState buildDefaultVisualState() {
        String firstStation = !stops.isEmpty() ? stops.get(0).name : "Ustalanie pozycji GPS...";
        String sub = (!fromStation.isEmpty() && !toStation.isEmpty())
            ? ("Odcinek: " + fromStation + " → " + toStation)
            : "Śledzenie GPS aktywne w tle";
        return new NotifVisualState(
            "normal",
            "AKTYWNA OBSŁUGA • GPS LIVE",
            firstStation,
            sub,
            0,
            "GPS + PLK"
        );
    }

    private void bindNotificationStationRow(
        RemoteViews rv,
        int rowId,
        int nameId,
        int doId,
        int platId,
        int radioId,
        int gsmrId,
        int delayId,
        int timeId,
        StopPoint sp,
        boolean isPrimaryRow
    ) {
        if (sp == null) {
            rv.setViewVisibility(rowId, View.GONE);
            return;
        }
        rv.setViewVisibility(rowId, View.VISIBLE);
        rv.setInt(rowId, "setBackgroundResource", isPrimaryRow ? R.drawable.notif_row_active_bg : R.drawable.notif_row_bg);
        rv.setTextViewText(nameId, sp.name);

        boolean isEnd = isDutyEndStop(sp);
        rv.setViewVisibility(doId, isEnd ? View.VISIBLE : View.GONE);

        if (!sp.platform.isEmpty()) {
            String pLabel = sp.platform.startsWith("Peron") || sp.platform.startsWith("BUS") || sp.platform.startsWith("tor")
                ? sp.platform
                : ("Peron " + sp.platform);
            rv.setTextViewText(platId, pLabel);
            rv.setViewVisibility(platId, View.VISIBLE);
        } else {
            rv.setViewVisibility(platId, View.GONE);
        }

        if (!sp.radio.isEmpty()) {
            rv.setTextViewText(radioId, sp.radio);
            rv.setViewVisibility(radioId, View.VISIBLE);
        } else {
            rv.setViewVisibility(radioId, View.GONE);
        }

        rv.setViewVisibility(gsmrId, sp.gsmR ? View.VISIBLE : View.GONE);

        if (!sp.delay.isEmpty() && !"0m".equals(sp.delay) && !"+0m".equals(sp.delay)) {
            rv.setTextViewText(delayId, sp.delay);
            rv.setViewVisibility(delayId, View.VISIBLE);
        } else {
            rv.setViewVisibility(delayId, View.GONE);
        }

        if (!sp.planTime.isEmpty()) {
            rv.setTextViewText(timeId, sp.planTime);
            rv.setViewVisibility(timeId, View.VISIBLE);
        } else {
            rv.setViewVisibility(timeId, View.GONE);
        }
    }

    private Notification buildTrackingNotification(String title, String shortText, String bigText, NotifVisualState visual) {
        NotifVisualState vs = visual != null ? visual : buildDefaultVisualState();
        lastNotifSignature = title + "|" + bigText + "|" + vs.mode + "|" + vs.upcomingStartIdx;
        lastNotifUpdateMs = System.currentTimeMillis();

        int accentColor = "arrival".equals(vs.mode)
            ? Color.parseColor("#10b981")
            : Color.parseColor("#38bdf8");

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_TRACKING_ID)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(accentColor)
            .setContentTitle(title)
            .setContentText(shortText)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(createOpenAppPendingIntent(this))
            .addAction(0, "Zatrzymaj", createStopTrackingPendingIntent());

        try {
            String pkg = getPackageName();
            boolean isApproach = "approach".equals(vs.mode);
            boolean isArrival = "arrival".equals(vs.mode);

            // 1. Widok zwinięty (pasek powiadomień)
            RemoteViews collapsed = new RemoteViews(pkg, R.layout.notif_tracking_collapsed);
            collapsed.setTextViewText(R.id.notifCollapsedTitle, vs.stationName);
            collapsed.setTextViewText(R.id.notifCollapsedSub, vs.subtitle);
            collapsed.setTextViewText(R.id.notifCollapsedBadge, vs.badgeText);
            collapsed.setImageViewResource(R.id.notifCollapsedIcon, isArrival ? R.drawable.ic_notif_train : R.drawable.ic_notif_bell);
            collapsed.setInt(R.id.notifCollapsedIcon, "setBackgroundResource", isArrival ? R.drawable.notif_icon_box_emerald : R.drawable.notif_icon_box_sky);

            // 2. Widok rozwinięty / ekran blokady (Midnight Glass + lista najbliższych stacji)
            RemoteViews expanded = new RemoteViews(pkg, R.layout.notif_tracking_expanded);
            String headerRoute = (!fromStation.isEmpty() && !toStation.isEmpty())
                ? ("Obsługa: " + fromStation + " → " + toStation)
                : ("Obsługa: " + trainLabel);
            expanded.setTextViewText(R.id.notifHeaderRoute, headerRoute);
            expanded.setTextViewText(R.id.notifHeaderBadge, vs.badgeText);

            int bannerBgRes = isApproach
                ? R.drawable.notif_banner_alarm_bg
                : (isArrival ? R.drawable.notif_banner_arrival_bg : R.drawable.notif_banner_normal_bg);
            expanded.setInt(R.id.notifBannerBox, "setBackgroundResource", bannerBgRes);
            expanded.setImageViewResource(R.id.notifBannerIcon, isArrival ? R.drawable.ic_notif_train : R.drawable.ic_notif_bell);
            expanded.setInt(R.id.notifBannerIcon, "setBackgroundResource", isArrival ? R.drawable.notif_icon_box_emerald : R.drawable.notif_icon_box_sky);
            expanded.setTextViewText(R.id.notifBannerKicker, vs.kicker);
            expanded.setTextColor(
                R.id.notifBannerKicker,
                isArrival ? Color.parseColor("#34D399") : Color.parseColor("#38BDF8")
            );
            expanded.setTextViewText(R.id.notifBannerStation, vs.stationName);
            expanded.setTextViewText(R.id.notifBannerSub, vs.subtitle);

            int startIdx = Math.max(0, vs.upcomingStartIdx);
            StopPoint r1 = (startIdx < stops.size()) ? stops.get(startIdx) : null;
            StopPoint r2 = (startIdx + 1 < stops.size()) ? stops.get(startIdx + 1) : null;
            StopPoint r3 = (startIdx + 2 < stops.size()) ? stops.get(startIdx + 2) : null;

            bindNotificationStationRow(
                expanded, R.id.notifRow1, R.id.notifRow1Name, R.id.notifRow1Do, R.id.notifRow1Plat,
                R.id.notifRow1Radio, R.id.notifRow1Gsmr, R.id.notifRow1Delay, R.id.notifRow1Time, r1, true
            );
            bindNotificationStationRow(
                expanded, R.id.notifRow2, R.id.notifRow2Name, R.id.notifRow2Do, R.id.notifRow2Plat,
                R.id.notifRow2Radio, R.id.notifRow2Gsmr, R.id.notifRow2Delay, R.id.notifRow2Time, r2, false
            );
            bindNotificationStationRow(
                expanded, R.id.notifRow3, R.id.notifRow3Name, R.id.notifRow3Do, R.id.notifRow3Plat,
                R.id.notifRow3Radio, R.id.notifRow3Gsmr, R.id.notifRow3Delay, R.id.notifRow3Time, r3, false
            );

            builder
                .setStyle(new NotificationCompat.DecoratedCustomViewStyle())
                .setCustomContentView(collapsed)
                .setCustomBigContentView(expanded);
        } catch (Exception e) {
            try {
                BetaLogStore.log(this, "warn", "sys", "notif_render_error", new JSONObject().put("msg", String.valueOf(e.getMessage())));
            } catch (Exception ignored) {}
            builder.setStyle(new NotificationCompat.BigTextStyle().bigText(bigText));
        }

        Notification built = builder.build();
        lastTrackingNotification = built;
        return built;
    }

    private void updateTrackingNotification(String title, String shortText, String bigText, String stateKey, NotifVisualState visual) {
        if (bigText == null) return;
        NotifVisualState vs = visual != null ? visual : buildDefaultVisualState();
        String sig = title + "|" + bigText + "|" + vs.mode + "|" + vs.upcomingStartIdx;
        if (sig.equals(lastNotifSignature)) return;
        String cleanState = stateKey != null ? stateKey : "";
        long nowMs = System.currentTimeMillis();
        boolean stateChanged = !cleanState.equals(lastNotifStateKey);
        if (!stateChanged && lastNotifUpdateMs > 0L && (nowMs - lastNotifUpdateMs) < NOTIF_MIN_UPDATE_INTERVAL_MS) {
            return;
        }
        lastNotifStateKey = cleanState;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID_TRACKING, buildTrackingNotification(title, shortText, bigText, vs));
        }
    }

    private void cancelStationAlertNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFICATION_ID_ALERT);
    }

    private void cancelStationArrivalNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFICATION_ID_ARRIVAL);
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
