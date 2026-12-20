# Procedury i reguły projektu AKB-app (Aplikacja Android APK)

## 0. Nadrzędne reguły projektu
Każdy model AI pracujący w repozytorium `AKB-app` ma bezwzględny obowiązek stosowania się do wytycznych zawartych w:
- `IMPORTANT_for_ai.md` (krytyczne reguły kodowania, zakaz funkcji administracyjnych w APK, ochrona parsera Markdown, wersjonowanie, bezpieczeństwo kluczy przed przyszłą publikacją)
- `readme_ai.md` (pojedyncze źródło prawdy o architekturze klienckiej APK, mostku natywnym i procesie budowania)

## 1. Relacja z repozytorium PWA (`kasy.biletowe`)
- `AKB-app` zawiera **wyłącznie kliencką aplikację Android APK** (`pl.akb.asystent`). Wersja administracyjna APK została porzucona — panele edytorskie i administracyjne istnieją wyłącznie w wersji webowej w repozytorium `kasy.biletowe`.
- APK jest alternatywą dla PWA: każda nowa funkcja wdrażana w modułach klienckich PWA (`kasy.biletowe/public`) powinna zostać przeniesiona również do `AKB-app/web/`, z zachowaniem pełnej kompatybilności z mostkiem `web/js/native_bridge.js`.

## 2. Weryfikacja przed rozpoczęciem zadań (Pre-check)
1. Sprawdź stan repozytorium: `git status`.
2. Pobierz aktualizacje ze zdalnego repozytorium: `git fetch origin`.
3. Jeśli lokalna gałąź jest w tyle (`behind`), poinformuj użytkownika i wykonaj `git pull --rebase` (gdy drzewo robocze jest czyste).
4. Jeśli w `package.json` zaszły zmiany, uruchom `npm install`.

## 3. Zapisywanie zmian (Commit & Push)
1. Sprawdź `git status` i `git diff` — upewnij się, że nie dodajesz kluczy (`*.keystore`, `android/signing.properties`), `node_modules/`, `vendor/`, `dist-web/`, `dist-apk/` ani plików `.DS_Store`.
2. Dodaj zmienione pliki: `git add <pliki>`.
3. Utwórz commit w konwencji Conventional Commits (`feat: ...`, `fix: ...`, `chore: ...`, `docs: ...`).
4. Wyślij zmiany na zdalne repozytorium: `git push origin <aktualna-gałąź>`.
