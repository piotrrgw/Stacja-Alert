# KRYTYCZNE ZASADY I INSTRUKCJE DLA SZTUCZNEJ INTELIGENCJI (AI) — Stacja Alert

Niniejszy plik definiuje nienaruszalne reguły wytwarzania kodu, budowania paczek APK / OTA, bezpieczeństwa publicznego repozytorium oraz utrzymania dokumentacji w projekcie **Stacja Alert** (`pl.stacjaalert.app`).

---

## 1. ZAKRES REPOZYTORIUM (NIEZALEŻNY PROJEKT KLIENCKI)

* **Wyłącznie Stacja Alert (`pl.stacjaalert.app`):** Repozytorium `piotrrgw/Stacja-Alert` buduje wyłącznie lekką, kliencką aplikację Android do obsługi pociągu (konfiguracja odcinka `OD → DO`, rozkład jazdy, opóźnienia LIVE, perony, kanały radiowe, GSM-R, `[R]`, alarm zbliżania 5 km + TTS, gong wjazdu 500 m, hybrydowe zakończenie obsługi, kanał krytyczny DND/wyciszenie, historia wykonania).
* **Zakaz modułów kas biletowych i paneli admina:** Nigdy nie dodawaj pobierania ani widoków kas biletowych (`offices_*`), wyszukiwarki kas, kodów EPA, ani paneli administracyjnych (`login.html` / `dashboard.html`).
* **Separacja projektów Firebase:**
  * Własny projekt **`stacja-alert` (`stacjaDb`)** służy wyłącznie do własnej telemetrii (`system/telemetry/clients/sa_*`), zgłoszeń awarii (`zgloszenia_awarii`) oraz konfiguracji/komunikatów (`system/config`).
  * Zewnętrzne bazy (`trasy-ic`, `akb-data`, `train-delay-ic` oraz `asystent-kas-biletowych/system/db_status`) służą wyłącznie do odczytu rozkładów, słownika GPS/radio i opóźnień LIVE (nie zapisuj telemetrii ani awarii do projektu AKB).
  * W hybrydowym zakończeniu obsługi PLK zawsze wymagaj potwierdzenia wykonania (`cf == 1` / `isConfirmed === true`) — nigdy nie traktuj prognozowanych pól `aa`/`ad` jako faktycznego postoju — oraz zachowuj veto GPS (`> 3 km` od stacji DO).

---

## 2. BEZPIECZEŃSTWO (REPOZYTORIUM PUBLICZNE)

Repozytorium `piotrrgw/Stacja-Alert` jest **publiczne**. **Bezwzględnie zabronione jest commitowanie:**
* Plików kluczy (`*.keystore`, `*.jks`, `*.p12`, `*.pem`),
* Pliku `android/signing.properties` ani jakichkolwiek haseł/aliasów klucza w `build.gradle` lub skryptach,
* Plików `android/local.properties`, `klucz-firebase.json`, `.env*`,
* Artefaktów budowania (`node_modules/`, `vendor/`, `dist-web/`, `dist-apk/`, `android/app/src/main/assets/public/`).

---

## 3. BIEŻĄCA AKTUALIZACJA DOKUMENTACJI TECHNICZNEJ (`readme_ai.md`)

* Po **każdej** zmianie w kodzie webowym (`web/`), warstwie natywnej (`android/`), regułach Firestore (`firestore.rules`) lub skryptach budowania (`scripts/`) natychmiast zaktualizuj `readme_ai.md`.

---

## 4. KONTROLA WERSJONOWANIA I WYDAŃ OTA vs APK (`web/env.js`)

* **Wersjonowanie WYŁĄCZNIE na wyraźne polecenie użytkownika lub przy publikacji wydania:** Nie podbijaj samowolnie `APP_VERSION`, `APP_BUILD` ani `NATIVE_VERSION_CODE` w `web/env.js` (ani `version` w `package.json`).
* **Zmiany tylko w `web/` (OTA):** podbij `APP_VERSION` i `APP_BUILD` bez zmiany `NATIVE_VERSION_CODE` — aplikacja pobierze lekką aktualizację `stacja-alert-web.zip` (SHA-256 + auto-rollback) bez reinstalacji APK.
* **Zmiany w `android/` (Java, Manifest, zasoby):** podbij także `NATIVE_VERSION_CODE` w `web/env.js` — Gradle automatycznie odczyta `versionName`, `versionCode` i `NATIVE_VERSION_CODE`, a aplikacja uruchomi nakładkową aktualizację APK.

---

## 5. OCHRONA PRZED BŁĘDAMI PARSERA MARKDOWN (CRITICAL WORKAROUND)

W kodzie JS wewnątrz `web/` bezwzględnie stosuj poniższe reguły:
1. **Zakaz template literals z HTML:** nie używaj backticków z `${}` do budowania HTML — stosuj konkatenację `+`.
2. **Kodowanie HEX ostrych nawiasów:** w stringach HTML w JS zapisuj `<` jako `\x3C` oraz `>` jako `\x3E`.
3. **Rozbijanie encji HTML:** deklaruj encje jako `'&' + 'quot;'`, `'&' + 'amp;'`.
4. **Bezpieczne zdarzenia inline:** nigdy nie wstrzykuj zmiennych tekstowych do `onclick="..."` — używaj `data-*` (`this.dataset.*`).

---

## 6. ERGONOMIA MOBILNA, BATERIA I 4 SCENERIE SEZONOWE

* **Touch Targets:** elementy klikalne muszą mieć `min-height: 44px - 48px`.
* **Zarządzanie interwałami:** przed każdym `setInterval` czyść poprzedni uchwyt przez `clearInterval`.
* **4 scenerie tła (`web/img/bg-*-rail.svg`):** każda zmiana grafiki tła musi obejmować jednocześnie wszystkie 4 warianty sezonowe (`spring`, `summer`, `autum`, `winter`).
