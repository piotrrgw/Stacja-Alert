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
  - `MainActivity.java`: rejestruje plugin `AkbBackgroundTrackingPlugin`, inicjalizuje kanały powiadomień, ustawia ciemne tło WebView `#0b1120`, wyłącza blokadę gestu dla dźwięków (`setMediaPlaybackRequiresUserGesture(false)`) oraz utrzymuje trwałą zgodę `GeolocationPermissions` dla `https://localhost/` (eliminuje utratę zgody GPS po przejściu `index.html` ↔ `history.html`).
  - `AkbTtsSpeaker.java`: natywny syntezator mowy Androida (`android.speech.tts.TextToSpeech`, `pl-PL`, 100% offline, działa również w tle i przy zablokowanym ekranie dzięki deklaracji `<queries>` dla `TTS_SERVICE` w `AndroidManifest.xml`). Po wybrzmieniu 3-krotnego gongu zbliżania (opóźnienie 2700 ms) wypowiada komunikat `„Zbliżasz się do stacji <Nazwa>”`, automatycznie normalizując wielkie litery oraz rozwijając kolejowe skróty PKP (`GŁ.`, `WSCH.`, `ZACH.`, `CENTR.`, `OS.`, `FABR.`, `KAL.` itd.), pobierając krótkotrwały `AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK` i szanując tryb cichy/wibracji oraz aktywne rozmowy telefoniczne.
  - `AkbBackgroundTrackingPlugin.java`: natywny plugin Capacitora (`@CapacitorPlugin(name = "AkbBackgroundTracking")`) wystawiający metody `checkLocationPermission`, `getCurrentPosition` (natywny odczyt `LocationManager` niezależny od WebView), `postStationAlert`, `postStationArrival`, `checkTtsStatus`, `openTtsInstall`, `speakApproachTest`, `setTtsEnabled`, `startTracking`, `stopTracking`, `setAlertsEnabled`, `markStationAlerted`, `getStatus` (w tym `lastLocation`, `trainKey` i `ttsEnabled` do natychmiastowego wznowienia śledzenia po powrocie z `history.html`), `isIgnoringBatteryOptimizations`, `requestIgnoreBatteryOptimizations` oraz zdarzenia `locationUpdate`, `stationAlertFired`, `stationArrivalFired`, `trackingStopped`.
  - `AkbTrackingService.java`: natywna usługa pierwszoplanowa Androida (`foregroundServiceType="location"`, `PARTIAL_WAKE_LOCK`) z trzema kanałami najwyższego priorytetu (`IMPORTANCE_HIGH`, `PRIORITY_MAX`, `VISIBILITY_PUBLIC` na ekranie blokady):
    - `akb_tracking_service_v2` (bez dźwięku przy aktualizacjach): pokazuje na pasku i ekranie blokady `Odjechałeś ze stacji: X (X,X km)` oraz `Następna stacja: Y (Y,Y km)` (plus prędkość i przycisk „Zatrzymaj”).
    - `akb_station_alerts_v2` (własny 3-krotny gong kolejowy PKP w górę `res/raw/akb_ding_dong_3x.wav` generowany przez `scripts/generate-chime.py`, `CATEGORY_ALARM`, wibracje): uruchamia głośny 3-krotny gong `ding-dong` po wejściu w strefę zbliżania (`min(5 km, 50% odcinka)`) oraz — gdy włączony jest lektor TTS — odczytuje nazwę stacji po wybrzmieniu gongu.
    - `akb_station_arrival_v1` (odrębny 2-krotny ciepły gong opadający `res/raw/akb_station_arrival.wav`, sterowany pod tym samym przełącznikiem „Alarm stacyjny”, bez TTS): uruchamia się jednorazowo po wjeździe w obręb **500 m** (`0.50 km`) od punktu stacji (z pominięciem stacji początkowej, jeśli śledzenie włączono już na peronie przed odjazdem).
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
