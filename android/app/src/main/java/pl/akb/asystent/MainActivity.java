package pl.akb.asystent;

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
        // Rejestracja lokalnego natywnego pluginu przed inicjalizacją mostka Capacitora
        registerPlugin(AkbBackgroundTrackingPlugin.class);
        super.onCreate(savedInstanceState);
        AkbTrackingService.ensureChannels(this);
        configureAkbWebView();
    }

    @Override
    public void onStart() {
        super.onStart();
        configureAkbWebView();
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
                // Trwałe zezwolenie dla origin WebView (zapobiega utracie zgody GPS przy przejściu index.html <-> history.html)
                GeolocationPermissions.getInstance().allow("https://localhost/");
            } catch (Exception ignored) {}
        }
    }

    private void configureAkbWebView() {
        syncWebViewGeolocationGrant();
        if (this.bridge == null) {
            return;
        }
        WebView webView = this.bridge.getWebView();
        if (webView == null) {
            return;
        }
        webView.setBackgroundColor(Color.parseColor("#0b1120"));
        WebSettings settings = webView.getSettings();
        if (settings != null) {
            // Pozwala na odtworzenie dźwięku alarmu stacyjnego Web Audio bez blokady gestu użytkownika
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setGeolocationEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
        }
    }
}
