package pl.stacjaalert.app;

import android.content.Context;
import android.os.Build;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Lekki, odporny na awarie i tryb offline bufor kołowy (NDJSON) dla logów beta.
 * Zapisuje zdarzenia natywnej usługi GPS/TTS/PLK do filesDir/beta_logs.jsonl
 * i udostępnia atomowe pobieranie (peek + ack) dla warstwy webowej wysyłającej paczki do Firestore.
 */
public final class BetaLogStore {

    private static final String FILE_NAME = "beta_logs.jsonl";
    private static final int MAX_LINES = 500;
    private static final long MAX_FILE_BYTES = 262_144L; // 256 KB
    private static final Object LOCK = new Object();

    private BetaLogStore() {}

    public static double roundCoord4(double value) {
        if (Double.isNaN(value) || Double.isInfinite(value)) return 0.0;
        return Math.round(value * 10000.0) / 10000.0;
    }

    public static double round1(double value) {
        if (Double.isNaN(value) || Double.isInfinite(value)) return 0.0;
        return Math.round(value * 10.0) / 10.0;
    }

    public static String getDeviceModel() {
        String manuf = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String model = Build.MODEL != null ? Build.MODEL.trim() : "";
        if (model.toLowerCase(Locale.ROOT).startsWith(manuf.toLowerCase(Locale.ROOT))) {
            return truncate(model, 80);
        }
        return truncate((manuf + " " + model).trim(), 80);
    }

    public static int getAndroidSdk() {
        return Build.VERSION.SDK_INT;
    }

    public static void log(Context ctx, String level, String category, String event, JSONObject data) {
        if (ctx == null || event == null || event.isEmpty()) return;
        try {
            JSONObject entry = new JSONObject();
            entry.put("t", System.currentTimeMillis());
            entry.put("l", sanitizeLevel(level));
            entry.put("c", truncate(category != null ? category : "sys", 20));
            entry.put("s", "native");
            entry.put("e", truncate(event, 64));
            if (data != null && data.length() > 0) {
                entry.put("d", data);
            }
            String line = entry.toString();
            if (line.length() > 1400) {
                JSONObject fallback = new JSONObject();
                fallback.put("t", entry.getLong("t"));
                fallback.put("l", entry.getString("l"));
                fallback.put("c", entry.getString("c"));
                fallback.put("s", "native");
                fallback.put("e", entry.getString("e"));
                fallback.put("d", new JSONObject().put("truncated", true));
                line = fallback.toString();
            }

            synchronized (LOCK) {
                File f = new File(ctx.getApplicationContext().getFilesDir(), FILE_NAME);
                try (OutputStreamWriter osw = new OutputStreamWriter(new FileOutputStream(f, true), StandardCharsets.UTF_8)) {
                    osw.write(line);
                    osw.write('\n');
                }
                if (f.length() > MAX_FILE_BYTES) {
                    trimLocked(f);
                }
            }
        } catch (Exception ignored) {}
    }

    public static class PeekResult {
        public final JSONArray entries;
        public final int count;
        public final int totalBuffered;

        PeekResult(JSONArray entries, int count, int totalBuffered) {
            this.entries = entries;
            this.count = count;
            this.totalBuffered = totalBuffered;
        }
    }

    public static PeekResult peek(Context ctx, int maxItems) {
        int limit = Math.max(1, Math.min(200, maxItems));
        JSONArray out = new JSONArray();
        if (ctx == null) return new PeekResult(out, 0, 0);
        synchronized (LOCK) {
            File f = new File(ctx.getApplicationContext().getFilesDir(), FILE_NAME);
            if (!f.exists() || f.length() == 0L) {
                return new PeekResult(out, 0, 0);
            }
            List<String> lines = readAllLinesLocked(f);
            int total = lines.size();
            int take = Math.min(limit, total);
            for (int i = 0; i < take; i++) {
                try {
                    out.put(new JSONObject(lines.get(i)));
                } catch (Exception ignored) {}
            }
            return new PeekResult(out, take, total);
        }
    }

    public static int ack(Context ctx, int count) {
        if (ctx == null || count <= 0) return 0;
        synchronized (LOCK) {
            File f = new File(ctx.getApplicationContext().getFilesDir(), FILE_NAME);
            if (!f.exists() || f.length() == 0L) return 0;
            List<String> lines = readAllLinesLocked(f);
            if (lines.isEmpty()) return 0;
            int drop = Math.min(count, lines.size());
            List<String> remaining = lines.subList(drop, lines.size());
            writeAllLinesLocked(f, remaining);
            return remaining.size();
        }
    }

    public static void clear(Context ctx) {
        if (ctx == null) return;
        synchronized (LOCK) {
            File f = new File(ctx.getApplicationContext().getFilesDir(), FILE_NAME);
            if (f.exists()) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    private static void trimLocked(File f) {
        List<String> lines = readAllLinesLocked(f);
        if (lines.size() <= MAX_LINES) return;
        int start = lines.size() - MAX_LINES;
        writeAllLinesLocked(f, lines.subList(start, lines.size()));
    }

    private static List<String> readAllLinesLocked(File f) {
        List<String> result = new ArrayList<>();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                String trimmed = line.trim();
                if (!trimmed.isEmpty()) {
                    result.add(trimmed);
                }
            }
        } catch (Exception ignored) {}
        return result;
    }

    private static void writeAllLinesLocked(File f, List<String> lines) {
        if (lines == null || lines.isEmpty()) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            return;
        }
        try (OutputStreamWriter osw = new OutputStreamWriter(new FileOutputStream(f, false), StandardCharsets.UTF_8)) {
            for (String line : lines) {
                osw.write(line);
                osw.write('\n');
            }
        } catch (Exception ignored) {}
    }

    private static String sanitizeLevel(String lvl) {
        if (lvl == null) return "info";
        String low = lvl.toLowerCase(Locale.ROOT).trim();
        if ("warn".equals(low) || "error".equals(low) || "fatal".equals(low)) return low;
        return "info";
    }

    private static String truncate(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max);
    }
}
