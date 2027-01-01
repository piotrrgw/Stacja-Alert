package pl.stacjaalert.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Trwały, wątkowo bezpieczny magazyn kolejki pociągów (Plan zmiany) w SharedPreferences.
 * Pozwala natywnemu DutyWakeReceiver wybudzić kolejny pociąg offline bez uruchamiania WebView.
 */
public final class DutyQueueStore {

    private static final String PREFS_NAME = "sa_duty_queue_prefs";
    private static final String KEY_QUEUE_JSON = "queue_json";
    private static final String KEY_WAKE_LEAD_MIN = "wake_lead_min";
    private static final String KEY_SMART_DELAY_SLEEP = "smart_delay_sleep";
    private static final String KEY_NEXT_WAKE_AT_MS = "next_wake_at_ms";
    private static final String KEY_NEXT_WAKE_DUTY_ID = "next_wake_duty_id";
    private static final String KEY_LAST_AUTO_STARTED = "last_auto_started";
    private static final String KEY_INCOMING_NOTIFIED = "incoming_notified_json";
    private static final int MAX_QUEUE_ITEMS = 12;

    private static final Object LOCK = new Object();

    private DutyQueueStore() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static JSONArray getQueue(Context ctx) {
        if (ctx == null) return new JSONArray();
        synchronized (LOCK) {
            String raw = prefs(ctx).getString(KEY_QUEUE_JSON, "[]");
            try {
                JSONArray arr = new JSONArray(raw);
                return arr != null ? arr : new JSONArray();
            } catch (Exception e) {
                return new JSONArray();
            }
        }
    }

    public static void setQueue(Context ctx, JSONArray queue) {
        if (ctx == null) return;
        synchronized (LOCK) {
            JSONArray clean = new JSONArray();
            if (queue != null) {
                int len = Math.min(queue.length(), MAX_QUEUE_ITEMS);
                for (int i = 0; i < len; i++) {
                    JSONObject obj = queue.optJSONObject(i);
                    if (obj != null && !obj.optString("trainNumber", "").trim().isEmpty()) {
                        clean.put(obj);
                    }
                }
            }
            prefs(ctx).edit().putString(KEY_QUEUE_JSON, clean.toString()).apply();
        }
    }

    public static void clearQueue(Context ctx) {
        if (ctx == null) return;
        synchronized (LOCK) {
            prefs(ctx).edit()
                .putString(KEY_QUEUE_JSON, "[]")
                .putLong(KEY_NEXT_WAKE_AT_MS, 0L)
                .putString(KEY_NEXT_WAKE_DUTY_ID, "")
                .apply();
        }
    }

    public static JSONObject peekNext(Context ctx) {
        if (ctx == null) return null;
        synchronized (LOCK) {
            JSONArray arr = getQueue(ctx);
            return arr.length() > 0 ? arr.optJSONObject(0) : null;
        }
    }

    public static JSONObject popNext(Context ctx) {
        if (ctx == null) return null;
        synchronized (LOCK) {
            JSONArray arr = getQueue(ctx);
            if (arr.length() == 0) return null;
            JSONObject first = arr.optJSONObject(0);
            JSONArray rest = new JSONArray();
            for (int i = 1; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item != null) rest.put(item);
            }
            prefs(ctx).edit()
                .putString(KEY_QUEUE_JSON, rest.toString())
                .putLong(KEY_NEXT_WAKE_AT_MS, 0L)
                .putString(KEY_NEXT_WAKE_DUTY_ID, "")
                .apply();
            return first;
        }
    }

    public static int getWakeLeadMin(Context ctx) {
        if (ctx == null) return 5;
        synchronized (LOCK) {
            int val = prefs(ctx).getInt(KEY_WAKE_LEAD_MIN, 5);
            if (val != 5 && val != 10 && val != 15) return 5;
            return val;
        }
    }

    public static void setWakeLeadMin(Context ctx, int minutes) {
        if (ctx == null) return;
        int safe = (minutes == 10 || minutes == 15) ? minutes : 5;
        synchronized (LOCK) {
            prefs(ctx).edit().putInt(KEY_WAKE_LEAD_MIN, safe).apply();
        }
    }

    public static boolean isSmartDelaySleepEnabled(Context ctx) {
        if (ctx == null) return true;
        synchronized (LOCK) {
            return prefs(ctx).getBoolean(KEY_SMART_DELAY_SLEEP, true);
        }
    }

    public static void setSmartDelaySleepEnabled(Context ctx, boolean enabled) {
        if (ctx == null) return;
        synchronized (LOCK) {
            prefs(ctx).edit().putBoolean(KEY_SMART_DELAY_SLEEP, enabled).apply();
        }
    }

    public static long getNextWakeAtMs(Context ctx) {
        if (ctx == null) return 0L;
        synchronized (LOCK) {
            return prefs(ctx).getLong(KEY_NEXT_WAKE_AT_MS, 0L);
        }
    }

    public static String getNextWakeDutyId(Context ctx) {
        if (ctx == null) return "";
        synchronized (LOCK) {
            return prefs(ctx).getString(KEY_NEXT_WAKE_DUTY_ID, "");
        }
    }

    public static void setScheduledWake(Context ctx, long wakeAtMs, String dutyId) {
        if (ctx == null) return;
        synchronized (LOCK) {
            prefs(ctx).edit()
                .putLong(KEY_NEXT_WAKE_AT_MS, Math.max(0L, wakeAtMs))
                .putString(KEY_NEXT_WAKE_DUTY_ID, dutyId != null ? dutyId : "")
                .apply();
        }
    }

    public static void clearScheduledWake(Context ctx) {
        if (ctx == null) return;
        synchronized (LOCK) {
            prefs(ctx).edit()
                .putLong(KEY_NEXT_WAKE_AT_MS, 0L)
                .putString(KEY_NEXT_WAKE_DUTY_ID, "")
                .apply();
        }
    }

    public static void setLastAutoStarted(Context ctx, JSONObject duty) {
        if (ctx == null) return;
        synchronized (LOCK) {
            prefs(ctx).edit()
                .putString(KEY_LAST_AUTO_STARTED, duty != null ? duty.toString() : "")
                .apply();
        }
    }

    public static JSONObject getLastAutoStarted(Context ctx) {
        if (ctx == null) return null;
        synchronized (LOCK) {
            String raw = prefs(ctx).getString(KEY_LAST_AUTO_STARTED, "");
            if (raw == null || raw.trim().isEmpty()) return null;
            try {
                return new JSONObject(raw);
            } catch (Exception e) {
                return null;
            }
        }
    }

    public static void clearLastAutoStarted(Context ctx) {
        if (ctx == null) return;
        synchronized (LOCK) {
            prefs(ctx).edit().putString(KEY_LAST_AUTO_STARTED, "").apply();
        }
    }

    public static boolean hasIncomingNotified(Context ctx, String key) {
        if (ctx == null || key == null || key.isEmpty()) return false;
        synchronized (LOCK) {
            String raw = prefs(ctx).getString(KEY_INCOMING_NOTIFIED, "[]");
            try {
                JSONArray arr = new JSONArray(raw);
                for (int i = 0; i < arr.length(); i++) {
                    if (key.equals(arr.optString(i, ""))) return true;
                }
            } catch (Exception ignored) {}
            return false;
        }
    }

    public static void markIncomingNotified(Context ctx, String key) {
        if (ctx == null || key == null || key.isEmpty()) return;
        synchronized (LOCK) {
            JSONArray out = new JSONArray();
            try {
                JSONArray existing = new JSONArray(prefs(ctx).getString(KEY_INCOMING_NOTIFIED, "[]"));
                int start = Math.max(0, existing.length() - 25);
                for (int i = start; i < existing.length(); i++) {
                    String s = existing.optString(i, "");
                    if (!s.isEmpty() && !key.equals(s)) out.put(s);
                }
            } catch (Exception ignored) {}
            out.put(key);
            prefs(ctx).edit().putString(KEY_INCOMING_NOTIFIED, out.toString()).apply();
        }
    }
}
