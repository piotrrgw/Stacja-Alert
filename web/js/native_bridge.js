// =============================================================================
// MOSTEK NATYWNY CAPACITOR — STACJA ALERT (pl.stacjaalert.app)
// Łączy warstwę webową z:
// - StationTracking (GPS w tle, hybrydowe zakończenie obsługi, tryb krytyczny, TTS, 500 m),
// - AppUpdater (hybrydowe aktualizacje OTA + nakładkowe APK z GitHub Releases),
// - uprawnieniami krytycznymi (Lokalizacja w tle, DND Bypass, Bateria bez ograniczeń),
// - przyciskiem Wstecz, Chrome Custom Tabs, StatusBar / SystemBars i SplashScreen.
// =============================================================================

const PRODUCTION_WEB_ORIGIN = 'https://stacja-alert.web.app';
const TTS_ENABLED_STORAGE_KEY = 'SA_TTS_APPROACH_ENABLED';
const CRITICAL_MODE_STORAGE_KEY = 'SA_CRITICAL_ALERTS_MODE';

function detectNativeCapacitor() {
    try {
        if (typeof window === 'undefined') return false;
        const cap = window.Capacitor;
        if (!cap) return false;
        if (typeof cap.isNativePlatform === 'function') {
            return Boolean(cap.isNativePlatform());
        }
        return Boolean(cap.isNative);
    } catch (e) {
        return false;
    }
}

function getCapPlugin(name) {
    try {
        if (typeof window === 'undefined' || !window.Capacitor) return null;
        const plugins = window.Capacitor.Plugins;
        if (plugins && plugins[name]) return plugins[name];
    } catch (e) {}
    return null;
}

const IS_NATIVE = detectNativeCapacitor();

let _backPressLastTs = 0;
let _bridgeInitialized = false;
let _trackingListenersBound = false;
let _trackingCallbacks = { onLocation: null, onStationAlert: null, onStationArrival: null, onDutyCompleted: null, onStopped: null, onQueueChanged: null, onDutyAutoStarted: null };

function showNativeToast(message, durationMs) {
    if (typeof document === 'undefined' || !document.body) return;
    let el = document.getElementById('akbNativeToast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'akbNativeToast';
        el.style.cssText = 'position:fixed; left:50%; bottom:calc(24px + env(safe-area-inset-bottom)); transform:translateX(-50%); z-index:100000; background:rgba(15,23,42,0.96); color:#f8fafc; border:1px solid rgba(56,189,248,0.45); border-radius:10px; padding:10px 16px; font-size:0.86rem; font-weight:700; box-shadow:0 8px 24px rgba(0,0,0,0.45); max-width:90vw; text-align:center; transition:opacity 0.2s ease; pointer-events:none;';
        document.body.appendChild(el);
    }
    el.textContent = String(message || '');
    el.style.opacity = '1';
    el.style.display = 'block';
    if (el._hideTimer) clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(function() {
        el.style.opacity = '0';
        setTimeout(function() { el.style.display = 'none'; }, 220);
    }, durationMs || 2400);
}

export function isNativeApp() {
    return IS_NATIVE;
}

export function isTtsEnabled() {
    try {
        const raw = localStorage.getItem(TTS_ENABLED_STORAGE_KEY);
        if (raw === null) return true;
        return raw === 'true';
    } catch (e) {
        return true;
    }
}

export function isCriticalModeEnabled() {
    try {
        const raw = localStorage.getItem(CRITICAL_MODE_STORAGE_KEY);
        if (raw === null) return true; // Domyślnie WŁ. (przebija DND i wyciszenie)
        return raw === 'true';
    } catch (e) {
        return true;
    }
}

export async function setBackgroundTtsEnabled(enabled) {
    const next = Boolean(enabled);
    try { localStorage.setItem(TTS_ENABLED_STORAGE_KEY, next ? 'true' : 'false'); } catch (e) {}
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.setTtsEnabled !== 'function') return false;
    try {
        await plugin.setTtsEnabled({ enabled: next });
        return true;
    } catch (e) {
        return false;
    }
}

export async function setCriticalModeEnabled(enabled) {
    const next = Boolean(enabled);
    try { localStorage.setItem(CRITICAL_MODE_STORAGE_KEY, next ? 'true' : 'false'); } catch (e) {}
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.setCriticalMode !== 'function') return false;
    try {
        await plugin.setCriticalMode({ enabled: next });
        return true;
    } catch (e) {
        return false;
    }
}

export async function getPermissionsStatus() {
    if (!IS_NATIVE) {
        return {
            locationGranted: true,
            locationFine: true,
            locationBackground: true,
            notifications: true,
            ignoringBatteryOptimizations: true,
            dndAccess: true,
            canInstallPackages: true
        };
    }
    const plugin = getCapPlugin('StationTracking');
    if (!plugin || typeof plugin.getPermissionsStatus !== 'function') return null;
    try {
        return await plugin.getPermissionsStatus();
    } catch (e) {
        return null;
    }
}

export async function requestBackgroundLocation() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.requestBackgroundLocation !== 'function') return { granted: true };
    try {
        return await plugin.requestBackgroundLocation();
    } catch (e) {
        return { granted: false };
    }
}

export async function requestDndPolicyAccess() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.requestDndPolicyAccess !== 'function') return { granted: true };
    try {
        return await plugin.requestDndPolicyAccess();
    } catch (e) {
        return { granted: false };
    }
}

export async function checkTtsStatus() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.checkTtsStatus !== 'function') return { available: false, status: 'unavailable' };
    try {
        return await plugin.checkTtsStatus();
    } catch (e) {
        return { available: false, status: 'error' };
    }
}

export async function openTtsInstall() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.openTtsInstall !== 'function') return false;
    try {
        const res = await plugin.openTtsInstall();
        return Boolean(res && res.opened);
    } catch (e) {
        return false;
    }
}

export async function speakApproachTest(stationName, delayMs) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.speakApproachTest !== 'function') return false;
    try {
        const res = await plugin.speakApproachTest({
            stationName: String(stationName || 'Stacja Testowa'),
            delayMs: typeof delayMs === 'number' ? delayMs : 2700,
            criticalMode: isCriticalModeEnabled()
        });
        return Boolean(res && res.scheduled);
    } catch (e) {
        return false;
    }
}

export async function testStationArrivalNotification(stationName) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.postStationArrival !== 'function') return false;
    try {
        const granted = await requestNotificationPermission();
        if (!granted) {
            showNativeToast('Brak zgody na powiadomienia. Zezwól aplikacji w ustawieniach Androida.', 2800);
            return false;
        }
        const res = await plugin.postStationArrival({
            stationName: String(stationName || 'STACJA TESTOWA'),
            distanceKm: 0.25,
            trainLabel: 'Test wjazdu (≤ 500 m)',
            criticalMode: isCriticalModeEnabled(),
            isDutyEnd: false
        });
        return Boolean(res && res.posted);
    } catch (e) {
        return false;
    }
}

export function toShareableWebUrl(rawUrl) {
    if (!IS_NATIVE || !rawUrl) return rawUrl;
    try {
        const parsed = new URL(String(rawUrl), window.location.href);
        if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
            return PRODUCTION_WEB_ORIGIN + parsed.pathname + parsed.search + parsed.hash;
        }
    } catch (e) {}
    return rawUrl;
}

export async function openExternalUrl(url) {
    if (!url) return false;
    const browserPlugin = getCapPlugin('Browser');
    if (IS_NATIVE && browserPlugin && typeof browserPlugin.open === 'function') {
        try {
            await browserPlugin.open({ url: String(url) });
            return true;
        } catch (err) {}
    }
    try {
        window.open(String(url), '_blank', 'noopener,noreferrer');
        return true;
    } catch (e) {
        return false;
    }
}

export async function syncStatusBarTheme(theme) {
    if (!IS_NATIVE) return;
    const statusBar = getCapPlugin('StatusBar');
    const systemBars = getCapPlugin('SystemBars');
    const resolvedTheme = theme || (typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') : 'dark') || 'dark';
    const isLight = (resolvedTheme === 'light');
    const barStyle = isLight ? 'LIGHT' : 'DARK';
    try {
        if (systemBars && typeof systemBars.setStyle === 'function') {
            await systemBars.setStyle({ style: barStyle });
        }
        if (statusBar) {
            if (typeof statusBar.setOverlaysWebView === 'function') await statusBar.setOverlaysWebView({ overlay: false });
            if (typeof statusBar.setStyle === 'function') await statusBar.setStyle({ style: barStyle });
            if (typeof statusBar.setBackgroundColor === 'function') await statusBar.setBackgroundColor({ color: isLight ? '#f4f6f9' : '#070d1a' });
        }
    } catch (err) {}
}

export async function ensureLocationPermission() {
    if (!IS_NATIVE) return true;
    const plugin = getCapPlugin('StationTracking');
    if (plugin && typeof plugin.checkLocationPermission === 'function') {
        try {
            const nativePerm = await plugin.checkLocationPermission();
            if (nativePerm && nativePerm.granted) return true;
        } catch (e) {}
    }
    const geo = getCapPlugin('Geolocation');
    if (!geo) return true;
    try {
        const cur = await geo.checkPermissions();
        if (cur && (cur.location === 'granted' || cur.coarseLocation === 'granted')) return true;
        const req = await geo.requestPermissions({ permissions: ['location', 'coarseLocation'] });
        return Boolean(req && (req.location === 'granted' || req.coarseLocation === 'granted'));
    } catch (err) {
        return true;
    }
}

export async function getNativeCurrentPosition(options) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.getCurrentPosition !== 'function') return null;
    try {
        const opts = options || {};
        const res = await plugin.getCurrentPosition({
            enableHighAccuracy: opts.enableHighAccuracy !== false,
            timeoutMs: typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 9000,
            maximumAgeMs: typeof opts.maximumAgeMs === 'number' ? opts.maximumAgeMs : 15000
        });
        if (!res || !res.ok || typeof res.latitude !== 'number' || typeof res.longitude !== 'number') return null;
        return {
            coords: {
                latitude: res.latitude,
                longitude: res.longitude,
                accuracy: typeof res.accuracy === 'number' ? res.accuracy : 25,
                speed: typeof res.speed === 'number' ? res.speed : null,
                heading: typeof res.heading === 'number' ? res.heading : null
            },
            timestamp: typeof res.timestamp === 'number' ? res.timestamp : Date.now(),
            isAccurate: Boolean(res.isAccurate)
        };
    } catch (err) {
        return null;
    }
}

export async function getTrackingState() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.getStatus !== 'function') return { running: false };
    try {
        return (await plugin.getStatus()) || { running: false };
    } catch (e) {
        return { running: false };
    }
}

export async function clearCompletedDutyFlag() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.clearCompletedDuty !== 'function') return;
    try { await plugin.clearCompletedDuty(); } catch (e) {}
}

export async function getDutyQueue() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.getDutyQueue !== 'function') return null;
    try { return await plugin.getDutyQueue(); } catch (e) { return null; }
}

export async function setDutyQueue(queueArray, scheduleStandby) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.setDutyQueue !== 'function') return null;
    try {
        return await plugin.setDutyQueue({
            queueJson: JSON.stringify(Array.isArray(queueArray) ? queueArray : []),
            scheduleStandby: Boolean(scheduleStandby)
        });
    } catch (e) {
        return null;
    }
}

export async function setQueuePrefs(opts) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.setQueuePrefs !== 'function') return null;
    try { return await plugin.setQueuePrefs(opts || {}); } catch (e) { return null; }
}

export async function wakeNextDutyNow() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.wakeNextDutyNow !== 'function') return { started: false };
    try { return await plugin.wakeNextDutyNow(); } catch (e) { return { started: false }; }
}

export async function clearDutyQueueNative() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.clearDutyQueue !== 'function') return;
    try { await plugin.clearDutyQueue(); } catch (e) {}
}

export async function clearLastAutoStartedNative() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.clearLastAutoStarted !== 'function') return;
    try { await plugin.clearLastAutoStarted(); } catch (e) {}
}

export async function peekNativeLogs(maxItems) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.peekNativeLogs !== 'function') {
        return { entries: [], count: 0, totalBuffered: 0, androidSdk: 0, deviceModel: 'Web Browser' };
    }
    try {
        return await plugin.peekNativeLogs({ maxItems: maxItems || 100 });
    } catch (e) {
        return { entries: [], count: 0, totalBuffered: 0, androidSdk: 0, deviceModel: 'Android' };
    }
}

export async function ackNativeLogs(count) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.ackNativeLogs !== 'function') return { remaining: 0 };
    try {
        return await plugin.ackNativeLogs({ count: Number(count || 0) });
    } catch (e) {
        return { remaining: 0 };
    }
}

export async function clearNativeLogs() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.clearNativeLogs !== 'function') return;
    try { await plugin.clearNativeLogs(); } catch (e) {}
}

export async function requestNotificationPermission() {
    if (!IS_NATIVE) return false;
    const localNotif = getCapPlugin('LocalNotifications');
    if (!localNotif) return false;
    try {
        const cur = await localNotif.checkPermissions();
        if (cur && cur.display === 'granted') return true;
        const req = await localNotif.requestPermissions();
        return Boolean(req && req.display === 'granted');
    } catch (err) {
        return false;
    }
}

export async function showStationNotification(title, body, numericId) {
    if (!IS_NATIVE) return false;
    try {
        const granted = await requestNotificationPermission();
        if (!granted) return false;
        const plugin = getCapPlugin('StationTracking');
        if (plugin && typeof plugin.postStationAlert === 'function') {
            const safeId = (typeof numericId === 'number' && !isNaN(numericId))
                ? (Math.abs(Math.floor(numericId)) % 2147483000) + 1
                : 52002;
            const res = await plugin.postStationAlert({
                title: String(title || 'Stacja Alert'),
                body: String(body || ''),
                numericId: safeId,
                criticalMode: isCriticalModeEnabled()
            });
            return Boolean(res && res.posted);
        }
        return false;
    } catch (err) {
        return false;
    }
}

export async function setBackgroundTrackingCallbacks(cbs) {
    if (!cbs || typeof cbs !== 'object') return;
    _trackingCallbacks = {
        onLocation: typeof cbs.onLocation === 'function' ? cbs.onLocation : _trackingCallbacks.onLocation,
        onStationAlert: typeof cbs.onStationAlert === 'function' ? cbs.onStationAlert : _trackingCallbacks.onStationAlert,
        onStationArrival: typeof cbs.onStationArrival === 'function' ? cbs.onStationArrival : _trackingCallbacks.onStationArrival,
        onDutyCompleted: typeof cbs.onDutyCompleted === 'function' ? cbs.onDutyCompleted : _trackingCallbacks.onDutyCompleted,
        onStopped: typeof cbs.onStopped === 'function' ? cbs.onStopped : _trackingCallbacks.onStopped,
        onQueueChanged: typeof cbs.onQueueChanged === 'function' ? cbs.onQueueChanged : _trackingCallbacks.onQueueChanged,
        onDutyAutoStarted: typeof cbs.onDutyAutoStarted === 'function' ? cbs.onDutyAutoStarted : _trackingCallbacks.onDutyAutoStarted
    };
    if (!IS_NATIVE || _trackingListenersBound) return;
    const plugin = getCapPlugin('StationTracking');
    if (!plugin || typeof plugin.addListener !== 'function') return;
    _trackingListenersBound = true;
    try {
        if (typeof plugin.removeAllListeners === 'function') {
            try { await plugin.removeAllListeners(); } catch (e) {}
        }
        plugin.addListener('locationUpdate', function(data) {
            if (_trackingCallbacks.onLocation) _trackingCallbacks.onLocation(data);
        });
        plugin.addListener('stationAlertFired', function(data) {
            if (_trackingCallbacks.onStationAlert) _trackingCallbacks.onStationAlert(data);
        });
        plugin.addListener('stationArrivalFired', function(data) {
            if (_trackingCallbacks.onStationArrival) _trackingCallbacks.onStationArrival(data);
        });
        plugin.addListener('dutyCompleted', function(data) {
            if (_trackingCallbacks.onDutyCompleted) _trackingCallbacks.onDutyCompleted(data);
        });
        plugin.addListener('trackingStopped', function(data) {
            if (_trackingCallbacks.onStopped) _trackingCallbacks.onStopped(data);
        });
        plugin.addListener('dutyQueueChanged', function(data) {
            if (_trackingCallbacks.onQueueChanged) _trackingCallbacks.onQueueChanged(data);
        });
        plugin.addListener('dutyAutoStarted', function(data) {
            if (_trackingCallbacks.onDutyAutoStarted) _trackingCallbacks.onDutyAutoStarted(data);
        });
    } catch (err) {
        _trackingListenersBound = false;
    }
}

export async function startBackgroundTracking(options) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.startTracking !== 'function') return false;
    try {
        const opts = options || {};
        const res = await plugin.startTracking({
            trainLabel: String(opts.trainLabel || 'Pociąg PKP IC'),
            trainKey: String(opts.trainKey || 'TRAIN'),
            trainNumber: String(opts.trainNumber || ''),
            operatingDate: String(opts.operatingDate || ''),
            fromStation: String(opts.fromStation || ''),
            toStation: String(opts.toStation || ''),
            toStationIsTerminal: opts.toStationIsTerminal !== false,
            toStationPlannedArrivalMs: typeof opts.toStationPlannedArrivalMs === 'number' ? opts.toStationPlannedArrivalMs : 0,
            stops: Array.isArray(opts.stops) ? opts.stops : [],
            alertsEnabled: opts.alertsEnabled !== false,
            ttsEnabled: typeof opts.ttsEnabled === 'boolean' ? opts.ttsEnabled : isTtsEnabled(),
            criticalMode: typeof opts.criticalMode === 'boolean' ? opts.criticalMode : isCriticalModeEnabled()
        });
        return Boolean(res && res.started);
    } catch (err) {
        return false;
    }
}

export async function stopBackgroundTracking() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.stopTracking !== 'function') return false;
    try {
        await plugin.stopTracking();
        return true;
    } catch (e) {
        return false;
    }
}

export async function setBackgroundAlertsEnabled(enabled) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.setAlertsEnabled !== 'function') return false;
    try {
        await plugin.setAlertsEnabled({ enabled: Boolean(enabled) });
        return true;
    } catch (e) {
        return false;
    }
}

export async function markNativeStationAlerted(alertKey) {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !alertKey || !plugin || typeof plugin.markStationAlerted !== 'function') return false;
    try {
        await plugin.markStationAlerted({ alertKey: String(alertKey) });
        return true;
    } catch (e) {
        return false;
    }
}

export async function isIgnoringBatteryOptimizations() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.isIgnoringBatteryOptimizations !== 'function') return true;
    try {
        const res = await plugin.isIgnoringBatteryOptimizations();
        return Boolean(res && res.ignoring);
    } catch (e) {
        return true;
    }
}

export async function requestIgnoreBatteryOptimizations() {
    const plugin = getCapPlugin('StationTracking');
    if (!IS_NATIVE || !plugin || typeof plugin.requestIgnoreBatteryOptimizations !== 'function') {
        return { opened: false, ignoring: false };
    }
    try {
        return await plugin.requestIgnoreBatteryOptimizations();
    } catch (e) {
        return { opened: false, ignoring: false };
    }
}

// =============================================================================
// HYBRYDOWE AKTUALIZACJE Z PUBLICZNEGO GITHUB RELEASES (OTA + APK)
// =============================================================================
export async function confirmOtaBoot() {
    const updater = getCapPlugin('AppUpdater');
    if (!IS_NATIVE || !updater || typeof updater.confirmOtaBoot !== 'function') return;
    try { await updater.confirmOtaBoot(); } catch (e) {}
}

export async function getNativeAppInfo() {
    const updater = getCapPlugin('AppUpdater');
    if (!IS_NATIVE || !updater || typeof updater.getAppInfo !== 'function') return null;
    try { return await updater.getAppInfo(); } catch (e) { return null; }
}

export async function checkGitHubUpdate(repo, currentBuild) {
    const updater = getCapPlugin('AppUpdater');
    if (!IS_NATIVE || !updater || typeof updater.checkForUpdate !== 'function') {
        return { ok: false, hasUpdate: false, error: 'not_native' };
    }
    try {
        return await updater.checkForUpdate({
            repo: repo || (typeof window !== 'undefined' && window.GITHUB_REPO ? window.GITHUB_REPO : 'piotrrgw/Stacja-Alert'),
            currentBuild: Number(currentBuild || (typeof window !== 'undefined' ? window.APP_BUILD : 1)) || 1
        });
    } catch (e) {
        return { ok: false, hasUpdate: false, error: e && e.message ? e.message : 'check_failed' };
    }
}

export async function applyGitHubOtaUpdate(info, onProgress) {
    const updater = getCapPlugin('AppUpdater');
    if (!IS_NATIVE || !updater || typeof updater.downloadAndApplyOta !== 'function') {
        throw new Error('Brak natywnego modułu AppUpdater');
    }
    let handle = null;
    if (typeof onProgress === 'function' && typeof updater.addListener === 'function') {
        handle = await updater.addListener('updateProgress', onProgress);
    }
    try {
        return await updater.downloadAndApplyOta({
            webBundleUrl: info.webBundleUrl,
            webBundleSha256: info.webBundleSha256 || '',
            build: Number(info.build) || 0,
            version: String(info.version || '')
        });
    } finally {
        if (handle && typeof handle.remove === 'function') {
            try { await handle.remove(); } catch (e) {}
        }
    }
}

export async function downloadAndInstallGitHubApk(info, onProgress) {
    const updater = getCapPlugin('AppUpdater');
    if (!IS_NATIVE || !updater || typeof updater.downloadAndInstallApk !== 'function') {
        throw new Error('Brak natywnego modułu AppUpdater');
    }
    let handle = null;
    if (typeof onProgress === 'function' && typeof updater.addListener === 'function') {
        handle = await updater.addListener('updateProgress', onProgress);
    }
    try {
        const cleanVer = String(info.version || 'latest').replace(/[^a-zA-Z0-9._-]/g, '');
        return await updater.downloadAndInstallApk({
            apkUrl: info.apkUrl,
            fileName: 'StacjaAlert-' + cleanVer + '-b' + (info.build || '0') + '.apk'
        });
    } finally {
        if (handle && typeof handle.remove === 'function') {
            try { await handle.remove(); } catch (e) {}
        }
    }
}

function tryCloseOpenUiOverlay() {
    if (typeof document === 'undefined') return false;
    const openCalIds = ['historyCalendarPopover', 'historyOverviewCalPopover'];
    for (let i = 0; i < openCalIds.length; i++) {
        const pop = document.getElementById(openCalIds[i]);
        if (pop && !pop.hidden) {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return true;
        }
    }
    const overlayCandidates = [
        { id: 'dutyQueueEditModal', closeFn: 'closeDutyQueueEditModal' },
        { id: 'permissionsModal', closeFn: 'closePermissionsModal' },
        { id: 'troubleModal', closeFn: null },
        { id: 'menuOverlay', closeFn: 'toggleMenu' },
        { id: 'historyMenuOverlay', closeFn: 'toggleHistoryMenu' },
        { id: 'globalMapModal', closeFn: 'closeGlobalMap' }
    ];
    for (let i = 0; i < overlayCandidates.length; i++) {
        const item = overlayCandidates[i];
        const el = document.getElementById(item.id);
        if (!el) continue;
        const cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
        const isVisible = el.classList.contains('active') || el.classList.contains('open') || (cs && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.hidden);
        if (isVisible) {
            if (item.closeFn && typeof window[item.closeFn] === 'function') {
                try { window[item.closeFn](false); return true; } catch (e) {}
            }
            el.classList.remove('active', 'open');
            if (item.id === 'troubleModal' || item.id === 'permissionsModal') {
                el.style.display = 'none';
            }
            return true;
        }
    }
    const activeGeneric = document.querySelector('.modal.active, .modal-overlay.active, .drawer.open');
    if (activeGeneric) {
        activeGeneric.classList.remove('active', 'open');
        activeGeneric.style.display = 'none';
        return true;
    }
    return false;
}

function getCurrentHtmlFile() {
    try {
        const p = (window.location && window.location.pathname) ? window.location.pathname : '';
        return (p.split('/').pop() || 'index.html').toLowerCase();
    } catch (e) {
        return 'index.html';
    }
}

function setupBackButtonHandler() {
    const appPlugin = getCapPlugin('App');
    if (!appPlugin || typeof appPlugin.addListener !== 'function') return;

    appPlugin.addListener('backButton', function(ev) {
        if (tryCloseOpenUiOverlay()) return;
        const currentFile = getCurrentHtmlFile();
        const isRootScreen = (currentFile === 'index.html' || currentFile === '');
        if (!isRootScreen) {
            if (ev && ev.canGoBack && window.history.length > 1) {
                window.history.back();
            } else {
                window.location.href = 'index.html';
            }
            return;
        }
        const now = Date.now();
        if (now - _backPressLastTs < 2000) {
            if (typeof appPlugin.exitApp === 'function') appPlugin.exitApp();
        } else {
            _backPressLastTs = now;
            showNativeToast('Naciśnij Wstecz ponownie, aby zamknąć aplikację.', 1900);
        }
    });
}

function setupNativeLinkInterceptors() {
    if (typeof document === 'undefined') return;
    document.addEventListener('click', function(ev) {
        const anchor = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
        if (!anchor) return;
        const rawHref = (anchor.getAttribute('href') || '').trim();
        if (!rawHref || rawHref === '#' || rawHref.indexOf('javascript:') === 0) return;
        const isExternal = /^https?:\/\//i.test(rawHref);
        if (!isExternal && anchor.getAttribute('target') === '_blank') {
            ev.preventDefault();
            window.location.href = rawHref;
            return;
        }
        if (isExternal) {
            ev.preventDefault();
            openExternalUrl(rawHref);
        }
    }, true);
}

function observeThemeForStatusBar() {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    syncStatusBarTheme();
    const obs = new MutationObserver(function(mutations) {
        for (let i = 0; i < mutations.length; i++) {
            if (mutations[i].attributeName === 'data-theme') {
                syncStatusBarTheme();
                break;
            }
        }
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

function hideSplashWhenReady() {
    const splash = getCapPlugin('SplashScreen');
    if (!splash || typeof splash.hide !== 'function') return;
    const doHide = function() {
        try { splash.hide(); } catch (e) {}
    };
    if (document.readyState === 'complete') {
        setTimeout(doHide, 80);
    } else {
        window.addEventListener('load', function() { setTimeout(doHide, 80); }, { once: true });
    }
}

export function initNativeBridge() {
    if (!IS_NATIVE || _bridgeInitialized) return;
    _bridgeInitialized = true;
    document.documentElement.setAttribute('data-akb-native', 'android');
    setupBackButtonHandler();
    setupNativeLinkInterceptors();
    observeThemeForStatusBar();
    hideSplashWhenReady();
    // Potwierdź poprawne uruchomienie ewentualnej paczki OTA (zapobiega rollbackowi)
    setTimeout(confirmOtaBoot, 1500);
}

const nativeApi = {
    isNative: IS_NATIVE,
    productionWebOrigin: PRODUCTION_WEB_ORIGIN,
    toShareableWebUrl: toShareableWebUrl,
    openExternalUrl: openExternalUrl,
    syncStatusBarTheme: syncStatusBarTheme,
    ensureLocationPermission: ensureLocationPermission,
    getPermissionsStatus: getPermissionsStatus,
    requestBackgroundLocation: requestBackgroundLocation,
    requestDndPolicyAccess: requestDndPolicyAccess,
    getNativeCurrentPosition: getNativeCurrentPosition,
    getTrackingState: getTrackingState,
    clearCompletedDutyFlag: clearCompletedDutyFlag,
    getDutyQueue: getDutyQueue,
    setDutyQueue: setDutyQueue,
    setQueuePrefs: setQueuePrefs,
    wakeNextDutyNow: wakeNextDutyNow,
    clearDutyQueueNative: clearDutyQueueNative,
    clearLastAutoStartedNative: clearLastAutoStartedNative,
    peekNativeLogs: peekNativeLogs,
    ackNativeLogs: ackNativeLogs,
    clearNativeLogs: clearNativeLogs,
    requestNotificationPermission: requestNotificationPermission,
    showStationNotification: showStationNotification,
    setBackgroundTrackingCallbacks: setBackgroundTrackingCallbacks,
    startBackgroundTracking: startBackgroundTracking,
    stopBackgroundTracking: stopBackgroundTracking,
    setBackgroundAlertsEnabled: setBackgroundAlertsEnabled,
    isTtsEnabled: isTtsEnabled,
    setBackgroundTtsEnabled: setBackgroundTtsEnabled,
    isCriticalModeEnabled: isCriticalModeEnabled,
    setCriticalModeEnabled: setCriticalModeEnabled,
    checkTtsStatus: checkTtsStatus,
    openTtsInstall: openTtsInstall,
    speakApproachTest: speakApproachTest,
    testStationArrivalNotification: testStationArrivalNotification,
    markNativeStationAlerted: markNativeStationAlerted,
    isIgnoringBatteryOptimizations: isIgnoringBatteryOptimizations,
    requestIgnoreBatteryOptimizations: requestIgnoreBatteryOptimizations,
    confirmOtaBoot: confirmOtaBoot,
    getNativeAppInfo: getNativeAppInfo,
    checkGitHubUpdate: checkGitHubUpdate,
    applyGitHubOtaUpdate: applyGitHubOtaUpdate,
    downloadAndInstallGitHubApk: downloadAndInstallGitHubApk,
    showToast: showNativeToast
};

if (typeof window !== 'undefined') {
    window.StacjaNative = nativeApi;
    window.AkbNative = nativeApi; // kompatybilność wsteczna z history.js
    if (IS_NATIVE) {
        initNativeBridge();
    }
}
