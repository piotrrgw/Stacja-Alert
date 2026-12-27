package pl.stacjaalert.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Hybrydowy moduł aktualizacji dla Stacja Alert oparty o publiczne GitHub Releases:
 * 1. Aktualizacje OTA warstwy web (stacja-alert-web.zip + SHA-256 + rollback) — bez instalatora Androida.
 * 2. Nakładkowe aktualizacje APK (przy wyższym minNativeVersionCode) — pobieranie z paskiem postępu i FileProvider.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    public static final String PREFS_NAME = "stacja_alert_ota_prefs";
    public static final String KEY_ACTIVE_OTA_PATH = "active_ota_path";
    public static final String KEY_ACTIVE_OTA_BUILD = "active_ota_build";
    public static final String KEY_ACTIVE_OTA_VERSION = "active_ota_version";
    public static final String KEY_PENDING_CONFIRM = "pending_ota_confirm";
    public static final String KEY_BOOT_ATTEMPTS = "pending_ota_boot_attempts";
    public static final String KEY_NATIVE_VERSION_STAMP = "native_version_stamp";

    private static final String DEFAULT_GITHUB_REPO = "piotrrgw/Stacja-Alert";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    /**
     * Wywoływane przy starcie MainActivity: zwraca ścieżkę aktywnej paczki OTA
     * (z automatycznym rollbackiem, jeśli poprzednia paczka OTA nie potwierdziła poprawnego startu).
     */
    public static String resolveOtaServerPath(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        int currentNative = BuildConfig.NATIVE_VERSION_CODE;
        int stampedNative = prefs.getInt(KEY_NATIVE_VERSION_STAMP, -1);

        // Jeśli zainstalowano nowsze APK (wyższy NATIVE_VERSION_CODE), wyczyść stare paczki OTA
        if (stampedNative != currentNative) {
            clearOtaState(ctx);
            prefs.edit().putInt(KEY_NATIVE_VERSION_STAMP, currentNative).apply();
            return null;
        }

        String path = prefs.getString(KEY_ACTIVE_OTA_PATH, null);
        if (path == null || path.isEmpty()) return null;

        File dir = new File(path);
        File indexHtml = new File(dir, "index.html");
        if (!dir.isDirectory() || !indexHtml.exists()) {
            clearOtaState(ctx);
            return null;
        }

        boolean pendingConfirm = prefs.getBoolean(KEY_PENDING_CONFIRM, false);
        if (pendingConfirm) {
            int attempts = prefs.getInt(KEY_BOOT_ATTEMPTS, 0);
            if (attempts >= 2) {
                // Automatyczny rollback po nieudanym uruchomieniu paczki OTA!
                clearOtaState(ctx);
                deleteRecursively(dir);
                return null;
            }
            prefs.edit().putInt(KEY_BOOT_ATTEMPTS, attempts + 1).apply();
        }
        return path;
    }

    public static void clearOtaState(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .remove(KEY_ACTIVE_OTA_PATH)
            .remove(KEY_ACTIVE_OTA_BUILD)
            .remove(KEY_ACTIVE_OTA_VERSION)
            .putBoolean(KEY_PENDING_CONFIRM, false)
            .putInt(KEY_BOOT_ATTEMPTS, 0)
            .apply();
    }

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        JSObject res = new JSObject();
        res.put("versionName", BuildConfig.VERSION_NAME);
        res.put("versionCode", BuildConfig.VERSION_CODE);
        res.put("nativeVersionCode", BuildConfig.NATIVE_VERSION_CODE);
        res.put("otaActive", prefs.getString(KEY_ACTIVE_OTA_PATH, null) != null);
        res.put("otaBuild", prefs.getInt(KEY_ACTIVE_OTA_BUILD, 0));
        res.put("otaVersion", prefs.getString(KEY_ACTIVE_OTA_VERSION, ""));
        res.put("canRequestPackageInstalls", canInstallApk());
        call.resolve(res);
    }

    @PluginMethod
    public void confirmOtaBoot(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putBoolean(KEY_PENDING_CONFIRM, false)
            .putInt(KEY_BOOT_ATTEMPTS, 0)
            .apply();
        JSObject res = new JSObject();
        res.put("confirmed", true);
        call.resolve(res);
    }

    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        String repo = call.getString("repo", DEFAULT_GITHUB_REPO);
        int currentBuild = call.getInt("currentBuild", BuildConfig.VERSION_CODE);
        int currentNative = BuildConfig.NATIVE_VERSION_CODE;

        executor.execute(() -> {
            try {
                String apiUrl = "https://api.github.com/repos/" + repo + "/releases/latest";
                String relJsonText = httpGetText(apiUrl, true);
                JSONObject rel = new JSONObject(relJsonText);
                JSONArray assets = rel.optJSONArray("assets");
                String tagName = rel.optString("tag_name", "");
                String releaseNotes = rel.optString("body", "");
                String releaseUrl = rel.optString("html_url", "");

                String manifestUrl = null;
                String fallbackApkUrl = null;
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.optJSONObject(i);
                        if (a == null) continue;
                        String name = a.optString("name", "");
                        String dl = a.optString("browser_download_url", "");
                        if ("update-manifest.json".equalsIgnoreCase(name)) {
                            manifestUrl = dl;
                        } else if (name.toLowerCase(Locale.ROOT).endsWith(".apk")) {
                            fallbackApkUrl = dl;
                        }
                    }
                }

                if (manifestUrl == null || manifestUrl.isEmpty()) {
                    JSObject res = new JSObject();
                    res.put("ok", true);
                    res.put("hasUpdate", false);
                    res.put("reason", "no_manifest");
                    res.put("releaseUrl", releaseUrl);
                    call.resolve(res);
                    return;
                }

                String manifestText = httpGetText(manifestUrl, false);
                JSONObject m = new JSONObject(manifestText);
                String remoteVersion = m.optString("version", tagName);
                int remoteBuild = m.optInt("build", 0);
                int minNative = m.optInt("minNativeVersionCode", 1);
                String webBundleUrl = m.optString("webBundleUrl", "");
                String webBundleSha256 = m.optString("webBundleSha256", "");
                String apkUrl = m.optString("apkUrl", fallbackApkUrl != null ? fallbackApkUrl : "");
                String notes = m.optString("notes", releaseNotes);

                boolean requiresApk = minNative > currentNative;
                boolean hasUpdate = requiresApk || (remoteBuild > currentBuild);

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("hasUpdate", hasUpdate);
                res.put("updateType", requiresApk ? "apk" : "ota");
                res.put("version", remoteVersion);
                res.put("build", remoteBuild);
                res.put("minNativeVersionCode", minNative);
                res.put("webBundleUrl", webBundleUrl);
                res.put("webBundleSha256", webBundleSha256);
                res.put("apkUrl", apkUrl);
                res.put("notes", notes);
                res.put("releaseUrl", releaseUrl);
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("hasUpdate", false);
                res.put("error", e.getMessage() != null ? e.getMessage() : "network_error");
                call.resolve(res);
            }
        });
    }

    @PluginMethod
    public void downloadAndApplyOta(PluginCall call) {
        String urlStr = call.getString("webBundleUrl", "");
        String expectedSha256 = call.getString("webBundleSha256", "");
        int targetBuild = call.getInt("build", 0);
        String targetVersion = call.getString("version", "");

        if (urlStr == null || !urlStr.startsWith("https://")) {
            call.reject("Nieprawidłowy adres paczki OTA.");
            return;
        }

        executor.execute(() -> {
            File tmpZip = new File(getContext().getCacheDir(), "ota_bundle_" + targetBuild + ".zip");
            File bundlesRoot = new File(getContext().getFilesDir(), "ota_bundles");
            File targetDir = new File(bundlesRoot, "build_" + targetBuild + "_" + System.currentTimeMillis());

            try {
                emitProgress("download", 5, "Pobieranie aktualizacji OTA...");
                downloadFileWithProgress(urlStr, tmpZip, "download", 5, 70);

                if (expectedSha256 != null && !expectedSha256.trim().isEmpty()) {
                    emitProgress("verify", 75, "Weryfikacja sumy kontrolnej SHA-256...");
                    String actualSha = sha256Hex(tmpZip);
                    if (!actualSha.equalsIgnoreCase(expectedSha256.trim())) {
                        tmpZip.delete();
                        call.reject("Niezgodna suma kontrolna SHA-256 paczki OTA.");
                        return;
                    }
                }

                emitProgress("extract", 85, "Rozpakowywanie nowej wersji...");
                unzipSafely(tmpZip, targetDir);
                tmpZip.delete();

                File indexFile = new File(targetDir, "index.html");
                if (!indexFile.exists()) {
                    deleteRecursively(targetDir);
                    call.reject("Paczka OTA nie zawiera pliku index.html.");
                    return;
                }

                // Usuń starsze katalogi OTA, zostawiając świeżo rozpakowany
                if (bundlesRoot.isDirectory()) {
                    File[] siblings = bundlesRoot.listFiles();
                    if (siblings != null) {
                        for (File f : siblings) {
                            if (!f.equals(targetDir)) deleteRecursively(f);
                        }
                    }
                }

                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit()
                    .putString(KEY_ACTIVE_OTA_PATH, targetDir.getAbsolutePath())
                    .putInt(KEY_ACTIVE_OTA_BUILD, targetBuild)
                    .putString(KEY_ACTIVE_OTA_VERSION, targetVersion != null ? targetVersion : "")
                    .putBoolean(KEY_PENDING_CONFIRM, true)
                    .putInt(KEY_BOOT_ATTEMPTS, 0)
                    .putInt(KEY_NATIVE_VERSION_STAMP, BuildConfig.NATIVE_VERSION_CODE)
                    .apply();

                emitProgress("reload", 100, "Przeładowywanie aplikacji...");
                JSObject res = new JSObject();
                res.put("applied", true);
                res.put("path", targetDir.getAbsolutePath());
                call.resolve(res);

                if (getActivity() != null && getBridge() != null) {
                    getActivity().runOnUiThread(() -> getBridge().setServerBasePath(targetDir.getAbsolutePath()));
                }
            } catch (Exception e) {
                tmpZip.delete();
                deleteRecursively(targetDir);
                call.reject("Błąd instalacji OTA: " + (e.getMessage() != null ? e.getMessage() : "nieznany błąd"));
            }
        });
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String apkUrl = call.getString("apkUrl", "");
        String fileName = call.getString("fileName", "StacjaAlert-update.apk");
        if (apkUrl == null || !apkUrl.startsWith("https://")) {
            call.reject("Nieprawidłowy adres pliku APK.");
            return;
        }

        if (!canInstallApk()) {
            openUnknownSourcesSettings();
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("needsInstallPermission", true);
            call.resolve(res);
            return;
        }

        executor.execute(() -> {
            File updatesDir = new File(getContext().getCacheDir(), "updates");
            if (!updatesDir.exists()) updatesDir.mkdirs();
            String safeName = fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
            if (!safeName.endsWith(".apk")) safeName += ".apk";
            File apkFile = new File(updatesDir, safeName);

            try {
                emitProgress("download", 5, "Pobieranie paczki APK...");
                downloadFileWithProgress(apkUrl, apkFile, "download", 5, 95);
                emitProgress("install", 100, "Uruchamianie instalatora Androida...");

                Uri contentUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    apkFile
                );
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getContext().startActivity(installIntent);

                JSObject res = new JSObject();
                res.put("started", true);
                res.put("needsInstallPermission", false);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Błąd pobierania APK: " + (e.getMessage() != null ? e.getMessage() : "nieznany błąd"));
            }
        });
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        boolean opened = openUnknownSourcesSettings();
        JSObject res = new JSObject();
        res.put("opened", opened);
        call.resolve(res);
    }

    private boolean canInstallApk() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            return getContext().getPackageManager().canRequestPackageInstalls();
        } catch (Exception e) {
            return false;
        }
    }

    private boolean openUnknownSourcesSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            i.setData(Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void emitProgress(String stage, int percent, String message) {
        JSObject data = new JSObject();
        data.put("stage", stage);
        data.put("percent", percent);
        data.put("message", message);
        notifyListeners("updateProgress", data);
    }

    private static String httpGetText(String urlStr, boolean isGitHubApi) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("User-Agent", "StacjaAlert-Android/" + BuildConfig.VERSION_NAME);
            if (isGitHubApi) {
                conn.setRequestProperty("Accept", "application/vnd.github+json");
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line).append('\n');
            }
            return sb.toString();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void downloadFileWithProgress(String urlStr, File dest, String stage, int startPct, int endPct) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(25000);
            conn.setRequestProperty("User-Agent", "StacjaAlert-Android/" + BuildConfig.VERSION_NAME);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }
            long total = conn.getContentLengthLong();
            long downloaded = 0L;
            int lastReportedPct = -1;

            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream out = new FileOutputStream(dest)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    downloaded += n;
                    if (total > 0) {
                        int pct = startPct + (int) (((double) downloaded / (double) total) * (endPct - startPct));
                        if (pct != lastReportedPct && pct >= startPct && pct <= endPct) {
                            lastReportedPct = pct;
                            emitProgress(stage, pct, "Pobieranie... " + pct + "%");
                        }
                    }
                }
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String sha256Hex(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) md.update(buf, 0, n);
        }
        byte[] digest = md.digest();
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    private static void unzipSafely(File zipFile, File targetDir) throws Exception {
        if (!targetDir.exists()) targetDir.mkdirs();
        String canonicalDest = targetDir.getCanonicalPath() + File.separator;
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            ZipEntry entry;
            byte[] buf = new byte[16384];
            while ((entry = zis.getNextEntry()) != null) {
                File outFile = new File(targetDir, entry.getName());
                String canonicalOut = outFile.getCanonicalPath();
                if (!canonicalOut.startsWith(canonicalDest)) {
                    throw new SecurityException("Zip Slip blocked: " + entry.getName());
                }
                if (entry.isDirectory()) {
                    outFile.mkdirs();
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists()) parent.mkdirs();
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        int n;
                        while ((n = zis.read(buf)) != -1) fos.write(buf, 0, n);
                    }
                }
                zis.closeEntry();
            }
        }
    }

    private static void deleteRecursively(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursively(c);
            }
        }
        f.delete();
    }
}
