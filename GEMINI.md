# Reguły i procedury projektu Stacja Alert (`pl.stacjaalert.app`)

## 0. Nadrzędne reguły projektu
Każdy model AI ma obowiązek stosowania się do:
- `IMPORTANT_for_ai.md` (krytyczne reguły kodowania JS/HTML, ochrona przed uszkodzeniem znaczników, ergonomia mobilna, aktualizacja dokumentacji)
- `readme_ai.md` (źródło prawdy o architekturze Stacja Alert, usługach Android i bazach Firestore)

## 1. Zakres aplikacji
- **Stacja Alert** jest wyłącznie kliencką aplikacją Android do obsługi pociągu (konfiguracja OD → DO, rozkład jazdy + opóźnienia LIVE, alarmy 5 km + TTS, gong 500 m, hybrydowe zakończenie obsługi, kanał krytyczny DND/wyciszenie, historia wykonania).
- Nie dodawaj modułów kas biletowych (`offices_*`) ani paneli administratora.

## 2. Bezpieczeństwo publicznego repozytorium
- Repozytorium `piotrrgw/Stacja-Alert` jest **publiczne**.
- **NIGDY** nie commituj plików `*.keystore`, `*.jks`, `android/signing.properties`, `android/local.properties`, haseł ani kluczy prywatnych.

## 3. Wersjonowanie i wydania (OTA vs APK)
- Zmiany tylko w `web/`: podbij `APP_VERSION` i `APP_BUILD` w `web/env.js` (nie zmieniaj `NATIVE_VERSION_CODE`) — użytkownicy otrzymają szybką aktualizację **OTA** bez reinstalacji.
- Zmiany w `android/` (Java, Manifest, zasoby): podbij także `NATIVE_VERSION_CODE` w `web/env.js` oraz `versionCode` w `android/app/build.gradle` — użytkownicy otrzymają aktualizację **APK**.

## 4. Commit & Push
- Używaj Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`).
- Po zmianach zaktualizuj `readme_ai.md` i zweryfikuj składnię (`node --check`) oraz budowanie (`npm run apk:release`).
