// =============================================================================
// CENTRALNY MODUŁ AKTUALIZACJI POWŁOKI APLIKACJI (HTML / JS / CSS)
// Zachowuje lokalne bazy danych (localForage, localStorage, sesje Auth).
// Obejmuje aplikację główną (index.html), history.html oraz panele administratorów.
// =============================================================================

const APP_UPDATED_META_KEY = 'AKB_APP_UPDATED_META';
const ADMIN_USED_FLAG_KEY = 'AKB_ADMIN_USED';
const JUST_UPDATED_NOTICE_KEY = 'AKB_JUST_UPDATED_NOTICE';
const REREGISTER_SW_KEY = 'AKB_REREGISTER_SW';
const HEALED_PATH_PREFIX = 'AKB_HEALED_PATH_';
const PERSISTENT_STATIC_CACHE_PREFIX = 'kasy-biletowe-static-';
const DB_STATUS_REST_URL = 'https://firestore.googleapis.com/v1/projects/asystent-kas-biletowych/databases/(default)/documents/system/db_status';

const CORE_APP_ASSETS = [
    '/index.html',
    '/env.js',
    '/footer.js',
    '/firebase-config.js',
    '/sw.js',
    '/manifest.json?v=3',
    '/css/index.css?v=10',
    '/js/index.js',
    '/js/native_bridge.js',
    '/js/firebase_errors.js',
    '/js/delays.js',
    '/js/train.js',
    '/js/app_updater.js',
    '/history.html',
    '/js/history.js',
    '/polityka.html',
    '/odmowa.html',
    '/js/odmowa.js'
];

const ADMIN_PANEL_ASSETS = [
    '/login.html',
    '/css/login.css?v=2.2',
    '/js/login.js',
    '/css/loader.css',
    '/js/loader.js',
    '/js/keys_usage_merge.js',
    '/js/global_standard.js',
    '/dashboard.html',
    '/css/dashboard.css?v=2.2',
    '/js/dashboard.js',
    '/admin.html',
    '/css/admin.css?v=2.5',
    '/css/admin.css?v=2.4',
    '/css/admin.css?v=2.3',
    '/css/admin.css?v=2.2',
    '/js/admin.js',
    '/editor.html',
    '/css/editor.css?v=2.3',
    '/css/editor.css',
    '/js/editor.js',
    '/stations.html',
    '/css/stations.css?v=2.3',
    '/js/stations.js',
    '/telegramy.html',
    '/css/telegramy.css',
    '/js/telegramy.js',
    '/reports.html',
    '/css/reports.css?v=2.3',
    '/js/reports.js',
    '/settings.html',
    '/css/settings.css?v=2.2',
    '/js/settings.js',
    '/announcement.html',
    '/css/announcement.css?v=2.2',
    '/js/announcement.js',
    '/holidays.html',
    '/js/holidays.js',
    '/import.html',
    '/css/import.css?v=2.2',
    '/js/import.js',
    '/migrator.html',
    '/css/migrator.css?v=1.1',
    '/js/migrator.js',
    '/notes.html',
    '/css/notes.css?v=2.2',
    '/js/notes.js',
    '/reservations.html',
    '/js/reservations.js',
    '/station_matcher.html',
    '/css/station_matcher.css?v=2.3',
    '/js/station_matcher.js',
    '/stats.html',
    '/css/stats.css?v=2.2',
    '/js/stats.js',
    '/telemetry.html',
    '/css/telemetry.css?v=2.2',
    '/js/telemetry.js',
    '/trains_editor.html',
    '/css/trains_editor.css',
    '/js/trains_editor.js',
    '/trainslog.html',
    '/js/trainslog.js',
    '/delayslog.html',
    '/js/delayslog.js'
];

const ADMIN_PAGE_NAMES = new Set([
    'dashboard.html',
    'admin.html',
    'editor.html',
    'stations.html',
    'telegramy.html',
    'reports.html',
    'settings.html',
    'announcement.html',
    'holidays.html',
    'import.html',
    'migrator.html',
    'notes.html',
    'reservations.html',
    'station_matcher.html',
    'stats.html',
    'telemetry.html',
    'trains_editor.html',
    'trainslog.html',
    'delayslog.html'
]);

let _isAppUpdateRunning = false;
let _toastHideTimer = null;

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&' + 'amp;')
        .replace(/</g, '&' + 'lt;')
        .replace(/>/g, '&' + 'gt;')
        .replace(/"/g, '&' + 'quot;')
        .replace(/'/g, '&' + '#039;');
}

export function parseAppVersion(versionStr) {
    if (!versionStr) return 0;
    const parts = String(versionStr).trim().replace(/^v/i, '').split('.');
    let score = 0;
    if (parts[0]) score += (parseInt(parts[0], 10) || 0) * 1000000;
    if (parts[1]) score += (parseInt(parts[1], 10) || 0) * 1000;
    if (parts[2]) score += (parseInt(parts[2], 10) || 0);
    return score;
}

function getCurrentPageFilename() {
    try {
        const path = (window.location && window.location.pathname) ? window.location.pathname : '';
        const clean = path.split('/').pop() || 'index.html';
        return clean.toLowerCase();
    } catch (e) {
        return 'index.html';
    }
}

function isCurrentPageAdmin() {
    return ADMIN_PAGE_NAMES.has(getCurrentPageFilename());
}

function isAdminContext() {
    if (isCurrentPageAdmin()) return true;
    try {
        if (localStorage.getItem(ADMIN_USED_FLAG_KEY) === '1') return true;
        if (localStorage.getItem('AKB_MODULES_REGISTRY')) return true;
        if (sessionStorage.getItem('AKB_USER_PROFILE')) return true;
    } catch (e) {}
    return false;
}

function ensureUpdaterStyles() {
    if (document.getElementById('akb-app-updater-style')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'akb-app-updater-style';
    styleEl.textContent =
        '@keyframes akbUpdaterSpin { from { transform: rotate(0deg); } to { transform: rotate(-360deg); } }' +
        '.akb-updater-spin { animation: akbUpdaterSpin 0.9s linear infinite !important; }' +
        '#akbAppUpdateOverlay {' +
        '  position: fixed; inset: 0; z-index: 2147483000;' +
        '  display: flex; align-items: center; justify-content: center; padding: 20px;' +
        '  background: rgba(2, 6, 23, 0.84); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);' +
        '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;' +
        '  box-sizing: border-box;' +
        '}' +
        '[data-theme="light"] #akbAppUpdateOverlay { background: rgba(15, 23, 42, 0.6); }' +
        '.akb-updater-card {' +
        '  width: 100%; max-width: 420px; border-radius: 16px; padding: 26px 22px;' +
        '  background: #1e293b; color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.28);' +
        '  box-shadow: 0 24px 48px rgba(0, 0, 0, 0.45); text-align: center; box-sizing: border-box;' +
        '}' +
        '[data-theme="light"] .akb-updater-card {' +
        '  background: #ffffff; color: #0f172a; border-color: #cbd5e1;' +
        '}' +
        '.akb-updater-icon {' +
        '  width: 60px; height: 60px; border-radius: 50%; margin: 0 auto 14px auto;' +
        '  display: flex; align-items: center; justify-content: center;' +
        '  background: rgba(16, 185, 129, 0.16); color: #10b981;' +
        '}' +
        'html[data-mourning="true"] .akb-updater-icon { background: #1f2736; color: #e2e8f0; }' +
        '.akb-updater-title { margin: 0 0 8px 0; font-size: 1.2rem; font-weight: 800; line-height: 1.3; }' +
        '.akb-updater-ver { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 0.82rem; font-weight: 700; margin-bottom: 12px; background: rgba(16, 185, 129, 0.14); color: #10b981; }' +
        '[data-theme="light"] .akb-updater-ver { color: #047857; }' +
        'html[data-mourning="true"] .akb-updater-ver { background: #1f2736; color: #cbd5e1; }' +
        '.akb-updater-stage { margin: 0 0 14px 0; font-size: 0.92rem; line-height: 1.45; opacity: 0.92; }' +
        '.akb-updater-bar-wrap { width: 100%; height: 8px; border-radius: 999px; background: rgba(148, 163, 184, 0.25); overflow: hidden; margin-bottom: 12px; }' +
        '.akb-updater-bar { height: 100%; width: 8%; border-radius: 999px; background: linear-gradient(90deg, #10b981, #059669); transition: width 0.25s ease; }' +
        'html[data-mourning="true"] .akb-updater-bar { background: #94a3b8; }' +
        '.akb-updater-note { margin: 0; font-size: 0.8rem; color: #94a3b8; line-height: 1.4; }' +
        '[data-theme="light"] .akb-updater-note { color: #475569; }' +
        '#akbAppUpdateToast {' +
        '  position: fixed; left: 50%; bottom: calc(22px + env(safe-area-inset-bottom));' +
        '  transform: translate(-50%, 16px); opacity: 0; pointer-events: none;' +
        '  z-index: 2147483001; max-width: calc(100vw - 28px); min-width: 240px;' +
        '  padding: 12px 16px; border-radius: 12px; font-size: 0.9rem; font-weight: 700; line-height: 1.35;' +
        '  display: flex; align-items: center; gap: 10px; box-sizing: border-box;' +
        '  background: #1e293b; color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.35);' +
        '  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.38);' +
        '  transition: opacity 0.22s ease, transform 0.22s ease;' +
        '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;' +
        '}' +
        '#akbAppUpdateToast.is-visible { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }' +
        '#akbAppUpdateToast.is-success { border-color: rgba(16, 185, 129, 0.65); background: #064e3b; color: #ecfdf5; }' +
        '#akbAppUpdateToast.is-warning { border-color: rgba(245, 158, 11, 0.65); background: #78350f; color: #fffbeb; }' +
        '#akbAppUpdateToast.is-error { border-color: rgba(239, 68, 68, 0.65); background: #7f1d1d; color: #fef2f2; }' +
        '[data-theme="light"] #akbAppUpdateToast.is-success { background: #ecfdf5; color: #065f46; border-color: #10b981; }' +
        '[data-theme="light"] #akbAppUpdateToast.is-warning { background: #fffbeb; color: #92400e; border-color: #f59e0b; }' +
        '[data-theme="light"] #akbAppUpdateToast.is-error { background: #fef2f2; color: #991b1b; border-color: #ef4444; }' +
        'html[data-mourning="true"] #akbAppUpdateToast { background: #131924 !important; color: #f1f5f9 !important; border-color: #475569 !important; }';
    document.head.appendChild(styleEl);
}

function showUpdaterToast(message, variant, durationMs) {
    ensureUpdaterStyles();
    let toast = document.getElementById('akbAppUpdateToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'akbAppUpdateToast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        document.body.appendChild(toast);
    }

    const type = variant || 'info';
    const iconName = type === 'success'
        ? 'check_circle'
        : (type === 'warning' ? 'wifi_off' : (type === 'error' ? 'error' : 'info'));

    toast.className = 'is-' + type;
    toast.innerHTML =
        '\x3Cspan class="material-symbols-outlined" style="font-size: 20px; flex-shrink: 0;"\x3E' + iconName + '\x3C/span\x3E' +
        '\x3Cspan\x3E' + escapeHTML(message) + '\x3C/span\x3E';

    if (_toastHideTimer) {
        clearTimeout(_toastHideTimer);
        _toastHideTimer = null;
    }

    requestAnimationFrame(function() {
        toast.classList.add('is-visible');
    });

    _toastHideTimer = setTimeout(function() {
        toast.classList.remove('is-visible');
        _toastHideTimer = null;
    }, durationMs || 4200);
}

function showOrUpdateOverlay(stageText, pct, versionBadgeText) {
    ensureUpdaterStyles();
    let overlay = document.getElementById('akbAppUpdateOverlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'akbAppUpdateOverlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'Aktualizacja aplikacji');
        overlay.innerHTML =
            '\x3Cdiv class="akb-updater-card"\x3E' +
                '\x3Cdiv class="akb-updater-icon"\x3E' +
                    '\x3Cspan class="material-symbols-outlined akb-updater-spin" style="font-size: 32px;"\x3Esync\x3C/span\x3E' +
                '\x3C/div\x3E' +
                '\x3Ch2 class="akb-updater-title"\x3EAktualizacja aplikacji\x3C/h2\x3E' +
                '\x3Cdiv id="akbUpdaterVerBadge" class="akb-updater-ver" style="display: none;"\x3E\x3C/div\x3E' +
                '\x3Cp id="akbUpdaterStageText" class="akb-updater-stage"\x3EPrzygotowywanie aktualizacji...\x3C/p\x3E' +
                '\x3Cdiv class="akb-updater-bar-wrap"\x3E' +
                    '\x3Cdiv id="akbUpdaterBar" class="akb-updater-bar"\x3E\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cp class="akb-updater-note"\x3EPobrane bazy stacji, kas, pociągów oraz Twoje ustawienia pozostają nienaruszone.\x3C/p\x3E' +
            '\x3C/div\x3E';
        document.body.appendChild(overlay);
    }

    const stageEl = document.getElementById('akbUpdaterStageText');
    if (stageEl && stageText) stageEl.textContent = stageText;

    const barEl = document.getElementById('akbUpdaterBar');
    if (barEl && typeof pct === 'number') {
        const clamped = Math.max(5, Math.min(100, Math.round(pct)));
        barEl.style.width = clamped + '%';
    }

    const badgeEl = document.getElementById('akbUpdaterVerBadge');
    if (badgeEl && versionBadgeText) {
        badgeEl.textContent = versionBadgeText;
        badgeEl.style.display = 'inline-block';
    }
}

function hideOverlay() {
    const overlay = document.getElementById('akbAppUpdateOverlay');
    if (overlay && overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
    }
}

async function fetchWithTimeout(url, fetchOptions, timeoutMs) {
    const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = controller ? setTimeout(function() { controller.abort(); }, timeoutMs || 6000) : null;
    try {
        const opts = Object.assign({}, fetchOptions || {});
        if (controller) opts.signal = controller.signal;
        return await fetch(url, opts);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function isNativeCapacitorApp() {
    try {
        if (typeof window === 'undefined') return false;
        if (window.AkbNative && window.AkbNative.isNative) return true;
        if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function') {
            return Boolean(window.Capacitor.isNativePlatform());
        }
    } catch (e) {}
    return false;
}

async function fetchRemoteEnvInfo() {
    const isNative = isNativeCapacitorApp();
    const base = isNative ? 'https://asystent-kas-biletowych.web.app' : '';
    const probeUrl = base + '/env.js?_akb_nocache=' + Date.now() + '_' + Math.floor(Math.random() * 100000);
    let text = '';
    const capHttp = (isNative && typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp)
        ? window.Capacitor.Plugins.CapacitorHttp
        : null;
    if (capHttp && typeof capHttp.get === 'function') {
        const nativeResp = await capHttp.get({
            url: probeUrl,
            connectTimeout: 6000,
            readTimeout: 6000,
            responseType: 'text'
        });
        if (!nativeResp || nativeResp.status < 200 || nativeResp.status >= 300) {
            throw new Error('HTTP ' + (nativeResp ? nativeResp.status : 'ERR'));
        }
        text = (typeof nativeResp.data === 'string') ? nativeResp.data : String(nativeResp.data || '');
    } else {
        const resp = await fetchWithTimeout(probeUrl, {
            method: 'GET',
            cache: 'no-store',
            credentials: isNative ? 'omit' : 'same-origin'
        }, 6000);
        if (!resp || !resp.ok) {
            throw new Error('HTTP ' + (resp ? resp.status : 'ERR'));
        }
        text = await resp.text();
    }
    const verMatch = text.match(/APP_VERSION\s*=\s*["']([^"']+)["']/);
    const buildMatch = text.match(/APP_BUILD\s*=\s*["']([^"']+)["']/);
    return {
        version: verMatch ? String(verMatch[1]).trim() : '',
        build: buildMatch ? String(buildMatch[1]).trim() : ''
    };
}

async function fetchDbStatusVersions() {
    try {
        const resp = await fetchWithTimeout(DB_STATUS_REST_URL, {
            method: 'GET',
            cache: 'no-store'
        }, 4500);
        if (!resp || !resp.ok) return null;
        const json = await resp.json();
        const fields = (json && json.fields) ? json.fields : {};
        return {
            minAppVersion: (fields.minAppVersion && fields.minAppVersion.stringValue) ? fields.minAppVersion.stringValue.trim() : '',
            latestAppVersion: (fields.latestAppVersion && fields.latestAppVersion.stringValue) ? fields.latestAppVersion.stringValue.trim() : ''
        };
    } catch (e) {
        return null;
    }
}

async function checkServiceWorkerForUpdate() {
    if (!('serviceWorker' in navigator)) return { supported: false, updateFound: false, hadRegistration: false };
    try {
        const regs = await navigator.serviceWorker.getRegistrations();
        if (!regs || regs.length === 0) {
            return { supported: true, updateFound: false, hadRegistration: false };
        }

        let updateFound = false;
        const onControllerChange = function() {
            updateFound = true;
        };
        navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

        try {
            await Promise.all(regs.map(async function(reg) {
                if (reg.waiting || reg.installing) {
                    updateFound = true;
                }
                const onUpdateFound = function() {
                    updateFound = true;
                };
                reg.addEventListener('updatefound', onUpdateFound);
                try {
                    await Promise.race([
                        reg.update(),
                        new Promise(function(resolve) { setTimeout(resolve, 4500); })
                    ]);
                    if (reg.waiting || reg.installing) {
                        updateFound = true;
                    }
                } catch (e) {
                    // Ignoruj błędy pojedynczego update() - zweryfikujemy przez env.js / db_status
                } finally {
                    reg.removeEventListener('updatefound', onUpdateFound);
                }
            }));
        } finally {
            navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
        }

        return { supported: true, updateFound: updateFound, hadRegistration: true };
    } catch (e) {
        return { supported: true, updateFound: false, hadRegistration: false };
    }
}

export async function checkForAppUpdate() {
    const localVersion = (typeof window !== 'undefined' && window.APP_VERSION) ? String(window.APP_VERSION).trim() : '';
    const localBuild = (typeof window !== 'undefined' && window.APP_BUILD) ? String(window.APP_BUILD).trim() : '';

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return {
            offline: true,
            hasUpdate: false,
            localVersion: localVersion,
            localBuild: localBuild
        };
    }

    if (window.location && window.location.protocol === 'file:') {
        return {
            unsupported: true,
            hasUpdate: false,
            localVersion: localVersion,
            localBuild: localBuild
        };
    }

    const results = await Promise.allSettled([
        fetchRemoteEnvInfo(),
        checkServiceWorkerForUpdate(),
        fetchDbStatusVersions()
    ]);

    let remoteEnv = (results[0].status === 'fulfilled') ? results[0].value : null;
    const swRes = (results[1].status === 'fulfilled') ? results[1].value : { updateFound: false, hadRegistration: false };
    const dbVersions = (results[2].status === 'fulfilled') ? results[2].value : null;

    // Jeśli stary SW bez obejścia _akb_nocache przechwycił pierwszy fetch, a reg.update() aktywował nowy SW, odczytaj env.js ponownie
    if (swRes.updateFound && (!remoteEnv || (remoteEnv.build === localBuild && remoteEnv.version === localVersion))) {
        try {
            remoteEnv = await fetchRemoteEnvInfo();
        } catch (e) {}
    }

    if (!remoteEnv && !dbVersions && !swRes.updateFound) {
        return {
            offline: true,
            hasUpdate: false,
            localVersion: localVersion,
            localBuild: localBuild
        };
    }

    const remoteVersion = remoteEnv ? remoteEnv.version : '';
    const remoteBuild = remoteEnv ? remoteEnv.build : '';

    const localScore = parseAppVersion(localVersion);
    const remoteScore = parseAppVersion(remoteVersion);
    const localBuildNum = parseInt(localBuild, 10);
    const remoteBuildNum = parseInt(remoteBuild, 10);

    const isBuildDifferent = Boolean(
        remoteBuild && localBuild && (
            (!isNaN(remoteBuildNum) && !isNaN(localBuildNum) && remoteBuildNum > localBuildNum) ||
            (remoteBuild !== localBuild)
        )
    );

    const isVersionDifferent = Boolean(
        remoteVersion && localVersion && (
            (remoteScore > localScore) ||
            (remoteVersion !== localVersion)
        )
    );

    const dbMinVer = dbVersions ? dbVersions.minAppVersion : '';
    const dbLatestVer = dbVersions ? dbVersions.latestAppVersion : '';
    const isDbMinNewer = Boolean(dbMinVer && parseAppVersion(dbMinVer) > localScore);
    const isDbLatestNewer = Boolean(dbLatestVer && parseAppVersion(dbLatestVer) > localScore);

    const hasUpdate = Boolean(
        isBuildDifferent ||
        isVersionDifferent ||
        isDbMinNewer ||
        isDbLatestNewer ||
        swRes.updateFound
    );

    let targetVersion = remoteVersion || localVersion;
    if (isDbLatestNewer && parseAppVersion(dbLatestVer) > parseAppVersion(targetVersion)) {
        targetVersion = dbLatestVer;
    }
    if (isDbMinNewer && parseAppVersion(dbMinVer) > parseAppVersion(targetVersion)) {
        targetVersion = dbMinVer;
    }

    return {
        offline: false,
        hasUpdate: hasUpdate,
        localVersion: localVersion,
        localBuild: localBuild,
        remoteVersion: remoteVersion,
        remoteBuild: remoteBuild,
        targetVersion: targetVersion,
        targetBuild: remoteBuild || localBuild,
        swUpdateFound: Boolean(swRes.updateFound),
        hadSwRegistration: Boolean(swRes.hadRegistration),
        dbMinVersion: dbMinVer,
        dbLatestVersion: dbLatestVer
    };
}

function collectCurrentPageAssets() {
    const urls = [];
    try {
        const origin = window.location.origin;
        const currUrl = new URL(window.location.href);
        currUrl.hash = '';
        currUrl.searchParams.delete('_akb_u');
        urls.push(currUrl.pathname + currUrl.search);

        document.querySelectorAll('link[rel="stylesheet"][href]').forEach(function(linkEl) {
            try {
                const u = new URL(linkEl.getAttribute('href'), window.location.href);
                if (u.origin === origin) {
                    urls.push(u.pathname + u.search);
                }
            } catch (e) {}
        });

        document.querySelectorAll('script[src]').forEach(function(scriptEl) {
            try {
                const u = new URL(scriptEl.getAttribute('src'), window.location.href);
                if (u.origin === origin) {
                    urls.push(u.pathname + u.search);
                }
            } catch (e) {}
        });
    } catch (e) {}
    return urls;
}

function buildAssetRefreshList(includeAdminAssets) {
    const seen = new Set();
    const list = [];
    const addUrl = function(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return;
        const normalized = rawUrl.startsWith('/') ? rawUrl : ('/' + rawUrl);
        if (!seen.has(normalized)) {
            seen.add(normalized);
            list.push(normalized);
        }
    };

    collectCurrentPageAssets().forEach(addUrl);
    CORE_APP_ASSETS.forEach(addUrl);
    if (includeAdminAssets) {
        ADMIN_PANEL_ASSETS.forEach(addUrl);
    }
    return list;
}

async function clearAllCacheStorage() {
    if (!('caches' in window)) return;
    try {
        const keys = await caches.keys();
        await Promise.all(keys.map(function(k) {
            if (k && k.indexOf(PERSISTENT_STATIC_CACHE_PREFIX) === 0) {
                return Promise.resolve(false);
            }
            return caches.delete(k);
        }));
    } catch (e) {
        console.warn('[AppUpdater] Błąd czyszczenia Cache Storage:', e);
    }
}

async function unregisterAllServiceWorkers() {
    let hadRegs = false;
    if (!('serviceWorker' in navigator)) return false;
    try {
        const regs = await navigator.serviceWorker.getRegistrations();
        hadRegs = Boolean(regs && regs.length > 0);
        if (hadRegs) {
            await Promise.all(regs.map(function(r) {
                return r.unregister().catch(function() { return false; });
            }));
        }
    } catch (e) {
        console.warn('[AppUpdater] Błąd wyrejestrowania Service Workera:', e);
    }
    return hadRegs;
}

async function refreshAssetsInHttpCache(assetUrls, onProgress) {
    const total = assetUrls.length;
    if (total === 0) return;
    const batchSize = 6;
    let completed = 0;

    for (let i = 0; i < total; i += batchSize) {
        const batch = assetUrls.slice(i, i + batchSize);
        await Promise.allSettled(batch.map(function(assetUrl) {
            return fetchWithTimeout(assetUrl, {
                method: 'GET',
                cache: 'no-cache',
                credentials: 'same-origin',
                headers: { 'X-AKB-Revalidate': '1' }
            }, 8000).catch(function() { return null; });
        }));
        completed += batch.length;
        if (typeof onProgress === 'function') {
            onProgress(Math.min(completed, total), total);
        }
    }
}

function buildCacheBustedReloadUrl() {
    try {
        const url = new URL(window.location.href);
        url.searchParams.set('_akb_u', String(Date.now()));
        return url.toString();
    } catch (e) {
        return window.location.href;
    }
}

export async function performAppFilesUpdate(info) {
    const opts = info || {};
    const localVersion = (typeof window !== 'undefined' && window.APP_VERSION) ? String(window.APP_VERSION).trim() : '';
    const localBuild = (typeof window !== 'undefined' && window.APP_BUILD) ? String(window.APP_BUILD).trim() : '';
    const targetVersion = opts.targetVersion || opts.remoteVersion || '';
    const targetBuild = opts.targetBuild || opts.remoteBuild || '';

    let badgeLabel = '';
    if (targetVersion && localVersion && targetVersion !== localVersion) {
        badgeLabel = localVersion + ' \u2192 ' + targetVersion;
        if (targetBuild) badgeLabel += ' (build ' + targetBuild + ')';
    } else if (targetVersion) {
        badgeLabel = targetVersion + (targetBuild ? (' (build ' + targetBuild + ')') : '');
    } else if (targetBuild) {
        badgeLabel = 'Build ' + targetBuild;
    }

    showOrUpdateOverlay('Czyszczenie pamięci aplikacji (HTML, JS, CSS)...', 12, badgeLabel);

    // 1. Wyczyszczenie wszystkich kontenerów Cache Storage (index.html, history.html, panele admina)
    await clearAllCacheStorage();
    showOrUpdateOverlay('Resetowanie Service Workera...', 26, badgeLabel);

    // 2. Wyrejestrowanie starych Service Workerów (bazy localForage i localStorage pozostają nietknięte)
    const hadSw = await unregisterAllServiceWorkers();
    const shouldReregisterSw = Boolean(hadSw || opts.hadSwRegistration);

    // 3. Rewalidacja plików HTML, JS i CSS w pamięci HTTP przeglądarki (ETag / no-cache -> 304 dla niezmienionych)
    const includeAdmins = Boolean(opts.includeAdminAssets);
    const assetsToRefresh = buildAssetRefreshList(includeAdmins);
    showOrUpdateOverlay('Pobieranie nowej wersji plików aplikacji...', 35, badgeLabel);

    await refreshAssetsInHttpCache(assetsToRefresh, function(done, total) {
        const pct = 35 + Math.round((done / Math.max(1, total)) * 55);
        showOrUpdateOverlay('Pobieranie nowych plików (' + done + '/' + total + ')...', pct, badgeLabel);
    });

    // 4. Ponowne czyszczenie Cache Storage na wypadek zapisu przez wygasający SW podczas pobierania
    showOrUpdateOverlay('Finalizowanie aktualizacji...', 94, badgeLabel);
    await clearAllCacheStorage();

    // 5. Zapis wyłącznie lekkich metadanych aktualizacji (bez naruszania jakichkolwiek baz)
    let freshEnvAfter = null;
    try {
        freshEnvAfter = await fetchRemoteEnvInfo();
    } catch (e) {}

    const finalVer = (freshEnvAfter && freshEnvAfter.version) ? freshEnvAfter.version : (targetVersion || localVersion);
    const finalBuild = (freshEnvAfter && freshEnvAfter.build) ? freshEnvAfter.build : (targetBuild || localBuild);

    try {
        localStorage.setItem(APP_UPDATED_META_KEY, JSON.stringify({
            version: finalVer,
            build: finalBuild,
            ts: Date.now()
        }));
    } catch (e) {}

    try {
        sessionStorage.setItem(JUST_UPDATED_NOTICE_KEY, JSON.stringify({
            fromVersion: localVersion,
            fromBuild: localBuild,
            toVersion: finalVer,
            toBuild: finalBuild,
            ts: Date.now()
        }));
        if (shouldReregisterSw) {
            sessionStorage.setItem(REREGISTER_SW_KEY, '1');
        }
    } catch (e) {}

    showOrUpdateOverlay('Uruchamianie nowej wersji aplikacji...', 100, badgeLabel);

    setTimeout(function() {
        window.location.replace(buildCacheBustedReloadUrl());
    }, 180);
}

function setTriggerButtonBusy(btn, isBusy) {
    if (!btn || !btn.tagName) return;
    if (isBusy) {
        if (!btn.dataset.akbOrigHtml) {
            btn.dataset.akbOrigHtml = btn.innerHTML;
        }
        btn.disabled = true;
        btn.classList.add('is-checking-update');
        const iconEl = btn.querySelector('.material-symbols-outlined');
        if (iconEl) {
            iconEl.dataset.akbOrigIcon = iconEl.textContent;
            iconEl.textContent = 'sync';
            iconEl.classList.add('akb-updater-spin');
        }
    } else {
        btn.disabled = false;
        btn.classList.remove('is-checking-update');
        if (btn.dataset.akbOrigHtml) {
            btn.innerHTML = btn.dataset.akbOrigHtml;
            delete btn.dataset.akbOrigHtml;
        } else {
            const iconEl = btn.querySelector('.material-symbols-outlined');
            if (iconEl) {
                iconEl.classList.remove('akb-updater-spin');
                if (iconEl.dataset.akbOrigIcon) {
                    iconEl.textContent = iconEl.dataset.akbOrigIcon;
                    delete iconEl.dataset.akbOrigIcon;
                }
            }
        }
    }
}

export async function checkAndUpdateApp(options) {
    if (_isAppUpdateRunning) return;
    const opts = options || {};
    const triggerBtn = opts.triggerBtn || null;
    const force = Boolean(opts.force);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showUpdaterToast('Brak połączenia z internetem. Sprawdzenie aktualizacji wymaga dostępu do sieci.', 'warning', 4500);
        return;
    }

    _isAppUpdateRunning = true;
    setTriggerButtonBusy(triggerBtn, true);

    try {
        if (force) {
            // Tryb wymuszony (np. ekran blokady starej wersji lub zielony baner aktualizacji)
            let checkInfo = null;
            try {
                checkInfo = await checkForAppUpdate();
            } catch (e) {}

            if (checkInfo && checkInfo.offline) {
                showUpdaterToast('Brak połączenia z serwerem. Połącz się z internetem i spróbuj ponownie.', 'warning', 4500);
                setTriggerButtonBusy(triggerBtn, false);
                _isAppUpdateRunning = false;
                return;
            }

            await performAppFilesUpdate({
                targetVersion: (checkInfo && checkInfo.targetVersion) || opts.targetVersion || '',
                targetBuild: (checkInfo && checkInfo.targetBuild) || '',
                remoteVersion: (checkInfo && checkInfo.remoteVersion) || '',
                remoteBuild: (checkInfo && checkInfo.remoteBuild) || '',
                hadSwRegistration: Boolean(checkInfo && checkInfo.hadSwRegistration),
                includeAdminAssets: Boolean(opts.includeAdminAssets || isAdminContext())
            });
            return;
        }

        const result = await checkForAppUpdate();

        if (result.offline) {
            showUpdaterToast('Brak połączenia z serwerem. Nie można teraz sprawdzić aktualizacji.', 'warning', 4500);
            setTriggerButtonBusy(triggerBtn, false);
            _isAppUpdateRunning = false;
            return;
        }

        if (result.unsupported) {
            showUpdaterToast('Sprawdzanie aktualizacji wymaga uruchomienia aplikacji przez serwer HTTP/HTTPS.', 'warning', 4500);
            setTriggerButtonBusy(triggerBtn, false);
            _isAppUpdateRunning = false;
            return;
        }

        if (result.hasUpdate) {
            if (isNativeCapacitorApp()) {
                const nextVer = result.targetVersion
                    ? (result.targetVersion + (result.targetBuild ? (' (build ' + result.targetBuild + ')') : ''))
                    : 'nowa wersja';
                showUpdaterToast('Dostępna jest nowsza wersja aplikacji: ' + nextVer + '. Zainstaluj zaktualizowany plik APK.', 'warning', 6000);
                setTriggerButtonBusy(triggerBtn, false);
                _isAppUpdateRunning = false;
                return;
            }
            await performAppFilesUpdate(Object.assign({}, result, {
                includeAdminAssets: Boolean(opts.includeAdminAssets || isAdminContext())
            }));
            return;
        }

        const verInfo = result.localVersion
            ? (result.localVersion + (result.localBuild ? (' (build ' + result.localBuild + ')') : ''))
            : 'najnowsza';
        showUpdaterToast('Masz już najnowszą wersję aplikacji: ' + verInfo + '.', 'success', 4000);
        setTriggerButtonBusy(triggerBtn, false);
        _isAppUpdateRunning = false;
    } catch (err) {
        console.error('[AppUpdater] Błąd podczas aktualizacji aplikacji:', err);
        hideOverlay();
        showUpdaterToast('Wystąpił błąd podczas sprawdzania aktualizacji. Spróbuj ponownie.', 'error', 4500);
        setTriggerButtonBusy(triggerBtn, false);
        _isAppUpdateRunning = false;
    }
}

export function ensureAppServiceWorker() {
    if (isNativeCapacitorApp()) return;
    if (!('serviceWorker' in navigator)) return;
    if (!window.location || (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1')) {
        return;
    }
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(function(err) {
        console.warn('[AppUpdater] Błąd ponownej rejestracji Service Workera:', err);
    });
}

function cleanupReloadQueryParam() {
    try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('_akb_u')) {
            url.searchParams.delete('_akb_u');
            const clean = url.pathname + (url.search ? url.search : '') + (url.hash ? url.hash : '');
            window.history.replaceState(null, '', clean);
        }
    } catch (e) {}
}

async function checkCrossPagePostUpdateSync() {
    if (isNativeCapacitorApp()) return;
    if (_isAppUpdateRunning) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (window.location && window.location.protocol === 'file:') return;

    let meta = null;
    try {
        const raw = localStorage.getItem(APP_UPDATED_META_KEY);
        if (raw) meta = JSON.parse(raw);
    } catch (e) {}

    if (!meta || !meta.ts || (Date.now() - meta.ts > 7 * 24 * 60 * 60 * 1000)) return;

    const localVersion = (typeof window !== 'undefined' && window.APP_VERSION) ? String(window.APP_VERSION).trim() : '';
    const localBuild = (typeof window !== 'undefined' && window.APP_BUILD) ? String(window.APP_BUILD).trim() : '';
    const localBuildNum = parseInt(localBuild, 10);
    const metaBuildNum = parseInt(meta.build || '', 10);

    const isBehindBuild = Boolean(
        !isNaN(metaBuildNum) && !isNaN(localBuildNum) && metaBuildNum > localBuildNum
    );
    const isBehindVersion = Boolean(
        meta.version && localVersion && parseAppVersion(meta.version) > parseAppVersion(localVersion)
    );

    if (!isBehindBuild && !isBehindVersion) return;

    const healKey = HEALED_PATH_PREFIX + getCurrentPageFilename();
    const healTarget = String(meta.build || meta.version || '1');
    try {
        if (sessionStorage.getItem(healKey) === healTarget) return;
        sessionStorage.setItem(healKey, healTarget);
    } catch (e) {
        return;
    }

    // Ta podstrona (np. history.html lub panel administratora) została otwarta ze starego cache po aktualizacji
    const pageAssets = collectCurrentPageAssets();
    pageAssets.push('/env.js');
    pageAssets.push('/footer.js');
    pageAssets.push('/js/app_updater.js');
    if (isCurrentPageAdmin()) {
        pageAssets.push('/js/global_standard.js');
    }

    await clearAllCacheStorage();
    await refreshAssetsInHttpCache(pageAssets);
    window.location.replace(buildCacheBustedReloadUrl());
}

function initAppUpdaterLifecycle() {
    if (isCurrentPageAdmin()) {
        try {
            localStorage.setItem(ADMIN_USED_FLAG_KEY, '1');
        } catch (e) {}
    }

    cleanupReloadQueryParam();

    // Ponowna rejestracja SW po miękkiej aktualizacji (oraz na history.html dla zachowania pełnego PWA)
    let shouldReregister = false;
    try {
        if (sessionStorage.getItem(REREGISTER_SW_KEY) === '1') {
            sessionStorage.removeItem(REREGISTER_SW_KEY);
            shouldReregister = true;
        }
    } catch (e) {}

    const pageName = getCurrentPageFilename();
    if (shouldReregister || pageName === 'history.html') {
        if (document.readyState === 'complete') {
            ensureAppServiceWorker();
        } else {
            window.addEventListener('load', ensureAppServiceWorker, { once: true });
        }
    }

    // Pokaż potwierdzenie tuż po zakończeniu aktualizacji
    const showPostUpdateNotice = function() {
        try {
            const rawNotice = sessionStorage.getItem(JUST_UPDATED_NOTICE_KEY);
            if (!rawNotice) return;
            sessionStorage.removeItem(JUST_UPDATED_NOTICE_KEY);
            const notice = JSON.parse(rawNotice);
            if (!notice || !notice.ts || (Date.now() - notice.ts > 60000)) return;
            const currentVer = (typeof window !== 'undefined' && window.APP_VERSION) ? String(window.APP_VERSION).trim() : (notice.toVersion || '');
            const currentBuild = (typeof window !== 'undefined' && window.APP_BUILD) ? String(window.APP_BUILD).trim() : (notice.toBuild || '');
            const verSuffix = currentVer
                ? (' (' + currentVer + (currentBuild ? (', build ' + currentBuild) : '') + ')')
                : '';
            showUpdaterToast('Zaktualizowano pliki aplikacji' + verSuffix + '. Bazy danych pozostały zachowane.', 'success', 5000);
        } catch (e) {}
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', showPostUpdateNotice, { once: true });
    } else {
        showPostUpdateNotice();
    }

    // Automatyczne odświeżenie podstrony (history.html / panel admina), jeśli przeglądarka otworzyła starszą wersję z HTTP cache
    setTimeout(function() {
        checkCrossPagePostUpdateSync().catch(function() {});
    }, 50);
}

if (typeof window !== 'undefined') {
    window.checkAndUpdateApp = checkAndUpdateApp;
    window.checkForAppUpdate = checkForAppUpdate;
    window.performAppFilesUpdate = performAppFilesUpdate;
    window.akbAppUpdater = {
        parseAppVersion: parseAppVersion,
        checkForAppUpdate: checkForAppUpdate,
        performAppFilesUpdate: performAppFilesUpdate,
        checkAndUpdateApp: checkAndUpdateApp,
        ensureAppServiceWorker: ensureAppServiceWorker
    };
    initAppUpdaterLifecycle();
}
