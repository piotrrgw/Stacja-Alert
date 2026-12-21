// =============================================================================
// MOSTEK NATYWNY CAPACITOR (ANDROID APK — APLIKACJA KLIENCKA AKB)
// Zapewnia natywną integrację aplikacji klienckiej Asystent Kas Biletowych:
// - natywny przycisk Wstecz (modale -> podstrony -> podwójny wstecz do wyjścia),
// - otwieranie linków zewnętrznych w Chrome Custom Tabs (@capacitor/browser),
// - trwałą weryfikację uprawnień GPS oraz natywny odczyt LocationManager (bez gubienia zgody po history.html),
// - natywną usługę pierwszoplanową GPS (najwyższy priorytet, ekran blokady),
// - 3-krotny gong zbliżania + opcjonalny lektor głosowy TTS („Zbliżasz się do stacji ...”),
// - osobny gong wjazdu na stację w obrębie 500 m (pod tym samym przełącznikiem alarmu),
// - przycisk wyjątku optymalizacji baterii w menu bocznym,
// - synchronizację koloru paska stanu (@capacitor/status-bar / SystemBars),
// - poprawne udostępnianie produkcyjnych linków (zamiast https://localhost).
// =============================================================================

const PRODUCTION_WEB_ORIGIN = 'https://asystent-kas-biletowych.web.app';
const STATION_ALERT_CHANNEL_ID = 'akb_station_alerts_v2';
const TTS_ENABLED_STORAGE_KEY = 'AKB_TTS_APPROACH_ENABLED';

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
let _stationChannelReady = false;
let _bridgeInitialized = false;
let _bgTrackingListenersBound = false;
let _bgTrackingCallbacks = { onLocation: null, onStationAlert: null, onStationArrival: null, onStopped: null };

function showNativeToast(message, durationMs) {
    if (typeof document === 'undefined' || !document.body) return;
    let el = document.getElementById('akbNativeToast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'akbNativeToast';
        el.style.cssText = 'position:fixed; left:50%; bottom:calc(24px + env(safe-area-inset-bottom)); transform:translateX(-50%); z-index:100000; background:rgba(15,23,42,0.95); color:#f8fafc; border:1px solid rgba(56,189,248,0.45); border-radius:10px; padding:10px 16px; font-size:0.86rem; font-weight:700; box-shadow:0 8px 24px rgba(0,0,0,0.45); max-width:90vw; text-align:center; transition:opacity 0.2s ease; pointer-events:none;';
        document.body.appendChild(el);
    }
    el.textContent = String(message || '');
    el.style.opacity = '1';
    el.style.display = 'block';
    if (el._hideTimer) clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(function() {
        el.style.opacity = '0';
        setTimeout(function() { el.style.display = 'none'; }, 220);
    }, durationMs || 2200);
}

export function isNativeApp() {
    return IS_NATIVE;
}

export function getProductionWebOrigin() {
    return PRODUCTION_WEB_ORIGIN;
}

export function isTtsEnabled() {
    try {
        const raw = localStorage.getItem(TTS_ENABLED_STORAGE_KEY);
        if (raw === null) return true; // Domyślnie włączony przy aktywnym alarmie stacyjnym
        return raw === 'true';
    } catch (e) {
        return true;
    }
}

export async function setBackgroundTtsEnabled(enabled) {
    const next = Boolean(enabled);
    try { localStorage.setItem(TTS_ENABLED_STORAGE_KEY, next ? 'true' : 'false'); } catch (e) {}
    if (!IS_NATIVE) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.setTtsEnabled !== 'function') return false;
    try {
        await bgPlugin.setTtsEnabled({ enabled: next });
        return true;
    } catch (err) {
        return false;
    }
}

export async function checkTtsStatus() {
    if (!IS_NATIVE) return { available: false, status: 'web' };
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.checkTtsStatus !== 'function') {
        return { available: false, status: 'unavailable' };
    }
    try {
        return await bgPlugin.checkTtsStatus();
    } catch (err) {
        return { available: false, status: 'error' };
    }
}

export async function openTtsInstall() {
    if (!IS_NATIVE) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.openTtsInstall !== 'function') return false;
    try {
        const res = await bgPlugin.openTtsInstall();
        return Boolean(res && res.opened);
    } catch (err) {
        return false;
    }
}

export async function speakApproachTest(stationName, delayMs) {
    if (!IS_NATIVE) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.speakApproachTest !== 'function') return false;
    try {
        const res = await bgPlugin.speakApproachTest({
            stationName: String(stationName || 'Stacja Testowa'),
            delayMs: typeof delayMs === 'number' ? delayMs : 2700
        });
        return Boolean(res && res.scheduled);
    } catch (err) {
        return false;
    }
}

export async function testStationArrivalNotification(stationName) {
    if (!IS_NATIVE) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.postStationArrival !== 'function') return false;
    try {
        const granted = await requestNotificationPermission();
        if (!granted) {
            showNativeToast('Brak zgody na powiadomienia. Zezwól aplikacji w ustawieniach Androida.', 2800);
            return false;
        }
        const res = await bgPlugin.postStationArrival({
            stationName: String(stationName || 'STACJA TESTOWA'),
            distanceKm: 0.25,
            trainLabel: 'Test wjazdu (≤ 500 m)'
        });
        return Boolean(res && res.posted);
    } catch (err) {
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
        } catch (err) {
            console.warn('[AkbNative] Błąd otwierania Browser.open:', err);
        }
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
            if (typeof statusBar.setOverlaysWebView === 'function') {
                await statusBar.setOverlaysWebView({ overlay: false });
            }
            if (typeof statusBar.setStyle === 'function') {
                await statusBar.setStyle({ style: barStyle });
            }
            if (typeof statusBar.setBackgroundColor === 'function') {
                await statusBar.setBackgroundColor({ color: isLight ? '#f4f6f9' : '#0b1120' });
            }
        }
    } catch (err) {
        console.warn('[AkbNative] Błąd konfiguracji StatusBar/SystemBars:', err);
    }
}

export async function ensureLocationPermission() {
    if (!IS_NATIVE) return true;

    // 1. Najpierw bezpośrednie sprawdzenie uprawnień w systemie Android (niezawodne po powrocie z history.html)
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (bgPlugin && typeof bgPlugin.checkLocationPermission === 'function') {
        try {
            const nativePerm = await bgPlugin.checkLocationPermission();
            if (nativePerm && nativePerm.granted) {
                return true;
            }
        } catch (e) {}
    }

    // 2. Jeśli system Android nie ma jeszcze nadanej zgody, poproś przez @capacitor/geolocation
    const geo = getCapPlugin('Geolocation');
    if (!geo) return true;
    try {
        const cur = await geo.checkPermissions();
        if (cur && (cur.location === 'granted' || cur.coarseLocation === 'granted')) {
            return true;
        }
        const req = await geo.requestPermissions({ permissions: ['location', 'coarseLocation'] });
        return Boolean(req && (req.location === 'granted' || req.coarseLocation === 'granted'));
    } catch (err) {
        console.warn('[AkbNative] Błąd pytania o uprawnienie GPS:', err);
        return true;
    }
}

export async function getNativeCurrentPosition(options) {
    if (!IS_NATIVE) return null;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.getCurrentPosition !== 'function') return null;
    try {
        const opts = options || {};
        const res = await bgPlugin.getCurrentPosition({
            enableHighAccuracy: opts.enableHighAccuracy !== false,
            timeoutMs: typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 9000,
            maximumAgeMs: typeof opts.maximumAgeMs === 'number' ? opts.maximumAgeMs : 15000
        });
        if (!res || !res.ok || typeof res.latitude !== 'number' || typeof res.longitude !== 'number') {
            return null;
        }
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
        console.warn('[AkbNative] Błąd getNativeCurrentPosition:', err);
        return null;
    }
}

export async function getTrackingState() {
    if (!IS_NATIVE) return { running: false };
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.getStatus !== 'function') return { running: false };
    try {
        const st = await bgPlugin.getStatus();
        return st || { running: false };
    } catch (err) {
        return { running: false };
    }
}

export async function requestNotificationPermission() {
    if (!IS_NATIVE) return false;
    const localNotif = getCapPlugin('LocalNotifications');
    if (!localNotif) return false;
    try {
        const cur = await localNotif.checkPermissions();
        if (cur && cur.display === 'granted') {
            return true;
        }
        const req = await localNotif.requestPermissions();
        return Boolean(req && req.display === 'granted');
    } catch (err) {
        console.warn('[AkbNative] Błąd uprawnień powiadomień:', err);
        return false;
    }
}

async function ensureStationAlertChannel(localNotif) {
    if (_stationChannelReady || !localNotif || typeof localNotif.createChannel !== 'function') return;
    try {
        await localNotif.createChannel({
            id: STATION_ALERT_CHANNEL_ID,
            name: 'Alarmy zbliżania do stacji (Ding-Dong 3x)',
            description: 'Głośne powiadomienia z 3-krotnym gongiem kolejowym o zbliżaniu się pociągu do postoju.',
            importance: 5,
            visibility: 1,
            vibration: true,
            sound: 'akb_ding_dong_3x'
        });
        _stationChannelReady = true;
    } catch (e) {}
}

export async function showStationNotification(title, body, numericId) {
    if (!IS_NATIVE) return false;
    try {
        const granted = await requestNotificationPermission();
        if (!granted) return false;

        // 1. Priorytetowo użyj natywnego kanału AkbTrackingService (akb_station_alerts_v2 + 3x ding-dong WAV + PRIORITY_MAX)
        const bgPlugin = getCapPlugin('AkbBackgroundTracking');
        if (bgPlugin && typeof bgPlugin.postStationAlert === 'function') {
            const safeId = (typeof numericId === 'number' && !isNaN(numericId))
                ? (Math.abs(Math.floor(numericId)) % 2147483000) + 1
                : 42002;
            const res = await bgPlugin.postStationAlert({
                title: String(title || 'Asystent Kas Biletowych'),
                body: String(body || ''),
                numericId: safeId
            });
            if (res && res.posted) return true;
        }

        // 2. Fallback: @capacitor/local-notifications na tym samym kanale z dźwiękiem akb_ding_dong_3x
        const localNotif = getCapPlugin('LocalNotifications');
        if (!localNotif || typeof localNotif.schedule !== 'function') return false;
        await ensureStationAlertChannel(localNotif);
        const safeId = (typeof numericId === 'number' && !isNaN(numericId))
            ? (Math.abs(Math.floor(numericId)) % 2147483000) + 1
            : ((Date.now() % 2000000000) + 1);
        await localNotif.schedule({
            notifications: [{
                id: safeId,
                title: String(title || 'Asystent Kas Biletowych'),
                body: String(body || ''),
                channelId: STATION_ALERT_CHANNEL_ID,
                sound: 'akb_ding_dong_3x',
                autoCancel: true
            }]
        });
        return true;
    } catch (err) {
        console.warn('[AkbNative] Błąd wysyłania powiadomienia lokalnego:', err);
        return false;
    }
}

export async function setBackgroundTrackingCallbacks(cbs) {
    if (!cbs || typeof cbs !== 'object') return;
    _bgTrackingCallbacks = {
        onLocation: typeof cbs.onLocation === 'function' ? cbs.onLocation : null,
        onStationAlert: typeof cbs.onStationAlert === 'function' ? cbs.onStationAlert : null,
        onStationArrival: typeof cbs.onStationArrival === 'function' ? cbs.onStationArrival : null,
        onStopped: typeof cbs.onStopped === 'function' ? cbs.onStopped : null
    };
    if (!IS_NATIVE || _bgTrackingListenersBound) return;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.addListener !== 'function') return;
    _bgTrackingListenersBound = true;
    try {
        // Wyczyść ewentualne stare uchwyty z poprzedniego dokumentu (np. sprzed przejścia do history.html)
        if (typeof bgPlugin.removeAllListeners === 'function') {
            try { await bgPlugin.removeAllListeners(); } catch (e) {}
        }
        bgPlugin.addListener('locationUpdate', function(data) {
            if (_bgTrackingCallbacks.onLocation) _bgTrackingCallbacks.onLocation(data);
        });
        bgPlugin.addListener('stationAlertFired', function(data) {
            if (_bgTrackingCallbacks.onStationAlert) _bgTrackingCallbacks.onStationAlert(data);
        });
        bgPlugin.addListener('stationArrivalFired', function(data) {
            if (_bgTrackingCallbacks.onStationArrival) _bgTrackingCallbacks.onStationArrival(data);
        });
        bgPlugin.addListener('trackingStopped', function(data) {
            if (_bgTrackingCallbacks.onStopped) _bgTrackingCallbacks.onStopped(data);
        });
    } catch (err) {
        _bgTrackingListenersBound = false;
        console.warn('[AkbNative] Błąd rejestracji nasłuchu AkbBackgroundTracking:', err);
    }
}

export async function startBackgroundTracking(options) {
    if (!IS_NATIVE) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.startTracking !== 'function') return false;
    try {
        const opts = options || {};
        const res = await bgPlugin.startTracking({
            trainLabel: String(opts.trainLabel || 'Pociąg PKP IC'),
            trainKey: String(opts.trainKey || 'TRAIN'),
            stops: Array.isArray(opts.stops) ? opts.stops : [],
            alertsEnabled: Boolean(opts.alertsEnabled),
            ttsEnabled: typeof opts.ttsEnabled === 'boolean' ? opts.ttsEnabled : isTtsEnabled()
        });
        return Boolean(res && res.started);
    } catch (err) {
        console.warn('[AkbNative] Błąd startBackgroundTracking:', err);
        return false;
    }
}

export async function stopBackgroundTracking() {
    if (!IS_NATIVE) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.stopTracking !== 'function') return false;
    try {
        await bgPlugin.stopTracking();
        return true;
    } catch (err) {
        console.warn('[AkbNative] Błąd stopBackgroundTracking:', err);
        return false;
    }
}

export async function setBackgroundAlertsEnabled(enabled) {
    if (!IS_NATIVE) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.setAlertsEnabled !== 'function') return false;
    try {
        await bgPlugin.setAlertsEnabled({ enabled: Boolean(enabled) });
        return true;
    } catch (err) {
        return false;
    }
}

export async function markNativeStationAlerted(alertKey) {
    if (!IS_NATIVE || !alertKey) return false;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.markStationAlerted !== 'function') return false;
    try {
        await bgPlugin.markStationAlerted({ alertKey: String(alertKey) });
        return true;
    } catch (err) {
        return false;
    }
}

export async function isIgnoringBatteryOptimizations() {
    if (!IS_NATIVE) return true;
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.isIgnoringBatteryOptimizations !== 'function') return true;
    try {
        const res = await bgPlugin.isIgnoringBatteryOptimizations();
        return Boolean(res && res.ignoring);
    } catch (err) {
        return true;
    }
}

export async function requestIgnoreBatteryOptimizations() {
    if (!IS_NATIVE) return { opened: false, ignoring: true };
    const bgPlugin = getCapPlugin('AkbBackgroundTracking');
    if (!bgPlugin || typeof bgPlugin.requestIgnoreBatteryOptimizations !== 'function') {
        return { opened: false, ignoring: false };
    }
    try {
        return await bgPlugin.requestIgnoreBatteryOptimizations();
    } catch (err) {
        console.warn('[AkbNative] Błąd requestIgnoreBatteryOptimizations:', err);
        return { opened: false, ignoring: false };
    }
}

function tryCloseOpenUiOverlay() {
    if (typeof document === 'undefined') return false;

    // 1. Pop-upy kalendarza w history.html
    const openCalIds = ['historyCalendarPopover', 'historyOverviewCalPopover'];
    for (let i = 0; i < openCalIds.length; i++) {
        const pop = document.getElementById(openCalIds[i]);
        if (pop && !pop.hidden) {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return true;
        }
    }

    // 2. Aktywne modale i boczne menu w index.html / history.html
    const overlayCandidates = [
        { id: 'pwaInstallSheet', closeFn: 'closePwaInstallSheet' },
        { id: 'radioReportModal', closeFn: 'closeRadioReportModal' },
        { id: 'reportModal', closeFn: null },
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
            if (item.id === 'reportModal' || item.id === 'troubleModal') {
                el.style.display = 'none';
            }
            return true;
        }
    }

    // 3. Generyczne otwarte modale (.modal.active, .modal-overlay.active)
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
        const clean = p.split('/').pop() || 'index.html';
        return clean.toLowerCase();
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
            if (typeof appPlugin.exitApp === 'function') {
                appPlugin.exitApp();
            }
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

        // Wewnętrzne linki względne z target="_blank" (np. polityka.html) -> nawiguj wewnątrz APK
        const isExternal = /^https?:\/\//i.test(rawHref);
        if (!isExternal && anchor.getAttribute('target') === '_blank') {
            ev.preventDefault();
            window.location.href = rawHref;
            return;
        }

        // Linki zewnętrzne (portalpasazera.pl, strony przewoźników, komunikaty) -> Chrome Custom Tabs
        if (isExternal) {
            ev.preventDefault();
            openExternalUrl(rawHref);
        }
    }, true);
}

function applyNativeUiTweaks() {
    if (typeof document === 'undefined') return;
    const apply = function() {
        document.documentElement.setAttribute('data-akb-native', 'android');

        // Zabezpieczenie: ukryj ewentualny przycisk logowania edytora, jeśli kiedykolwiek pojawi się po synchronizacji z PWA
        const adminBtns = document.querySelectorAll('button[onclick*="login.html"]');
        adminBtns.forEach(function(btn) {
            const wrap = btn.parentElement;
            if (wrap && wrap.children.length === 1) {
                wrap.style.display = 'none';
            } else {
                btn.style.display = 'none';
            }
        });

        // 1. Przełącznik lektora TTS („Zbliżasz się do stacji ...”) tuż pod Alarmem stacyjnym
        const alertsToggleBtn = document.getElementById('btnToggleStationAlerts');
        if (alertsToggleBtn && !document.getElementById('btnToggleNativeTts')) {
            const ttsBtn = document.createElement('button');
            ttsBtn.id = 'btnToggleNativeTts';
            ttsBtn.type = 'button';
            ttsBtn.className = 'menu-btn menu-btn-secondary';
            ttsBtn.innerHTML =
                '\x3Cspan class="material-symbols-outlined" id="nativeTtsIcon" style="color:var(--primary); font-size:1.15rem;"\x3Erecord_voice_over\x3C/span\x3E ' +
                '\x3Cspan id="nativeTtsLabel"\x3ELektor zbliżania (TTS): sprawdzanie...\x3C/span\x3E';

            let lastTtsStatus = { available: true, status: 'ready' };

            const refreshTtsBtnUi = async function(checkEngine) {
                if (checkEngine) {
                    lastTtsStatus = await checkTtsStatus();
                }
                const enabled = isTtsEnabled();
                const iconEl = document.getElementById('nativeTtsIcon');
                const labelEl = document.getElementById('nativeTtsLabel');
                if (lastTtsStatus && lastTtsStatus.status === 'missing_data') {
                    if (iconEl) {
                        iconEl.textContent = 'download';
                        iconEl.style.color = 'var(--warning)';
                    }
                    if (labelEl) {
                        labelEl.textContent = 'Lektor TTS: Pobierz głos polski (PL)';
                    }
                    return;
                }
                if (lastTtsStatus && lastTtsStatus.status === 'not_supported') {
                    if (iconEl) {
                        iconEl.textContent = 'voice_over_off';
                        iconEl.style.color = 'var(--text-muted)';
                    }
                    if (labelEl) {
                        labelEl.textContent = 'Lektor TTS: Brak obsługi języka PL';
                    }
                    return;
                }
                if (iconEl) {
                    iconEl.textContent = enabled ? 'record_voice_over' : 'voice_over_off';
                    iconEl.style.color = enabled ? 'var(--open)' : 'var(--text-muted)';
                }
                if (labelEl) {
                    labelEl.textContent = enabled
                        ? 'Lektor zbliżania (TTS): WŁĄCZONY'
                        : 'Lektor zbliżania (TTS): WYŁĄCZONY';
                }
            };

            ttsBtn.addEventListener('click', async function() {
                if (lastTtsStatus && lastTtsStatus.status === 'missing_data') {
                    const opened = await openTtsInstall();
                    showNativeToast(
                        opened
                            ? 'Otwieram pobieranie polskiego głosu TTS w ustawieniach Androida.'
                            : 'Zainstaluj polski głos w: Ustawienia Androida → Zamiana tekstu na mowę.',
                        3200
                    );
                    return;
                }
                if (lastTtsStatus && lastTtsStatus.status === 'not_supported') {
                    showNativeToast('Ten telefon nie ma silnika mowy dla języka polskiego (Google TTS).', 3200);
                    return;
                }
                const next = !isTtsEnabled();
                await setBackgroundTtsEnabled(next);
                refreshTtsBtnUi(false);
                if (next) {
                    showNativeToast('Lektor TTS włączony — odczyta nazwę stacji po gongu zbliżania.', 2600);
                    speakApproachTest('Stacja Testowa', 150);
                } else {
                    showNativeToast('Lektor TTS wyłączony — pozostają same gongi.', 2200);
                }
            });

            alertsToggleBtn.insertAdjacentElement('afterend', ttsBtn);
            refreshTtsBtnUi(true);
            window._refreshNativeTtsBtnUi = function() { refreshTtsBtnUi(false); };
        }

        // 2. Przycisk testu gongu wjazdu na stację (500 m) + przycisk wyjątku optymalizacji baterii
        const testAlertBtn = document.getElementById('btnTestStationAlert');
        if (testAlertBtn) {
            if (!document.getElementById('btnTestStationArrival')) {
                const arrivalTestBtn = document.createElement('button');
                arrivalTestBtn.id = 'btnTestStationArrival';
                arrivalTestBtn.type = 'button';
                arrivalTestBtn.className = 'menu-btn menu-btn-info';
                arrivalTestBtn.innerHTML =
                    '\x3Cspan class="material-symbols-outlined"\x3Enotifications_active\x3C/span\x3E ' +
                    '\x3Cspan\x3ETestuj gong wjazdu na stację (500 m)\x3C/span\x3E';
                arrivalTestBtn.addEventListener('click', async function() {
                    arrivalTestBtn.disabled = true;
                    await testStationArrivalNotification('STACJA TESTOWA');
                    setTimeout(function() { arrivalTestBtn.disabled = false; }, 1600);
                });
                testAlertBtn.insertAdjacentElement('afterend', arrivalTestBtn);
            }

            const anchorAfterTests = document.getElementById('btnTestStationArrival') || testAlertBtn;
            if (!document.getElementById('btnNativeBatteryOpt')) {
                const batBtn = document.createElement('button');
                batBtn.id = 'btnNativeBatteryOpt';
                batBtn.type = 'button';
                batBtn.className = 'menu-btn menu-btn-secondary';
                batBtn.innerHTML =
                    '\x3Cspan class="material-symbols-outlined" id="nativeBatteryOptIcon" style="color:var(--warning); font-size:1.15rem;"\x3Ebattery_charging_full\x3C/span\x3E ' +
                    '\x3Cspan id="nativeBatteryOptLabel"\x3EPraca GPS w tle (Bateria): sprawdzanie...\x3C/span\x3E';

                const refreshBatteryBtnUi = async function() {
                    const ignoring = await isIgnoringBatteryOptimizations();
                    const iconEl = document.getElementById('nativeBatteryOptIcon');
                    const labelEl = document.getElementById('nativeBatteryOptLabel');
                    if (iconEl) {
                        iconEl.textContent = ignoring ? 'verified_user' : 'battery_alert';
                        iconEl.style.color = ignoring ? 'var(--open)' : 'var(--warning)';
                    }
                    if (labelEl) {
                        labelEl.textContent = ignoring
                            ? 'Praca GPS w tle (Bateria): Bez ograniczeń'
                            : 'Praca GPS w tle: Wyłącz ograniczenia baterii';
                    }
                };

                batBtn.addEventListener('click', async function() {
                    const ignoring = await isIgnoringBatteryOptimizations();
                    if (ignoring) {
                        showNativeToast('AKB działa już bez ograniczeń baterii — GPS i alarmy w tle są chronione.', 2600);
                        return;
                    }
                    await requestIgnoreBatteryOptimizations();
                    setTimeout(refreshBatteryBtnUi, 800);
                });

                anchorAfterTests.insertAdjacentElement('afterend', batBtn);
                refreshBatteryBtnUi();

                const appPlugin = getCapPlugin('App');
                if (appPlugin && typeof appPlugin.addListener === 'function') {
                    appPlugin.addListener('appStateChange', function(state) {
                        if (state && state.isActive) refreshBatteryBtnUi();
                    });
                }
                window.addEventListener('focus', refreshBatteryBtnUi);
            }
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', apply, { once: true });
    } else {
        apply();
    }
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
    setupBackButtonHandler();
    setupNativeLinkInterceptors();
    applyNativeUiTweaks();
    observeThemeForStatusBar();
    hideSplashWhenReady();
}

const nativeApi = {
    isNative: IS_NATIVE,
    productionWebOrigin: PRODUCTION_WEB_ORIGIN,
    toShareableWebUrl: toShareableWebUrl,
    openExternalUrl: openExternalUrl,
    syncStatusBarTheme: syncStatusBarTheme,
    ensureLocationPermission: ensureLocationPermission,
    getNativeCurrentPosition: getNativeCurrentPosition,
    getTrackingState: getTrackingState,
    requestNotificationPermission: requestNotificationPermission,
    showStationNotification: showStationNotification,
    setBackgroundTrackingCallbacks: setBackgroundTrackingCallbacks,
    startBackgroundTracking: startBackgroundTracking,
    stopBackgroundTracking: stopBackgroundTracking,
    setBackgroundAlertsEnabled: setBackgroundAlertsEnabled,
    isTtsEnabled: isTtsEnabled,
    setBackgroundTtsEnabled: setBackgroundTtsEnabled,
    checkTtsStatus: checkTtsStatus,
    openTtsInstall: openTtsInstall,
    speakApproachTest: speakApproachTest,
    testStationArrivalNotification: testStationArrivalNotification,
    markNativeStationAlerted: markNativeStationAlerted,
    isIgnoringBatteryOptimizations: isIgnoringBatteryOptimizations,
    requestIgnoreBatteryOptimizations: requestIgnoreBatteryOptimizations,
    showToast: showNativeToast
};

if (typeof window !== 'undefined') {
    window.AkbNative = nativeApi;
    if (IS_NATIVE) {
        initNativeBridge();
    }
}
