# Asystent Kas Biletowych (AKB-app) — Aplikacja Android APK

Natywna, **wyłącznie kliencka** aplikacja mobilna na system Android (**Capacitor 8**) będąca alternatywą dla aplikacji webowej PWA **Asystent Kas Biletowych (AKB)** (`kasy.biletowe`).

> Aplikacja zawiera wyłącznie moduły klienckie dla drużyn konduktorskich i pracowników kolejowych (`pl.akb.asystent`). Panele edytorskie i administracyjne pozostają wyłącznie w wersji webowej w repozytorium `kasy.biletowe`.

## Główne możliwości APK

- **Pełna praca Offline-First:** wszystkie biblioteki (Firebase 10.12.2 ESM, LocalForage, Confetti, Leaflet, Material Symbols) są spakowane lokalnie w APK bez zależności od CDN podczas rozruchu.
- **Natywne śledzenie GPS w tle (`AkbTrackingService`):** usługa pierwszoplanowa Androida (`foregroundServiceType="location"`, `PARTIAL_WAKE_LOCK`) śledząca pociąg i wyzwalająca głośne alarmy zbliżania do stacji także przy zgaszonym ekranie.
- **Wyjątek optymalizacji baterii:** wbudowany przycisk w menu bocznym pozwalający wyłączyć ograniczanie pracy w tle przez system Android.
- **Integracja z Androidem:** natywny przycisk Wstecz (modale → podstrony → podwójny wstecz do wyjścia), Chrome Custom Tabs dla linków zewnętrznych, dopasowanie kolorów paska stanu i nawigacji (`StatusBar` / `SystemBars`), udostępnianie produkcyjnych linków.

## Struktura projektu

- `web/` — źródła klienckie aplikacji (`index.html`, `history.html`, `polityka.html`, `odmowa.html`, `index_old.html`, `css/`, `js/`, `img/`, `env.js`, `firebase-config.js`, `footer.js`).
- `android/` — natywny projekt Android / Gradle (`pl.akb.asystent`) wraz z usługą `AkbTrackingService.java` i pluginem `AkbBackgroundTrackingPlugin.java`.
- `scripts/` — skrypty budowania (`download-vendor.mjs`, `prepare-web.mjs`, `generate-icons.py`, `build-apk.mjs`).
- `material_offline/` — lokalne czcionki ikon Material Symbols dla pracy 100% offline.

## Wymagania do budowania APK

- **Node.js 20+** i **npm**
- **JDK 21** (np. `brew install openjdk@21`)
- **Android SDK** (`ANDROID_HOME`, np. `~/Library/Android/sdk`)
- **Python 3 + Pillow** (opcjonalnie, wyłącznie do regeneracji ikon przez `npm run apk:icons` na macOS)

## Budowanie APK

```bash
npm install
npm run apk
```

Gotowy plik instalacyjny pojawi się w katalogu `dist-apk/` jako `AKB-v<APP_VERSION>-b<APP_BUILD>.apk` (wersja i `versionCode` odczytywane są automatycznie z `web/env.js`).

Dostępne komendy:
- `npm run apk` — buduje paczkę offline `dist-web/`, wykonuje `cap sync android` i kompiluje podpisany build `release`.
- `npm run apk:debug` — kompiluje wariant `debug`.
- `npm run apk:prepare` — przygotowuje wyłącznie paczkę offline `dist-web/`.
- `npm run apk:icons` — regeneruje adaptacyjne ikony Androida i splash logo z `web/favicon.svg`.

## Podpisywanie wydań (Release Signing)

Pliki kluczy (`*.keystore`, `*.jks`) oraz konfiguracja `android/signing.properties` są ignorowane przez Git.

Aby podpisywać lokalne buildy własnym kluczem:
1. Skopiuj `android/signing.properties.example` jako `android/signing.properties` i uzupełnij dane klucza, **lub**
2. Ustaw zmienne środowiskowe: `AKB_KEYSTORE_PATH`, `AKB_KEYSTORE_PASSWORD`, `AKB_KEY_ALIAS`, `AKB_KEY_PASSWORD`.

Bez konfiguracji klucza Gradle używa standardowego klucza debugowego Androida.
