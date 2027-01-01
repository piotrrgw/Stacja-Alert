// =============================================================================
// BETA DIAGNOSTIC LOGGER — STACJA ALERT (pl.stacjaalert.app)
// Zbiera zdarzenia z warstwy JS oraz z natywnego bufora Java (BetaLogStore)
// i wysyła je paczkami JSON do stacja-alert -> beta_logs/{batchId}.
// Zdalnie sterowany przez system/config (betaLogsEnabled, betaLogsMinLevel).
// =============================================================================

import { stacjaDb } from '../firebase-config.js';
import { collection, addDoc, serverTimestamp, Timestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const STORAGE_QUEUE_KEY = 'SA_BETA_LOG_QUEUE_V1';
const STORAGE_ENABLED_KEY = 'SA_CFG_BETA_LOGS_ENABLED';
const STORAGE_MIN_LEVEL_KEY = 'SA_CFG_BETA_LOGS_MIN_LEVEL';
const STORAGE_DEBUG_CLIENTS_KEY = 'SA_CFG_BETA_DEBUG_CLIENTS';
const STORAGE_LAST_NATIVE_ACK_TS_KEY = 'SA_BETA_LOG_LAST_NATIVE_TS';

const MAX_LOCAL_QUEUE = 200;
const MAX_BATCH_EVENTS = 120;
const MAX_JSON_CHARS = 58000;
const FLUSH_INTERVAL_MS = 10 * 60 * 1000; // 10 min
const ERROR_DEBOUNCE_MS = 15 * 1000;      // 15 s po błędzie
const MIN_FLUSH_GAP_MS = 20 * 1000;       // anty-spam między paczkami
const RETENTION_DAYS = 14;

const LEVEL_RANK = { info: 1, warn: 2, error: 3, fatal: 4 };
const VALID_CATEGORIES = new Set(['gps', 'alert', 'duty', 'plk', 'tts', 'perm', 'app', 'net', 'ota', 'sys', 'crash', 'batt']);

const SESSION_ID = 'ses_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);

let _initialized = false;
let _flushing = false;
let _lastFlushMs = 0;
let _debounceTimer = null;
let _intervalTimer = null;
let _activeTrainNumber = '';

function getClientId() {
    try {
        if (typeof window.getStacjaClientId === 'function') {
            return window.getStacjaClientId();
        }
        const existing = localStorage.getItem('SA_CLIENT_ID') || '';
        if (/^sa_[a-zA-Z0-9_-]{8,56}$/.test(existing)) return existing;
    } catch (e) {}
    return '';
}

function isBetaLogsEnabled() {
    try {
        const raw = localStorage.getItem(STORAGE_ENABLED_KEY);
        if (raw === 'false') return false;
    } catch (e) {}
    return true;
}

function getEffectiveMinLevel() {
    try {
        const cid = getClientId();
        const debugRaw = localStorage.getItem(STORAGE_DEBUG_CLIENTS_KEY);
        if (cid && debugRaw) {
            const list = JSON.parse(debugRaw);
            if (Array.isArray(list) && list.indexOf(cid) !== -1) {
                return 'info';
            }
        }
        const lvl = String(localStorage.getItem(STORAGE_MIN_LEVEL_KEY) || 'info').toLowerCase();
        if (LEVEL_RANK[lvl]) return lvl;
    } catch (e) {}
    return 'info';
}

function sanitizeLevel(level) {
    const low = String(level || 'info').toLowerCase().trim();
    return LEVEL_RANK[low] ? low : 'info';
}

function sanitizeCategory(cat) {
    const low = String(cat || 'app').toLowerCase().trim().slice(0, 20);
    return VALID_CATEGORIES.has(low) ? low : 'app';
}

function readLocalQueue() {
    try {
        const raw = localStorage.getItem(STORAGE_QUEUE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function writeLocalQueue(arr) {
    try {
        if (!arr || arr.length === 0) {
            localStorage.removeItem(STORAGE_QUEUE_KEY);
        } else {
            localStorage.setItem(STORAGE_QUEUE_KEY, JSON.stringify(arr.slice(-MAX_LOCAL_QUEUE)));
        }
    } catch (e) {}
}

function compactData(data) {
    if (!data || typeof data !== 'object') return undefined;
    try {
        const raw = JSON.stringify(data);
        if (raw.length <= 1000) return JSON.parse(raw);
        return { truncated: true, preview: raw.slice(0, 400) };
    } catch (e) {
        return undefined;
    }
}

function scheduleDebouncedFlush(delayMs) {
    if (_debounceTimer) return;
    _debounceTimer = setTimeout(function() {
        _debounceTimer = null;
        flushBetaLogs('debounced');
    }, Math.max(1000, delayMs || ERROR_DEBOUNCE_MS));
}

export function logBetaEvent(level, category, eventName, data) {
    if (!isBetaLogsEnabled()) return;
    const lvl = sanitizeLevel(level);
    const minLvl = getEffectiveMinLevel();
    if (LEVEL_RANK[lvl] < LEVEL_RANK[minLvl]) return;

    const entry = {
        t: Date.now(),
        l: lvl,
        c: sanitizeCategory(category),
        s: 'web',
        e: String(eventName || 'event').slice(0, 64)
    };
    const d = compactData(data);
    if (d !== undefined) entry.d = d;

    const q = readLocalQueue();
    q.push(entry);
    writeLocalQueue(q);

    if (lvl === 'error' || lvl === 'fatal') {
        scheduleDebouncedFlush(ERROR_DEBOUNCE_MS);
    } else if (q.length >= 45) {
        scheduleDebouncedFlush(5000);
    }
}

export function setActiveTrainNumber(trainNum) {
    _activeTrainNumber = String(trainNum || '').trim().slice(0, 32);
}

export function applyBetaLogsConfig(saCfg) {
    if (!saCfg || typeof saCfg !== 'object') return;
    try {
        const enabled = saCfg.betaLogsEnabled !== false;
        localStorage.setItem(STORAGE_ENABLED_KEY, enabled ? 'true' : 'false');
        const minLvl = sanitizeLevel(saCfg.betaLogsMinLevel || 'info');
        localStorage.setItem(STORAGE_MIN_LEVEL_KEY, minLvl);
        if (Array.isArray(saCfg.betaDebugClients)) {
            localStorage.setItem(STORAGE_DEBUG_CLIENTS_KEY, JSON.stringify(saCfg.betaDebugClients.slice(0, 30)));
        } else {
            localStorage.removeItem(STORAGE_DEBUG_CLIENTS_KEY);
        }
        if (!enabled) {
            writeLocalQueue([]);
            const native = window.StacjaNative;
            if (native && native.isNative && typeof native.clearNativeLogs === 'function') {
                native.clearNativeLogs().catch(function() {});
            }
        }
    } catch (e) {}
}

function getActiveTrainFromStorage() {
    if (_activeTrainNumber) return _activeTrainNumber;
    try {
        const raw = localStorage.getItem('SA_ACTIVE_DUTY_V1');
        if (!raw) return '';
        const duty = JSON.parse(raw);
        return String((duty && (duty.trainNumber || duty.trainKey)) || '').trim().slice(0, 32);
    } catch (e) {
        return '';
    }
}

export async function flushBetaLogs(reason, forceImmediate) {
    if (_flushing) return false;
    if (!isBetaLogsEnabled()) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

    const now = Date.now();
    if (!forceImmediate && _lastFlushMs > 0 && (now - _lastFlushMs) < MIN_FLUSH_GAP_MS) {
        return false;
    }

    const clientId = getClientId();
    if (!clientId) return false;

    _flushing = true;
    try {
        const native = window.StacjaNative;
        const isNative = Boolean(native && native.isNative);
        let nativeEntries = [];
        let nativeCountTaken = 0;
        let androidSdk = 0;
        let deviceModel = 'Web Browser';

        let lastAckedNativeTs = 0;
        try {
            lastAckedNativeTs = parseInt(localStorage.getItem(STORAGE_LAST_NATIVE_ACK_TS_KEY) || '0', 10) || 0;
        } catch (e) {}

        if (isNative && typeof native.peekNativeLogs === 'function') {
            try {
                const res = await native.peekNativeLogs(80);
                if (res && Array.isArray(res.entries)) {
                    nativeCountTaken = Number(res.count || res.entries.length || 0);
                    nativeEntries = res.entries.filter(function(item) {
                        if (!item || typeof item !== 'object') return false;
                        const ts = Number(item.t) || 0;
                        return ts === 0 || ts > lastAckedNativeTs;
                    });
                }
                if (res && typeof res.androidSdk === 'number') androidSdk = res.androidSdk;
                if (res && res.deviceModel) deviceModel = String(res.deviceModel).slice(0, 80);
            } catch (e) {}
        }

        const localQueue = readLocalQueue();
        const jsSpace = Math.max(0, MAX_BATCH_EVENTS - nativeEntries.length);
        const jsEntries = localQueue.slice(0, jsSpace);
        const jsCountTaken = jsEntries.length;

        if (nativeEntries.length === 0 && jsEntries.length === 0) {
            if (isNative && nativeCountTaken > 0 && typeof native.ackNativeLogs === 'function') {
                await native.ackNativeLogs(nativeCountTaken).catch(function() {});
            }
            return false;
        }

        const minRank = LEVEL_RANK[getEffectiveMinLevel()] || 1;
        const seenDedup = new Set();
        const merged = nativeEntries.concat(jsEntries)
            .filter(function(item) {
                if (!item || typeof item !== 'object') return false;
                const r = LEVEL_RANK[sanitizeLevel(item.l)] || 1;
                if (r < minRank) return false;
                const dk = String(item.t || 0) + '|' + String(item.s || '') + '|' + String(item.c || '') + '|' + String(item.e || '');
                if (seenDedup.has(dk)) return false;
                seenDedup.add(dk);
                return true;
            })
            .sort(function(a, b) { return (Number(a.t) || 0) - (Number(b.t) || 0); });

        // Jeśli wszystko odfiltrowano przez minLevel, potwierdź i wyczyść kolejki lokalne
        if (merged.length === 0) {
            if (jsCountTaken > 0) writeLocalQueue(localQueue.slice(jsCountTaken));
            if (isNative && nativeCountTaken > 0 && typeof native.ackNativeLogs === 'function') {
                await native.ackNativeLogs(nativeCountTaken).catch(function() {});
            }
            return false;
        }

        // Dopasuj rozmiar JSON do limitu reguł Firestore (< 58 KB)
        const finalEntries = [];
        let approxLen = 2;
        for (let i = 0; i < merged.length && finalEntries.length < MAX_BATCH_EVENTS; i++) {
            const s = JSON.stringify(merged[i]);
            if (approxLen + s.length + 1 > MAX_JSON_CHARS) break;
            finalEntries.push(merged[i]);
            approxLen += s.length + 1;
        }
        if (finalEntries.length === 0) return false;

        let maxRank = 1;
        let maxLevel = 'info';
        let errorCount = 0;
        const catSet = new Set();
        let startedAt = Number(finalEntries[0].t) || now;
        let endedAt = startedAt;

        for (let i = 0; i < finalEntries.length; i++) {
            const it = finalEntries[i];
            const lvl = sanitizeLevel(it.l);
            const r = LEVEL_RANK[lvl] || 1;
            if (r > maxRank) {
                maxRank = r;
                maxLevel = lvl;
            }
            if (r >= 3) errorCount++;
            catSet.add(sanitizeCategory(it.c));
            const tVal = Number(it.t) || now;
            if (tVal < startedAt) startedAt = tVal;
            if (tVal > endedAt) endedAt = tVal;
        }

        const payload = {
            clientId: clientId,
            sessionId: SESSION_ID,
            appVersion: String(window.APP_VERSION || 'v1.0.7-BETA').slice(0, 32),
            appBuild: Math.max(1, parseInt(window.APP_BUILD || '1', 10) || 1),
            nativeVersionCode: Math.max(1, parseInt(window.NATIVE_VERSION_CODE || '1', 10) || 1),
            platform: isNative ? 'android' : 'web',
            androidSdk: Math.max(0, Math.min(99, parseInt(androidSdk, 10) || 0)),
            deviceModel: String(deviceModel || 'Web Browser').slice(0, 80),
            trainNumber: getActiveTrainFromStorage(),
            flushReason: String(reason || 'periodic').slice(0, 32),
            maxLevel: maxLevel,
            eventCount: finalEntries.length,
            errorCount: errorCount,
            categories: Array.from(catSet).slice(0, 10),
            startedAt: startedAt,
            endedAt: endedAt,
            createdAt: serverTimestamp(),
            expiresAt: Timestamp.fromMillis(now + RETENTION_DAYS * 24 * 60 * 60 * 1000),
            entriesJson: JSON.stringify(finalEntries)
        };

        await addDoc(collection(stacjaDb, 'beta_logs'), payload);
        _lastFlushMs = Date.now();

        if (nativeEntries.length > 0) {
            let maxNativeTs = lastAckedNativeTs;
            for (let i = 0; i < nativeEntries.length; i++) {
                const nt = Number(nativeEntries[i] && nativeEntries[i].t) || 0;
                if (nt > maxNativeTs) maxNativeTs = nt;
            }
            if (maxNativeTs > lastAckedNativeTs) {
                try { localStorage.setItem(STORAGE_LAST_NATIVE_ACK_TS_KEY, String(maxNativeTs)); } catch (e) {}
            }
        }

        if (jsCountTaken > 0) {
            writeLocalQueue(readLocalQueue().slice(jsCountTaken));
        }
        if (isNative && nativeCountTaken > 0 && typeof native.ackNativeLogs === 'function') {
            await native.ackNativeLogs(nativeCountTaken).catch(function() {});
        }
        return true;
    } catch (e) {
        // Nie usuwaj kolejek — wyślemy ponownie przy kolejnej okazji (offline-safe)
        console.warn('[StacjaAlert BetaLog] Błąd wysyłki paczki logów:', e);
        return false;
    } finally {
        _flushing = false;
    }
}

export function initBetaLogger() {
    if (_initialized || typeof window === 'undefined') return;
    _initialized = true;

    window.addEventListener('error', function(ev) {
        logBetaEvent('error', 'app', 'js_error', {
            msg: String((ev && ev.message) || 'Unknown error').slice(0, 220),
            src: String((ev && ev.filename) || '').split('/').pop().slice(0, 60),
            line: ev && ev.lineno ? ev.lineno : 0,
            col: ev && ev.colno ? ev.colno : 0
        });
    });

    window.addEventListener('unhandledrejection', function(ev) {
        const r = ev && ev.reason;
        const msg = (r && r.message) ? r.message : String(r || 'Unhandled rejection');
        logBetaEvent('error', 'app', 'promise_rejection', {
            msg: String(msg).slice(0, 240)
        });
    });

    window.addEventListener('online', function() {
        logBetaEvent('info', 'net', 'online');
        scheduleDebouncedFlush(4000);
    });

    window.addEventListener('offline', function() {
        logBetaEvent('warn', 'net', 'offline');
    });

    const startPeriodicTimer = function() {
        if (_intervalTimer) {
            clearInterval(_intervalTimer);
            _intervalTimer = null;
        }
        if (typeof document !== 'undefined' && document.hidden) return;
        _intervalTimer = setInterval(function() {
            if (typeof document !== 'undefined' && document.hidden) return;
            flushBetaLogs('periodic', false);
        }, FLUSH_INTERVAL_MS);
    };

    if (typeof document !== 'undefined') {
        let _bgSinceMs = 0;
        document.addEventListener('visibilitychange', function() {
            if (document.visibilityState === 'visible') {
                const bgSec = _bgSinceMs > 0 ? Math.round((Date.now() - _bgSinceMs) / 1000) : 0;
                _bgSinceMs = 0;
                if (bgSec >= 5) {
                    logBetaEvent('info', 'app', 'app_foreground', { bgSec: bgSec });
                }
                startPeriodicTimer();
                scheduleDebouncedFlush(3500);
            } else {
                _bgSinceMs = Date.now();
                logBetaEvent('info', 'app', 'app_background', {});
                if (_intervalTimer) {
                    clearInterval(_intervalTimer);
                    _intervalTimer = null;
                }
            }
        });
    }

    // Snapshot uprawnień i boot aplikacji
    setTimeout(async function() {
        const native = window.StacjaNative;
        const bootData = {
            ver: String(window.APP_VERSION || '?'),
            build: String(window.APP_BUILD || '?'),
            nat: String(window.NATIVE_VERSION_CODE || '?'),
            online: typeof navigator !== 'undefined' ? Boolean(navigator.onLine) : true
        };
        if (native && native.isNative && typeof native.getPermissionsStatus === 'function') {
            try {
                const p = await native.getPermissionsStatus();
                if (p) {
                    bootData.fine = Boolean(p.locationFine);
                    bootData.bgLoc = Boolean(p.locationBackground);
                    bootData.notif = Boolean(p.notifications);
                    bootData.batt = Boolean(p.ignoringBatteryOptimizations);
                    bootData.dnd = Boolean(p.dndAccess);
                }
            } catch (e) {}
        }
        logBetaEvent('info', 'app', 'app_boot', bootData);
        flushBetaLogs('boot', true);
    }, 4500);

    startPeriodicTimer();
}

const api = {
    init: initBetaLogger,
    log: logBetaEvent,
    flush: flushBetaLogs,
    applyConfig: applyBetaLogsConfig,
    setActiveTrainNumber: setActiveTrainNumber,
    isEnabled: isBetaLogsEnabled
};

if (typeof window !== 'undefined') {
    window.StacjaBetaLog = api;
    initBetaLogger();
}
