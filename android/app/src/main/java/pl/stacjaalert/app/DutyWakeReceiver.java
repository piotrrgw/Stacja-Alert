package pl.stacjaalert.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Odbiornik wybudzania kolejnego pociągu z Planu zmiany (AlarmManager.setAlarmClock):
 * - Po zakończeniu pociągu GPS jest wyłączany (tryb uśpienia 0% baterii),
 * - Na 5/10/15 min przed odjazdem kolejnego pociągu budzi usługę bez otwierania WebView,
 * - Obsługuje inteligentne dosypianie przy dużym opóźnieniu PLK (>= 20 min),
 * - Przy blokadzie startu FGS w tle wystawia głośne powiadomienie z akcją 1-klik.
 */
public class DutyWakeReceiver extends BroadcastReceiver {

    public static final String ACTION_WAKE_NEXT_DUTY = "pl.stacjaalert.app.DUTY_WAKE_NEXT";
    public static final String ACTION_WAKE_NOW_FROM_NOTIF = "pl.stacjaalert.app.DUTY_WAKE_NOW_NOTIF";
    public static final String ACTION_CANCEL_QUEUE_FROM_NOTIF = "pl.stacjaalert.app.DUTY_CANCEL_QUEUE_NOTIF";
    public static final String ACTION_CHECK_INCOMING_TRAIN = "pl.stacjaalert.app.DUTY_CHECK_INCOMING";

    public static final int NOTIFICATION_ID_STANDBY = 52005;
    public static final int NOTIFICATION_ID_WAKE_FALLBACK = 52006;
    public static final int NOTIFICATION_ID_INCOMING_TRAIN = 52008;

    private static final int REQ_CODE_WAKE_ALARM = 5301;
    private static final int REQ_CODE_WAKE_NOW = 5302;
    private static final int REQ_CODE_CANCEL_QUEUE = 5303;
    private static final int REQ_CODE_INCOMING_CHECK = 5304;
    private static final int SMART_DELAY_MIN_THRESHOLD = 20;
    private static final long MAX_SMART_SLEEP_RESCHEDULE_MS = 4L * 60L * 60L * 1000L;
    private static final String DELAY_DB_REST_BASE =
        "https://firestore.googleapis.com/v1/projects/train-delay-ic/databases/(default)/documents/delays_live/";

    private static final ExecutorService wakeExecutor = Executors.newSingleThreadExecutor();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        final Context appCtx = context.getApplicationContext();
        final String action = intent.getAction();

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            if (!StationTrackingService.isRunning() && DutyQueueStore.peekNext(appCtx) != null) {
                long savedWake = DutyQueueStore.getNextWakeAtMs(appCtx);
                if (savedWake > 0L) {
                    scheduleNextWakeup(appCtx, savedWake, null, false);
                }
            }
            return;
        }

        if (ACTION_CANCEL_QUEUE_FROM_NOTIF.equals(action)) {
            DutyQueueStore.clearQueue(appCtx);
            cancelScheduledWakeup(appCtx);
            StationTrackingPlugin.emitDutyQueueChangedFromNative();
            BetaLogStore.log(appCtx, "info", "duty", "queue_cancelled_notif", null);
            return;
        }

        if (ACTION_WAKE_NOW_FROM_NOTIF.equals(action)) {
            final PendingResult pr = goAsync();
            wakeExecutor.execute(() -> {
                try {
                    startNextDutyFromQueue(appCtx, false);
                } finally {
                    try { pr.finish(); } catch (Exception ignored) {}
                }
            });
            return;
        }

        if (ACTION_WAKE_NEXT_DUTY.equals(action)) {
            final PendingResult pr = goAsync();
            wakeExecutor.execute(() -> {
                PowerManager.WakeLock wl = acquireShortWakeLock(appCtx);
                try {
                    startNextDutyFromQueue(appCtx, true);
                } finally {
                    releaseWakeLock(wl);
                    try { pr.finish(); } catch (Exception ignored) {}
                }
            });
            return;
        }

        if (ACTION_CHECK_INCOMING_TRAIN.equals(action)) {
            final PendingResult pr = goAsync();
            wakeExecutor.execute(() -> {
                PowerManager.WakeLock wl = acquireShortWakeLock(appCtx);
                try {
                    checkIncomingThroughTrain(appCtx);
                } finally {
                    releaseWakeLock(wl);
                    try { pr.finish(); } catch (Exception ignored) {}
                }
            });
        }
    }

    public static long scheduleNextWakeup(Context ctx, long customWakeAtMs, String extraNote) {
        return scheduleNextWakeup(ctx, customWakeAtMs, extraNote, true);
    }

    public static long scheduleNextWakeup(Context ctx, long customWakeAtMs, String extraNote, boolean allowImmediatePastStart) {
        if (ctx == null) return 0L;
        Context appCtx = ctx.getApplicationContext();
        JSONObject next = DutyQueueStore.peekNext(appCtx);
        if (next == null) {
            cancelScheduledWakeup(appCtx);
            return 0L;
        }

        long now = System.currentTimeMillis();
        int leadMin = DutyQueueStore.getWakeLeadMin(appCtx);
        long plannedDepMs = next.optLong("plannedDepartureMs", 0L);
        long wakeAtMs = customWakeAtMs > 0L
            ? customWakeAtMs
            : (plannedDepMs > 0L ? (plannedDepMs - (leadMin * 60_000L)) : 0L);

        // Jeśli planujemy z ekranu konfiguracji (allowImmediatePastStart == false) i czas wybudzenia
        // jest w przeszłości, NIE uruchamiaj pociągu samoczynnie po 15 s — poczekaj na ręczny start lub edycję.
        if (wakeAtMs <= now + 5_000L) {
            if (!allowImmediatePastStart) {
                cancelScheduledWakeup(appCtx);
                return 0L;
            }
            // Poprzedni pociąg był opóźniony i już minął czas wybudzenia kolejnego -> wybudź po 15 s
            wakeAtMs = now + 15_000L;
        }

        AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            PendingIntent wakePi = createWakePendingIntent(appCtx);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(
                        wakeAtMs,
                        StationTrackingService.createOpenAppPendingIntent(appCtx)
                    );
                    am.setAlarmClock(info, wakePi);
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, wakeAtMs, wakePi);
                } else {
                    am.setExact(AlarmManager.RTC_WAKEUP, wakeAtMs, wakePi);
                }
            } catch (SecurityException se) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, wakeAtMs, wakePi);
                    } else {
                        am.set(AlarmManager.RTC_WAKEUP, wakeAtMs, wakePi);
                    }
                } catch (Exception ignored) {}
            } catch (Exception ignored) {}
        }

        String dutyId = next.optString("id", next.optString("trainKey", ""));
        DutyQueueStore.setScheduledWake(appCtx, wakeAtMs, dutyId);
        postStandbyNotification(appCtx, next, wakeAtMs, extraNote);
        scheduleIncomingCheckIfThroughTrain(appCtx, next, 0L);
        StationTrackingPlugin.emitDutyQueueChangedFromNative();

        try {
            JSONObject d = new JSONObject();
            d.put("train", next.optString("trainNumber", ""));
            d.put("from", next.optString("fromStation", ""));
            d.put("to", next.optString("toStation", ""));
            d.put("wakeAt", formatTimeHHmm(wakeAtMs));
            d.put("leadMin", leadMin);
            if (extraNote != null && !extraNote.isEmpty()) d.put("note", extraNote);
            BetaLogStore.log(appCtx, "info", "duty", "queue_standby_scheduled", d);
        } catch (Exception ignored) {}

        return wakeAtMs;
    }

    public static void cancelScheduledWakeup(Context ctx) {
        if (ctx == null) return;
        Context appCtx = ctx.getApplicationContext();
        try {
            AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.cancel(createWakePendingIntent(appCtx));
                am.cancel(createIncomingCheckPendingIntent(appCtx));
            }
        } catch (Exception ignored) {}
        DutyQueueStore.clearScheduledWake(appCtx);
        try {
            NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(NOTIFICATION_ID_STANDBY);
                nm.cancel(NOTIFICATION_ID_WAKE_FALLBACK);
            }
        } catch (Exception ignored) {}
    }

    public static boolean startNextDutyFromQueue(Context ctx, boolean allowSmartDelaySleep) {
        if (ctx == null) return false;
        Context appCtx = ctx.getApplicationContext();
        if (StationTrackingService.isRunning()) {
            return false;
        }
        JSONObject next = DutyQueueStore.peekNext(appCtx);
        if (next == null) {
            cancelScheduledWakeup(appCtx);
            return false;
        }

        // Inteligentne dosypianie przy dużym opóźnieniu PLK (>= 20 min)
        if (allowSmartDelaySleep && DutyQueueStore.isSmartDelaySleepEnabled(appCtx)) {
            long plannedDepMs = next.optLong("plannedDepartureMs", 0L);
            String trainNum = next.optString("trainNumber", "");
            String opDate = next.optString("operatingDate", "");
            String fromSt = next.optString("fromStation", "");
            if (plannedDepMs > 0L && !trainNum.isEmpty() && !opDate.isEmpty()) {
                int delayMin = fetchLiveDepartureDelayMinutes(trainNum, opDate, fromSt);
                if (delayMin >= SMART_DELAY_MIN_THRESHOLD) {
                    long now = System.currentTimeMillis();
                    int leadMin = Math.max(DutyQueueStore.getWakeLeadMin(appCtx), 10);
                    long effectiveDepMs = plannedDepMs + (delayMin * 60_000L);
                    long targetWakeMs = effectiveDepMs - (leadMin * 60_000L);
                    long minWorthSleepingMs = now + (5L * 60_000L);
                    long maxAllowedWakeMs = plannedDepMs + MAX_SMART_SLEEP_RESCHEDULE_MS;
                    if (targetWakeMs > minWorthSleepingMs && targetWakeMs <= maxAllowedWakeMs) {
                        String note = "Opóźnienie PLK +" + delayMin + " min — dosypianie";
                        try {
                            JSONObject d = new JSONObject();
                            d.put("train", trainNum);
                            d.put("delayMin", delayMin);
                            d.put("newWakeAt", formatTimeHHmm(targetWakeMs));
                            BetaLogStore.log(appCtx, "info", "plk", "queue_smart_delay_sleep", d);
                        } catch (Exception ignored) {}
                        scheduleNextWakeup(appCtx, targetWakeMs, note, false);
                        return false;
                    }
                }
            }
        }

        JSONObject popped = DutyQueueStore.popNext(appCtx);
        if (popped == null) {
            cancelScheduledWakeup(appCtx);
            return false;
        }
        cancelScheduledWakeup(appCtx);
        DutyQueueStore.setLastAutoStarted(appCtx, popped);

        Intent svcIntent = new Intent(appCtx, StationTrackingService.class);
        svcIntent.setAction(StationTrackingService.ACTION_START);
        svcIntent.putExtra(StationTrackingService.EXTRA_TRAIN_LABEL, popped.optString("trainLabel", "Pociąg PKP IC"));
        svcIntent.putExtra(StationTrackingService.EXTRA_TRAIN_KEY, popped.optString("trainKey", "TRAIN"));
        svcIntent.putExtra(StationTrackingService.EXTRA_TRAIN_NUMBER, popped.optString("trainNumber", ""));
        svcIntent.putExtra(StationTrackingService.EXTRA_OPERATING_DATE, popped.optString("operatingDate", ""));
        svcIntent.putExtra(StationTrackingService.EXTRA_FROM_STATION, popped.optString("fromStation", ""));
        svcIntent.putExtra(StationTrackingService.EXTRA_TO_STATION, popped.optString("toStation", ""));
        svcIntent.putExtra(StationTrackingService.EXTRA_TO_IS_TERMINAL, popped.optBoolean("toStationIsTerminal", true));
        svcIntent.putExtra(StationTrackingService.EXTRA_TO_PLANNED_ARR_MS, popped.optLong("toStationPlannedArrivalMs", 0L));
        JSONArray stopsArr = popped.optJSONArray("stops");
        svcIntent.putExtra(StationTrackingService.EXTRA_STOPS_JSON, stopsArr != null ? stopsArr.toString() : "[]");
        svcIntent.putExtra(StationTrackingService.EXTRA_ALERTS_ENABLED, popped.optBoolean("alertsEnabled", true));
        svcIntent.putExtra(StationTrackingService.EXTRA_TTS_ENABLED, popped.optBoolean("ttsEnabled", true));
        svcIntent.putExtra(StationTrackingService.EXTRA_CRITICAL_MODE, popped.optBoolean("criticalMode", true));

        try {
            ContextCompat.startForegroundService(appCtx, svcIntent);
            StationTrackingPlugin.emitDutyAutoStartedFromNative(popped);
            StationTrackingPlugin.emitDutyQueueChangedFromNative();
            try {
                JSONObject d = new JSONObject();
                d.put("train", popped.optString("trainNumber", ""));
                d.put("from", popped.optString("fromStation", ""));
                d.put("to", popped.optString("toStation", ""));
                BetaLogStore.log(appCtx, "info", "duty", "queue_auto_started", d);
            } catch (Exception ignored) {}
            return true;
        } catch (Exception e) {
            try {
                BetaLogStore.log(appCtx, "warn", "duty", "queue_fgs_blocked_fallback", new JSONObject().put("msg", String.valueOf(e.getMessage())));
            } catch (Exception ignored) {}
            postWakeFallbackNotification(appCtx, popped);
            StationTrackingPlugin.emitDutyQueueChangedFromNative();
            return false;
        }
    }

    private static void postStandbyNotification(Context ctx, JSONObject nextDuty, long wakeAtMs, String extraNote) {
        StationTrackingService.ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        String label = nextDuty.optString("trainLabel", "Pociąg PKP IC");
        String from = nextDuty.optString("fromStation", "");
        String to = nextDuty.optString("toStation", "");
        String wakeStr = formatTimeHHmm(wakeAtMs);
        String routeSeg = (!from.isEmpty() && !to.isEmpty()) ? (from + " → " + to) : label;

        String title = "Uśpienie między pociągami (GPS WYŁ.)";
        String shortBody = "Następny: " + label + " • Wybudzenie o " + wakeStr;
        String bigBody = "Następny pociąg: " + label + "\nOdcinek: " + routeSeg + "\nAuto-wybudzenie: " + wakeStr;
        if (extraNote != null && !extraNote.isEmpty()) {
            bigBody += "\n" + extraNote;
        }

        Intent wakeNowIntent = new Intent(ctx, DutyWakeReceiver.class);
        wakeNowIntent.setAction(ACTION_WAKE_NOW_FROM_NOTIF);
        PendingIntent wakeNowPi = PendingIntent.getBroadcast(ctx, REQ_CODE_WAKE_NOW, wakeNowIntent, pendingFlags());

        Intent cancelIntent = new Intent(ctx, DutyWakeReceiver.class);
        cancelIntent.setAction(ACTION_CANCEL_QUEUE_FROM_NOTIF);
        PendingIntent cancelPi = PendingIntent.getBroadcast(ctx, REQ_CODE_CANCEL_QUEUE, cancelIntent, pendingFlags());

        Notification notif = new NotificationCompat.Builder(ctx, StationTrackingService.CHANNEL_DUTY_DONE_ID)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#38bdf8"))
            .setContentTitle(title)
            .setContentText(shortBody)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(bigBody))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(StationTrackingService.createOpenAppPendingIntent(ctx))
            .addAction(0, "Wybudź teraz", wakeNowPi)
            .addAction(0, "Anuluj plan", cancelPi)
            .build();

        nm.notify(NOTIFICATION_ID_STANDBY, notif);
    }

    private static void postWakeFallbackNotification(Context ctx, JSONObject duty) {
        StationTrackingService.ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        String label = duty.optString("trainLabel", "Pociąg PKP IC");
        String from = duty.optString("fromStation", "");
        String to = duty.optString("toStation", "");
        boolean critical = duty.optBoolean("criticalMode", true);
        String chId = critical
            ? StationTrackingService.CHANNEL_APPROACH_CRITICAL_ID
            : StationTrackingService.CHANNEL_APPROACH_NORMAL_ID;

        String title = "Czas na kolejny pociąg: " + label;
        String body = "Odcinek: " + from + " → " + to + ". Kliknij, aby uruchomić obsługę i GPS.";

        Notification notif = new NotificationCompat.Builder(ctx, chId)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#10b981"))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(StationTrackingService.createOpenAppPendingIntent(ctx))
            .build();

        nm.notify(NOTIFICATION_ID_WAKE_FALLBACK, notif);
    }

    private static int fetchLiveDepartureDelayMinutes(String trainNumber, String operatingDate, String fromStation) {
        String primaryDigits = StationTrackingService.extractPrimaryTrainDigitsPublic(trainNumber);
        if (primaryDigits.isEmpty()) return 0;
        int bucket = StationTrackingService.computeDelayBucketPublic(primaryDigits);
        if (bucket <= 0) return 0;

        String docId = operatingDate + "_" + bucket;
        String strippedPrimary = StationTrackingService.stripLeadingZerosPublic(primaryDigits);
        String strippedTwin = StationTrackingService.stripLeadingZerosPublic(StationTrackingService.computeParityTwinDigitsPublic(primaryDigits));
        String fromNorm = StationTrackingService.normalizeStationNamePublic(fromStation);

        HttpURLConnection conn = null;
        try {
            URL url = new URL(DELAY_DB_REST_BASE + docId);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            if (conn.getResponseCode() != 200) return 0;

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
            if (trainEntries == null) return 0;

            Iterator<String> keys = trainEntries.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                JSONObject entry = trainEntries.optJSONObject(k);
                JSONObject mv = entry != null ? entry.optJSONObject("mapValue") : null;
                JSONObject tf = mv != null ? mv.optJSONObject("fields") : null;
                if (tf == null) continue;

                String nr = StationTrackingService.stripLeadingZerosPublic(StationTrackingService.extractPrimaryTrainDigitsPublic(readFsStr(tf, "nr")));
                String anr = StationTrackingService.stripLeadingZerosPublic(StationTrackingService.extractPrimaryTrainDigitsPublic(readFsStr(tf, "anr")));
                boolean match = (!strippedPrimary.isEmpty() && (strippedPrimary.equals(nr) || strippedPrimary.equals(anr)))
                    || (!strippedTwin.isEmpty() && (strippedTwin.equals(nr) || strippedTwin.equals(anr)));
                if (!match) continue;

                // Najpierw sprawdź opóźnienie na konkretnej stacji początkowej (odjazdu)
                JSONObject stField = tf.optJSONObject("st");
                JSONObject av = stField != null ? stField.optJSONObject("arrayValue") : null;
                JSONArray vals = av != null ? av.optJSONArray("values") : null;
                if (vals != null && !fromNorm.isEmpty()) {
                    for (int i = 0; i < vals.length(); i++) {
                        JSONObject item = vals.optJSONObject(i);
                        JSONObject smv = item != null ? item.optJSONObject("mapValue") : null;
                        JSONObject sf = smv != null ? smv.optJSONObject("fields") : null;
                        if (sf == null) continue;
                        String stName = StationTrackingService.normalizeStationNamePublic(readFsStr(sf, "n"));
                        if (stName.equals(fromNorm)) {
                            int stDelay = readFsInt(sf, "dd", readFsInt(sf, "da", readFsInt(sf, "d", -999)));
                            if (stDelay > -999) return Math.max(0, stDelay);
                        }
                    }
                }
                // Fallback: ogólne opóźnienie pociągu
                int trainDelay = readFsInt(tf, "d", readFsInt(tf, "dl", 0));
                return Math.max(0, trainDelay);
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return 0;
    }

    private static String readFsStr(JSONObject fields, String key) {
        if (fields == null) return "";
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return "";
        if (f.has("stringValue")) return f.optString("stringValue", "").trim();
        if (f.has("integerValue")) return f.optString("integerValue", "").trim();
        return "";
    }

    private static int readFsInt(JSONObject fields, String key, int fallback) {
        if (fields == null) return fallback;
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return fallback;
        try {
            if (f.has("integerValue")) return Integer.parseInt(f.optString("integerValue", "").trim());
            if (f.has("doubleValue")) return (int) Math.round(f.optDouble("doubleValue", fallback));
            if (f.has("stringValue")) return Integer.parseInt(f.optString("stringValue", "").trim());
        } catch (Exception ignored) {}
        return fallback;
    }

    private static String buildIncomingKey(JSONObject duty) {
        if (duty == null) return "";
        String tk = duty.optString("trainKey", duty.optString("trainNumber", "")).trim();
        String dt = duty.optString("operatingDate", "").trim();
        String fr = duty.optString("fromStation", "").trim().toUpperCase(Locale.ROOT);
        return tk + "|" + dt + "|" + fr;
    }

    private static void scheduleIncomingCheckIfThroughTrain(Context ctx, JSONObject duty, long customCheckAtMs) {
        if (ctx == null || duty == null) return;
        int fromIdx = duty.optInt("fromIdx", 0);
        if (fromIdx <= 0) {
            cancelIncomingCheckAlarm(ctx);
            return;
        }
        String key = buildIncomingKey(duty);
        if (key.isEmpty() || DutyQueueStore.hasIncomingNotified(ctx, key)) {
            cancelIncomingCheckAlarm(ctx);
            return;
        }
        long plannedArrFromMs = duty.optLong("plannedArrivalAtFromMs", 0L);
        if (plannedArrFromMs <= 0L) {
            plannedArrFromMs = duty.optLong("plannedDepartureMs", 0L);
        }
        if (plannedArrFromMs <= 0L) return;

        long now = System.currentTimeMillis();
        long checkAtMs = customCheckAtMs > 0L ? customCheckAtMs : (plannedArrFromMs - 20L * 60_000L);
        if (checkAtMs < now + 10_000L) checkAtMs = now + 15_000L;
        if (checkAtMs > plannedArrFromMs + 4L * 60L * 60_000L) return;

        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = createIncomingCheckPendingIntent(ctx);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, checkAtMs, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, checkAtMs, pi);
            }
        } catch (SecurityException se) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, checkAtMs, pi);
                } else {
                    am.set(AlarmManager.RTC_WAKEUP, checkAtMs, pi);
                }
            } catch (Exception ignored) {}
        } catch (Exception ignored) {}
    }

    private static void cancelIncomingCheckAlarm(Context ctx) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(createIncomingCheckPendingIntent(ctx));
        } catch (Exception ignored) {}
    }

    private static class PlkFromStationInfo {
        boolean found = false;
        boolean confirmedArrived = false;
        int delayMin = 0;
        String predictedArrHHmm = "";
    }

    private static void checkIncomingThroughTrain(Context ctx) {
        JSONObject next = DutyQueueStore.peekNext(ctx);
        if (next == null || next.optInt("fromIdx", 0) <= 0) {
            cancelIncomingCheckAlarm(ctx);
            return;
        }
        String key = buildIncomingKey(next);
        if (key.isEmpty() || DutyQueueStore.hasIncomingNotified(ctx, key)) {
            cancelIncomingCheckAlarm(ctx);
            return;
        }

        String trainNum = next.optString("trainNumber", "");
        String opDate = next.optString("operatingDate", "");
        String fromSt = next.optString("fromStation", "");
        long plannedArrFromMs = next.optLong("plannedArrivalAtFromMs", next.optLong("plannedDepartureMs", 0L));
        if (plannedArrFromMs <= 0L || trainNum.isEmpty() || opDate.isEmpty() || fromSt.isEmpty()) {
            return;
        }

        PlkFromStationInfo info = fetchFromStationPlkInfo(trainNum, opDate, fromSt);
        long now = System.currentTimeMillis();
        if (!info.found) {
            // Brak sieci lub brak pociągu w delays_live -> spróbuj jeszcze raz za 3 min (dopóki nie minie plan + 15 min)
            if (now < plannedArrFromMs + 15L * 60_000L) {
                scheduleIncomingCheckIfThroughTrain(ctx, next, now + 3L * 60_000L);
            }
            return;
        }
        if (info.confirmedArrived) {
            // Pociąg już wjechał na stację OD — nie ogłaszaj spóźnionego komunikatu
            DutyQueueStore.markIncomingNotified(ctx, key);
            cancelIncomingCheckAlarm(ctx);
            return;
        }

        long predictedArrMs = plannedArrFromMs + (Math.max(0, info.delayMin) * 60_000L);
        double minsLeft = (predictedArrMs - now) / 60_000.0;

        if (minsLeft <= 5.5 && minsLeft >= -3.0) {
            // Jednorazowo: NAJPIERW zapisz flagę, potem ogłoś komunikat (opóźnienie później nie powtórzy komunikatu!)
            DutyQueueStore.markIncomingNotified(ctx, key);
            cancelIncomingCheckAlarm(ctx);

            boolean alertsOn = next.optBoolean("alertsEnabled", true);
            boolean ttsOn = next.optBoolean("ttsEnabled", true);
            boolean crit = next.optBoolean("criticalMode", true);
            String label = next.optString("trainLabel", "Pociąg " + trainNum);

            if (alertsOn) {
                postIncomingTrainNotification(ctx, label, fromSt, Math.max(0, (int) Math.round(minsLeft)), info.delayMin, formatTimeHHmm(predictedArrMs), crit);
                if (ttsOn) {
                    StationTtsSpeaker.speakIncomingTrainAfterChime(ctx, fromSt, 1800L, crit);
                }
            }
            try {
                JSONObject d = new JSONObject();
                d.put("train", trainNum);
                d.put("station", fromSt);
                d.put("minsLeft", Math.round(minsLeft));
                d.put("delayMin", info.delayMin);
                BetaLogStore.log(ctx, "info", "alert", "incoming_train_alert", d);
            } catch (Exception ignored) {}
        } else if (minsLeft > 5.5) {
            // Śpij adaptacyjnie: gdy daleko -> dłuższy odstęp (max 12 min), gdy blisko -> co 2 min
            long sleepMin = Math.max(2L, Math.min(12L, Math.round((minsLeft - 5.0) * 0.5)));
            scheduleIncomingCheckIfThroughTrain(ctx, next, now + sleepMin * 60_000L);
        }
    }

    private static void postIncomingTrainNotification(
        Context ctx,
        String trainLabel,
        String fromStation,
        int minsLeft,
        int delayMin,
        String predTimeStr,
        boolean criticalMode
    ) {
        StationTrackingService.ensureChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        String chId = criticalMode
            ? StationTrackingService.CHANNEL_ARRIVAL_CRITICAL_ID
            : StationTrackingService.CHANNEL_ARRIVAL_NORMAL_ID;
        String title = "Twój pociąg zbliża się do stacji " + fromStation;
        String delayPart = delayMin > 0 ? (" (opóźnienie +" + delayMin + " min)") : "";
        String body = trainLabel + " • prognozowany przyjazd ~" + predTimeStr + " (za ~" + minsLeft + " min)" + delayPart;

        Notification notif = new NotificationCompat.Builder(ctx, chId)
            .setSmallIcon(R.drawable.ic_stat_akb)
            .setColor(Color.parseColor("#38bdf8"))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(StationTrackingService.getArrivalSoundUri(ctx))
            .setVibrate(new long[] { 0, 220, 120, 220 })
            .setAutoCancel(true)
            .setContentIntent(StationTrackingService.createOpenAppPendingIntent(ctx))
            .build();
        nm.notify(NOTIFICATION_ID_INCOMING_TRAIN, notif);
    }

    private static PlkFromStationInfo fetchFromStationPlkInfo(String trainNumber, String operatingDate, String fromStation) {
        PlkFromStationInfo out = new PlkFromStationInfo();
        String primaryDigits = StationTrackingService.extractPrimaryTrainDigitsPublic(trainNumber);
        if (primaryDigits.isEmpty()) return out;
        int bucket = StationTrackingService.computeDelayBucketPublic(primaryDigits);
        if (bucket <= 0) return out;

        String docId = operatingDate + "_" + bucket;
        String strippedPrimary = StationTrackingService.stripLeadingZerosPublic(primaryDigits);
        String strippedTwin = StationTrackingService.stripLeadingZerosPublic(StationTrackingService.computeParityTwinDigitsPublic(primaryDigits));
        String fromNorm = StationTrackingService.normalizeStationNamePublic(fromStation);

        HttpURLConnection conn = null;
        try {
            URL url = new URL(DELAY_DB_REST_BASE + docId);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            if (conn.getResponseCode() != 200) return out;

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
            if (trainEntries == null) return out;

            Iterator<String> keys = trainEntries.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                JSONObject entry = trainEntries.optJSONObject(k);
                JSONObject mv = entry != null ? entry.optJSONObject("mapValue") : null;
                JSONObject tf = mv != null ? mv.optJSONObject("fields") : null;
                if (tf == null) continue;

                String nr = StationTrackingService.stripLeadingZerosPublic(StationTrackingService.extractPrimaryTrainDigitsPublic(readFsStr(tf, "nr")));
                String anr = StationTrackingService.stripLeadingZerosPublic(StationTrackingService.extractPrimaryTrainDigitsPublic(readFsStr(tf, "anr")));
                boolean match = (!strippedPrimary.isEmpty() && (strippedPrimary.equals(nr) || strippedPrimary.equals(anr)))
                    || (!strippedTwin.isEmpty() && (strippedTwin.equals(nr) || strippedTwin.equals(anr)));
                if (!match) continue;

                out.found = true;
                int trainDelay = Math.max(0, readFsInt(tf, "d", readFsInt(tf, "dl", 0)));
                out.delayMin = trainDelay;

                JSONObject stField = tf.optJSONObject("st");
                JSONObject av = stField != null ? stField.optJSONObject("arrayValue") : null;
                JSONArray vals = av != null ? av.optJSONArray("values") : null;
                if (vals != null && !fromNorm.isEmpty()) {
                    for (int i = 0; i < vals.length(); i++) {
                        JSONObject item = vals.optJSONObject(i);
                        JSONObject smv = item != null ? item.optJSONObject("mapValue") : null;
                        JSONObject sf = smv != null ? smv.optJSONObject("fields") : null;
                        if (sf == null) continue;
                        String stName = StationTrackingService.normalizeStationNamePublic(readFsStr(sf, "n"));
                        if (stName.equals(fromNorm)) {
                            int stDelay = readFsInt(sf, "da", readFsInt(sf, "dd", readFsInt(sf, "d", -999)));
                            if (stDelay > -999) out.delayMin = Math.max(0, stDelay);
                            out.predictedArrHHmm = readFsStr(sf, "aa");
                            JSONObject cfObj = sf.optJSONObject("cf");
                            if (cfObj != null) {
                                boolean cfBool = cfObj.optBoolean("booleanValue", false);
                                String cfInt = cfObj.optString("integerValue", "");
                                String cfStr = cfObj.optString("stringValue", "");
                                out.confirmedArrived = cfBool || "1".equals(cfInt) || "1".equals(cfStr) || "true".equalsIgnoreCase(cfStr);
                            }
                            break;
                        }
                    }
                }
                return out;
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return out;
    }

    private static PendingIntent createIncomingCheckPendingIntent(Context ctx) {
        Intent i = new Intent(ctx, DutyWakeReceiver.class);
        i.setAction(ACTION_CHECK_INCOMING_TRAIN);
        return PendingIntent.getBroadcast(ctx, REQ_CODE_INCOMING_CHECK, i, pendingFlags());
    }

    private static PendingIntent createWakePendingIntent(Context ctx) {
        Intent i = new Intent(ctx, DutyWakeReceiver.class);
        i.setAction(ACTION_WAKE_NEXT_DUTY);
        return PendingIntent.getBroadcast(ctx, REQ_CODE_WAKE_ALARM, i, pendingFlags());
    }

    private static int pendingFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return flags;
    }

    private static String formatTimeHHmm(long ms) {
        return new SimpleDateFormat("HH:mm", Locale.forLanguageTag("pl")).format(new Date(ms));
    }

    private static PowerManager.WakeLock acquireShortWakeLock(Context ctx) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StacjaAlert:DutyWakeLock");
                wl.setReferenceCounted(false);
                wl.acquire(15_000L);
                return wl;
            }
        } catch (Exception ignored) {}
        return null;
    }

    private static void releaseWakeLock(PowerManager.WakeLock wl) {
        try {
            if (wl != null && wl.isHeld()) wl.release();
        } catch (Exception ignored) {}
    }
}
