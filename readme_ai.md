# Architektura i dokumentacja techniczna — Stacja Alert (`pl.stacjaalert.app`)

## 1. Cel projektu
**Stacja Alert** to lekka, kliencka aplikacja Android (Capacitor 8 + natywny kod Java) dla drużyn pociągowych PKP Intercity.
Aplikacja skupia się wyłącznie na obsłudze pociągu: konfiguracji odcinka obsługi (**stacja OD → stacja DO**), wyświetlaniu rozkładu z opóźnieniami LIVE, peronami, kanałami radiowymi, GSM-R, rezerwacjami `[R]` oraz niezawodnym informowaniu o zbliżaniu i wjeździe na stacje.
**Nie zawiera** żadnych modułów kas biletowych (`offices_*`), wyszukiwania kas ani paneli administratora.

## 2. Architektura baz danych (Firestore)
0. **`stacja-alert` (`stacjaDb` — własny, dedykowany projekt Firebase Stacja Alert)**:
   - `system/config` — własna konfiguracja Stacja Alert (`maintenanceMode`, `maintenanceMessage`, `disableTelemetry`, `announcements`), tylko odczyt `get`.
   - `system/telemetry/clients/{clientId}` — własna telemetria techniczna Stacja Alert (`sa_*`, rolling 25-elementowa historia, zero PII), tylko zapis z walidacją w `firestore.rules`.
   - `zgloszenia_awarii/{reportId}` — własne zgłoszenia awarii aplikacji Stacja Alert (tylko `create`, dane kontaktowe chronione przed odczytem).
1. **`asystent-kas-biletowych` (`db` — wyłącznie odczyt metadanych synchronizacji)**:
   - `system/db_status` — znaczniki świeżości baz stacji/pociągów i TTL (z wyłączeniem AKB `maintenanceMode`, `minAppVersion` i ogłoszeń kas).
   - `zgloszenia_aktualizacji` — zgłoszenia kanałów radiowych / GSM-R na stacji.
2. **`akb-data` (`publicDb`)**:
   - **Wyłącznie `public_data/stations_dict`** — współrzędne GPS stacji, kanały radiowe (`kanaly_radiowe`, `kanal_glowny`, `gsm_r`), `zakladIc`, `zakladBorders`, `zakladBorderOverrides`, kraje.
   - **BRAK** jakichkolwiek zapytań do `offices_*`.
3. **`trasy-ic` (`trainsDb`)**:
   - `pociagi_ic/bucket_*` — rozkłady pociągów PKP Intercity.
   - `system/reservations_zrj` — słownik obowiązkowej rezerwacji miejsc `[R]`.
4. **`train-delay-ic` (`delayDb`)**:
   - `delays_summary/current` — szybka mapa opóźnień wszystkich pociągów (cykl 10 min).
   - `delays_live/{YYYY-MM-DD}_{1..10}` (`bucket = (Math.floor(nr / 2) % 10) + 1`) — szczegółowe wykonanie stacyjne (`aa`, `ad`, `cl`, `sc`) używane w widoku trasy oraz w natywnym silniku hybrydowego końca obsługi.

## 3. Warstwa natywna Android (`android/app/src/main/java/pl/stacjaalert/app/`)
- **`MainActivity.java`**: rejestruje pluginy `StationTrackingPlugin` i `AppUpdaterPlugin`, ładuje aktywną paczkę OTA (`AppUpdaterPlugin.resolveOtaServerPath(this)` → `bridge.setServerBasePath(...)`) i automatycznie autoryzuje geolokalizację WebView dla `https://localhost/`.
- **`StationTrackingService.java`**: usługa pierwszoplanowa (`foregroundServiceType="location"`) śledząca odcinek obsługi `[fromStation..toStation]`:
  - **6 kanałów powiadomień:** `stacja_tracking_v2`, `stacja_approach_critical_v2` (`USAGE_ALARM` + `setBypassDnd(true)`), `stacja_approach_normal_v2`, `stacja_arrival_critical_v2` (`USAGE_ALARM` + `setBypassDnd(true)`), `stacja_arrival_normal_v2`, `stacja_duty_done_v2`.
  - **Alarm zbliżania (min(5 km, 50% szlaku)):** 3× gong (`akb_ding_dong_3x.wav`) + polski offline TTS (`StationTtsSpeaker`).
  - **Gong wjazdu (≤ 500 m):** 2× gong (`akb_station_arrival.wav`), bez TTS, pomija stację startową (`origin`) tuż po rozpoczęciu.
  - **Hybrydowe zakończenie obsługi na stacji DO:**
    1. *GPS + PLK:* pobyt w promieniu ≤ 500 m od stacji DO przez ≥ 75 s z potwierdzeniem `aa`/`ad`/`completed` w PLK.
    2. *PLK-only:* potwierdzony `actualDeparture` (`ad`) na stacji DO, `completed` lub `actualArrival` na stacji końcowej + 6 min.
    3. *GPS-only (offline):* pobyt ≤ 500 m przez ≥ 5 min (lub odjazd po postoju ≥ 90 s).
    4. *Ręczne 1-klik:* przycisk akcji **„Zakończ obsługę teraz”** na powiadomieniu wjazdu w stacji DO.
  - Lekki odczyt Firestore REST (`train-delay-ic/delays_live/{date}_{bucket}`) wykonywany wyłącznie gdy dystans do stacji DO ≤ 15 km lub ≤ 10 min przed planowym przyjazdem (maks. raz na 90 s).
- **`StationTtsSpeaker.java`**: polski syntezator mowy offline z rozwijaniem skrótów kolejowych (`WARSZAWA CENTR.` → `Warszawa Centralna`, `GŁ.`, `ZACH.`, `WSCH.`, `OS.`, `PŁD.`, `PŁN.`) oraz trybem krytycznym (`USAGE_ALARM` / `STREAM_ALARM`, pomija aktywne połączenia telefoniczne).
- **`StationTrackingPlugin.java`**: mostek Capacitor udostępniający status uprawnień (`getPermissionsStatus`), żądania `ACCESS_BACKGROUND_LOCATION`, `ACCESS_NOTIFICATION_POLICY` (DND), `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, natywny `LocationManager` (`getCurrentPosition`), testy gongów/TTS oraz sterowanie usługą.
- **`AppUpdaterPlugin.java`**: hybrydowy aktualizator z publicznego GitHub Releases (`update-manifest.json`):
  - **OTA:** pobiera `stacja-alert-web.zip`, sprawdza SHA-256, rozpakowuje z ochroną Zip Slip, uruchamia przez `bridge.setServerBasePath(...)` i automatycznie wycofuje (rollback) po 2 nieudanych startach jeśli `confirmOtaBoot()` nie zostanie wywołane.
  - **APK:** pobiera `StacjaAlert-vX.Y.Z-bN.apk`, sprawdza `canRequestPackageInstalls()` i otwiera instalator przez `FileProvider`.

## 4. Warstwa webowa (`web/`)
- `web/env.js`: `APP_NAME="Stacja Alert"`, `APP_VERSION="v1.0.4"`, `APP_BUILD="5"`, `NATIVE_VERSION_CODE=2`, `GITHUB_REPO="piotrrgw/Stacja-Alert"`.
- `web/index.html` + `web/js/index.js` + `web/css/index.css`:
  - Ekran startowy **Konfiguracja obsługi (`#dutySetupPanel`)** gdy brak aktywnej obsługi w `SA_ACTIVE_DUTY_V1`.
  - Bezpośredni widok trasy + `#activeDutyBanner` (odcinek `OD → DO`, przełącznik pełnej trasy, przycisk zakończenia) gdy obsługa jest aktywna.
  - Baner i modal **Uprawnienia i gotowość (`#permissionsReadinessBanner` / `#permissionsModal`)** z odświeżaniem przy powrocie z ustawień Androida.
- `web/js/native_bridge.js`: eksponuje `window.StacjaNative` (oraz alias `window.AkbNative`).
- `web/js/app_updater.js`: obsługa sprawdzania i uruchamiania aktualizacji OTA/APK z GitHub Releases.
- `web/history.html` + `web/js/history.js`: archiwalne wykonanie i statystyki pociągów.

## 5. Budowanie i CI/CD
- `scripts/prepare-web.mjs` — składa paczkę offline `dist-web/` (0 zależności od zewnętrznych CDN).
- `scripts/build-apk.mjs` — buduje `dist-apk/StacjaAlert-vX.Y.Z-bN.apk`.
- `scripts/build-release.mjs` — buduje APK + `stacja-alert-web.zip` + `update-manifest.json`.
- `.github/workflows/release.yml` — automatyczne wydanie GitHub Releases przy wypchnięciu tagu `v*` lub ręcznym uruchomieniu (`workflow_dispatch`).
