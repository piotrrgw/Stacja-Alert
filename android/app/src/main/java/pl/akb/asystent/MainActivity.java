package pl.akb.asystent;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Rejestracja lokalnego natywnego pluginu przed inicjalizacją mostka Capacitora
        registerPlugin(AkbBackgroundTrackingPlugin.class);
        super.onCreate(savedInstanceState);
        configureAkbWebView();
    }

    @Override
    public void onStart() {
        super.onStart();
        configureAkbWebView();
    }

    private void configureAkbWebView() {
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
