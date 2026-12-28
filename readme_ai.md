# Architektura i dokumentacja techniczna — Stacja Alert (`pl.stacjaalert.app`)

## 1. Cel projektu
**Stacja Alert** to lekka, kliencka aplikacja Android (Capacitor 8 + natywny kod Java) dla drużyn pociągowych PKP Intercity.
Aplikacja skupia się wyłącznie na obsłudze pociągu: konfiguracji odcinka obsługi (**stacja OD → stacja DO**), wyświetlaniu rozkładu z opóźnieniami LIVE, peronami, kanałami radiowymi, GSM-R, rezerwacjami `[R]` oraz niezawodnym informowaniu o zbliżaniu i wjeździe na stacje.
**Nie zawiera** żadnych modułów kas biletowych (`offices_*`), wyszukiwania kas ani paneli administratora.

## 2. Architektura baz danych (Firestore)
0. **`stacja-alert` (`stacjaDb` — własny, dedykowany projekt Firebase Stacja Alert)**:
   - `admins/{uid}` — rejestr kont panelu administracyjnego (RBAC modułowe w stylu AKB): `{ uid, email, displayName, provider, role: 'pending' | 'admin' | 'superadmin', active: boolean, modules: ['telemetry', 'reports', 'config', 'logs'], createdAt, lastLoginAt, updatedAt, updatedBy }`. Nowe konta domyślnie zakładane są jako **nieaktywne z pustą listą modułów** (`active: false, role: 'pending', modules: []`) z twardym powiązaniem `email == request.auth.token.email`; bootstrap Super Adminem jest zweryfikowane konto `piotrrgw@gmail.com`.
   - `system/config` — własna konfiguracja Stacja Alert (`maintenanceMode`, `maintenanceMessage`, `disableTelemetry`, `betaLogsEnabled`, `betaLogsMinLevel`, `announcements` max 20 z pełną walidacją każdego elementu), publiczny `get`, zapis wyłącznie dla `hasModule('config')`.
   - `system/telemetry/clients/{clientId}` — własna telemetria techniczna Stacja Alert (`sa_*`, rolling 25-elementowa historia, zero PII); zapis z serwerowym kill-switchem (`system/config.disableTelemetry`), serwerowym anty-floodem (`>= 1s`) i walidacją historii; odczyt dla `hasModule('telemetry')`, usuwanie dla `isSuperAdmin()`.
   - `zgloszenia_awarii/{reportId}` — własne zgłoszenia awarii aplikacji Stacja Alert (`create` z walidacją dla klientów; odczyt i aktualizacja wyłącznie `['status', 'adminNote', 'updatedAt', 'updatedBy']` przez `diff()` dla `hasModule('reports')`; usuwanie dla `isSuperAdmin()`).
   - `beta_logs/{batchId}` — paczki logów diagnostycznych BETA (hybryda: płaskie metadane + `entriesJson <= 65 KB`, zaokrąglone koordynaty 4 miejsca po przecinku przy alarmach/anomaliach GPS, serwerowy kill-switch `betaLogsEnabled`, retencja TTL 14 dni na polu `expiresAt`, `read` dla `hasModule('logs')`, `update: false`, `delete` dla `isSuperAdmin()`).
   - `audit_logs/{logId}` — niemodyfikowalny dziennik audytu operacji panelu (`create` dla `isActiveStaff()`, `read` dla `isSuperAdmin()`, `update/delete: false`).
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
- **`BetaLogStore.java`**: trwały, wątkowo bezpieczny bufor kołowy NDJSON (`filesDir/beta_logs.jsonl`, max 500 linii / 256 KB) zbierający w trybie offline zdarzenia `gps` (stale, low accuracy, jump, heartbeat z `lat4`/`lon4`), `alert`, `tts`, `plk` (w tym weto GPS) oraz `duty`, udostępniany warstwie web przez `peekNativeLogs`/`ackNativeLogs`.
- **`StationTrackingPlugin.java`**: mostek Capacitor udostępniający status uprawnień (`getPermissionsStatus`), żądania `ACCESS_BACKGROUND_LOCATION`, `ACCESS_NOTIFICATION_POLICY` (DND), `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, natywny `LocationManager` (`getCurrentPosition`), testy gongów/TTS, odczyt bufora `BetaLogStore` oraz sterowanie usługą.
- **`AppUpdaterPlugin.java`**: hybrydowy aktualizator z publicznego GitHub Releases (`update-manifest.json`):
  - **OTA:** pobiera `stacja-alert-web.zip`, sprawdza SHA-256, rozpakowuje z ochroną Zip Slip, uruchamia przez `bridge.setServerBasePath(...)` i automatycznie wycofuje (rollback) po 2 nieudanych startach jeśli `confirmOtaBoot()` nie zostanie wywołane.
  - **APK:** pobiera `StacjaAlert-vX.Y.Z-bN.apk`, sprawdza `canRequestPackageInstalls()` i otwiera instalator przez `FileProvider`.

## 4. Warstwa webowa (`web/`)
- `web/env.js`: `APP_NAME="Stacja Alert"`, `APP_VERSION="v1.0.5"`, `APP_BUILD="6"`, `NATIVE_VERSION_CODE=3`, `GITHUB_REPO="piotrrgw/Stacja-Alert"`.
- `web/js/beta_logger.js`: moduł diagnostyczny BETA (`window.StacjaBetaLog`) łączący zdarzenia JS + natywny `BetaLogStore` i wysyłający paczki JSON do `stacja-alert/beta_logs` (co 10 min, przy błędach, po zakończeniu obsługi i powrocie online).
- `web/index.html` + `web/js/index.js` + `web/css/index.css`:
  - Ekran startowy **Konfiguracja obsługi (`#dutySetupPanel`)** gdy brak aktywnej obsługi w `SA_ACTIVE_DUTY_V1`.
  - Bezpośredni widok trasy + `#activeDutyBanner` (odcinek `OD → DO`, przełącznik pełnej trasy, przycisk zakończenia) gdy obsługa jest aktywna.
  - Baner i modal **Uprawnienia i gotowość (`#permissionsReadinessBanner` / `#permissionsModal`)** z odświeżaniem przy powrocie z ustawień Androida.
- `web/js/native_bridge.js`: eksponuje `window.StacjaNative` (oraz alias `window.AkbNative`).
- `web/js/app_updater.js`: obsługa sprawdzania i uruchamiania aktualizacji OTA/APK z GitHub Releases.
- `web/history.html` + `web/js/history.js`: archiwalne wykonanie i statystyki pociągów.

## 5. Backend i Firebase Hosting (`hosting/`, `https://stacja-alert.web.app`)
Katalog `hosting/` jest całkowicie odizolowany od `web/` i **nigdy nie trafia** do paczki Android APK ani OTA (`scripts/prepare-web.mjs` kopiuje wyłącznie `web/`).
- `hosting/index.html` — publiczna strona pobierania aplikacji: stały link do `StacjaAlert-latest.apk`, lokalnie generowany kod QR (SVG), live podgląd wersji/opisu z GitHub Releases API oraz link do panelu admina.
- `hosting/admin.html` + `hosting/js/admin.js` + `hosting/css/admin.css` — panel administratora z uwierzytelnianiem **Firebase Auth** (Google Sign-In + Email/Hasło) i kolejką akceptacji kont (`admins/{uid}`):
  - **Telemetria (`system/telemetry/clients`)**: KPI (24h/7d/Android/Web), rozkład wersji i sekcji, wyszukiwarka urządzeń, podgląd 25-elementowej historii zdarzeń, usuwanie (Super Admin).
  - **Zgłoszenia awarii (`zgloszenia_awarii`)**: filtry statusów (`Nowe` / `W trakcie` / `Rozwiązane`), notatki administratora, zmiana statusu, usuwanie (Super Admin).
  - **Konfiguracja i komunikaty (`system/config`)**: tryb serwisowy (`maintenanceMode`, `maintenanceMessage`), kill-switch telemetrii (`disableTelemetry`) oraz CRUD komunikatów operacyjnych wyświetlanych w aplikacji.
  - **Konta administratorów (`admins/{uid}`, tylko Super Admin)**: akceptacja (`admin`), awans (`superadmin`), dezaktywacja (`pending`) i usuwanie wpisów kont.

## 6. Budowanie i CI/CD
- `scripts/prepare-web.mjs` — składa paczkę offline `dist-web/` (0 zależności od zewnętrznych CDN).
- `scripts/build-apk.mjs` — buduje `dist-apk/StacjaAlert-vX.Y.Z-bN.apk`.
- `scripts/build-release.mjs` — buduje APK + `stacja-alert-web.zip` + `update-manifest.json`.
- `.github/workflows/release.yml` — automatyczne wydanie GitHub Releases przy wypchnięciu tagu `v*` lub ręcznym uruchomieniu (`workflow_dispatch`).
