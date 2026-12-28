// =============================================================================
// HYBRYDOWY MODUŁ AKTUALIZACJI — STACJA ALERT (GITHUB RELEASES: OTA + APK)
// - OTA (web bundle ZIP + SHA-256 + auto-rollback) gdy minNativeVersionCode <= obecna wersja natywna
// - Nakładkowa aktualizacja APK (FileProvider + ACTION_VIEW) gdy wymagane są zmiany natywne
// - Zachowuje lokalne bazy rozkładów, stacji GPS, ulubione i ustawienia użytkownika.
// =============================================================================

const LAST_SILENT_CHECK_KEY = 'SA_GH_LAST_UPDATE_CHECK_TS';
const SILENT_CHECK_INTERVAL_MS = 3 * 60 * 60 * 1000; // co 3 godziny

let _isAppUpdateRunning = false;
let _toastHideTimer = null;
let _cachedUpdateCheckResult = null;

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

function getNativeBridge() {
    if (typeof window === 'undefined') return null;
    return window.StacjaNative || window.AkbNative || null;
}

function isNativeApp() {
    const bridge = getNativeBridge();
    return Boolean(bridge && bridge.isNative);
}

function ensureUpdaterStyles() {
    if (document.getElementById('sa-app-updater-style')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'sa-app-updater-style';
    styleEl.textContent =
        '@keyframes saUpdaterSpin { from { transform: rotate(0deg); } to { transform: rotate(-360deg); } }' +
        '.sa-updater-spin { animation: saUpdaterSpin 0.9s linear infinite !important; }' +
        '#saAppUpdateOverlay {' +
        '  position: fixed; inset: 0; z-index: 2147483000;' +
        '  display: flex; align-items: center; justify-content: center; padding: 20px;' +
        '  background: rgba(2, 6, 23, 0.84); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);' +
        '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;' +
        '  box-sizing: border-box;' +
        '}' +
        '[data-theme="light"] #saAppUpdateOverlay { background: rgba(15, 23, 42, 0.6); }' +
        '.sa-updater-card {' +
        '  width: 100%; max-width: 420px; border-radius: 16px; padding: 26px 22px;' +
        '  background: #1e293b; color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.28);' +
        '  box-shadow: 0 24px 48px rgba(0, 0, 0, 0.45); text-align: center; box-sizing: border-box;' +
        '}' +
        '[data-theme="light"] .sa-updater-card { background: #ffffff; color: #0f172a; border-color: #cbd5e1; }' +
        '.sa-updater-icon {' +
        '  width: 60px; height: 60px; border-radius: 50%; margin: 0 auto 14px auto;' +
        '  display: flex; align-items: center; justify-content: center;' +
        '  background: rgba(16, 185, 129, 0.16); color: #10b981;' +
        '}' +
        '.sa-updater-title { margin: 0 0 8px 0; font-size: 1.18rem; font-weight: 800; line-height: 1.3; }' +
        '.sa-updater-ver { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 0.82rem; font-weight: 700; margin-bottom: 12px; background: rgba(16, 185, 129, 0.14); color: #10b981; }' +
        '.sa-updater-stage { margin: 0 0 14px 0; font-size: 0.92rem; line-height: 1.45; opacity: 0.92; }' +
        '.sa-updater-bar-wrap { width: 100%; height: 8px; border-radius: 999px; background: rgba(148, 163, 184, 0.25); overflow: hidden; margin-bottom: 12px; }' +
        '.sa-updater-bar { height: 100%; width: 12%; border-radius: 999px; background: linear-gradient(90deg, #10b981, #059669); transition: width 0.25s ease; }' +
        '.sa-updater-note { margin: 0; font-size: 0.8rem; color: #94a3b8; line-height: 1.4; }' +
        '[data-theme="light"] .sa-updater-note { color: #475569; }' +
        '#saAppUpdateToast {' +
        '  position: fixed; left: 50%; bottom: calc(22px + env(safe-area-inset-bottom));' +
        '  transform: translate(-50%, 16px); opacity: 0; pointer-events: none;' +
        '  z-index: 2147483001; max-width: calc(100vw - 28px); min-width: 240px;' +
        '  padding: 12px 16px; border-radius: 12px; font-size: 0.9rem; font-weight: 700; line-height: 1.35;' +
        '  display: flex; align-items: center; gap: 10px; box-sizing: border-box;' +
        '  background: #1e293b; color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.35);' +
        '  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.38);' +
        '  transition: opacity 0.22s ease, transform 0.22s ease;' +
        '}' +
        '#saAppUpdateToast.is-visible { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; }' +
        '#saAppUpdateToast.is-success { border-color: rgba(16, 185, 129, 0.65); background: #064e3b; color: #ecfdf5; }' +
        '#saAppUpdateToast.is-warning { border-color: rgba(245, 158, 11, 0.65); background: #78350f; color: #fffbeb; }' +
        '#saAppUpdateToast.is-error { border-color: rgba(239, 68, 68, 0.65); background: #7f1d1d; color: #fef2f2; }';
    document.head.appendChild(styleEl);
}

function showUpdaterToast(message, variant, durationMs) {
    ensureUpdaterStyles();
    let toast = document.getElementById('saAppUpdateToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'saAppUpdateToast';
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
    }, durationMs || 4400);
}

function showOrUpdateOverlay(stageText, pct, versionBadgeText) {
    ensureUpdaterStyles();
    let overlay = document.getElementById('saAppUpdateOverlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'saAppUpdateOverlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'Aktualizacja Stacja Alert');
        overlay.innerHTML =
            '\x3Cdiv class="sa-updater-card"\x3E' +
                '\x3Cdiv class="sa-updater-icon"\x3E' +
                    '\x3Cspan class="material-symbols-outlined sa-updater-spin" style="font-size: 32px;"\x3Esystem_update\x3C/span\x3E' +
                '\x3C/div\x3E' +
                '\x3Ch2 class="sa-updater-title"\x3EAktualizacja Stacja Alert\x3C/h2\x3E' +
                '\x3Cdiv id="saUpdaterVerBadge" class="sa-updater-ver" style="display: none;"\x3E\x3C/div\x3E' +
                '\x3Cp id="saUpdaterStageText" class="sa-updater-stage"\x3ESprawdzanie wydań GitHub...\x3C/p\x3E' +
                '\x3Cdiv class="sa-updater-bar-wrap"\x3E' +
                    '\x3Cdiv id="saUpdaterBar" class="sa-updater-bar"\x3E\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cp class="sa-updater-note"\x3EPobrane rozkłady pociągów, słownik GPS oraz Twoje ustawienia pozostają nienaruszone.\x3C/p\x3E' +
            '\x3C/div\x3E';
        document.body.appendChild(overlay);
    }

    const stageEl = document.getElementById('saUpdaterStageText');
    if (stageEl && stageText) stageEl.textContent = stageText;

    const barEl = document.getElementById('saUpdaterBar');
    if (barEl && typeof pct === 'number') {
        barEl.style.width = Math.max(5, Math.min(100, Math.round(pct))) + '%';
    }

    const badgeEl = document.getElementById('saUpdaterVerBadge');
    if (badgeEl && versionBadgeText) {
        badgeEl.textContent = versionBadgeText;
        badgeEl.style.display = 'inline-block';
    }
}

function hideOverlay() {
    const overlay = document.getElementById('saAppUpdateOverlay');
    if (overlay && overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
    }
}

export function showJustUpdatedNoticeIfNeeded() {
    // Wywoływane przy starcie; ewentualne potwierdzenie OTA następuje w native_bridge.js
    const bridge = getNativeBridge();
    if (bridge && bridge.isNative && typeof bridge.confirmOtaBoot === 'function') {
        bridge.confirmOtaBoot();
    }
}

export async function silentCheckGitHubUpdateOnBoot() {
    if (!isNativeApp()) return null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
    try {
        if (sessionStorage.getItem('SA_GH_CHECKED_THIS_SESSION') === '1') {
            const lastTs = parseInt(localStorage.getItem(LAST_SILENT_CHECK_KEY) || '0', 10);
            if (lastTs > 0 && (Date.now() - lastTs) < SILENT_CHECK_INTERVAL_MS) return null;
        }
    } catch (e) {}

    const bridge = getNativeBridge();
    if (!bridge || typeof bridge.checkGitHubUpdate !== 'function') return null;
    try {
        sessionStorage.setItem('SA_GH_CHECKED_THIS_SESSION', '1');
        localStorage.setItem(LAST_SILENT_CHECK_KEY, String(Date.now()));
    } catch (e) {}

    try {
        const repo = window.GITHUB_REPO || 'piotrrgw/Stacja-Alert';
        const curBuild = parseInt(window.APP_BUILD || '1', 10) || 1;
        const res = await bridge.checkGitHubUpdate(repo, curBuild);
        if (res && res.ok && res.hasUpdate) {
            _cachedUpdateCheckResult = res;
            const banner = document.getElementById('updateBanner');
            const bannerTxt = document.getElementById('updateBannerText');
            if (banner) {
                const modeLabel = (res.updateType === 'ota') ? 'szybka aktualizacja OTA' : 'aktualizacja APK';
                if (bannerTxt) {
                    bannerTxt.textContent = 'Nowa wersja Stacja Alert ' + (res.version || '') + ' (' + modeLabel + ')! Kliknij, aby zaktualizować.';
                }
                banner.style.display = 'flex';
            }
        }
        return res;
    } catch (e) {
        return null;
    }
}

export async function checkAndUpdateApp(options) {
    if (_isAppUpdateRunning) return;
    const opts = options || {};
    const triggerBtn = opts.triggerBtn || null;
    const bridge = getNativeBridge();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showUpdaterToast('Brak połączenia z internetem. Sprawdź aktualizacje po odzyskaniu zasięgu.', 'warning');
        return;
    }

    if (!isNativeApp() || !bridge || typeof bridge.checkGitHubUpdate !== 'function') {
        showUpdaterToast('Aktualizacje OTA/APK działają w aplikacji Android Stacja Alert.', 'info');
        return;
    }

    _isAppUpdateRunning = true;
    const originalBtnHtml = triggerBtn ? triggerBtn.innerHTML : null;
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.innerHTML = '\x3Cspan class="material-symbols-outlined sa-updater-spin"\x3Esync\x3C/span\x3E Sprawdzanie GitHub...';
    }

    try {
        const repo = window.GITHUB_REPO || 'piotrrgw/Stacja-Alert';
        const curBuild = parseInt(window.APP_BUILD || '1', 10) || 1;

        let checkRes = (opts.force && _cachedUpdateCheckResult && _cachedUpdateCheckResult.hasUpdate)
            ? _cachedUpdateCheckResult
            : await bridge.checkGitHubUpdate(repo, curBuild);

        if (!checkRes || !checkRes.ok) {
            const errCode = (checkRes && checkRes.error) ? String(checkRes.error) : 'Błąd sieci';
            if (errCode.indexOf('404') !== -1) {
                showUpdaterToast('Masz najnowszą wersję (' + (window.APP_VERSION || 'v1.0.7-BETA') + ' • brak nowszego wydania na GitHub).', 'success');
            } else {
                showUpdaterToast('Nie udało się sprawdzić aktualizacji GitHub (' + errCode + ').', 'warning');
            }
            return;
        }

        if (!checkRes.hasUpdate) {
            showUpdaterToast('Masz najnowszą wersję Stacja Alert (' + (window.APP_VERSION || 'v1.0.7-BETA') + ', build ' + curBuild + ').', 'success');
            const banner = document.getElementById('updateBanner');
            if (banner) banner.style.display = 'none';
            return;
        }

        const badgeStr = (checkRes.version || 'Nowa wersja') + (checkRes.build ? (' (build ' + checkRes.build + ')') : '');
        const isOta = (checkRes.updateType === 'ota' && checkRes.webBundleUrl);
        const notesSuffix = checkRes.notes ? ('\n\nZmiany:\n' + String(checkRes.notes).slice(0, 280)) : '';

        const confirmMsg = isOta
            ? ('Dostępna szybka aktualizacja OTA: ' + badgeStr + '.\nZostanie pobrana i wgrana automatycznie bez reinstalacji APK.' + notesSuffix + '\n\nZainstalować teraz?')
            : ('Dostępna nowa wersja APK: ' + badgeStr + ' (wymaga aktualizacji natywnej).\nInstalacja zachowa wszystkie zapisane dane.' + notesSuffix + '\n\nPobrać i zainstalować teraz?');

        if (!opts.skipConfirm && !window.confirm(confirmMsg)) {
            return;
        }

        const menuOverlay = document.getElementById('menuOverlay');
        if (menuOverlay) menuOverlay.classList.remove('active');

        if (isOta) {
            showOrUpdateOverlay('Pobieranie paczki OTA z GitHub Releases...', 15, badgeStr + ' • OTA');
            const otaRes = await bridge.applyGitHubOtaUpdate(checkRes, function(prog) {
                if (!prog) return;
                const pctVal = (typeof prog.percent === 'number') ? prog.percent : 40;
                const msgVal = prog.message || 'Pobieranie aktualizacji OTA...';
                showOrUpdateOverlay(msgVal, pctVal, badgeStr + ' • OTA');
            });
            if (!otaRes || (!otaRes.applied && !otaRes.ok)) {
                hideOverlay();
                showUpdaterToast('Błąd aktualizacji OTA: ' + ((otaRes && otaRes.error) || 'nieznany błąd'), 'error', 5200);
                return;
            }
            showOrUpdateOverlay('Zastosowano aktualizację OTA. Przeładowuję Stacja Alert...', 100, badgeStr + ' • OTA');
            // AppUpdaterPlugin.java sam wywołuje bridge.setServerBasePath(...) co przeładowuje WebView na nową paczkę OTA.
            setTimeout(function() {
                hideOverlay();
            }, 3500);
            return;
        }

        // Nakładkowa aktualizacja APK
        if (!checkRes.apkUrl) {
            showUpdaterToast('Wydanie na GitHub nie zawiera pliku APK.', 'warning');
            return;
        }

        showOrUpdateOverlay('Pobieranie nowej wersji APK z GitHub Releases...', 15, badgeStr + ' • APK');
        const apkRes = await bridge.downloadAndInstallGitHubApk(checkRes, function(prog) {
            if (!prog) return;
            const pctVal = (typeof prog.percent === 'number') ? prog.percent : 45;
            const msgVal = prog.message || 'Pobieranie nowej wersji APK...';
            showOrUpdateOverlay(msgVal, pctVal, badgeStr + ' • APK');
        });
        hideOverlay();

        if (apkRes && apkRes.needsInstallPermission) {
            showUpdaterToast('Włącz „Instalowanie nieznanych aplikacji” dla Stacja Alert, a następnie ponów aktualizację.', 'warning', 5500);
            return;
        }

        if (!apkRes || (!apkRes.started && !apkRes.ok)) {
            showUpdaterToast('Błąd pobierania APK: ' + ((apkRes && apkRes.error) || 'nieznany błąd'), 'error', 5200);
            return;
        }

        showUpdaterToast('Otwarto instalator Androida — potwierdź aktualizację Stacja Alert.', 'success', 5000);
    } catch (err) {
        hideOverlay();
        showUpdaterToast('Błąd aktualizacji: ' + (err && err.message ? err.message : 'nieznany'), 'error', 5000);
    } finally {
        _isAppUpdateRunning = false;
        if (triggerBtn && originalBtnHtml !== null) {
            triggerBtn.disabled = false;
            triggerBtn.innerHTML = originalBtnHtml;
        }
    }
}

export function initAppUpdater() {
    if (typeof window !== 'undefined') {
        window.checkAndUpdateApp = checkAndUpdateApp;
        window.silentCheckGitHubUpdateOnBoot = silentCheckGitHubUpdateOnBoot;
    }
    showJustUpdatedNoticeIfNeeded();
}

// Automatyczna rejestracja przy załadowaniu modułu (import './app_updater.js')
if (typeof window !== 'undefined') {
    initAppUpdater();
}

export default {
    initAppUpdater,
    checkAndUpdateApp,
    silentCheckGitHubUpdateOnBoot,
    showJustUpdatedNoticeIfNeeded,
    parseAppVersion
};
