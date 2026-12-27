package pl.stacjaalert.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.webkit.GeolocationPermissions;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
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
        webView.setBackgroundColor(Color.parseColor("#0b1120"));
        WebSettings settings = webView.getSettings();
        if (settings != null) {
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setGeolocationEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
        }
    }
}
