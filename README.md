# Stacja Alert (`pl.stacjaalert.app`)

Lekka, kliencka aplikacja Android (Capacitor 8 + natywne usługi Java) dla drużyn pociągowych PKP Intercity.
Zaprojektowana specjalnie pod niezawodne informowanie o zbliżaniu się i wjeździe na stacje z pełnym wsparciem trybu offline.

## Główne funkcje
- **Konfiguracja obsługi (OD → DO):** wybór pociągu po numerze lub nazwie oraz stacji początkowej (**OD**) i końcowej (**DO**) obsługiwanego odcinka.
- **Aktywny widok trasy:** godziny przyjazdów/odjazdów, opóźnienia LIVE i odhaczenia wykonania (`train-delay-ic`), planowy peron/tor, kanały radiowe (`R1–R7`), `GSM-R`, obowiązkowa rezerwacja `[R]` oraz granice Zakładów PKP IC.
- **Alarmy zbliżania i wjazdu (GPS w tle):**
  - **5 km przed stacją** (lub 50% krótkiego szlaku): 3× gong PKP (`akb_ding_dong_3x.wav`) + polski offline lektor TTS (*„Zbliżasz się do stacji...”*).
  - **≤ 500 m od stacji:** osobny, dwukrotny gong potwierdzający wjazd na stację (`akb_station_arrival.wav`).
- **Hybrydowe zakończenie obsługi:** automatyczne wykrywanie dotarcia do stacji **DO** na podstawie połączenia GPS + potwierdzeń wykonania w bazie PLK (z opcją natychmiastowego zakończenia 1 kliknięciem z powiadomienia).
- **Kanał krytyczny i praca ponad oszczędzaniem baterii:** dedykowany panel gotowości uprawnień (GPS, GPS w tle „Zawsze”, Powiadomienia, Bateria bez ograniczeń, dostęp DND) pozwalający alarmom przebijać tryb „Nie przeszkadzać” oraz wyciszenie telefonu (`USAGE_ALARM`).
- **Hybrydowe aktualizacje z publicznego GitHub Releases:**
  - **OTA (`stacja-alert-web.zip` + SHA-256 + auto-rollback):** natychmiastowa aktualizacja warstwy web bez reinstalacji APK.
  - **Nakładkowa aktualizacja APK:** automatyczne pobranie i instalacja nowej wersji APK gdy wymagane są zmiany natywne.

## Pobieranie i Panel Administracyjny (Firebase Hosting)
- **Strona pobierania APK + QR:** [https://stacja-alert.web.app](https://stacja-alert.web.app)
- **Panel administracyjny (Telemetria, Awarie, Komunikaty, Konta):** [https://stacja-alert.web.app/admin.html](https://stacja-alert.web.app/admin.html)
- Kod hostingu znajduje się w katalogu `hosting/` (całkowicie odseparowanym od `web/`, więc panel admina nigdy nie trafia do paczki APK ani aktualizacji OTA). Nowe konta rejestrowane w panelu domyślnie czekają na zatwierdzenie przez Super Admina.

## Budowanie lokalne
Wymagania: Node.js 20+, JDK 21, Android SDK (`ANDROID_HOME` lub `~/Library/Android/sdk`).

```bash
npm install
npm run apk          # buduje dist-apk/StacjaAlert-vX.Y.Z-bN.apk
npm run apk:release  # buduje APK + stacja-alert-web.zip + update-manifest.json
```

## Publikacja aktualizacji (GitHub Actions)
1. Dodaj w ustawieniach repozytorium GitHub (*Settings → Secrets and variables → Actions*) sekrety podpisu:
   - `KEYSTORE_BASE64` (zakodowany plik `.keystore`)
   - `KEYSTORE_PASSWORD`
   - `KEY_ALIAS`
   - `KEY_PASSWORD`
2. Podbij `APP_VERSION` i `APP_BUILD` w `web/env.js` (oraz `NATIVE_VERSION_CODE` + `versionCode` w `android/app/build.gradle` wyłącznie przy zmianach natywnych Java/Manifest).
3. Wypchnij tag (np. `git tag v1.0.1 && git push origin v1.0.1`) — GitHub Actions automatycznie zbuduje i opublikuje Release z plikami `StacjaAlert-*.apk`, `stacja-alert-web.zip` oraz `update-manifest.json`.

> **Bezpieczeństwo:** Repozytorium jest publiczne — pliki `*.keystore`, `*.jks`, `android/signing.properties`, `android/local.properties`, `dist-web/` i `dist-apk/` są wykluczone w `.gitignore` i nigdy nie mogą trafiać do Gita.
