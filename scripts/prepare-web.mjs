import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureVendorBundles } from './download-vendor.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_SRC_DIR = path.join(REPO_ROOT, 'web');
const VENDOR_DIR = path.join(REPO_ROOT, 'vendor');
const MATERIAL_DIR = path.join(REPO_ROOT, 'material_offline');
const OUT_DIR = path.join(REPO_ROOT, 'dist-web');

function ensureDir(dirPath) {
    fs.mkdirSync(dirPath, { recursive: true });
}

function copyFileSafe(src, dest) {
    if (!fs.existsSync(src)) return;
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
}

function copyDirSafe(src, dest) {
    if (!fs.existsSync(src)) return;
    ensureDir(dest);
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (entry.name === '.DS_Store') continue;
        const s = path.join(src, entry.name);
        const d = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyDirSafe(s, d);
        } else {
            fs.copyFileSync(s, d);
        }
    }
}

function copyOfflineVendor(destDir) {
    const vendorDest = path.join(destDir, 'vendor');
    ensureDir(vendorDest);

    // 1. Firebase 10.12.2 ESM (z lokalnym przepisaniem wewnętrznych referencji do firebase-app.js;
    //    aplikacja kliencka nie używa Firebase Auth, co oszczędza ~147 KB w APK/OTA i eliminuje 3 instancje IndexedDB Auth)
    const fbDest = path.join(vendorDest, 'firebase');
    ensureDir(fbDest);
    for (const fn of ['firebase-app.js', 'firebase-firestore.js']) {
        const src = path.join(VENDOR_DIR, 'firebase', fn);
        if (!fs.existsSync(src)) {
            throw new Error(`Brak pliku vendor: ${src}`);
        }
        let code = fs.readFileSync(src, 'utf-8');
        code = code.replaceAll('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js', './firebase-app.js');
        fs.writeFileSync(path.join(fbDest, fn), code, 'utf-8');
    }

    // 2. LocalForage + Confetti
    copyFileSafe(path.join(VENDOR_DIR, 'localforage.min.js'), path.join(vendorDest, 'localforage.min.js'));
    copyFileSafe(path.join(VENDOR_DIR, 'confetti.browser.min.js'), path.join(vendorDest, 'confetti.browser.min.js'));

    // 3. Offline Material Symbols (woff2 + CSS z material_offline/)
    const matDest = path.join(vendorDest, 'material');
    copyDirSafe(path.join(MATERIAL_DIR, 'fonts'), path.join(matDest, 'fonts'));
    copyFileSafe(path.join(MATERIAL_DIR, 'material-symbols.css'), path.join(matDest, 'material-symbols.css'));

    // 4. Leaflet (używany w history.html / history.js)
    copyDirSafe(path.join(VENDOR_DIR, 'leaflet'), path.join(vendorDest, 'leaflet'));
}

function rewriteJsFileForOffline(filePath, isRootLevel) {
    let content = fs.readFileSync(filePath, 'utf-8');
    const fbPrefix = isRootLevel ? './vendor/firebase/' : '../vendor/firebase/';
    content = content.replaceAll('https://www.gstatic.com/firebasejs/10.12.2/', fbPrefix);
    content = content.replaceAll('https://cdn.jsdelivr.net/npm/localforage@1.10.0/dist/localforage.min.js', 'vendor/localforage.min.js');
    content = content.replaceAll('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'vendor/leaflet/leaflet.css');
    content = content.replaceAll('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', 'vendor/leaflet/leaflet.js');
    fs.writeFileSync(filePath, content, 'utf-8');
}

function rewriteHtmlFileForApk(filePath) {
    let html = fs.readFileSync(filePath, 'utf-8');

    // 1. Podmiana CDN na lokalne paczki offline (vendor/)
    html = html.replace(/https:\/\/fonts\.googleapis\.com\/css2\?family=Material\+Symbols\+Outlined[^"']*/g, 'vendor/material/material-symbols.css');
    html = html.replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/localforage@1\.10\.0\/dist\/localforage\.min\.js/g, 'vendor/localforage.min.js');
    html = html.replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/canvas-confetti@1\.6\.0\/dist\/confetti\.browser\.min\.js/g, 'vendor/confetti.browser.min.js');
    html = html.replace(/https:\/\/unpkg\.com\/leaflet@1\.9\.4\/dist\/leaflet\.css/g, 'vendor/leaflet/leaflet.css');
    html = html.replace(/https:\/\/unpkg\.com\/leaflet@1\.9\.4\/dist\/leaflet\.js/g, 'vendor/leaflet/leaflet.js');
    html = html.replaceAll('https://www.gstatic.com/firebasejs/10.12.2/', './vendor/firebase/');

    // 2. Celowo NIE dodajemy viewport-fit=cover — plugin Capacitor 8 SystemBars automatycznie
    //    aplikuje bezpieczne marginesy (pasek stanu, wycięcie aparatu, nawigacja, klawiatura) na Androidzie 7–16.

    // 3. Upewnij się, że nawet proste strony (polityka.html, odmowa.html, index_old.html) ładują native_bridge.js
    const hasNativeBridge = /native_bridge\.js|js\/index\.js|js\/history\.js/i.test(html);
    if (!hasNativeBridge) {
        html = html.replace(/<\/body>/i, '    <script type="module" src="js/native_bridge.js"></script>\n</body>');
    }

    fs.writeFileSync(filePath, html, 'utf-8');
}

export async function prepareWebBundle() {
    await ensureVendorBundles();

    fs.rmSync(OUT_DIR, { recursive: true, force: true });
    ensureDir(OUT_DIR);

    // 1. Kopiuj źródła web/
    copyDirSafe(WEB_SRC_DIR, OUT_DIR);

    // 2. Dołącz biblioteki offline vendor/
    copyOfflineVendor(OUT_DIR);

    // 3. Przepisz importy CDN w JS na lokalny vendor/
    const fbCfg = path.join(OUT_DIR, 'firebase-config.js');
    if (fs.existsSync(fbCfg)) {
        rewriteJsFileForOffline(fbCfg, true);
    }
    const jsDir = path.join(OUT_DIR, 'js');
    if (fs.existsSync(jsDir)) {
        for (const entry of fs.readdirSync(jsDir)) {
            if (entry.endsWith('.js')) {
                rewriteJsFileForOffline(path.join(jsDir, entry), false);
            }
        }
    }

    // 4. Przepisz pliki HTML na zasoby offline + mostek natywny
    for (const entry of fs.readdirSync(OUT_DIR)) {
        if (entry.endsWith('.html')) {
            rewriteHtmlFileForApk(path.join(OUT_DIR, entry));
        }
    }

    console.log(`[prepare-web] Zbudowano paczkę kliencką offline -> ${OUT_DIR}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    await prepareWebBundle();
}
