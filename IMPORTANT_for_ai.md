# KRYTYCZNE ZASADY I INSTRUKCJE DLA SZTUCZNEJ INTELIGENCJI (AI) — AKB-app

Niniejszy plik definiuje nienaruszalne reguły wytwarzania kodu, budowania paczek APK, bezpieczeństwa oraz utrzymania dokumentacji w repozytorium **AKB-app** (natywna kliencka aplikacja Android **Asystent Kas Biletowych**).

---

## 1. ZAKRES REPOZYTORIUM (TYLKO WERSJA KLIENCKA)

* **Wyłącznie klient (`pl.akb.asystent`):** Repozytorium `AKB-app` buduje wyłącznie jedną, kliencką aplikację Android APK. Nie dodawaj żadnych flavorów administracyjnych, paneli edytorskich ani ekranów `login.html` / `dashboard.html`.
* **Parytet z PWA (`kasy.biletowe`):** Aplikacja APK jest natywną alternatywą dla PWA. Wdrażając nowe funkcje klienckie w `kasy.biletowe`, przenoś je również do `AKB-app/web/`, zachowując natywne integracje w `web/js/native_bridge.js`, `web/js/index.js`, `web/js/history.js` i `web/js/app_updater.js`.

---

## 2. BEZPIECZEŃSTWO (PRZYSZŁA PUBLIKACJA REPOZYTORIUM)

Repozytorium może zostać w przyszłości udostępnione publicznie. **Bezwzględnie zabronione jest commitowanie:**
* Plików kluczy (`*.keystore`, `*.jks`, `*.p12`, `*.pem`),
* Pliku `android/signing.properties` ani jakichkolwiek haseł/aliasów klucza w `build.gradle` lub skryptach,
* Plików `android/local.properties`, `klucz-firebase.json`, `.env*`,
* Artefaktów budowania (`node_modules/`, `vendor/`, `dist-web/`, `dist-apk/`, `android/app/src/main/assets/public/`).

---

## 3. BIEŻĄCA AKTUALIZACJA DOKUMENTACJI TECHNICZNEJ (`readme_ai.md`)

* Po **każdej** zmianie w kodzie webowym (`web/`), warstwie natywnej (`android/`) lub skryptach budowania (`scripts/`) natychmiast zaktualizuj `readme_ai.md`.

---

## 4. KONTROLA WERSJONOWANIA (`web/env.js`)

* **Wersjonowanie WYŁĄCZNIE na wyraźne polecenie użytkownika:** Nigdy nie podbijaj samodzielnie `APP_VERSION` ani `APP_BUILD` w `web/env.js` (ani `version` w `package.json`).
* Gradle w `android/app/build.gradle` odczytuje `versionName` i `versionCode` automatycznie z `web/env.js`.

---

## 5. OCHRONA PRZED BŁĘDAMI PARSERA MARKDOWN (CRITICAL WORKAROUND)

W kodzie JS wewnątrz `web/` bezwzględnie stosuj standard AKB:
1. **Zakaz template literals z HTML:** nie używaj backticków z `${}` do budowania HTML — stosuj konkatenację `+`.
2. **Kodowanie HEX ostrych nawiasów:** w stringach HTML w JS zapisuj `<` jako `\x3C` oraz `>` jako `\x3E`.
3. **Rozbijanie encji HTML:** deklaruj encje jako `'&' + 'quot;'`, `'&' + 'amp;'`.
4. **Bezpieczne zdarzenia inline:** nigdy nie wstrzykuj zmiennych tekstowych do `onclick="..."` — używaj `data-*` (`this.dataset.*`).

---

## 6. ERGONOMIA MOBILNA, BATERIA I 4 SCENERIE SEZONOWE

* **Touch Targets:** elementy klikalne muszą mieć `min-height: 44px - 48px`.
* **Zarządzanie interwałami:** przed każdym `setInterval` czyść poprzedni uchwyt przez `clearInterval`.
* **4 scenerie tła (`web/img/bg-*-rail.svg`):** każda zmiana grafiki tła musi obejmować jednocześnie wszystkie 4 warianty sezonowe (`spring`, `summer`, `autum`, `winter`).
