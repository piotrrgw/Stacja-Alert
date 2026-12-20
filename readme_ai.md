# KOMPENDIUM WIEDZY TECHNICZNEJ AI — AKB-app (ANDROID APK)

**Wersja dokumentacji:** Aktualna dla wersji **v6.38.24 (Build 130)**  
**Identyfikator aplikacji Android:** `pl.akb.asystent` (**Asystent Kas Biletowych**)  
**Zakres:** Wyłącznie aplikacja kliencka Android APK (Capacitor 8 + natywny Android Foreground Service)  
**Repozytorium bliźniacze (Web / PWA + Panele Administracyjne):** `kasy.biletowe`

---

## 1. ARCHITEKTURA OGÓLNA

`AKB-app` jest w pełni samodzielnym repozytorium budującym kliencką aplikację Android APK z zachowaniem parytetu funkcjonalnego 1:1 względem części klienckiej PWA w `kasy.biletowe`.

```mermaid
flowchart TD
    WebSrc["web/ (HTML, CSS, JS, img, env.js)"] --> Prep["scripts/prepare-web.mjs"]
    Vendor["vendor/ (scripts/download-vendor.mjs)"] --> Prep
    Mat["material_offline/ (Material Symbols woff2)"] --> Prep
    Prep --> DistWeb["dist-web/ (100% paczka offline)"]
    DistWeb --> CapSync["npx cap sync android"]
    CapSync --> AndroidAssets["android/app/src/main/assets/public/"]
    JavaNative["android/app/src/main/java/pl/akb/asystent/"] --> Gradle["Gradle assembleRelease"]
    AndroidAssets --> Gradle
    Gradle --> OutApk["dist-apk/AKB-vX.Y.Z-bN.apk"]
```

---

## 2. STRUKTURA REPOZYTORIUM

### A. Warstwa Webowa (`web/`)
Samodzielna kopia modułów klienckich AKB wraz z integracją natywną:
- **Widoki HTML:** `index.html` (bez przycisku logowania edytora), `history.html`, `polityka.html`, `odmowa.html`, `index_old.html`.
- **Konfiguracja i zasoby główne:** `env.js` (źródło `APP_VERSION` i `APP_BUILD` również dla Gradle), `firebase-config.js` (4 projekty Firestore: `asystent-kas-biletowych`, `trasy-ic`, `akb-data`, `train-delay-ic`), `footer.js`, `manifest.json`, ikony `favicon*`, `apple-touch-icon.png`, tła sezonowe `img/bg-*-rail.svg`.
- **Style:** `css/index.css`.
- **Moduły JS (`web/js/`):**
  - `index.js`: rdzeń wyszukiwarki stacji, tras pociągów, GPS, alarmów stacyjnych, integracji z `window.AkbNative` (`ensureLocationPermission`, `requestNotificationPermission`, `showStationNotification`, `startBackgroundTracking`, `stopBackgroundTracking`, `setBackgroundAlertsEnabled`, `markNativeStationAlerted`, `isIgnoringBatteryOptimizations`).
  - `history.js`: archiwum opóźnień, statystyki dzienne, mapy tras (Leaflet offline) oraz udostępnianie produkcyjnych linków przez `window.AkbNative.toShareableWebUrl`.
  - `delays.js`, `train.js`, `odmowa.js`, `firebase_errors.js`: silniki opóźnień LIVE/archiwum, parser tras, tłumacz błędów.
  - `app_updater.js`: w trybie APK wyłącza Service Workera oraz sprawdza dostępność nowszej wersji aplikacji poprzez natywny `CapacitorHttp` pod adresem `https://asystent-kas-biletowych.web.app/env.js`, informując o konieczności instalacji zaktualizowanego pliku APK.
  - `native_bridge.js`: kliencki mostek Capacitor (`window.AkbNative`).

### B. Warstwa Natywna Android (`android/`)
- **`android/app/build.gradle`:** pojedynczy wariant kliencki (`applicationId "pl.akb.asystent"`, bez flavorów), automatyczny odczyt `versionName` i `versionCode` z `../../web/env.js`, podpisywanie czytane wyłącznie ze zmiennych środowiskowych (`AKB_KEYSTORE_*`, `AKB_KEY_*`) lub ignorowanego przez git pliku `android/signing.properties`.
- **`android/app/src/main/java/pl/akb/asystent/`:**
  - `MainActivity.java`: rejestruje plugin `AkbBackgroundTrackingPlugin`, ustawia ciemne tło WebView `#0b1120`, wyłącza blokadę gestu dla dźwięków alarmów (`setMediaPlaybackRequiresUserGesture(false)`).
  - `AkbBackgroundTrackingPlugin.java`: natywny plugin Capacitora (`@CapacitorPlugin(name = "AkbBackgroundTracking")`) wystawiający metody `startTracking`, `stopTracking`, `setAlertsEnabled`, `markStationAlerted`, `isIgnoringBatteryOptimizations`, `requestIgnoreBatteryOptimizations` oraz zdarzenia `locationUpdate`, `stationAlertFired`, `trackingStopped`.
  - `AkbTrackingService.java`: natywna usługa pierwszoplanowa Androida (`foregroundServiceType="location"`, `PARTIAL_WAKE_LOCK`) ze stałym cichym powiadomieniem (`akb_tracking_service_v1`, odległość do kolejnego postoju, prędkość, przycisk „Zatrzymaj”) oraz natywną detekcją zbliżania do stacji (`min(5 km, 50% odcinka)`) wyzwalającą głośny alarm na kanale `akb_station_alerts_v1` nawet przy zgaszonym ekranie.
- **Pluginy Capacitor 8 (`package.json`):** `@capacitor/android`, `@capacitor/app`, `@capacitor/browser`, `@capacitor/core`, `@capacitor/cli`, `@capacitor/geolocation`, `@capacitor/local-notifications`, `@capacitor/splash-screen`, `@capacitor/status-bar`.

### C. Pipeline Budowania (`scripts/`)
- `scripts/download-vendor.mjs`: pobiera przypięte biblioteki offline do ignorowanego `vendor/` (Firebase 10.12.2 ESM, LocalForage 1.10.0, Confetti 1.6.0, Leaflet 1.9.4 + ikony markerów).
- `scripts/prepare-web.mjs`: buduje `dist-web/` z `web/`, dołącza `vendor/` oraz `material_offline/`, przepisuje wszystkie adresy CDN w HTML i JS na lokalny `vendor/` oraz gwarantuje obecność `js/native_bridge.js` na każdej stronie HTML.
- `scripts/generate-icons.py`: generuje kompletne adaptacyjne ikony Androida (`ic_launcher_foreground.png`), ikony legacy (`ic_launcher.png`, `ic_launcher_round.png`) i `akb_splash_logo.png` z `web/favicon.svg` prosto do `android/app/src/main/res/`.
- `scripts/build-apk.mjs`: uruchamia pełny pipeline (`prepare-web.mjs` → `cap sync android` → czyszczenie ewentualnych duplikatów iCloud w `build/` → Gradle `assembleRelease`/`assembleDebug` → kopiowanie do `dist-apk/AKB-v{version}-b{build}.apk`).

---

## 3. PROCEDURA PRZENOSZENIA ZMIAN Z PWA (`kasy.biletowe`)

1. Przy wdrażaniu nowej funkcjonalności klienckiej w `kasy.biletowe/public`, przenieś odpowiednie zmiany do `AKB-app/web/` (pamiętając o zachowaniu wywołań `window.AkbNative` w `web/js/index.js`, `web/js/history.js`, `web/js/app_updater.js` oraz braku przycisku logowania edytora w `web/index.html`).
2. Zsynchronizuj `web/env.js` (wyłącznie gdy użytkownik poleci podbicie wersji).
3. Zweryfikuj build poleceniem `npm run apk`.
4. Zaktualizuj niniejszy dokument `readme_ai.md`.
