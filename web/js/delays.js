import { delayDb } from '../firebase-config.js';
import { doc, getDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ============================================================================
// SERWIS OBSŁUGI OPÓŹNIEŃ POCIĄGÓW (train-delay-ic)
// ============================================================================

// Domyślny cykl aktualizacji bazy opóźnień w chmurze przez skrypt PLK-API_DELAY (10 minut)
const DEFAULT_SCRIPT_CYCLE_MS = 10 * 60 * 1000; // 600 000 ms = 10 minut
// Domyślny maksymalny czas ważności paczki LIVE (25 minut)
const DEFAULT_MAX_SUMMARY_AGE_MS = 25 * 60 * 1000; // 25 minut (ochrona przed wyświetlaniem starych opóźnień jako LIVE)
// Minimalny bufor ponowienia między kolejnymi próbami pobrania po wygaśnięciu cyklu (30 sekund)
const RETRY_BACKOFF_MS = 30 * 1000;     // 30 sekund
// Opóźnienie pierwszej próby pobrania po wygaśnięciu ważności paczki (30 sekund)
export const DELAY_POLL_AFTER_EXPIRE_MS = 30 * 1000;
// Klucz pamięci podręcznej sesji w sessionStorage dla ochrony przed odświeżaniem strony
const SESSION_CACHE_KEY = 'AKB_DELAYS_SUMMARY_CACHE_V2';

// Śledzenie aktywnej synchronizacji i błędów połączenia z bazą train-delay-ic
let _lastDelayConnectionError = false;
let _activeDelayFetchCount = 0;

export function czyBladPolaczeniaOpoznien() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    return _lastDelayConnectionError;
}

export function czyTrwaSynchronizacjaOpoznien() {
    return _activeDelayFetchCount > 0;
}

/**
 * Zwraca czas życia (cykl) pakietu opóźnień w ms skonfigurowany w settings.html
 * @returns {number}
 */
export function getScriptCycleMs() {
    try {
        const raw = localStorage.getItem('AKB_CFG_DELAYS_CYCLE_MIN');
        const mins = parseInt(raw || '', 10);
        if (!isNaN(mins) && mins >= 1 && mins <= 120) {
            return mins * 60 * 1000;
        }
    } catch (e) {}
    return DEFAULT_SCRIPT_CYCLE_MS;
}

/**
 * Zwraca maksymalny czas ważności paczki LIVE w ms skonfigurowany w settings.html
 * @returns {number}
 */
export function getMaxSummaryAgeMs() {
    const cycleMs = getScriptCycleMs();
    try {
        const raw = localStorage.getItem('AKB_CFG_DELAYS_MAX_AGE_MIN');
        const mins = parseInt(raw || '', 10);
        if (!isNaN(mins) && mins >= 2 && mins <= 240) {
            return Math.max(cycleMs, mins * 60 * 1000);
        }
    } catch (e) {}
    return Math.max(cycleMs, DEFAULT_MAX_SUMMARY_AGE_MS);
}

let _cachedSummaryMap = null;
let _cachedSummaryMeta = null;
let _cachedSummaryTimestamp = 0;
let _cachedSummaryNextFetchAt = 0;
const _cachedLiveTrains = new Map(); // key: docId, value: { data, timestamp, nextFetchAt }
const FIRESTORE_FETCH_TIMEOUT_MS = 6000;
const FIRESTORE_REST_TIMEOUT_MS = 4500;

/**
 * Zabezpiecza zapytanie Firestore przed zawieszeniem na uśpionym gnieździe sieciowym po wybudzeniu PWA
 */
function _withTimeout(promise, ms = FIRESTORE_FETCH_TIMEOUT_MS, label = 'Firestore') {
    let timerId = null;
    const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error(label + ' timeout after ' + ms + 'ms')), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
        if (timerId) clearTimeout(timerId);
    });
}

function _decodeFirestoreValue(val) {
    if (!val || typeof val !== 'object') return null;
    if ('nullValue' in val) return null;
    if ('booleanValue' in val) return Boolean(val.booleanValue);
    if ('integerValue' in val) return parseInt(val.integerValue, 10);
    if ('doubleValue' in val) return Number(val.doubleValue);
    if ('stringValue' in val) return String(val.stringValue);
    if ('timestampValue' in val) return String(val.timestampValue);
    if ('arrayValue' in val) {
        const arr = (val.arrayValue && Array.isArray(val.arrayValue.values)) ? val.arrayValue.values : [];
        return arr.map(_decodeFirestoreValue);
    }
    if ('mapValue' in val) {
        return _decodeFirestoreFields((val.mapValue && val.mapValue.fields) ? val.mapValue.fields : {});
    }
    return null;
}

function _decodeFirestoreFields(fields) {
    const out = {};
    if (!fields || typeof fields !== 'object') return out;
    Object.keys(fields).forEach(function(k) {
        out[k] = _decodeFirestoreValue(fields[k]);
    });
    return out;
}

/**
 * Bezstanowe pobranie dokumentu przez Firestore REST API (omija uśpione/zawieszone połączenie WebChannel po wybudzeniu PWA),
 * z bezpiecznym fallbackiem do SDK getDoc.
 */
async function _fetchDelayDocFast(collectionName, docId, preferRest = true) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Offline');
    }

    const opts = (delayDb && delayDb.app && delayDb.app.options) ? delayDb.app.options : null;
    const projectId = opts && opts.projectId ? opts.projectId : '';
    const apiKey = opts && opts.apiKey ? opts.apiKey : '';

    if (preferRest && typeof fetch === 'function' && projectId && apiKey) {
        const url = 'https://firestore.googleapis.com/v1/projects/' +
            encodeURIComponent(projectId) +
            '/databases/(default)/documents/' +
            encodeURIComponent(collectionName) + '/' +
            encodeURIComponent(docId) +
            '?key=' + encodeURIComponent(apiKey);

        const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timerId = controller ? setTimeout(() => controller.abort(), FIRESTORE_REST_TIMEOUT_MS) : null;

        try {
            const resp = await fetch(url, {
                method: 'GET',
                cache: 'no-store',
                signal: controller ? controller.signal : undefined
            });
            if (resp.status === 404) {
                _lastDelayConnectionError = false;
                return { exists: false, data: null };
            }
            if (resp.ok) {
                const json = await resp.json();
                _lastDelayConnectionError = false;
                return { exists: true, data: _decodeFirestoreFields(json && json.fields ? json.fields : {}) };
            }
        } catch (restErr) {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                _lastDelayConnectionError = true;
                throw restErr;
            }
            // W razie błędu sieci / timeoutu REST nie wisimy kolejnych sekund na uśpionym WebChannel SDK
            if (restErr && (restErr.name === 'TypeError' || restErr.name === 'AbortError')) {
                _lastDelayConnectionError = true;
                throw restErr;
            }
        } finally {
            if (timerId) clearTimeout(timerId);
        }
    }

    const snap = await _withTimeout(
        getDoc(doc(delayDb, collectionName, docId)),
        FIRESTORE_FETCH_TIMEOUT_MS,
        collectionName + '/' + docId
    );
    _lastDelayConnectionError = false;
    return {
        exists: snap.exists(),
        data: snap.exists() ? snap.data() : null
    };
}

function _isLiveTrainEntryFresh(entry) {
    if (!entry || !entry.data) return false;
    const entryGen = entry.data.generatedAt || entry.data.lastUpdated || '';
    const summaryGen = (_cachedSummaryMeta && _cachedSummaryMeta.generatedAt) ? _cachedSummaryMeta.generatedAt : '';
    if (summaryGen) {
        const sMs = new Date(summaryGen).getTime() || 0;
        const eMs = entryGen ? (new Date(entryGen).getTime() || 0) : (entry.timestamp || 0);
        if (sMs > eMs) return false;
    }
    return _isCacheEntryFresh(entryGen || summaryGen || null, entry.timestamp, false);
}

/**
 * Bezpieczne kodowanie encji HTML
 */
function escapeHTML(str) {
    if (!str && str !== 0) return '';
    return String(str).replace(/[&<>'"]/g, function(tag) {
        return ({
            '&': '&' + 'amp;',
            '<': '&' + 'lt;',
            '>': '&' + 'gt;',
            "'": '&' + '#39;',
            '"': '&' + 'quot;'
        }[tag] || tag);
    });
}

/**
 * Zwraca dzisiejszą datę operacyjną w strefie czasowej Polski (YYYY-MM-DD)
 */
export function getDzisiejszaDataOperacyjna() {
    try {
        const d = new Date();
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return year + '-' + month + '-' + day;
    } catch (e) {
        return new Date().toISOString().slice(0, 10);
    }
}

/**
 * Wyciąga datę operacyjną YYYY-MM-DD z identyfikatora dokumentu (np. "61170_2026-11-10") lub pola operatingDate
 */
function _extractOperatingDateFromId(idStr, fallbackDate = '') {
    if (idStr) {
        const m = String(idStr).trim().match(/(\d{4}-\d{2}-\d{2})$/);
        if (m && m[1]) return m[1];
    }
    return fallbackDate ? String(fallbackDate).trim() : '';
}

/**
 * Zwraca parzysty/nieparzysty odpowiednik numeru pociągu (2n <-> 2n+1), np. 5620 <-> 5621
 */
export function pobierzParzystyOdpowiednikNumeru(nrStr) {
    if (!nrStr) return '';
    const clean = String(nrStr).trim().split('/')[0];
    if (!/^\d{3,6}$/.test(clean)) return '';
    const n = parseInt(clean, 10);
    if (isNaN(n)) return '';
    const alt = (n % 2 === 0) ? (n + 1) : (n - 1);
    return String(alt);
}

/**
 * Sprawdza, czy wpis w delays_summary/current jest zaszłością z poprzednich dób (np. pociąg z odcinkiem ZKA,
 * gdzie PKP PLK nie potwierdziło części stacji i pozostawiło rekord sprzed 1-2 dni jako InProgress)
 */
function _isZombieSummaryEntry(t, todayStr) {
    if (!t || !t.trainNumber) return true;
    const opDate = _extractOperatingDateFromId(t.id, t.operatingDate);
    if (!opDate || opDate === todayStr) return false;

    const now = new Date();
    const yest = new Date(now.getTime());
    yest.setDate(yest.getDate() - 1);
    const yesterdayStr = yest.getFullYear() + '-' + String(yest.getMonth() + 1).padStart(2, '0') + '-' + String(yest.getDate()).padStart(2, '0');

    // Rekordy sprzed 2 lub więcej dni (np. 2026-11-10 gdy dziś 2026-11-12) są zawsze historyczne
    if (opDate !== yesterdayStr) return true;

    // Dla pociągów z wczorajszą datą: po godzinie 12:00 w południe żaden krajowy pociąg nocny z wczoraj nie jest już w trasie
    if (now.getHours() >= 12) return true;

    const route = String(t.routeSummary || '').trim();
    const lastSt = String(t.lastStation || '').trim().toLowerCase();
    const nextSt = String(t.nextStation || '').trim().toLowerCase();
    if (route.includes('->')) {
        const parts = route.split('->').map(function(s) { return s.trim().toLowerCase(); });
        const originSt = parts[0] || '';
        const destSt = parts[parts.length - 1] || '';
        // Jeśli ostatnia potwierdzona stacja to już stacja docelowa relacji, pociąg zakończył bieg
        if (destSt && lastSt && destSt === lastSt) return true;
        // Jeśli następna stacja wskazuje z powrotem na stację początkową (efekt niepotwierdzonego odcinka początkowego ZKA)
        if (originSt && nextSt && originSt === nextSt && lastSt) return true;
    }

    return false;
}

/**
 * Sprawdza, czy odpytywanie bazy opóźnień train-delay-ic zostało globalnie wyłączone w Ustawieniach
 * @returns {boolean}
 */
export function czyOpoznieniaWylaczone() {
    try {
        return localStorage.getItem('AKB_CFG_DELAYS_DISABLED') === 'true';
    } catch (e) {
        return false;
    }
}

/**
 * Oblicza dokładny znacznik czasu kolejnego pobrania z bazy w oparciu o pole generatedAt skryptu
 * @param {string} generatedAtStr - data i godzina wygenerowania paczki przez skrypt (ISO string)
 * @returns {number} timestamp w ms, przed którym nie należy pytać Firestore
 */
function _calculateNextFetchTimestamp(generatedAtStr) {
    const now = Date.now();
    let genMs = 0;
    if (generatedAtStr) {
        try {
            genMs = new Date(generatedAtStr).getTime();
        } catch (e) {}
    }

    if (!isNaN(genMs) && genMs > 0) {
        const expectedNextSync = genMs + getScriptCycleMs();
        const firstPollAt = expectedNextSync + DELAY_POLL_AFTER_EXPIRE_MS;
        // Kolejne automatyczne pobranie z bazy następuje dopiero po 30 sekundach od wygaśnięcia paczki
        if (firstPollAt > now) {
            return firstPollAt;
        }
        return now + RETRY_BACKOFF_MS;
    }

    // Bezpieczny fallback przy braku lub uszkodzonym polu generatedAt
    return now + RETRY_BACKOFF_MS;
}

/**
 * Dynamicznie sprawdza świeżość wpisu cache na podstawie aktualnego cyklu getScriptCycleMs()
 * oraz czasu ostatniego pobrania (RETRY_BACKOFF_MS).
 */
function _isCacheEntryFresh(genAtStr, cachedAtMs, isStale = false) {
    const now = Date.now();
    if (isStale) {
        return Boolean(cachedAtMs && (now - cachedAtMs < RETRY_BACKOFF_MS));
    }
    let genMs = 0;
    if (genAtStr) {
        try { genMs = new Date(genAtStr).getTime(); } catch (e) {}
    }
    if (!isNaN(genMs) && genMs > 0) {
        if (genMs + getScriptCycleMs() > now) {
            return true;
        }
    }
    return Boolean(cachedAtMs && (now - cachedAtMs < RETRY_BACKOFF_MS));
}

function _putTrainInSummaryMap(delaysMap, trainObj, todayStr) {
    if (!delaysMap || !trainObj || !trainObj.trainNumber) return;
    const key = String(trainObj.trainNumber).trim();
    if (!key) return;

    const existing = delaysMap.get(key);
    const existingIsExact = Boolean(existing && String(existing.trainNumber).trim() === key);
    if (!existing || !existingIsExact || (existing.operatingDate !== todayStr && trainObj.operatingDate === todayStr)) {
        delaysMap.set(key, trainObj);
    }

    const explicitAlt = trainObj.explicitAltTrainNumber ? String(trainObj.explicitAltTrainNumber).trim() : '';
    if (explicitAlt && explicitAlt !== key) {
        const exAlt = delaysMap.get(explicitAlt);
        const exAltIsPrimary = Boolean(exAlt && String(exAlt.trainNumber).trim() === explicitAlt);
        const exAltIsExplicit = Boolean(exAlt && exAlt.explicitAltTrainNumber && String(exAlt.explicitAltTrainNumber).trim() === explicitAlt);
        if (!exAlt || (!exAltIsPrimary && (!exAltIsExplicit || (exAlt.operatingDate !== todayStr && trainObj.operatingDate === todayStr)))) {
            delaysMap.set(explicitAlt, trainObj);
        }
    }

    const parityAlt = trainObj.altTrainNumber ? String(trainObj.altTrainNumber).trim() : pobierzParzystyOdpowiednikNumeru(key);
    if (parityAlt && parityAlt !== key && parityAlt !== explicitAlt && !delaysMap.has(parityAlt)) {
        delaysMap.set(parityAlt, trainObj);
    }
}

/**
 * Odczytuje bufor podsumowania opóźnień z pamięci sesji (ochrona przed odświeżaniem F5 / przejściami między podstronami)
 */
function _loadSummaryFromSessionStorage() {
    try {
        const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.meta && parsed.trains && Array.isArray(parsed.trains)) {
            // Weryfikacja czy paczka w sessionStorage nie jest przeterminowana (skrypt nieaktywny)
            const now = Date.now();
            let genMs = 0;
            if (parsed.meta.generatedAt) {
                try { genMs = new Date(parsed.meta.generatedAt).getTime(); } catch (e) {}
            }
            if (!genMs || isNaN(genMs) || (now - genMs > getMaxSummaryAgeMs())) {
                sessionStorage.removeItem(SESSION_CACHE_KEY);
                return null;
            }

            const todayStr = getDzisiejszaDataOperacyjna();
            const delaysMap = new Map();
            parsed.trains.forEach(t => {
                if (t && t.trainNumber && !_isZombieSummaryEntry(t, todayStr)) {
                    _putTrainInSummaryMap(delaysMap, t, todayStr);
                }
            });
            return {
                map: delaysMap,
                meta: parsed.meta,
                nextFetchAt: parsed.nextFetchAt || 0
            };
        }
    } catch (e) {}
    return null;
}

/**
 * Synchronicznie zwraca aktywny wpis InProgress z pamięci podręcznej (RAM lub sessionStorage)
 * dla podanego numeru pociągu, jeśli pakiet LIVE nie jest przeterminowany.
 * @param {string|number} trainNumber
 * @param {Object} [options={}]
 * @param {boolean} [options.allowParityFallback=true] - czy dopuścić dopasowanie przez wyliczony odpowiednik parzysty/nieparzysty (gdy brak jawnego altTrainNumber)
 * @returns {Object|null}
 */
export function pobierzAktywnyKursZCache(trainNumber, options = {}) {
    if (!trainNumber || czyOpoznieniaWylaczone()) return null;
    const nr = String(trainNumber).trim();
    if (!nr) return null;

    let map = null;
    if (_cachedSummaryMap && _cachedSummaryMeta && !_cachedSummaryMeta.isStale) {
        let genMs = 0;
        if (_cachedSummaryMeta.generatedAt) {
            try { genMs = new Date(_cachedSummaryMeta.generatedAt).getTime(); } catch (e) {}
        }
        if (genMs && !isNaN(genMs) && (Date.now() - genMs <= getMaxSummaryAgeMs())) {
            map = _cachedSummaryMap;
        }
    }
    if (!map) {
        const sessionCached = _loadSummaryFromSessionStorage();
        if (sessionCached && sessionCached.map && sessionCached.meta && !sessionCached.meta.isStale) {
            _cachedSummaryMap = sessionCached.map;
            _cachedSummaryMeta = sessionCached.meta;
            _cachedSummaryNextFetchAt = _calculateNextFetchTimestamp(sessionCached.meta.generatedAt || '');
            _cachedSummaryTimestamp = sessionCached.meta.timestamp || Date.now();
            map = sessionCached.map;
        }
    }
    if (!map) return null;

    const allowParityFallback = options.allowParityFallback !== false;
    const altNr = pobierzParzystyOdpowiednikNumeru(nr);
    const entry = map.get(nr) || (allowParityFallback && altNr ? map.get(altNr) : null) || null;
    if (!entry) return null;

    const entryNr = String(entry.trainNumber || '').trim();
    const entryExplicitAlt = entry.explicitAltTrainNumber ? String(entry.explicitAltTrainNumber).trim() : '';
    const isExactOrExplicitAlt = (entryNr === nr) || (entryExplicitAlt !== '' && entryExplicitAlt === nr);
    if (!isExactOrExplicitAlt && !allowParityFallback) {
        return null;
    }

    const todayStr = getDzisiejszaDataOperacyjna();
    if (_isZombieSummaryEntry(entry, todayStr)) return null;

    return entry;
}

/**
 * Zapisuje bufor podsumowania opóźnień do pamięci sesji
 */
function _saveSummaryToSessionStorage(trainsArr, meta, nextFetchAt) {
    try {
        const payload = {
            trains: trainsArr,
            meta: meta,
            nextFetchAt: nextFetchAt
        };
        sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(payload));
    } catch (e) {}
}

/**
 * Pobiera szybką zbiorczą mapę opóźnień z dokumentu delays_summary/current
 * (Synchronizacja inteligentna: uwzględnia godzinę aktualizacji bazy przez skrypt i odpytuje zgodnie z cyklem)
 * @param {Object} options
 * @param {boolean} options.force - wymuszenie pobrania świeżych danych (ominięcie cache)
 * @returns {Promise<{map: Map<string, Object>, meta: Object}>}
 */
export async function pobierzSzybkieOpoznienia(options = {}) {
    if (czyOpoznieniaWylaczone()) {
        return {
            map: new Map(),
            meta: null
        };
    }

    const force = options.force === true;
    const now = Date.now();

    // 1. Sprawdzenie pamięci podręcznej w pamięci RAM
    if (!force && _cachedSummaryMap && _isCacheEntryFresh(_cachedSummaryMeta ? _cachedSummaryMeta.generatedAt : '', _cachedSummaryTimestamp, _cachedSummaryMeta ? _cachedSummaryMeta.isStale : false)) {
        return {
            map: _cachedSummaryMap,
            meta: _cachedSummaryMeta
        };
    }

    // 2. Sprawdzenie pamięci podręcznej w sessionStorage (ochrona przed odświeżaniem strony F5)
    if (!force) {
        const sessionCached = _loadSummaryFromSessionStorage();
        if (sessionCached && _isCacheEntryFresh(sessionCached.meta ? sessionCached.meta.generatedAt : '', sessionCached.meta ? sessionCached.meta.timestamp : 0, sessionCached.meta ? sessionCached.meta.isStale : false)) {
            _cachedSummaryMap = sessionCached.map;
            _cachedSummaryMeta = sessionCached.meta;
            _cachedSummaryNextFetchAt = _calculateNextFetchTimestamp(sessionCached.meta ? sessionCached.meta.generatedAt : '');
            _cachedSummaryTimestamp = sessionCached.meta ? sessionCached.meta.timestamp : now;
            return {
                map: _cachedSummaryMap,
                meta: _cachedSummaryMeta
            };
        }
    }

    _activeDelayFetchCount++;
    try {
        const resDoc = await _fetchDelayDocFast('delays_summary', 'current', true);
        if (!resDoc.exists || !resDoc.data) {
            return {
                map: _cachedSummaryMap || new Map(),
                meta: _cachedSummaryMeta || null,
                fetchError: false
            };
        }

        const data = resDoc.data;
        const generatedAtStr = data.generatedAt || '';
        let genMs = 0;
        if (generatedAtStr) {
            try { genMs = new Date(generatedAtStr).getTime(); } catch (e) {}
        }

        // KRYTYCZNA OCHRONA PRZED ANOMALIĄ:
        // Jeśli skrypt PLK-API_DELAY nie był uruchamiany i od generatedAt minęło > getMaxSummaryAgeMs() (25 min),
        // to dane w Firestore są przestarzałe. Nie serwujemy starych opóźnień jako aktualnych danych LIVE!
        const isStale = !genMs || isNaN(genMs) || ((now - genMs) > getMaxSummaryAgeMs());

        if (isStale) {
            const staleMeta = {
                generatedAt: generatedAtStr,
                isStale: true,
                staleAgeMinutes: genMs ? Math.round((now - genMs) / 60000) : null,
                inProgressCount: 0,
                delayedTrainsCount: 0,
                averageDelayMinutes: 0,
                cancelledTrains: [],
                cancelledTrainsCount: 0,
                networkStats: null,
                timestamp: now,
                nextFetchAt: now + RETRY_BACKOFF_MS
            };
            _cachedSummaryMap = new Map();
            _cachedSummaryMeta = staleMeta;
            _cachedSummaryTimestamp = now;
            _cachedSummaryNextFetchAt = now + RETRY_BACKOFF_MS;
            sessionStorage.removeItem(SESSION_CACHE_KEY);

            return {
                map: _cachedSummaryMap,
                meta: staleMeta
            };
        }

        const todayStr = getDzisiejszaDataOperacyjna();
        const delaysMap = new Map();
        const normalizedTrains = [];

        const trainsArr = Array.isArray(data.trains) ? data.trains : [];
        trainsArr.forEach(function(t) {
            if (t && t.trainNumber && !_isZombieSummaryEntry(t, todayStr)) {
                const key = String(t.trainNumber).trim();
                const explicitAltKey = t.altTrainNumber ? String(t.altTrainNumber).trim() : '';
                const altKey = explicitAltKey || pobierzParzystyOdpowiednikNumeru(key);
                const opDate = _extractOperatingDateFromId(t.id, t.operatingDate);
                const curDelay = (t.currentDelayMinutes !== null && t.currentDelayMinutes !== undefined) 
                    ? parseInt(t.currentDelayMinutes, 10) 
                    : null;
                const maxDelay = (t.maxDelayMinutes !== null && t.maxDelayMinutes !== undefined) 
                    ? parseInt(t.maxDelayMinutes, 10) 
                    : null;

                const trainObj = {
                    id: t.id || '',
                    plkId: t.plkId || '',
                    trainNumber: key,
                    altTrainNumber: altKey || '',
                    explicitAltTrainNumber: explicitAltKey || '',
                    trainName: normalizujNazwePociaguPlk(t.trainName),
                    operatingDate: opDate,
                    routeSummary: t.routeSummary || '',
                    currentDelayMinutes: isNaN(curDelay) ? 0 : curDelay,
                    maxDelayMinutes: isNaN(maxDelay) ? 0 : maxDelay,
                    lastStation: normalizujNazweStacjiPlk(null, t.lastStation),
                    nextStation: normalizujNazweStacjiPlk(null, t.nextStation),
                    progress: t.progress || '',
                    hasDetour: t.hasDetour === true,
                    extraStopsCount: Number(t.extraStopsCount || 0),
                    cancelledStopsCount: Number(t.cancelledStopsCount || 0)
                };

                _putTrainInSummaryMap(delaysMap, trainObj, todayStr);
                normalizedTrains.push(trainObj);
            }
        });

        // Wyznaczenie ważności paczki: kolejne pobranie nastąpi dopiero po 10 minutach od generatedAt skryptu
        const nextFetchAt = _calculateNextFetchTimestamp(data.generatedAt);

        const cancelledTrainsList = Array.isArray(data.cancelledTrains) ? data.cancelledTrains : [];

        _cachedSummaryMap = delaysMap;
        _cachedSummaryMeta = {
            generatedAt: data.generatedAt || '',
            isStale: false,
            inProgressCount: data.inProgressCount || trainsArr.length,
            delayedTrainsCount: data.delayedTrainsCount || 0,
            averageDelayMinutes: data.averageDelayMinutes || 0,
            cancelledTrains: cancelledTrainsList,
            cancelledTrainsCount: Number(data.cancelledTrainsCount || cancelledTrainsList.length),
            networkStats: (data.networkStats && typeof data.networkStats === 'object') ? data.networkStats : null,
            timestamp: now,
            nextFetchAt: nextFetchAt
        };
        _cachedSummaryTimestamp = now;
        _cachedSummaryNextFetchAt = nextFetchAt;

        _saveSummaryToSessionStorage(normalizedTrains, _cachedSummaryMeta, nextFetchAt);

        return {
            map: _cachedSummaryMap,
            meta: _cachedSummaryMeta
        };
    } catch (err) {
        console.warn('[DelaysService] Błąd pobierania delays_summary/current (tryb offline):', err);
        _lastDelayConnectionError = true;
        return {
            map: _cachedSummaryMap || new Map(),
            meta: _cachedSummaryMeta || null,
            fetchError: true
        };
    } finally {
        _activeDelayFetchCount = Math.max(0, _activeDelayFetchCount - 1);
    }
}

export const DELAY_CONTAINER_COUNT = 10;

const _CONTAINER_STATUS_MAP = {
    S: 'NotStarted',
    P: 'InProgress',
    C: 'Completed',
    X: 'Cancelled',
    Q: 'PartialCancelled'
};

// Zweryfikowany słownik kodów przyczyn utrudnień PKP PLK PDP (utr_xx)
const UTR_DISRUPTION_CODES = {
    utr_31: 'Na odcinku od stacji {stacja_poczatkowa} do stacji {stacja_koncowa} pociąg został odwołany. Wprowadzono komunikację zastępczą, godziny przyjazdu i odjazdu komunikacji mogą ulec zmianie.',
    utr_32: 'Na odcinku od stacji {stacja_poczatkowa} do stacji {stacja_koncowa} obowiązuje komunikacja zastępcza.',
    utr_37: 'Awaria elementów infrastruktury kolejowej',
    utr_38: 'Awaria sieci trakcyjnej',
    utr_40: 'Awaria taboru',
    utr_41: 'Awaria urządzeń energetycznych',
    utr_42: 'Awaria urządzeń sterowania ruchem kolejowym',
    utr_43: 'Brak zasilania sieci trakcyjnej',
    utr_45: 'Interwencja służb medycznych',
    utr_46: 'Interwencja służb porządkowych',
    utr_48: 'Kolizja ze zwierzętami',
    utr_50: 'Kradzież elementów infrastruktury kolejowej',
    utr_53: 'Oczekiwanie na skomunikowanie',
    utr_55: 'Ograniczenie prędkości pociągu',
    utr_56: 'Opóźnienie innego pociągu',
    utr_59: 'Sprawdzenie stanu technicznego taboru',
    utr_61: 'Trudne warunki atmosferyczne',
    utr_62: 'Usterka systemu łączności',
    utr_63: 'Utrudnienia w prowadzeniu ruchu',
    utr_66: 'Wydłużona kontrola graniczna',
    utr_67: 'Wydłużona obsługa przesyłek konduktorskich',
    utr_68: 'Wydłużone lokowanie pasażerów',
    utr_69: 'Oczekiwanie na obsługę',
    utr_70: 'Wydłużone przygotowanie wagonów do drogi',
    utr_71: 'Wypadek powodujący przerwę w ruchu pociągów'
};

function _isPlkStationPlaceholder(name) {
    if (!name && name !== 0) return true;
    const s = String(name).trim();
    if (!s) return true;
    return /\{[^}]*\}/.test(s);
}

function _hasPlkStationPlaceholder(text) {
    return /\{stacja_(?:poczatkowa|koncowa)\}/i.test(String(text || ''));
}

function _escapeRegexLiteral(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function _parseRouteEndpoints(routeSummary) {
    const raw = String(routeSummary || '').trim();
    if (!raw) return { fromStation: '', toStation: '' };
    const parts = raw.split(/\s*(?:->|\u2192|\u2013|\u2014)\s*/);
    if (parts.length < 2) return { fromStation: '', toStation: '' };
    const fromSt = String(parts[0] || '').trim();
    const toSt = String(parts[parts.length - 1] || '').trim();
    return {
        fromStation: _isPlkStationPlaceholder(fromSt) ? '' : fromSt,
        toStation: _isPlkStationPlaceholder(toSt) ? '' : toSt
    };
}

function _cleanUnresolvedPlkPlaceholders(text) {
    let out = String(text || '');
    if (!_hasPlkStationPlaceholder(out)) return out;
    out = out.replace(/Na\s+odcinku\s+od\s+stacji\s+\{stacja_poczatkowa\}\s+do\s+stacji\s+\{stacja_koncowa\}/gi, 'Na części trasy');
    out = out.replace(/od\s+stacji\s+\{stacja_poczatkowa\}\s+do\s+stacji\s+\{stacja_koncowa\}/gi, 'na części trasy');
    out = out.replace(/Na\s+odcinku\s+od\s+stacji\s+(.+?)\s+do\s+stacji\s+\{stacja_koncowa\}/gi, 'Od stacji $1 do stacji końcowej');
    out = out.replace(/od\s+stacji\s+(.+?)\s+do\s+stacji\s+\{stacja_koncowa\}/gi, 'od stacji $1 do stacji końcowej');
    out = out.replace(/Na\s+odcinku\s+od\s+stacji\s+\{stacja_poczatkowa\}\s+do\s+stacji\s+(.+?)(?=\s+(?:poci[ąa]g|obowi[ąa]zuje|wprowadzono)|[.,;]|$)/gi, 'Na odcinku do stacji $1');
    out = out.replace(/od\s+stacji\s+\{stacja_poczatkowa\}\s+do\s+stacji\s+/gi, 'do stacji ');
    out = out.replace(/\{stacja_poczatkowa\}/gi, 'stacji początkowej');
    out = out.replace(/\{stacja_koncowa\}/gi, 'stacji końcowej');
    return out.replace(/\s+/g, ' ').trim();
}

function _applyStationFallbackToDisruption(text, fallbackContext) {
    let resolved = String(text || '');
    if (!_hasPlkStationPlaceholder(resolved) || !fallbackContext || typeof fallbackContext !== 'object') {
        return resolved;
    }
    let fromSt = !_isPlkStationPlaceholder(fallbackContext.fromStation) ? String(fallbackContext.fromStation).trim() : '';
    let toSt = !_isPlkStationPlaceholder(fallbackContext.toStation) ? String(fallbackContext.toStation).trim() : '';

    if ((!fromSt || !toSt) && Array.isArray(fallbackContext.cancelledStations) && fallbackContext.cancelledStations.length > 0) {
        const validCanc = fallbackContext.cancelledStations.map(function(s) { return String(s || '').trim(); }).filter(function(s) { return !_isPlkStationPlaceholder(s); });
        if (validCanc.length > 0) {
            if (!fromSt) fromSt = validCanc[0];
            if (!toSt) toSt = validCanc[validCanc.length - 1];
        }
    }
    if ((!fromSt || !toSt) && fallbackContext.isFullCancelled && fallbackContext.routeSummary) {
        const ep = _parseRouteEndpoints(fallbackContext.routeSummary);
        if (!fromSt && ep.fromStation) fromSt = ep.fromStation;
        if (!toSt && ep.toStation) toSt = ep.toStation;
    }

    if (fromSt && /\{stacja_poczatkowa\}/i.test(resolved)) {
        const existingToMatch = resolved.match(/do\s+stacji\s+(.+?)(?=\s+(?:poci[ąa]g|obowi[ąa]zuje|wprowadzono)|[.,;]|$)/i);
        const existingTo = existingToMatch && existingToMatch[1] ? existingToMatch[1].trim() : '';
        if (!existingTo || _normalizeDelayStationName(existingTo) !== _normalizeDelayStationName(fromSt)) {
            resolved = resolved.replace(/\{stacja_poczatkowa\}/gi, fromSt);
        }
    }
    if (toSt && /\{stacja_koncowa\}/i.test(resolved)) {
        const existingFromMatch = resolved.match(/od\s+stacji\s+(.+?)\s+do\s+stacji/i);
        const existingFrom = existingFromMatch && existingFromMatch[1] ? existingFromMatch[1].trim() : '';
        if (!existingFrom || _normalizeDelayStationName(existingFrom) !== _normalizeDelayStationName(toSt)) {
            resolved = resolved.replace(/\{stacja_koncowa\}/gi, toSt);
        }
    }
    return resolved.replace(/\s+/g, ' ').trim();
}

function _expandUtrDisruptionCode(rawText, fallbackContext = null) {
    if (!rawText && rawText !== 0) return '';
    const cleaned = String(rawText).replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';

    const match = cleaned.match(/^(?:([^|]*)\|([^|]*)\|)?(utr_\d+)$/i);
    if (!match) {
        return _applyStationFallbackToDisruption(cleaned, fallbackContext);
    }

    const fromSt = match[1] ? match[1].trim() : '';
    const toSt = match[2] ? match[2].trim() : '';
    const code = match[3].toLowerCase();
    const mapped = UTR_DISRUPTION_CODES[code];

    if (mapped) {
        let resolved = mapped;
        if (fromSt && !_isPlkStationPlaceholder(fromSt)) {
            resolved = resolved.replace(/\{stacja_poczatkowa\}/gi, fromSt);
        }
        if (toSt && !_isPlkStationPlaceholder(toSt)) {
            resolved = resolved.replace(/\{stacja_koncowa\}/gi, toSt);
        }
        resolved = _applyStationFallbackToDisruption(resolved, fallbackContext);
        return resolved.replace(/\s+/g, ' ').trim();
    }

    if (fromSt && toSt && !_isPlkStationPlaceholder(fromSt) && !_isPlkStationPlaceholder(toSt)) {
        return 'Utrudnienie na odcinku ' + fromSt + ' \u2013 ' + toSt + ' (kod PLK: ' + code + ')';
    }
    return 'Utrudnienie PLK (kod: ' + code + ')';
}

function _resolvePlaceholderWithSibling(unresolvedText, resolvedPool) {
    if (!unresolvedText || !resolvedPool || resolvedPool.length === 0) return null;
    if (!_hasPlkStationPlaceholder(unresolvedText)) return unresolvedText;
    const parts = String(unresolvedText).split(/(\{stacja_poczatkowa\}|\{stacja_koncowa\})/gi);
    let pattern = '^';
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (!part) continue;
        if (/^\{stacja_(?:poczatkowa|koncowa)\}$/i.test(part)) {
            pattern += '[^\\{\\}]+?';
        } else {
            pattern += _escapeRegexLiteral(part);
        }
    }
    pattern += '$';
    let re = null;
    try {
        re = new RegExp(pattern, 'i');
    } catch (e) {
        return null;
    }
    for (let j = 0; j < resolvedPool.length; j++) {
        const cand = resolvedPool[j];
        if (cand && !_hasPlkStationPlaceholder(cand) && re.test(cand)) {
            return cand;
        }
    }
    return null;
}

function _inferEndpointsForPlaceholderDisruption(stations, affectedIdxs, uTxt, routeSummary) {
    let fromStation = '';
    let toStation = '';
    const hasStartPh = /\{stacja_poczatkowa\}/i.test(uTxt);
    const hasEndPh = /\{stacja_koncowa\}/i.test(uTxt);
    if (!hasStartPh && !hasEndPh) return { fromStation: '', toStation: '' };

    const stArr = Array.isArray(stations) ? stations : [];
    const aff = Array.isArray(affectedIdxs) ? affectedIdxs : [];
    const ep = _parseRouteEndpoints(routeSummary);

    if (hasStartPh) {
        const knownToMatch = uTxt.match(/do\s+stacji\s+(.+?)(?=\s+(?:poci[ąa]g|obowi[ąa]zuje|wprowadzono)|[.,;]|$)/i);
        const knownToNorm = (knownToMatch && knownToMatch[1] && !_isPlkStationPlaceholder(knownToMatch[1]))
            ? _normalizeDelayStationName(knownToMatch[1].replace(/[.,;:\s]+$/, ''))
            : '';

        let candFrom = '';
        if (aff.length > 0 && stArr.length > 0) {
            let firstUnconfPos = -1;
            for (let i = 0; i < aff.length; i++) {
                const s = stArr[aff[i]];
                if (s && s.isConfirmed !== true) {
                    firstUnconfPos = i;
                    break;
                }
            }
            if (firstUnconfPos > 0) {
                for (let j = firstUnconfPos - 1; j >= 0; j--) {
                    const s = stArr[aff[j]];
                    if (s && s.isConfirmed === true && !_isPlkStationPlaceholder(s.stationName)) {
                        candFrom = String(s.stationName).trim();
                        break;
                    }
                }
            }
            if (!candFrom) {
                const firstSt = stArr[aff[0]];
                if (firstSt && !_isPlkStationPlaceholder(firstSt.stationName)) {
                    candFrom = String(firstSt.stationName).trim();
                }
            }
        } else if (ep.fromStation) {
            candFrom = ep.fromStation;
        }
        if (candFrom && (!knownToNorm || _normalizeDelayStationName(candFrom) !== knownToNorm)) {
            fromStation = candFrom;
        }
    }

    if (hasEndPh) {
        const knownFromMatch = uTxt.match(/od\s+stacji\s+(.+?)\s+do\s+stacji/i);
        const knownFromNorm = (knownFromMatch && knownFromMatch[1] && !_isPlkStationPlaceholder(knownFromMatch[1]))
            ? _normalizeDelayStationName(knownFromMatch[1].replace(/[.,;:\s]+$/, ''))
            : '';

        let candTo = '';
        if (aff.length > 0 && stArr.length > 0) {
            const lastAffIdx = aff[aff.length - 1];
            const lastAffSt = stArr[lastAffIdx];
            if (lastAffIdx === stArr.length - 1) {
                if (lastAffSt && !_isPlkStationPlaceholder(lastAffSt.stationName)) {
                    candTo = String(lastAffSt.stationName).trim();
                }
            } else if (lastAffSt && lastAffSt.isConfirmed === true) {
                for (let k = lastAffIdx + 1; k < stArr.length; k++) {
                    if (stArr[k] && stArr[k].isConfirmed === true && !_isPlkStationPlaceholder(stArr[k].stationName)) {
                        candTo = String(stArr[k].stationName).trim();
                        break;
                    }
                }
                if (!candTo) {
                    const termSt = stArr[stArr.length - 1];
                    if (termSt && !_isPlkStationPlaceholder(termSt.stationName)) {
                        candTo = String(termSt.stationName).trim();
                    }
                }
            } else if (lastAffIdx >= 0 && lastAffIdx + 1 < stArr.length) {
                const nextSt = stArr[lastAffIdx + 1];
                if (nextSt && !_isPlkStationPlaceholder(nextSt.stationName)) {
                    candTo = String(nextSt.stationName).trim();
                }
            }
        } else if (ep.toStation) {
            candTo = ep.toStation;
        }
        if (candTo && (!knownFromNorm || _normalizeDelayStationName(candTo) !== knownFromNorm)) {
            toStation = candTo;
        }
    }

    return { fromStation: fromStation, toStation: toStation };
}

function _getRawStationDisruptionsArray(liveSt) {
    if (!liveSt || typeof liveSt !== 'object') return [];
    const raw = Array.isArray(liveSt.disruptions)
        ? liveSt.disruptions
        : (Array.isArray(liveSt.delayReasons)
            ? liveSt.delayReasons
            : (Array.isArray(liveSt.przyczyny)
                ? liveSt.przyczyny
                : (liveSt.disruption ? [liveSt.disruption] : (liveSt.delayReason ? [liveSt.delayReason] : (liveSt.przyczyna ? [liveSt.przyczyna] : [])))));
    const out = [];
    const seen = new Set();
    for (let i = 0; i < raw.length; i++) {
        const expanded = _expandUtrDisruptionCode(raw[i], null);
        if (expanded && !seen.has(expanded)) {
            seen.add(expanded);
            out.push(expanded);
        }
    }
    return out;
}

function _resolveStationsDisruptionsInContext(stations, routeSummary = '') {
    if (!Array.isArray(stations) || stations.length === 0) return stations;
    const perStationRaw = new Array(stations.length);
    let anyPlaceholder = false;

    for (let i = 0; i < stations.length; i++) {
        const list = _getRawStationDisruptionsArray(stations[i]);
        perStationRaw[i] = list;
        if (!anyPlaceholder) {
            for (let j = 0; j < list.length; j++) {
                if (_hasPlkStationPlaceholder(list[j])) {
                    anyPlaceholder = true;
                    break;
                }
            }
        }
    }

    if (!anyPlaceholder) {
        for (let i = 0; i < stations.length; i++) {
            const st = stations[i];
            if (!st || typeof st !== 'object') continue;
            if (perStationRaw[i].length > 0) {
                st.disruptions = perStationRaw[i];
            }
        }
        return stations;
    }

    const trainResolvedPool = [];
    const trainResolvedSeen = new Set();
    const placeholderOccurrences = new Map();

    for (let i = 0; i < perStationRaw.length; i++) {
        const list = perStationRaw[i];
        for (let j = 0; j < list.length; j++) {
            const txt = list[j];
            if (_hasPlkStationPlaceholder(txt)) {
                if (!placeholderOccurrences.has(txt)) {
                    placeholderOccurrences.set(txt, []);
                }
                placeholderOccurrences.get(txt).push(i);
            } else if (!trainResolvedSeen.has(txt)) {
                trainResolvedSeen.add(txt);
                trainResolvedPool.push(txt);
            }
        }
    }

    const resolvedMap = new Map();
    placeholderOccurrences.forEach(function(affIdxs, uTxt) {
        const siblingMatch = _resolvePlaceholderWithSibling(uTxt, trainResolvedPool);
        if (siblingMatch) {
            resolvedMap.set(uTxt, siblingMatch);
            return;
        }
        const inferred = _inferEndpointsForPlaceholderDisruption(stations, affIdxs, uTxt, routeSummary);
        const substituted = _applyStationFallbackToDisruption(uTxt, inferred);
        resolvedMap.set(uTxt, _cleanUnresolvedPlkPlaceholders(substituted));
    });

    for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        if (!st || typeof st !== 'object') continue;
        const list = perStationRaw[i];
        if (list.length === 0) continue;
        const deduped = [];
        const seen = new Set();
        for (let j = 0; j < list.length; j++) {
            const item = list[j];
            const finalTxt = resolvedMap.has(item) ? resolvedMap.get(item) : item;
            if (finalTxt && !seen.has(finalTxt)) {
                seen.add(finalTxt);
                deduped.push(finalTxt);
            }
        }
        st.disruptions = deduped;
    }

    return stations;
}

/**
 * Tłumaczy surowe kody przyczyn opóźnień PLK (np. "utr_55" lub "Białogard|Kołobrzeg|utr_31")
 * na pełne, czytelne komunikaty w języku polskim i usuwa nierozwiązane placeholdery PLK.
 * @param {string} rawText
 * @param {Object|null} [fallbackContext=null]
 * @returns {string}
 */
export function normalizujPrzyczyneOpoznienia(rawText, fallbackContext = null) {
    const expanded = _expandUtrDisruptionCode(rawText, fallbackContext);
    if (!expanded) return '';
    return _cleanUnresolvedPlkPlaceholders(expanded);
}

/**
 * Normalizuje i deduplikuje listę przyczyn opóźnień PLK (w tym pary tekst + kod utr_xx
 * oraz niekompletne duplikaty PLK z nierozwiązanymi znacznikami {stacja_poczatkowa}/{stacja_koncowa}).
 * @param {Array} list
 * @param {Object|null} [fallbackContext=null]
 * @returns {Array<string>}
 */
export function normalizujPrzyczynyOpoznien(list, fallbackContext = null) {
    if (!Array.isArray(list) || list.length === 0) return [];
    const preExpanded = [];
    const resolvedPool = [];
    const resolvedPoolSeen = new Set();

    for (let i = 0; i < list.length; i++) {
        const exp = _expandUtrDisruptionCode(list[i], null);
        if (!exp) continue;
        preExpanded.push(exp);
        if (!_hasPlkStationPlaceholder(exp) && !resolvedPoolSeen.has(exp)) {
            resolvedPoolSeen.add(exp);
            resolvedPool.push(exp);
        }
    }

    const seen = new Set();
    const result = [];
    for (let i = 0; i < preExpanded.length; i++) {
        let txt = preExpanded[i];
        if (_hasPlkStationPlaceholder(txt)) {
            const sib = _resolvePlaceholderWithSibling(txt, resolvedPool);
            if (sib) {
                txt = sib;
            } else {
                txt = _cleanUnresolvedPlkPlaceholders(_applyStationFallbackToDisruption(txt, fallbackContext));
            }
        }
        if (txt && !seen.has(txt)) {
            seen.add(txt);
            result.push(txt);
        }
    }
    return result;
}

const _cachedContainers = new Map();

/**
 * Deterministycznie przypisuje numer pociągu do jednego z 10 kontenerów dziennych (1..10).
 * Użycie Math.floor(n / 2) gwarantuje, że pary parzysty/nieparzysty (np. 5620 i 5621)
 * zawsze trafiają do tego samego kontenera (1 odczyt zamiast wielu zapytań).
 * @param {string|number} trainNumber
 * @returns {number} 1..10
 */
export function getDelayContainerIndex(trainNumber) {
    const raw = String(trainNumber || '').trim();
    if (!raw) return 1;
    const match = raw.match(/\d+/);
    if (match && match[0]) {
        const n = parseInt(match[0], 10);
        if (!isNaN(n) && n >= 0) {
            return (Math.floor(n / 2) % DELAY_CONTAINER_COUNT) + 1;
        }
    }
    let h = 0;
    for (let i = 0; i < raw.length; i++) {
        h = ((h * 31) + raw.charCodeAt(i)) >>> 0;
    }
    return (h % DELAY_CONTAINER_COUNT) + 1;
}

export function getDelayContainerDocId(dateStr, bucketIndex) {
    return String(dateStr || '').trim() + '_' + String(bucketIndex || 1);
}

// Zweryfikowany słownik zagranicznych punktów przekazania granicznego w PKP PLK PDP (blok 179xxx / 190xxx).
// PLK raportuje na stacjach po stronie UA/LT czas lokalny (EET/EEST, zwykle +1h względem Polski),
// a dla części punktów granicznych bez rozkładu PLK nie przesyła planowych godzin (pa/pd).
export const PLK_FOREIGN_BORDER_STATIONS = {
    179301: {
        id: 179301,
        name: 'Mościska II (gr. UA)',
        shortName: 'Mościska II',
        country: 'UA',
        ianaTimeZone: 'Europe/Kyiv',
        fallbackTimeZone: 'Europe/Kiev',
        defaultOffsetHours: 1,
        isBorderHandover: true
    },
    179193: {
        id: 179193,
        name: 'Jagodzin (gr. UA)',
        shortName: 'Jagodzin',
        country: 'UA',
        ianaTimeZone: 'Europe/Kyiv',
        fallbackTimeZone: 'Europe/Kiev',
        defaultOffsetHours: 1,
        isBorderHandover: true
    },
    190042: {
        id: 190042,
        name: 'Rawa Ruska',
        shortName: 'Rawa Ruska',
        country: 'UA',
        ianaTimeZone: 'Europe/Kyiv',
        fallbackTimeZone: 'Europe/Kiev',
        defaultOffsetHours: 1,
        isBorderHandover: true
    },
    179200: {
        id: 179200,
        name: 'Mockava',
        shortName: 'Mockava',
        country: 'LT',
        ianaTimeZone: 'Europe/Vilnius',
        fallbackTimeZone: 'Europe/Vilnius',
        defaultOffsetHours: 1,
        isBorderHandover: true
    },
    179215: {
        id: 179215,
        name: 'Horka (gr. DE)',
        shortName: 'Horka',
        country: 'DE',
        ianaTimeZone: 'Europe/Berlin',
        fallbackTimeZone: 'Europe/Berlin',
        defaultOffsetHours: 0,
        isBorderHandover: true
    },
    179212: {
        id: 179212,
        name: 'Frankfurt/Oder',
        shortName: 'Frankfurt/Oder',
        country: 'DE',
        ianaTimeZone: 'Europe/Berlin',
        fallbackTimeZone: 'Europe/Berlin',
        defaultOffsetHours: 0,
        isBorderHandover: true
    },
    179221: {
        id: 179221,
        name: 'Petrovice u Karvine',
        shortName: 'Petrovice u Karvine',
        country: 'CZ',
        ianaTimeZone: 'Europe/Prague',
        fallbackTimeZone: 'Europe/Prague',
        defaultOffsetHours: 0,
        isBorderHandover: true
    },
    179223: {
        id: 179223,
        name: 'Bohumin',
        shortName: 'Bohumin',
        country: 'CZ',
        ianaTimeZone: 'Europe/Prague',
        fallbackTimeZone: 'Europe/Prague',
        defaultOffsetHours: 0,
        isBorderHandover: true
    },
    179228: {
        id: 179228,
        name: 'Lichkov',
        shortName: 'Lichkov',
        country: 'CZ',
        ianaTimeZone: 'Europe/Prague',
        fallbackTimeZone: 'Europe/Prague',
        defaultOffsetHours: 0,
        isBorderHandover: true
    }
};

const _PLK_BORDER_BY_UPPER_NAME = {};
Object.keys(PLK_FOREIGN_BORDER_STATIONS).forEach(function(key) {
    const entry = PLK_FOREIGN_BORDER_STATIONS[key];
    if (!entry) return;
    if (entry.name) _PLK_BORDER_BY_UPPER_NAME[entry.name.toUpperCase()] = entry;
    if (entry.shortName) _PLK_BORDER_BY_UPPER_NAME[entry.shortName.toUpperCase()] = entry;
});

function _extractNumericPlkStationId(stationId, rawName) {
    if (stationId !== null && stationId !== undefined && stationId !== '') {
        const n = Number(stationId);
        if (!isNaN(n) && n > 0) return n;
    }
    const nameStr = String(rawName || '').trim();
    const m = nameStr.match(/^Stacja\s+(\d+)$/i);
    if (m && m[1]) {
        const parsed = parseInt(m[1], 10);
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return null;
}

function _computeTzOffsetHoursVsWarsaw(ianaTz, fallbackTz, defaultOffset, referenceDateStr) {
    if (!ianaTz || ianaTz === 'Europe/Warsaw') return 0;
    const refStr = String(referenceDateStr || '').trim();
    const refDate = /^\d{4}-\d{2}-\d{2}/.test(refStr)
        ? new Date(refStr.slice(0, 10) + 'T12:00:00Z')
        : new Date();

    const getWallClockUtcMs = function(tzName) {
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: tzName,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).formatToParts(refDate);
        const map = {};
        for (let i = 0; i < parts.length; i++) {
            map[parts[i].type] = parts[i].value;
        }
        return Date.UTC(
            Number(map.year),
            Number(map.month) - 1,
            Number(map.day),
            Number(map.hour) % 24,
            Number(map.minute)
        );
    };

    const candidates = [ianaTz];
    if (fallbackTz && fallbackTz !== ianaTz) candidates.push(fallbackTz);

    for (let i = 0; i < candidates.length; i++) {
        try {
            const diffHours = Math.round((getWallClockUtcMs(candidates[i]) - getWallClockUtcMs('Europe/Warsaw')) / 3600000);
            if (!isNaN(diffHours) && Math.abs(diffHours) <= 12) {
                return diffHours;
            }
        } catch (e) {}
    }

    return Number(defaultOffset || 0);
}

/**
 * Usuwa z pola nazwy pociągu PLK techniczny placeholder nazwy przewoźnika (np. "PKP Intercity"),
 * pozostawiając wyłącznie rzeczywiste nazwy handlowe pociągów (np. "CHROBRY", "KYIV EXPRESS").
 * @param {string|null} rawName
 * @returns {string}
 */
export function normalizujNazwePociaguPlk(rawName) {
    if (!rawName && rawName !== 0) return '';
    const cleaned = String(rawName).replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    if (/^pkp\s*(?:intercity|ic)$/i.test(cleaned)) return '';
    return cleaned;
}

/**
 * Zamienia surowe techniczne etykiety stacji PLK ("Stacja 179301") na czytelne nazwy punktów granicznych.
 * @param {number|string|null} stationId
 * @param {string|null} rawName
 * @returns {string}
 */
export function normalizujNazweStacjiPlk(stationId, rawName) {
    const cleaned = String(rawName || '').replace(/\s+/g, ' ').trim();
    const isPlaceholder = !cleaned || /^Stacja\s+\d+$/i.test(cleaned);
    const numId = _extractNumericPlkStationId(stationId, cleaned);
    if (isPlaceholder) {
        if (numId !== null && PLK_FOREIGN_BORDER_STATIONS[numId]) {
            return PLK_FOREIGN_BORDER_STATIONS[numId].name;
        }
        if (numId !== null) {
            return 'Punkt PLK #' + numId;
        }
    }
    return cleaned;
}

/**
 * Zwraca metadane zagranicznej stacji granicznej PLK (kraj oraz aktualną różnicę czasu względem Polski).
 * @param {number|string|null} stationId
 * @param {string|null} stationName
 * @param {string|null} [referenceDateStr=null]
 * @returns {Object|null}
 */
export function pobierzMetaStacjiGranicznejPlk(stationId, stationName, referenceDateStr = null) {
    const numId = _extractNumericPlkStationId(stationId, stationName);
    let entry = (numId !== null && PLK_FOREIGN_BORDER_STATIONS[numId]) ? PLK_FOREIGN_BORDER_STATIONS[numId] : null;
    if (!entry && stationName) {
        const upper = String(stationName).replace(/\s+/g, ' ').trim().toUpperCase();
        if (upper && _PLK_BORDER_BY_UPPER_NAME[upper]) {
            entry = _PLK_BORDER_BY_UPPER_NAME[upper];
        }
    }
    if (!entry) return null;

    const tzOffsetHours = _computeTzOffsetHoursVsWarsaw(
        entry.ianaTimeZone,
        entry.fallbackTimeZone,
        entry.defaultOffsetHours,
        referenceDateStr
    );
    return {
        id: entry.id,
        name: entry.name,
        shortName: entry.shortName,
        country: entry.country,
        tzOffsetHours: tzOffsetHours,
        isBorderHandover: Boolean(entry.isBorderHandover)
    };
}

/**
 * Rozwija kompaktowy rekord pociągu v2 (z kontenera YYYY-MM-DD_1..10) do pełnego obiektu
 * zgodnego ze wszystkimi widokami AKB. Dla starych pełnych rekordów zwraca znormalizowaną kopię.
 * @param {Object} c
 * @param {string|null} [fallbackDate=null]
 * @returns {Object|null}
 */
export function expandCompactTrainRecord(c, fallbackDate = null) {
    if (!c || typeof c !== 'object') return null;
    if (Array.isArray(c.stations) && c.trainNumber !== undefined) {
        const cleanLegacyName = normalizujNazwePociaguPlk(c.trainName);
        const mappedLegacyStations = c.stations.map(function(st) {
            if (!st || typeof st !== 'object') return st;
            return Object.assign({}, st, {
                stationName: normalizujNazweStacjiPlk(st.stationId, st.stationName)
            });
        });
        _resolveStationsDisruptionsInContext(mappedLegacyStations, c.routeSummary || '');
        return Object.assign({}, c, {
            trainName: cleanLegacyName || null,
            lastConfirmedStation: c.lastConfirmedStation ? Object.assign({}, c.lastConfirmedStation, {
                stationName: normalizujNazweStacjiPlk(c.lastConfirmedStation.stationId, c.lastConfirmedStation.stationName)
            }) : null,
            nextStation: c.nextStation ? Object.assign({}, c.nextStation, {
                stationName: normalizujNazweStacjiPlk(c.nextStation.stationId, c.nextStation.stationName)
            }) : null,
            stations: mappedLegacyStations
        });
    }

    const id = c.id || '';
    const idDateMatch = String(id).match(/_(\d{4}-\d{2}-\d{2})$/);
    const opDate = c.operatingDate || (idDateMatch ? idDateMatch[1] : fallbackDate) || null;
    const sc = c.sc || 'S';
    const cleanTrainName = normalizujNazwePociaguPlk(c.nm);

    const expandedStations = (Array.isArray(c.st) ? c.st : []).map(function(s) {
        const stId = (s.i !== undefined && s.i !== null) ? s.i : null;
        const stObj = {
            stationId: stId,
            stationName: normalizujNazweStacjiPlk(stId, s.n),
            plannedSequenceNumber: (s.psn !== undefined && s.psn !== null) ? Number(s.psn) : null,
            actualSequenceNumber: (s.asn !== undefined && s.asn !== null) ? Number(s.asn) : null,
            plannedArrival: s.pa || null,
            plannedDeparture: s.pd || null,
            actualArrival: s.aa || null,
            actualDeparture: s.ad || null,
            arrivalDelayMinutes: (s.adm !== undefined && s.adm !== null) ? Number(s.adm) : null,
            departureDelayMinutes: (s.ddm !== undefined && s.ddm !== null) ? Number(s.ddm) : null,
            isConfirmed: Boolean(s.cf),
            isCancelled: Boolean(s.cl)
        };
        if (s.ex) stObj.isExtraStop = true;
        if (s.sh) stObj.isSequenceShifted = true;
        if (Array.isArray(s.dis) && s.dis.length > 0) {
            const rawDis = [];
            for (let di = 0; di < s.dis.length; di++) {
                const expDis = _expandUtrDisruptionCode(s.dis[di], null);
                if (expDis) rawDis.push(expDis);
            }
            if (rawDis.length > 0) stObj.disruptions = rawDis;
        }
        return stObj;
    });
    _resolveStationsDisruptionsInContext(expandedStations, c.rt || '');

    return {
        id: id,
        plkId: c.pid || null,
        operatingDate: opDate,
        trainNumber: c.nr || null,
        altTrainNumber: c.anr || null,
        trainName: cleanTrainName || null,
        trainCategory: c.cat || 'IC',
        routeSummary: c.rt || '',
        status: _CONTAINER_STATUS_MAP[sc] || sc,
        statusCode: sc,
        currentDelayMinutes: Number(c.cd || 0),
        maxDelayMinutes: Number(c.md || 0),
        progress: c.pr || '',
        lastConfirmedStation: c.lc ? {
            stationId: (c.lc.i !== undefined && c.lc.i !== null) ? c.lc.i : null,
            stationName: normalizujNazweStacjiPlk(c.lc.i, c.lc.n),
            time: c.lc.t || null,
            delayMinutes: Number(c.lc.d || 0)
        } : null,
        nextStation: c.nx ? {
            stationId: (c.nx.i !== undefined && c.nx.i !== null) ? c.nx.i : null,
            stationName: normalizujNazweStacjiPlk(c.nx.i, c.nx.n),
            plannedTime: c.nx.t || null
        } : null,
        hasDetour: Boolean(c.dt || (Array.isArray(c.sk) && c.sk.length > 0)),
        extraStopsCount: Number(c.es || 0),
        shiftedStopsCount: Number(c.ss || 0),
        cancelledStopsCount: Number(c.cs || 0),
        skippedStations: Array.isArray(c.sk) ? c.sk : [],
        generatedAt: c.ga || c.lu || null,
        lastUpdated: c.lu || c.ga || null,
        stations: expandedStations
    };
}

function _isArchiveContainerDate(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
    const todayStr = getDzisiejszaDataOperacyjna();
    const yest = new Date();
    yest.setDate(yest.getDate() - 1);
    const yestStr = yest.getFullYear() + '-' + String(yest.getMonth() + 1).padStart(2, '0') + '-' + String(yest.getDate()).padStart(2, '0');
    return dateStr < yestStr && dateStr < todayStr;
}

/**
 * Pobiera pojedynczy kontener dzienny delays_live/{YYYY-MM-DD}_{1..10} z pamięcią podręczną RAM.
 * Dla dni archiwalnych (starszych niż wczoraj) kontener pozostaje ważny w RAM do końca sesji (0 powtórnych odczytów).
 * @param {string} dateStr - YYYY-MM-DD
 * @param {number} bucketIndex - 1..10
 * @param {boolean} [force=false]
 * @param {Object} [options={}] - { ignoreDisabled?: boolean }
 * @returns {Promise<{exists: boolean, containerId: string, data: Object|null, trains: Object}>}
 */
export async function pobierzKontenerDnia(dateStr, bucketIndex, force = false, options = {}) {
    const dt = String(dateStr || '').trim();
    const bIdx = Number(bucketIndex) || 1;
    const containerId = getDelayContainerDocId(dt, bIdx);
    const empty = { exists: false, containerId: containerId, data: null, trains: {} };
    if (!dt) return empty;
    if (!options.ignoreDisabled && czyOpoznieniaWylaczone()) return empty;

    const isArchive = _isArchiveContainerDate(dt);
    const now = Date.now();

    if (!force && _cachedContainers.has(containerId)) {
        const cached = _cachedContainers.get(containerId);
        if (isArchive && cached.exists) {
            return { exists: true, containerId: containerId, data: cached.data, trains: cached.trains };
        }
        if (!isArchive && _isLiveTrainEntryFresh(cached)) {
            return { exists: cached.exists, containerId: containerId, data: cached.data, trains: cached.trains };
        }
    }

    _activeDelayFetchCount++;
    try {
        const resDoc = await _fetchDelayDocFast('delays_live', containerId, true);
        if (!resDoc.exists || !resDoc.data || typeof resDoc.data.trains !== 'object') {
            return empty;
        }
        const docData = resDoc.data;
        const trainsMap = (docData.trains && typeof docData.trains === 'object') ? docData.trains : {};
        const nextFetchAt = isArchive
            ? (now + 24 * 60 * 60 * 1000)
            : _calculateNextFetchTimestamp(docData.generatedAt || docData.updatedAt || (_cachedSummaryMeta ? _cachedSummaryMeta.generatedAt : null));
        _cachedContainers.set(containerId, {
            exists: true,
            data: docData,
            trains: trainsMap,
            timestamp: now,
            nextFetchAt: nextFetchAt,
            isArchive: isArchive
        });
        return { exists: true, containerId: containerId, data: docData, trains: trainsMap };
    } catch (err) {
        console.warn('[DelaysService] Błąd pobierania kontenera delays_live/' + containerId + ':', err);
        _lastDelayConnectionError = true;
        if (_cachedContainers.has(containerId)) {
            const cached = _cachedContainers.get(containerId);
            return { exists: cached.exists, containerId: containerId, data: cached.data, trains: cached.trains };
        }
        return empty;
    } finally {
        _activeDelayFetchCount = Math.max(0, _activeDelayFetchCount - 1);
    }
}

function _findTrainInContainer(trainsMap, nr, altNr, targetDate, overrideDocId) {
    if (!trainsMap || typeof trainsMap !== 'object') return null;

    const directKeys = [];
    if (overrideDocId) directKeys.push(String(overrideDocId).trim());
    const stripped = String(nr || '').replace(/^0+/, '') || String(nr || '');
    directKeys.push(nr + '_' + targetDate);
    if (stripped !== nr) directKeys.push(stripped + '_' + targetDate);
    if (/^\d{4}$/.test(stripped)) directKeys.push('0' + stripped + '_' + targetDate);
    if (altNr) {
        directKeys.push(altNr + '_' + targetDate);
        if (/^\d{4}$/.test(altNr)) directKeys.push('0' + altNr + '_' + targetDate);
    }

    for (let i = 0; i < directKeys.length; i++) {
        const k = directKeys[i];
        if (k && Object.prototype.hasOwnProperty.call(trainsMap, k) && trainsMap[k]) {
            return expandCompactTrainRecord(trainsMap[k], targetDate);
        }
    }

    const targets = new Set([String(nr || '').trim(), stripped]);
    if (altNr) targets.add(String(altNr).trim());

    const values = Object.values(trainsMap);
    for (let i = 0; i < values.length; i++) {
        const item = values[i];
        if (!item || typeof item !== 'object') continue;
        const itemNr = String(item.nr || item.trainNumber || '').trim();
        const itemNrStrip = itemNr.replace(/^0+/, '') || itemNr;
        const itemAlt = String(item.anr || item.altTrainNumber || '').trim();
        const itemAltStrip = itemAlt.replace(/^0+/, '') || itemAlt;
        if ((itemNr && (targets.has(itemNr) || targets.has(itemNrStrip))) ||
            (itemAlt && (targets.has(itemAlt) || targets.has(itemAltStrip)))) {
            return expandCompactTrainRecord(item, targetDate);
        }
    }

    return null;
}

/**
 * Pobiera pełne szczegóły trasy i opóźnień stacja po stacji z kontenera dziennego
 * delays_live/{date}_{1..10} (z automatycznym fallbackiem do starego delays_live/{trainNumber}_{date})
 * @param {string|number} trainNumber - numer handlowy pociągu (np. 3560)
 * @param {string} [date] - data kursowania (YYYY-MM-DD), domyślnie dzisiejsza
 * @param {boolean} [force] - wymuszenie pobrania świeżych danych
 * @returns {Promise<Object|null>}
 */
export async function pobierzSzczegolyPociagu(trainNumber, date = null, force = false, overrideDocId = null) {
    if (!trainNumber || czyOpoznieniaWylaczone()) return null;
    const nr = String(trainNumber).trim();
    const altNr = pobierzParzystyOdpowiednikNumeru(nr);
    const dt = date ? String(date).trim() : getDzisiejszaDataOperacyjna();
    const docId = overrideDocId ? String(overrideDocId).trim() : (nr + '_' + dt);
    const now = Date.now();

    if (!force && _cachedLiveTrains.has(docId)) {
        const entry = _cachedLiveTrains.get(docId);
        if (_isLiveTrainEntryFresh(entry)) {
            return entry.data;
        }
    }

    // 1. Architektura v2: pobranie deterministycznego kontenera dziennego delays_live/{YYYY-MM-DD}_{1..10}
    const bucketCandidates = [getDelayContainerIndex(nr)];
    if (overrideDocId) {
        const overridePrefix = String(overrideDocId).split('_')[0];
        if (overridePrefix) {
            const ovBucket = getDelayContainerIndex(overridePrefix);
            if (!bucketCandidates.includes(ovBucket)) bucketCandidates.push(ovBucket);
        }
    }

    let containerMatchedTrain = null;
    for (let bi = 0; bi < bucketCandidates.length; bi++) {
        const cRes = await pobierzKontenerDnia(dt, bucketCandidates[bi], force);
        if (cRes && cRes.exists && cRes.trains) {
            const found = _findTrainInContainer(cRes.trains, nr, altNr, dt, overrideDocId);
            if (found) {
                containerMatchedTrain = found;
                break;
            }
        }
    }

    if (containerMatchedTrain) {
        const nextFetchAt = _calculateNextFetchTimestamp(containerMatchedTrain.generatedAt || containerMatchedTrain.lastUpdated || (_cachedSummaryMeta ? _cachedSummaryMeta.generatedAt : null));
        const cacheEntry = {
            data: containerMatchedTrain,
            timestamp: now,
            nextFetchAt: nextFetchAt
        };
        _cachedLiveTrains.set(docId, cacheEntry);
        if (containerMatchedTrain.id && containerMatchedTrain.id !== docId) {
            _cachedLiveTrains.set(containerMatchedTrain.id, cacheEntry);
        }
        return containerMatchedTrain;
    }

    // 2. Fallback wsteczny: stare pojedyncze dokumenty delays_live/{nr}_{date} (na czas przejścia / przed migracją)
    _activeDelayFetchCount++;
    try {
        let resDoc = await _fetchDelayDocFast('delays_live', docId, true);
        if (!resDoc.exists && !overrideDocId && altNr) {
            const altDocId = altNr + '_' + dt;
            if (!force && _cachedLiveTrains.has(altDocId)) {
                const altEntry = _cachedLiveTrains.get(altDocId);
                if (_isLiveTrainEntryFresh(altEntry)) {
                    return altEntry.data;
                }
            }
            const altDoc = await _fetchDelayDocFast('delays_live', altDocId, true);
            if (altDoc.exists) {
                resDoc = altDoc;
            }
        }
        if (!resDoc.exists || !resDoc.data) {
            return null;
        }
        const data = expandCompactTrainRecord(resDoc.data, dt) || resDoc.data;
        const nextFetchAt = _calculateNextFetchTimestamp(data.generatedAt || data.lastUpdated || (_cachedSummaryMeta ? _cachedSummaryMeta.generatedAt : null));
        const cacheEntry = {
            data: data,
            timestamp: now,
            nextFetchAt: nextFetchAt
        };
        _cachedLiveTrains.set(docId, cacheEntry);
        if (data.id && data.id !== docId) {
            _cachedLiveTrains.set(data.id, cacheEntry);
        }
        return data;
    } catch (err) {
        console.warn('[DelaysService] Błąd pobierania delays_live/' + docId + ':', err);
        _lastDelayConnectionError = true;
        if (_cachedLiveTrains.has(docId)) {
            return _cachedLiveTrains.get(docId).data;
        }
        return null;
    } finally {
        _activeDelayFetchCount = Math.max(0, _activeDelayFetchCount - 1);
    }
}

function _normalizeDelayStationName(name) {
    return String(name || '').toUpperCase().replace(/\s+/g, ' ').trim();
}

function _collectStationDisruptions(liveSt) {
    if (!liveSt || typeof liveSt !== 'object') return [];
    const raw = Array.isArray(liveSt.disruptions)
        ? liveSt.disruptions
        : (Array.isArray(liveSt.delayReasons)
            ? liveSt.delayReasons
            : (Array.isArray(liveSt.przyczyny)
                ? liveSt.przyczyny
                : (liveSt.disruption ? [liveSt.disruption] : (liveSt.delayReason ? [liveSt.delayReason] : (liveSt.przyczyna ? [liveSt.przyczyna] : [])))));
    return normalizujPrzyczynyOpoznien(raw);
}

/**
 * Sprawdza, czy komunikaty PLK dla danej stacji informują o zastępczej komunikacji autobusowej (ZKA)
 * przypisanej do tego konkretnego pociągu (z wykluczeniem komunikatów ogólnych o innych przewoźnikach).
 * @param {Object} liveSt
 * @returns {boolean}
 */
export function stacjaMaKomunikatZka(liveSt) {
    const reasons = _collectStationDisruptions(liveSt);
    if (reasons.length === 0) return false;
    return reasons.some(function(txt) {
        return /(?:na\s+odcinku\s+od\s+stacji\s+.+?\s+do\s+stacji\s+.+?(?:obowi[ąa]zuje\s+komunikacja\s+zast[ęe]pcza|wprowadzono\s+komunikacj[ęe]\s+zast[ęe]pcz[ąa])|obowi[ąa]zuje\s+komunikacja\s+zast[ęe]pcza)/i.test(txt);
    });
}

/**
 * Sprawdza, czy komunikaty PLK dla danej stacji informują o odwołaniu odcinka lub ZKA
 * @param {Object} liveSt
 * @returns {boolean}
 */
export function stacjaMaKomunikatOdwolania(liveSt) {
    const reasons = _collectStationDisruptions(liveSt);
    if (reasons.length === 0) return false;
    return reasons.some(function(txt) {
        if (/przewo[źz]ni(?:k|cy)\s+(?!pkp\s+intercity\b)/i.test(txt) && !/poci[ąa]g\s+(?:zosta[łl]\s+)?odwo[łl]an|obowi[ąa]zuje\s+komunikacja\s+zast[ęe]pcza/i.test(txt)) {
            return false;
        }
        return /(?:odwo[łl]an|odcinek\s+odwo[łl]any|komunikacj\w*\s+zast[ęe]pcz)/i.test(txt);
    });
}

/**
 * Wyodrębnia relację odwołanego lub zastąpionego przez ZKA odcinka z komunikatów PLK na stacjach.
 * @param {Array} stArr
 * @returns {{fromStation: string, toStation: string, isZkaOnly?: boolean}|null}
 */
export function wyodrebnijOdcinekZkaLubOdwolania(stArr) {
    if (!Array.isArray(stArr) || stArr.length === 0) return null;
    let workingArr = stArr;
    let needsResolve = false;
    for (let i = 0; i < stArr.length && !needsResolve; i++) {
        const rawList = _getRawStationDisruptionsArray(stArr[i]);
        for (let j = 0; j < rawList.length; j++) {
            if (_hasPlkStationPlaceholder(rawList[j])) {
                needsResolve = true;
                break;
            }
        }
    }
    if (needsResolve) {
        workingArr = stArr.map(function(st) { return (st && typeof st === 'object') ? Object.assign({}, st) : st; });
        _resolveStationsDisruptionsInContext(workingArr, '');
    }

    let zkaFallback = null;
    for (let i = 0; i < workingArr.length; i++) {
        const reasons = _collectStationDisruptions(workingArr[i]);
        for (let j = 0; j < reasons.length; j++) {
            const m = reasons[j].match(/od\s+stacji\s+(.+?)\s+do\s+stacji\s+(.+?)\s+poci[ąa]g\s+(?:zosta[łl]\s+)?odwo[łl]an/i);
            if (m && m[1] && m[2]) {
                const fromSt = m[1].replace(/[.,;:\s]+$/, '').trim();
                const toSt = m[2].replace(/[.,;:\s]+$/, '').trim();
                if (!_isPlkStationPlaceholder(fromSt) && !_isPlkStationPlaceholder(toSt)) {
                    return {
                        fromStation: fromSt,
                        toStation: toSt
                    };
                }
            }
            if (!zkaFallback) {
                const mz = reasons[j].match(/od\s+stacji\s+(.+?)\s+do\s+stacji\s+(.+?)\s+obowi[ąa]zuje\s+komunikacja\s+zast[ęe]pcza/i);
                if (mz && mz[1] && mz[2]) {
                    const fromZ = mz[1].replace(/[.,;:\s]+$/, '').trim();
                    const toZ = mz[2].replace(/[.,;:\s]+$/, '').trim();
                    if (!_isPlkStationPlaceholder(fromZ) && !_isPlkStationPlaceholder(toZ)) {
                        zkaFallback = {
                            fromStation: fromZ,
                            toStation: toZ,
                            isZkaOnly: true
                        };
                    }
                }
            }
        }
    }
    return zkaFallback;
}

function _extractCancelledSegmentFromStations(stArr) {
    return wyodrebnijOdcinekZkaLubOdwolania(stArr);
}

function _stationHasForecastDelay(st) {
    if (!st || typeof st !== 'object') return false;
    const hasArr = (st.arrivalDelayMinutes !== null && st.arrivalDelayMinutes !== undefined && !isNaN(Number(st.arrivalDelayMinutes)));
    const hasDep = (st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined && !isNaN(Number(st.departureDelayMinutes)));
    return hasArr || hasDep;
}

function _isSplitTerminationBoundary(st) {
    if (!st || st._plkSplitDuplicate !== true) return false;
    if (st._plkSplitZeroDep === true) return true;
    const ddm = st.departureDelayMinutes;
    return (ddm === null || ddm === undefined || Number(ddm) === 0);
}

function _hasConfirmedStopStrictlyBetween(stArr, fromIdx, toIdx) {
    if (!Array.isArray(stArr)) return false;
    const start = Math.max(0, fromIdx + 1);
    const end = Math.min(stArr.length, toIdx);
    for (let k = start; k < end; k++) {
        if (stArr[k] && stArr[k].isConfirmed === true) return true;
    }
    return false;
}

/**
 * Wyodrębnia odwołany odcinek na podstawie technicznych punktów podziału grafu PLK (_plkSplitDuplicate),
 * gdy PLK PDP /operations zwraca status PartialCancelled (Q) bez jawnych flag cl:1 i bez tekstu utr_30 w dis[]
 * (np. IC 18107/18106 GRYF odwołany wyłącznie na odcinku Grajewo -> Olsztyn Główny).
 */
function _extractCancelledSegmentFromPlkSplits(stArr, firstConfIdx, lastConfIdx) {
    if (!Array.isArray(stArr) || stArr.length < 2) return null;
    const splitIdxs = [];
    for (let i = 0; i < stArr.length; i++) {
        if (stArr[i] && stArr[i]._plkSplitDuplicate === true) {
            splitIdxs.push(i);
        }
    }
    if (splitIdxs.length === 0) return null;

    if (splitIdxs.length >= 2) {
        let bestPair = null;
        for (let p = 0; p < splitIdxs.length - 1; p++) {
            const fIdx = splitIdxs[p];
            const tIdx = splitIdxs[p + 1];
            if (fIdx >= tIdx) continue;
            if (_hasConfirmedStopStrictlyBetween(stArr, fIdx, tIdx)) continue;
            let unconfCount = 0;
            const checkStart = (fIdx === 0) ? 0 : (fIdx + 1);
            for (let k = checkStart; k < tIdx; k++) {
                if (stArr[k] && stArr[k].isConfirmed !== true) unconfCount++;
            }
            if (tIdx === stArr.length - 1 && stArr[tIdx] && stArr[tIdx].isConfirmed !== true) {
                unconfCount++;
            }
            const score = (unconfCount > 0 ? 1000 : 0) + (_isSplitTerminationBoundary(stArr[fIdx]) ? 100 : 0) + unconfCount;
            if (!bestPair || score > bestPair.score) {
                bestPair = { fIdx: fIdx, tIdx: tIdx, score: score };
            }
        }
        if (bestPair && stArr[bestPair.fIdx] && stArr[bestPair.tIdx]) {
            return {
                fromStation: stArr[bestPair.fIdx].stationName,
                toStation: stArr[bestPair.tIdx].stationName,
                cancelFromIdx: bestPair.fIdx,
                cancelToIdx: bestPair.tIdx,
                fromSplitBoundary: true
            };
        }
    }

    const sIdx = splitIdxs[0];
    // Przypadek 1A: 1 punkt podziału sIdx > 0 i brak potwierdzonych stacji przed sIdx -> odwołany początek trasy (0 -> sIdx)
    if (sIdx > 0 && (firstConfIdx === -1 || firstConfIdx >= sIdx)) {
        let isHeadCancelled = (firstConfIdx >= sIdx);
        if (!isHeadCancelled && firstConfIdx === -1) {
            let headHasFc = false;
            for (let k = 0; k < sIdx; k++) {
                if (_stationHasForecastDelay(stArr[k])) { headHasFc = true; break; }
            }
            let tailHasFc = false;
            for (let k = sIdx; k < stArr.length; k++) {
                if (_stationHasForecastDelay(stArr[k])) { tailHasFc = true; break; }
            }
            const originDepStr = stArr[0] ? (stArr[0].plannedDeparture || stArr[0].plannedArrival || '') : '';
            const originDepMs = originDepStr ? Date.parse(originDepStr) : NaN;
            const originPastDue = (!isNaN(originDepMs) && Date.now() > originDepMs + 5 * 60000);
            if ((!headHasFc && tailHasFc) || (!headHasFc && originPastDue) || sIdx === stArr.length - 1) {
                isHeadCancelled = true;
            }
        }
        if (isHeadCancelled && stArr[0] && stArr[sIdx]) {
            return {
                fromStation: stArr[0].stationName,
                toStation: stArr[sIdx].stationName,
                cancelFromIdx: 0,
                cancelToIdx: sIdx,
                fromSplitBoundary: true
            };
        }
    }

    // Przypadek 1B: 1 punkt podziału sIdx < N-1 i brak potwierdzonych stacji za sIdx -> odwołana końcówka trasy (sIdx -> N-1)
    if (sIdx < stArr.length - 1 && lastConfIdx <= sIdx && stArr[sIdx] && stArr[stArr.length - 1]) {
        return {
            fromStation: stArr[sIdx].stationName,
            toStation: stArr[stArr.length - 1].stationName,
            cancelFromIdx: sIdx,
            cancelToIdx: stArr.length - 1,
            fromSplitBoundary: true
        };
    }

    return null;
}

function _findMatchingStationIndices(stArr, targetRaw) {
    const target = _normalizeDelayStationName(targetRaw);
    if (!target || !Array.isArray(stArr) || stArr.length === 0) return [];
    const exact = [];
    for (let i = 0; i < stArr.length; i++) {
        if (stArr[i] && _normalizeDelayStationName(stArr[i].stationName) === target) {
            exact.push(i);
        }
    }
    if (exact.length > 0) return exact;
    if (target.length < 4) return [];
    const partial = [];
    for (let i = 0; i < stArr.length; i++) {
        if (!stArr[i]) continue;
        const stNorm = _normalizeDelayStationName(stArr[i].stationName);
        if (stNorm && (stNorm.indexOf(target) !== -1 || target.indexOf(stNorm) !== -1)) {
            partial.push(i);
        }
    }
    return partial;
}

function _findResumeAfterGapIdx(stArr, startSearchIdx) {
    if (!Array.isArray(stArr) || startSearchIdx < 0 || startSearchIdx >= stArr.length - 2) return -1;
    if (_stationHasForecastDelay(stArr[startSearchIdx])) return -1;
    for (let i = startSearchIdx + 1; i < stArr.length - 1; i++) {
        const st = stArr[i];
        if (!st) continue;
        const hasDepFc = (st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined && !isNaN(Number(st.departureDelayMinutes)));
        if (!hasDepFc) continue;
        let remainingCount = 0;
        let remainingWithFc = 0;
        for (let j = i + 1; j < stArr.length; j++) {
            remainingCount++;
            if (_stationHasForecastDelay(stArr[j])) remainingWithFc++;
        }
        if (remainingCount >= 1 && remainingWithFc >= Math.ceil(remainingCount * 0.5)) {
            return i;
        }
    }
    return -1;
}

/**
 * Scala wyłącznie sąsiednie (kolejne) zduplikowane wpisy tej samej stacji w tablicy delays_live.stations
 * (np. dwukrotny wpis stacji granicznej po odwołaniu odcinka / zmianie technicznej z tym samym psn),
 * zachowując odrębne planowe postoje na stacjach odwiedzanych dwukrotnie (np. Szczecin Dąbie, Kłodzko Główne).
 * @param {Array} liveStations
 * @returns {Array}
 */
export function scalZduplikowaneStacjeLive(liveStations) {
    if (!Array.isArray(liveStations) || liveStations.length === 0) return [];
    const ordered = [];

    liveStations.forEach(function(st) {
        if (!st || !st.stationName) return;
        const key = _normalizeDelayStationName(st.stationName);
        if (!key) return;

        const prev = ordered.length > 0 ? ordered[ordered.length - 1] : null;
        const prevKey = prev ? _normalizeDelayStationName(prev.stationName) : '';
        const prevPsn = (prev && prev.plannedSequenceNumber !== null && prev.plannedSequenceNumber !== undefined) ? Number(prev.plannedSequenceNumber) : null;
        const curPsn = (st.plannedSequenceNumber !== null && st.plannedSequenceNumber !== undefined) ? Number(st.plannedSequenceNumber) : null;
        const isConsecutiveDuplicate = Boolean(
            prev &&
            prevKey === key &&
            (prevPsn === null || curPsn === null || prevPsn === curPsn)
        );

        if (!isConsecutiveDuplicate) {
            const reasons = _getRawStationDisruptionsArray(st);
            const copy = Object.assign({}, st);
            if (reasons.length > 0) copy.disruptions = reasons;
            ordered.push(copy);
        } else {
            const mergedReasons = _getRawStationDisruptionsArray(prev).concat(_getRawStationDisruptionsArray(st));
            const uniqueReasons = [];
            const seen = new Set();
            mergedReasons.forEach(function(r) {
                if (r && !seen.has(r)) {
                    seen.add(r);
                    uniqueReasons.push(r);
                }
            });

            prev._plkSplitDuplicate = true;
            prev.isConfirmed = (prev.isConfirmed === true || st.isConfirmed === true);
            prev.isCancelled = (prev.isCancelled === true && st.isCancelled === true);
            if ((prev.plannedSequenceNumber === null || prev.plannedSequenceNumber === undefined) && st.plannedSequenceNumber !== null && st.plannedSequenceNumber !== undefined) {
                prev.plannedSequenceNumber = st.plannedSequenceNumber;
            }
            if ((prev.actualSequenceNumber === null || prev.actualSequenceNumber === undefined) && st.actualSequenceNumber !== null && st.actualSequenceNumber !== undefined) {
                prev.actualSequenceNumber = st.actualSequenceNumber;
            }
            prev.isExtraStop = (prev.plannedSequenceNumber === null || prev.plannedSequenceNumber === undefined) && (prev.actualSequenceNumber !== null && prev.actualSequenceNumber !== undefined) && !prev.isCancelled;
            prev.isSequenceShifted = false;
            if (prev.arrivalDelayMinutes === null || prev.arrivalDelayMinutes === undefined) {
                prev.arrivalDelayMinutes = st.arrivalDelayMinutes;
            }
            const prevDdmNum = (prev.departureDelayMinutes !== null && prev.departureDelayMinutes !== undefined && !isNaN(Number(prev.departureDelayMinutes)))
                ? Number(prev.departureDelayMinutes)
                : null;
            const curDdmNum = (st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined && !isNaN(Number(st.departureDelayMinutes)))
                ? Number(st.departureDelayMinutes)
                : null;
            const isDummyZeroReset = (prevDdmNum !== null && prevDdmNum > 5 && curDdmNum === 0);
            const prevArrMs = prev.actualArrival ? Date.parse(prev.actualArrival) : NaN;
            const curDepMs = st.actualDeparture ? Date.parse(st.actualDeparture) : NaN;
            const isDepBeforeArr = (!isNaN(prevArrMs) && !isNaN(curDepMs) && curDepMs < prevArrMs - 60000);

            if (isDummyZeroReset || isDepBeforeArr) {
                // PLK przy podziale/odwołaniu biegu dopisuje techniczny duplikat z ddm=0 i planową godziną odjazdu;
                // zapamiętujemy znacznik granicy podziału, ale nie nadpisujemy rzeczywistego opóźnienia odjazdu!
                prev._plkSplitZeroDep = true;
            } else {
                if (st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined) {
                    prev.departureDelayMinutes = st.departureDelayMinutes;
                }
                if (st.actualDeparture) prev.actualDeparture = st.actualDeparture;
            }
            if (!prev.plannedArrival && st.plannedArrival) prev.plannedArrival = st.plannedArrival;
            if (!prev.actualArrival && st.actualArrival) prev.actualArrival = st.actualArrival;
            if (st.plannedDeparture) prev.plannedDeparture = st.plannedDeparture;
            if (uniqueReasons.length > 0) prev.disruptions = uniqueReasons;
        }
    });

    _resolveStationsDisruptionsInContext(ordered, '');
    return ordered;
}

/**
 * Rozpoznaje charakter częściowego odwołania pociągu:
 * - 'none': brak statusu PartialCancelled
 * - 'tail_cancelled': odwołanie dalszego biegu do stacji końcowej
 * - 'mid_active_gap': pociąg przed/w trakcie odwołanego odcinka pośredniego (ma jechać dalej od stacji wznowienia)
 * - 'mid_resumed': pociąg wznowił bieg po wcześniejszym odwołanym odcinku (lub jedzie przed przyszłym odwołanym odcinkiem) i kontynuuje trasę
 * - 'mid_completed': pociąg mimo odwołanego odcinka po drodze dotarł do stacji końcowej i zakończył bieg
 * @param {Object|null} liveDetails
 * @param {string} rawStatus
 * @param {number|null} [currentDelay=null]
 * @returns {Object}
 */
export function analizujCzescioweOdwolanie(liveDetails, rawStatus, currentDelay = null) {
    const stLower = String(rawStatus || '').toLowerCase();
    const isCompletedRaw = (stLower === 'completed' || stLower === 'terminated' || stLower === 'finished');
    const isPartialCancelled = (stLower === 'partialcancelled' || stLower === 'partial_cancelled');

    if (!isPartialCancelled) {
            return {
                isPartialCancelled: false,
                mode: 'none',
                isTailCancelled: false,
                isCompleted: isCompletedRaw,
                cancelledSegment: null,
                lastConfIdx: -1,
                firstConfIdx: -1,
                cancelFromIdx: -1,
                cancelFirstStopIdx: -1,
                cancelToIdx: -1,
                tailCancelStartIdx: -1,
                hasFutureMidGap: false,
                hasFutureCancellation: false
            };
    }

    const stArr = scalZduplikowaneStacjeLive(liveDetails && Array.isArray(liveDetails.stations) ? liveDetails.stations : []);
    if (stArr.length === 0) {
        return {
            isPartialCancelled: true,
            mode: 'tail_cancelled',
            isTailCancelled: true,
            isCompleted: false,
            cancelledSegment: null,
            lastConfIdx: -1,
            firstConfIdx: -1,
            cancelFromIdx: -1,
            cancelFirstStopIdx: 0,
            cancelToIdx: -1,
            tailCancelStartIdx: 0,
            hasFutureMidGap: false,
            hasFutureCancellation: false
        };
    }

    let firstConfIdx = -1;
    let lastConfIdx = -1;
    for (let i = 0; i < stArr.length; i++) {
        if (stArr[i] && stArr[i].isConfirmed === true) {
            if (firstConfIdx === -1) firstConfIdx = i;
            lastConfIdx = i;
        }
    }

    let hasAnyExplicitCancel = false;
    for (let i = 0; i < stArr.length; i++) {
        if (stArr[i] && stArr[i].isCancelled === true) {
            hasAnyExplicitCancel = true;
            break;
        }
    }

    let cancelledSegment = _extractCancelledSegmentFromStations(stArr);
    let cancelFromIdx = -1;
    let cancelToIdx = -1;
    if (cancelledSegment && cancelledSegment.toStation) {
        const fromMatches = cancelledSegment.fromStation ? _findMatchingStationIndices(stArr, cancelledSegment.fromStation) : [];
        const toMatches = _findMatchingStationIndices(stArr, cancelledSegment.toStation);
        if (fromMatches.length > 0 && toMatches.length > 0) {
            let bestPair = null;
            for (let fi = 0; fi < fromMatches.length; fi++) {
                for (let ti = 0; ti < toMatches.length; ti++) {
                    const fIdx = fromMatches[fi];
                    const tIdx = toMatches[ti];
                    if (fIdx < tIdx) {
                        let unconfInside = 0;
                        for (let k = fIdx + 1; k <= tIdx; k++) {
                            if (stArr[k] && stArr[k].isConfirmed !== true) unconfInside++;
                        }
                        const span = tIdx - fIdx;
                        const hasUnconf = unconfInside > 0 ? 1 : 0;
                        if (!bestPair || hasUnconf > bestPair.hasUnconf || (hasUnconf === bestPair.hasUnconf && span < bestPair.span)) {
                            bestPair = { hasUnconf: hasUnconf, span: span, fIdx: fIdx, tIdx: tIdx };
                        }
                    }
                }
            }
            if (bestPair) {
                cancelFromIdx = bestPair.fIdx;
                cancelToIdx = bestPair.tIdx;
            } else {
                cancelFromIdx = fromMatches[0];
                cancelToIdx = toMatches[toMatches.length - 1];
            }
        } else if (toMatches.length > 0) {
            cancelToIdx = toMatches[toMatches.length - 1];
        }
    }

    // Fallback do podziału grafu PLK (_plkSplitDuplicate), gdy dis[] nie zawiera relacji odwołanego odcinka (np. IC 18107/18106 GRYF)
    // (wyłącznie gdy brak jakiegokolwiek komunikatu tekstowego o odcinku — tekst PLK ma zawsze priorytet, np. IC 5326 Chynów -> Kraków)
    if (!cancelledSegment && !hasAnyExplicitCancel) {
        const splitSeg = _extractCancelledSegmentFromPlkSplits(stArr, firstConfIdx, lastConfIdx);
        if (splitSeg) {
            cancelledSegment = {
                fromStation: splitSeg.fromStation,
                toStation: splitSeg.toStation,
                fromSplitBoundary: true
            };
            cancelFromIdx = splitSeg.cancelFromIdx;
            cancelToIdx = splitSeg.cancelToIdx;
        }
    }

    let hasTrailingExplicitCancel = false;
    let firstTrailingExplicitCancelIdx = -1;
    for (let i = lastConfIdx + 1; i < stArr.length; i++) {
        if (stArr[i] && stArr[i].isCancelled === true) {
            hasTrailingExplicitCancel = true;
            firstTrailingExplicitCancelIdx = i;
            break;
        }
    }

    const earlierUnconfirmedIdxs = [];
    let hasEarlierSplitCancel = false;
    if (lastConfIdx > 0) {
        for (let i = 0; i < lastConfIdx; i++) {
            const st = stArr[i];
            if (!st) continue;
            if (st.isConfirmed !== true) {
                earlierUnconfirmedIdxs.push(i);
            }
            const adm = (st.arrivalDelayMinutes !== null && st.arrivalDelayMinutes !== undefined) ? Number(st.arrivalDelayMinutes) : null;
            const ddm = (st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined) ? Number(st.departureDelayMinutes) : null;
            if (st.isCancelled === true || (
                st._plkSplitDuplicate === true && (
                    st._plkSplitZeroDep === true ||
                    (adm !== null && adm > 5 && (ddm === null || ddm === 0)) ||
                    ((adm === null || adm === 0) && ddm !== null && ddm > 5)
                )
            )) {
                hasEarlierSplitCancel = true;
            }
        }
    }
    const hasEarlierUnconfirmedGap = (earlierUnconfirmedIdxs.length > 0);
    const hasEarlierCancelledGap = (hasEarlierUnconfirmedGap || hasEarlierSplitCancel);

    if (!cancelledSegment && hasEarlierUnconfirmedGap) {
        const gapStart = earlierUnconfirmedIdxs[0];
        const gapEnd = earlierUnconfirmedIdxs[earlierUnconfirmedIdxs.length - 1];
        const fromIdx = gapStart > 0 ? (gapStart - 1) : 0;
        const toIdx = Math.min(stArr.length - 1, gapEnd + 1);
        const fromName = stArr[fromIdx] ? stArr[fromIdx].stationName : '';
        const toName = stArr[toIdx] ? stArr[toIdx].stationName : '';
        if (fromName && toName && _normalizeDelayStationName(fromName) !== _normalizeDelayStationName(toName)) {
            cancelledSegment = {
                fromStation: fromName,
                toStation: toName,
                inferred: true
            };
            if (cancelFromIdx < 0) cancelFromIdx = fromIdx;
            if (cancelToIdx < 0) cancelToIdx = toIdx;
        }
    }

    const computeCancelFirstStopIdx = function(fIdx, tIdx) {
        if (fIdx < 0 || tIdx < 0) return -1;
        if (fIdx === 0) return 0;
        const fromSt = stArr[fIdx];
        if (!fromSt) return fIdx;
        if (fromSt.isConfirmed === true || fromSt._plkSplitDuplicate === true) {
            return fIdx + 1;
        }
        if (lastConfIdx >= 0 && lastConfIdx === fIdx - 1) {
            return fIdx;
        }
        return fIdx + 1;
    };

    const trailingStartIdx = Math.max(0, lastConfIdx + 1);
    let trailingCount = 0;
    let trailingWithForecastCount = 0;
    let trailingCancelMention = false;
    for (let i = trailingStartIdx; i < stArr.length; i++) {
        const st = stArr[i];
        if (!st) continue;
        trailingCount++;
        if (_stationHasForecastDelay(st)) trailingWithForecastCount++;
        if (stacjaMaKomunikatOdwolania(st)) trailingCancelMention = true;
    }
    const trailingNoForecastCount = trailingCount - trailingWithForecastCount;
    const allTrailingHaveActiveForecast = (trailingCount > 0 && trailingWithForecastCount === trailingCount);
    const lastConfIsTerminationBoundary = (lastConfIdx >= 0 && _isSplitTerminationBoundary(stArr[lastConfIdx]));

    const finalSt = stArr[stArr.length - 1];
    const finalTimeStr = finalSt ? (finalSt.actualArrival || finalSt.plannedArrival || finalSt.plannedDeparture || '') : '';
    let expiredAtTerminus = false;
    if (finalTimeStr) {
        let finalMs = 0;
        try { finalMs = new Date(finalTimeStr).getTime(); } catch (e) {}
        const dOffsetMs = (finalSt && finalSt.actualArrival) ? 0 : (Math.max(0, currentDelay || 0) * 60000);
        if (finalMs && !isNaN(finalMs) && Date.now() > (finalMs + dOffsetMs + 20 * 60000)) {
            expiredAtTerminus = true;
        }
    }

    const lastStReached = (lastConfIdx === stArr.length - 1);
    let mode = 'tail_cancelled';
    let isCompleted = false;
    let tailCancelStartIdx = -1;

    if (lastStReached) {
        mode = 'mid_completed';
        isCompleted = true;
    } else if (hasTrailingExplicitCancel) {
        if (firstTrailingExplicitCancelIdx === lastConfIdx + 1) {
            mode = 'tail_cancelled';
            tailCancelStartIdx = firstTrailingExplicitCancelIdx;
        } else {
            mode = 'mid_resumed';
            tailCancelStartIdx = firstTrailingExplicitCancelIdx;
        }
    } else if (cancelToIdx >= 0) {
        const firstCancStop = computeCancelFirstStopIdx(cancelFromIdx, cancelToIdx);
        if (cancelToIdx === stArr.length - 1) {
            if (cancelFromIdx > 0 && lastConfIdx < cancelFromIdx) {
                mode = 'mid_resumed';
                tailCancelStartIdx = firstCancStop >= 0 ? firstCancStop : (cancelFromIdx + 1);
            } else {
                mode = 'tail_cancelled';
                tailCancelStartIdx = firstCancStop >= 0 ? Math.max(firstCancStop, lastConfIdx + 1) : Math.max(0, lastConfIdx + 1);
            }
        } else if (lastConfIdx >= cancelToIdx) {
            if (expiredAtTerminus) {
                mode = 'mid_completed';
                isCompleted = true;
            } else {
                mode = 'mid_resumed';
            }
        } else if (cancelFromIdx > 0 && lastConfIdx < cancelFromIdx) {
            mode = 'mid_resumed';
        } else if (expiredAtTerminus && trailingWithForecastCount === 0) {
            mode = 'tail_cancelled';
            tailCancelStartIdx = Math.max(0, lastConfIdx + 1);
        } else {
            mode = 'mid_active_gap';
        }
    } else if (hasEarlierCancelledGap && lastConfIdx >= 0 && lastConfIdx < stArr.length - 1) {
        const trailingLooksAlsoCancelled = Boolean(
            trailingCancelMention ||
            (lastConfIsTerminationBoundary && !allTrailingHaveActiveForecast)
        );
        if (trailingLooksAlsoCancelled) {
            mode = 'tail_cancelled';
            tailCancelStartIdx = lastConfIdx + 1;
        } else if (expiredAtTerminus && trailingNoForecastCount === trailingCount) {
            mode = 'mid_completed';
            isCompleted = true;
        } else {
            mode = 'mid_resumed';
        }
    } else if (lastConfIdx >= 0 && lastConfIdx < stArr.length - 1) {
        const resumeIdx = !expiredAtTerminus ? _findResumeAfterGapIdx(stArr, lastConfIdx + 1) : -1;
        if (resumeIdx > lastConfIdx + 1) {
            mode = 'mid_active_gap';
            cancelFromIdx = lastConfIdx;
            cancelToIdx = resumeIdx;
            if (!cancelledSegment && stArr[cancelFromIdx] && stArr[cancelToIdx]) {
                cancelledSegment = {
                    fromStation: stArr[cancelFromIdx].stationName,
                    toStation: stArr[cancelToIdx].stationName,
                    inferred: true
                };
            }
        } else {
            let futureSplitIdx = -1;
            if (!lastConfIsTerminationBoundary && _stationHasForecastDelay(stArr[lastConfIdx + 1])) {
                for (let i = lastConfIdx + 1; i < stArr.length - 1; i++) {
                    if (_isSplitTerminationBoundary(stArr[i])) {
                        let afterAllNone = true;
                        for (let j = i + 1; j < stArr.length; j++) {
                            if (_stationHasForecastDelay(stArr[j])) {
                                afterAllNone = false;
                                break;
                            }
                        }
                        if (afterAllNone) {
                            futureSplitIdx = i;
                            break;
                        }
                    }
                }
            }
            if (futureSplitIdx >= 0) {
                mode = 'mid_resumed';
                tailCancelStartIdx = futureSplitIdx + 1;
            } else {
                mode = 'tail_cancelled';
                tailCancelStartIdx = lastConfIdx + 1;
            }
        }
    } else {
        const headResumeIdx = !expiredAtTerminus ? _findResumeAfterGapIdx(stArr, 0) : -1;
        if (headResumeIdx > 0) {
            mode = 'mid_active_gap';
            cancelFromIdx = 0;
            cancelToIdx = headResumeIdx;
            if (!cancelledSegment && stArr[0] && stArr[headResumeIdx]) {
                cancelledSegment = {
                    fromStation: stArr[0].stationName,
                    toStation: stArr[headResumeIdx].stationName,
                    inferred: true
                };
            }
        } else {
            mode = 'tail_cancelled';
            tailCancelStartIdx = 0;
        }
    }

    const cancelFirstStopIdx = computeCancelFirstStopIdx(cancelFromIdx, cancelToIdx);
    const hasFutureMidGap = Boolean(
        mode === 'mid_resumed' &&
        cancelFromIdx > 0 &&
        cancelToIdx > cancelFromIdx &&
        cancelToIdx < stArr.length - 1 &&
        lastConfIdx < cancelFromIdx
    );

    return {
        isPartialCancelled: true,
        mode: mode,
        isTailCancelled: (mode === 'tail_cancelled'),
        isCompleted: isCompleted,
        cancelledSegment: cancelledSegment,
        lastConfIdx: lastConfIdx,
        firstConfIdx: firstConfIdx,
        cancelFromIdx: cancelFromIdx,
        cancelFirstStopIdx: cancelFirstStopIdx,
        cancelToIdx: cancelToIdx,
        tailCancelStartIdx: tailCancelStartIdx,
        hasFutureMidGap: hasFutureMidGap,
        hasFutureCancellation: Boolean(mode === 'mid_resumed' && (tailCancelStartIdx >= 0 || hasFutureMidGap))
    };
}

/**
 * Wykrywa objazdy, dodatkowe nieplanowane postoje oraz przesunięcia kolejności postojów
 * na podstawie porównania plannedSequenceNumber vs actualSequenceNumber z PLK PDP API.
 * @param {Array} liveStations
 * @returns {Object}
 */
export function analizujObjazdPociagu(liveStations, skippedStations = []) {
    const cleanSkipped = [];
    const seenSkipped = new Set();
    if (Array.isArray(skippedStations)) {
        skippedStations.forEach(function(s) {
            const txt = String(s || '').trim();
            const key = txt.toUpperCase();
            if (txt && !seenSkipped.has(key)) {
                seenSkipped.add(key);
                cleanSkipped.push(txt);
            }
        });
    }

    const empty = {
        hasDetour: cleanSkipped.length > 0,
        extraStops: [],
        shiftedStops: [],
        cancelledStops: [],
        skippedStations: cleanSkipped,
        extraStopsCount: 0,
        shiftedStopsCount: 0,
        cancelledStopsCount: 0,
        skippedStationsCount: cleanSkipped.length
    };
    if (!Array.isArray(liveStations) || liveStations.length === 0) {
        return empty;
    }

    const extraStops = [];
    const shiftedStops = [];
    const cancelledStops = [];
    let maxPsnSeen = -Infinity;

    liveStations.forEach(function(st) {
        if (!st || !st.stationName) return;
        const psn = (st.plannedSequenceNumber !== undefined && st.plannedSequenceNumber !== null && !isNaN(Number(st.plannedSequenceNumber))) ? Number(st.plannedSequenceNumber) : null;
        const asn = (st.actualSequenceNumber !== undefined && st.actualSequenceNumber !== null && !isNaN(Number(st.actualSequenceNumber))) ? Number(st.actualSequenceNumber) : null;
        const isCancelled = (st.isCancelled === true);
        const isExtra = (st.isExtraStop === true) || (psn === null && asn !== null && !isCancelled);

        // Prawdziwa zmiana kolejności stacji handlowych = inwersja psn (psn < maxPsnSeen),
        // a NIE samo przesunięcie psn != asn spowodowane punktami technicznymi lub duplikatem stacji początkowej.
        let isReordered = false;
        if (!isCancelled && !isExtra && psn !== null) {
            if (psn < maxPsnSeen) {
                isReordered = true;
            } else {
                maxPsnSeen = psn;
            }
        }

        if (isCancelled) {
            cancelledStops.push(st);
        }
        if (isExtra) {
            extraStops.push(st);
        } else if (isReordered) {
            shiftedStops.push(st);
        }
    });

    return {
        hasDetour: (extraStops.length > 0 || shiftedStops.length > 0 || cleanSkipped.length > 0),
        extraStops: extraStops,
        shiftedStops: shiftedStops,
        cancelledStops: cancelledStops,
        skippedStations: cleanSkipped,
        extraStopsCount: extraStops.length,
        shiftedStopsCount: shiftedStops.length,
        cancelledStopsCount: cancelledStops.length,
        skippedStationsCount: cleanSkipped.length
    };
}

/**
 * Wygodna funkcja pobierająca zbiorcze info lub detale dla pojedynczego pociągu
 * @param {string|number} trainNumber
 * @param {string} [date]
 * @param {Object} [options]
 * @param {boolean} [options.includeDetails=true]
 * @param {boolean} [options.force=false]
 * @returns {Promise<Object>}
 */
export async function pobierzOpoznienieDlaPociagu(trainNumber, date = null, options = {}) {
    if (!trainNumber) return { found: false, delay: null, live: null, summary: null };
    const nr = String(trainNumber).trim();
    const altNr = pobierzParzystyOdpowiednikNumeru(nr);
    const force = options.force === true;
    const forceSummary = options.forceSummary !== undefined ? (options.forceSummary === true) : force;
    const includeDetails = options.includeDetails !== false;

    // 1. Ustalenie daty operacyjnej (Polska)
    const today = getDzisiejszaDataOperacyjna();
    const targetDate = date ? String(date).trim() : today;
    const isToday = (targetDate === today);

    // 2. Pobranie szybkiego stanu zbiorczego (delays_summary/current) i bezwzględna weryfikacja daty operacyjnej
    let summaryInfo = null;
    const { map: summaryMap, meta: summaryMeta } = await pobierzSzybkieOpoznienia({ force: forceSummary });
    if (summaryMeta && !summaryMeta.isStale) {
        const candidate = summaryMap.get(nr) || (altNr ? summaryMap.get(altNr) : null) || null;
        if (candidate) {
            const candDate = _extractOperatingDateFromId(candidate.id, candidate.operatingDate);
            // KRYTYCZNE: przyjmujemy wpis z podsumowania WYŁĄCZNIE wtedy, gdy jego data operacyjna
            // odpowiada dokładnie wybranej dacie kursowania pociągu (targetDate)!
            // Zapobiega to nakładaniu zaszłości z poprzednich dni (np. 61170_2026-11-10) na dzisiejszy pociąg, który jeszcze nie wyruszył.
            if (!candDate ? isToday : (candDate === targetDate)) {
                summaryInfo = candidate;
            }
        }

        // Fallback dla pociągów odwołanych całkowicie (X) / częściowo (Q) ujętych w delays_summary/current.cancelledTrains
        if (!summaryInfo && Array.isArray(summaryMeta.cancelledTrains) && summaryMeta.cancelledTrains.length > 0) {
            const matchedCancelled = summaryMeta.cancelledTrains.find(function(ct) {
                if (!ct) return false;
                const ctNum = ct.trainNumber ? String(ct.trainNumber).trim() : '';
                const ctAlt = ct.altTrainNumber ? String(ct.altTrainNumber).trim() : '';
                const numMatch = (ctNum === nr) || (ctAlt === nr) || (altNr && (ctNum === altNr || ctAlt === altNr));
                if (!numMatch) return false;
                const ctDate = _extractOperatingDateFromId(ct.id, ct.operatingDate);
                return !ctDate ? isToday : (ctDate === targetDate);
            });
            if (matchedCancelled) {
                summaryInfo = Object.assign({}, matchedCancelled, {
                    currentDelayMinutes: (matchedCancelled.currentDelayMinutes !== null && matchedCancelled.currentDelayMinutes !== undefined) ? parseInt(matchedCancelled.currentDelayMinutes, 10) : 0,
                    maxDelayMinutes: (matchedCancelled.maxDelayMinutes !== null && matchedCancelled.maxDelayMinutes !== undefined) ? parseInt(matchedCancelled.maxDelayMinutes, 10) : 0
                });
            }
        }
    }

    // 3. Pobranie szczegółów trasy (delays_live)
    let liveDetails = null;
    if (includeDetails) {
        let specificDocId = null;
        if (summaryInfo && summaryInfo.id && String(summaryInfo.id).endsWith('_' + targetDate)) {
            specificDocId = summaryInfo.id;
        }
        liveDetails = await pobierzSzczegolyPociagu(nr, targetDate, force, specificDocId);
    }

    // Weryfikacja zgodności daty operacyjnej i świeżości liveDetails
    if (liveDetails) {
        const liveOpDate = _extractOperatingDateFromId(liveDetails.id, liveDetails.operatingDate);
        if (liveOpDate && liveOpDate !== targetDate) {
            liveDetails = null;
        }
    }
    if (liveDetails && !summaryInfo) {
        const yest = new Date();
        yest.setDate(yest.getDate() - 1);
        const yesterdayStr = yest.getFullYear() + '-' + String(yest.getMonth() + 1).padStart(2, '0') + '-' + String(yest.getDate()).padStart(2, '0');
        const isCurrentOrOvernight = isToday || (targetDate === yesterdayStr);

        if (isCurrentOrOvernight) {
            let liveGenMs = 0;
            const liveTimeStr = liveDetails.generatedAt || liveDetails.lastUpdated;
            if (liveTimeStr) {
                try { liveGenMs = new Date(liveTimeStr).getTime(); } catch (e) {}
            }
            const maxLiveAgeMs = Math.max(getMaxSummaryAgeMs(), 90 * 60 * 1000);
            if (liveGenMs && !isNaN(liveGenMs) && (Date.now() - liveGenMs > maxLiveAgeMs)) {
                const st = String(liveDetails.status || '').toLowerCase();
                if (st !== 'completed' && st !== 'terminated' && st !== 'cancelled' && st !== 'partialcancelled' && st !== 'partial_cancelled') {
                    liveDetails = null;
                }
            }
        }
    }

    const currentDelay = (liveDetails && liveDetails.currentDelayMinutes !== undefined)
        ? parseInt(liveDetails.currentDelayMinutes, 10)
        : (summaryInfo ? summaryInfo.currentDelayMinutes : null);

    let resolvedLastStation = (liveDetails && liveDetails.lastConfirmedStation && liveDetails.lastConfirmedStation.stationName)
        ? liveDetails.lastConfirmedStation.stationName
        : (summaryInfo ? summaryInfo.lastStation : '');
    let resolvedNextStation = (liveDetails && liveDetails.nextStation && liveDetails.nextStation.stationName)
        ? liveDetails.nextStation.stationName
        : (summaryInfo ? summaryInfo.nextStation : '');
    let resolvedProgress = (liveDetails && liveDetails.progress)
        ? liveDetails.progress
        : (summaryInfo ? summaryInfo.progress : '');
    let resolvedStatus = (liveDetails && liveDetails.status)
        ? liveDetails.status
        : (summaryInfo ? (summaryInfo.status || 'InProgress') : 'NoData');

    // 4. Normalizacja sekwencji stacji w liveDetails (obsługa duplikatów po ZKA, odwołanych odcinków
    //    w środku trasy oraz ochrona przed pokazywaniem pociągu w wykonaniu przed odjazdem ze stacji początkowej)
    if (liveDetails && Array.isArray(liveDetails.stations) && liveDetails.stations.length > 0) {
        const dedupedStations = scalZduplikowaneStacjeLive(liveDetails.stations);
        liveDetails = Object.assign({}, liveDetails, { stations: dedupedStations });
        const stArr = dedupedStations;
        let lastConfIdx = -1;
        for (let i = 0; i < stArr.length; i++) {
            if (stArr[i] && stArr[i].isConfirmed === true) {
                lastConfIdx = i;
            }
        }

        const stLower = String(resolvedStatus || '').toLowerCase();
        const isFullCancelled = (stLower === 'cancelled');
        const partialCheck = analizujCzescioweOdwolanie(liveDetails, resolvedStatus, currentDelay);

        if (lastConfIdx >= 0) {
            // Jeśli pociąg ma potwierdzoną stację lastConfIdx, to wszystkie wcześniejsze stacje (0..lastConfIdx)
            // zostały już minięte (nawet jeśli na odcinku ZKA PLK nie ustawiło isConfirmed: true).
            resolvedLastStation = stArr[lastConfIdx].stationName || resolvedLastStation;
            resolvedNextStation = (lastConfIdx + 1 < stArr.length)
                ? (stArr[lastConfIdx + 1].stationName || '')
                : '';
            resolvedProgress = (lastConfIdx + 1) + ' / ' + stArr.length;

            if (!isFullCancelled && !partialCheck.isTailCancelled && partialCheck.mode !== 'mid_active_gap') {
                if (lastConfIdx === stArr.length - 1 || partialCheck.isCompleted) {
                    if (!partialCheck.isPartialCancelled) {
                        resolvedStatus = 'Completed';
                    }
                    resolvedLastStation = stArr[stArr.length - 1].stationName || resolvedLastStation;
                    resolvedNextStation = '';
                    resolvedProgress = stArr.length + ' / ' + stArr.length;
                } else {
                    // Sprawdzenie czy pociąg nie zakończył już biegu na końcowym niepotwierdzonym odcinku (np. ZKA Białogard -> Kołobrzeg)
                    const finalSt = stArr[stArr.length - 1];
                    const finalTimeStr = finalSt ? (finalSt.plannedArrival || finalSt.plannedDeparture || '') : '';
                    if (finalTimeStr) {
                        let finalMs = 0;
                        try { finalMs = new Date(finalTimeStr).getTime(); } catch (e) {}
                        const dOffsetMs = Math.max(0, currentDelay || 0) * 60000;
                        if (finalMs && !isNaN(finalMs) && Date.now() > (finalMs + dOffsetMs + 20 * 60000)) {
                            if (!partialCheck.isPartialCancelled) {
                                resolvedStatus = 'Completed';
                            }
                            resolvedLastStation = finalSt.stationName || resolvedLastStation;
                            resolvedNextStation = '';
                            resolvedProgress = stArr.length + ' / ' + stArr.length;
                        }
                    }
                }
            }
        } else if (!isFullCancelled && !partialCheck.isPartialCancelled) {
            // Brak jakiejkolwiek potwierdzonej stacji: sprawdzamy czy pociąg w ogóle już wyruszył
            const firstSt = stArr[0];
            const firstDepStr = firstSt ? (firstSt.plannedDeparture || firstSt.plannedArrival || '') : '';
            if (firstDepStr) {
                let firstDepMs = 0;
                try { firstDepMs = new Date(firstDepStr).getTime(); } catch (e) {}
                if (firstDepMs && !isNaN(firstDepMs) && Date.now() < (firstDepMs - 10 * 60000) && (currentDelay === null || currentDelay <= 0)) {
                    liveDetails = null;
                    summaryInfo = null;
                }
            }
        }
    }

    const isFound = (summaryInfo !== null) || (liveDetails !== null);
    const finalPartialInfo = isFound ? analizujCzescioweOdwolanie(liveDetails, resolvedStatus, currentDelay) : null;
    const finalDetourInfo = isFound
        ? analizujObjazdPociagu(
            liveDetails && Array.isArray(liveDetails.stations) ? liveDetails.stations : [],
            liveDetails && Array.isArray(liveDetails.skippedStations) ? liveDetails.skippedStations : []
        )
        : null;
    const hasLiveStationsArr = Boolean(liveDetails && Array.isArray(liveDetails.stations) && liveDetails.stations.length > 0);
    if (finalDetourInfo && !finalDetourInfo.hasDetour && !hasLiveStationsArr && summaryInfo && summaryInfo.hasDetour === true) {
        finalDetourInfo.hasDetour = true;
        if (summaryInfo.extraStopsCount) finalDetourInfo.extraStopsCount = Number(summaryInfo.extraStopsCount);
    }

    return {
        found: isFound,
        trainNumber: nr,
        operatingDate: targetDate,
        currentDelayMinutes: isFound ? currentDelay : null,
        summary: summaryInfo,
        live: liveDetails,
        partialCancelInfo: finalPartialInfo,
        detourInfo: finalDetourInfo,
        generatedAt: (function() {
            const liveGen = (liveDetails && (liveDetails.generatedAt || liveDetails.lastUpdated)) ? (liveDetails.generatedAt || liveDetails.lastUpdated) : '';
            const sumGen = (_cachedSummaryMeta && _cachedSummaryMeta.generatedAt) ? _cachedSummaryMeta.generatedAt : '';
            if (liveGen && sumGen) {
                const lMs = new Date(liveGen).getTime() || 0;
                const sMs = new Date(sumGen).getTime() || 0;
                return sMs >= lMs ? sumGen : liveGen;
            }
            return sumGen || liveGen || '';
        })(),
        maxDelayMinutes: (liveDetails && liveDetails.maxDelayMinutes !== undefined) 
            ? liveDetails.maxDelayMinutes 
            : (summaryInfo ? summaryInfo.maxDelayMinutes : null),
        lastStation: isFound ? resolvedLastStation : '',
        nextStation: isFound ? resolvedNextStation : '',
        progress: isFound ? resolvedProgress : '',
        status: isFound ? resolvedStatus : 'NoData'
    };
}

/**
 * Zwraca bieżący stan i czas ważności pakietu opóźnień PLK-API_DELAY (5 stanów):
 * - 'fresh': Aktualna
 * - 'stale': Przeterminowana
 * - 'syncing': Trwa synchronizacja
 * - 'waiting': Oczekuję na synchronizację
 * - 'offline': Brak połączenia z bazą opóźnień
 * (oraz 'disabled', gdy użytkownik wyłączył opóźnienia w ustawieniach)
 * @param {string} [overrideGeneratedAt] - opcjonalny znacznik generatedAt z aktywnego pociągu
 * @param {Object} [options] - { isSyncing?: boolean, lastPollAttemptMs?: number }
 * @returns {Object}
 */
export function pobierzStanPakietuOpoznien(overrideGeneratedAt = '', options = {}) {
    const cycleMs = getScriptCycleMs();
    const maxAgeMs = getMaxSummaryAgeMs();
    const isSyncingNow = Boolean(options && options.isSyncing) || _activeDelayFetchCount > 0;
    const isOfflineNow = (typeof navigator !== 'undefined' && navigator.onLine === false) || _lastDelayConnectionError;
    const lastPollAttemptMs = Number((options && options.lastPollAttemptMs) || 0);

    if (czyOpoznieniaWylaczone()) {
        return {
            state: 'disabled',
            label: 'WYŁ',
            generatedAt: '',
            generatedAtMs: 0,
            validUntilMs: 0,
            remainingMs: 0,
            ageMs: 0,
            expiredForMs: 0,
            autoPollAtMs: 0,
            retryInMs: 0,
            cycleMs: cycleMs,
            maxAgeMs: maxAgeMs,
            isOffline: isOfflineNow,
            isSyncing: false
        };
    }

    let genStr = overrideGeneratedAt || '';
    if (!genStr && _cachedSummaryMeta && _cachedSummaryMeta.generatedAt) {
        genStr = _cachedSummaryMeta.generatedAt;
    }
    if (!genStr && _cachedLiveTrains.size > 0) {
        let newestMs = 0;
        _cachedLiveTrains.forEach(function(entry) {
            if (entry && entry.data && entry.data.generatedAt) {
                try {
                    const ms = new Date(entry.data.generatedAt).getTime();
                    if (!isNaN(ms) && ms > newestMs) {
                        newestMs = ms;
                        genStr = entry.data.generatedAt;
                    }
                } catch (e) {}
            }
        });
    }
    if (!genStr) {
        const sessionCached = _loadSummaryFromSessionStorage();
        if (sessionCached && sessionCached.meta && sessionCached.meta.generatedAt) {
            genStr = sessionCached.meta.generatedAt;
        }
    }

    let genMs = 0;
    if (genStr) {
        try { genMs = new Date(genStr).getTime(); } catch (e) {}
    }

    const now = Date.now();
    const validUntilMs = (genMs && !isNaN(genMs)) ? (genMs + cycleMs) : 0;
    const remainingMs = validUntilMs ? (validUntilMs - now) : 0;
    const ageMs = (genMs && !isNaN(genMs)) ? Math.max(0, now - genMs) : 0;
    const expiredForMs = validUntilMs ? Math.max(0, now - validUntilMs) : 0;
    const autoPollAtMs = validUntilMs ? (validUntilMs + DELAY_POLL_AFTER_EXPIRE_MS) : 0;
    const nextPollTargetMs = Math.max(
        autoPollAtMs,
        lastPollAttemptMs ? (lastPollAttemptMs + DELAY_POLL_AFTER_EXPIRE_MS) : 0
    );
    const retryInMs = nextPollTargetMs ? Math.max(0, nextPollTargetMs - now) : 0;

    if (isSyncingNow) {
        return {
            state: 'syncing',
            label: 'SYNC',
            generatedAt: genStr,
            generatedAtMs: genMs || 0,
            validUntilMs: validUntilMs,
            remainingMs: remainingMs,
            ageMs: ageMs,
            expiredForMs: expiredForMs,
            autoPollAtMs: autoPollAtMs,
            retryInMs: 0,
            cycleMs: cycleMs,
            maxAgeMs: maxAgeMs,
            isOffline: isOfflineNow,
            isSyncing: true
        };
    }

    if (isOfflineNow) {
        return {
            state: 'offline',
            label: 'OFF',
            generatedAt: genStr,
            generatedAtMs: genMs || 0,
            validUntilMs: validUntilMs,
            remainingMs: remainingMs,
            ageMs: ageMs,
            expiredForMs: expiredForMs,
            autoPollAtMs: autoPollAtMs,
            retryInMs: retryInMs,
            cycleMs: cycleMs,
            maxAgeMs: maxAgeMs,
            isOffline: true,
            isSyncing: false
        };
    }

    if (!genMs || isNaN(genMs)) {
        const waitSec = retryInMs > 0 ? Math.max(1, Math.ceil(retryInMs / 1000)) : 0;
        return {
            state: 'waiting',
            label: waitSec > 0 ? (waitSec + 's') : 'OCZ',
            generatedAt: '',
            generatedAtMs: 0,
            validUntilMs: 0,
            remainingMs: 0,
            ageMs: 0,
            expiredForMs: 0,
            autoPollAtMs: 0,
            retryInMs: retryInMs,
            cycleMs: cycleMs,
            maxAgeMs: maxAgeMs,
            isOffline: false,
            isSyncing: false
        };
    }

    if (ageMs > maxAgeMs || (_cachedSummaryMeta && _cachedSummaryMeta.isStale && genStr === _cachedSummaryMeta.generatedAt)) {
        return {
            state: 'stale',
            label: '>' + Math.round(maxAgeMs / 60000) + 'm',
            generatedAt: genStr,
            generatedAtMs: genMs,
            validUntilMs: validUntilMs,
            remainingMs: remainingMs,
            ageMs: ageMs,
            expiredForMs: expiredForMs,
            autoPollAtMs: autoPollAtMs,
            retryInMs: retryInMs,
            cycleMs: cycleMs,
            maxAgeMs: maxAgeMs,
            isOffline: false,
            isSyncing: false
        };
    }

    if (remainingMs <= 0) {
        const waitSec = retryInMs > 0 ? Math.max(1, Math.ceil(retryInMs / 1000)) : 0;
        return {
            state: 'waiting',
            label: waitSec > 0 ? (waitSec + 's') : 'OCZ',
            generatedAt: genStr,
            generatedAtMs: genMs,
            validUntilMs: validUntilMs,
            remainingMs: remainingMs,
            ageMs: ageMs,
            expiredForMs: expiredForMs,
            autoPollAtMs: autoPollAtMs,
            retryInMs: retryInMs,
            cycleMs: cycleMs,
            maxAgeMs: maxAgeMs,
            isOffline: false,
            isSyncing: false
        };
    }

    const remMin = Math.max(1, Math.ceil(remainingMs / 60000));
    return {
        state: 'fresh',
        label: remMin + 'm',
        generatedAt: genStr,
        generatedAtMs: genMs,
        validUntilMs: validUntilMs,
        remainingMs: remainingMs,
        ageMs: ageMs,
        expiredForMs: 0,
        autoPollAtMs: autoPollAtMs,
        retryInMs: 0,
        cycleMs: cycleMs,
        maxAgeMs: maxAgeMs,
        isOffline: false,
        isSyncing: false
    };
}

/**
 * Subskrybuje zmiany na żywo w delays_summary/current
 * @param {Function} callback - wywoływane przy każdej zmianie z (summaryMap, meta)
 * @returns {Function} funkcja do wyrejestrowania nasłuchu (unsubscribe)
 */
export function subskrybujOpoznienia(callback) {
    if (typeof callback !== 'function' || czyOpoznieniaWylaczone()) return function() {};

    return onSnapshot(doc(delayDb, 'delays_summary', 'current'), function(docSnap) {
        if (!docSnap.exists()) return;
        const data = docSnap.data();
        const generatedAtStr = data.generatedAt || '';
        let genMs = 0;
        if (generatedAtStr) {
            try { genMs = new Date(generatedAtStr).getTime(); } catch (e) {}
        }
        const now = Date.now();
        const isStale = !genMs || isNaN(genMs) || ((now - genMs) > getMaxSummaryAgeMs());

        if (isStale) {
            const staleMeta = {
                generatedAt: generatedAtStr,
                isStale: true,
                staleAgeMinutes: genMs ? Math.round((now - genMs) / 60000) : null,
                inProgressCount: 0,
                delayedTrainsCount: 0,
                averageDelayMinutes: 0,
                cancelledTrains: [],
                cancelledTrainsCount: 0,
                networkStats: null,
                timestamp: now,
                nextFetchAt: now + RETRY_BACKOFF_MS
            };
            _cachedSummaryMap = new Map();
            _cachedSummaryMeta = staleMeta;
            callback(_cachedSummaryMap, staleMeta);
            return;
        }

        const todayStr = getDzisiejszaDataOperacyjna();
        const delaysMap = new Map();
        const trainsArr = Array.isArray(data.trains) ? data.trains : [];

        trainsArr.forEach(function(t) {
            if (t && t.trainNumber && !_isZombieSummaryEntry(t, todayStr)) {
                const key = String(t.trainNumber).trim();
                const explicitAltKey = t.altTrainNumber ? String(t.altTrainNumber).trim() : '';
                const altKey = explicitAltKey || pobierzParzystyOdpowiednikNumeru(key);
                const opDate = _extractOperatingDateFromId(t.id, t.operatingDate);
                const trainObj = {
                    id: t.id || '',
                    plkId: t.plkId || '',
                    trainNumber: key,
                    altTrainNumber: altKey || '',
                    explicitAltTrainNumber: explicitAltKey || '',
                    trainName: normalizujNazwePociaguPlk(t.trainName),
                    operatingDate: opDate,
                    routeSummary: t.routeSummary || '',
                    currentDelayMinutes: parseInt(t.currentDelayMinutes || 0, 10),
                    maxDelayMinutes: parseInt(t.maxDelayMinutes || 0, 10),
                    lastStation: normalizujNazweStacjiPlk(null, t.lastStation),
                    nextStation: normalizujNazweStacjiPlk(null, t.nextStation),
                    progress: t.progress || ''
                };
                _putTrainInSummaryMap(delaysMap, trainObj, todayStr);
            }
        });

        const nextFetchAt = _calculateNextFetchTimestamp(data.generatedAt);
        const meta = {
            generatedAt: data.generatedAt || '',
            isStale: false,
            inProgressCount: data.inProgressCount || trainsArr.length,
            delayedTrainsCount: data.delayedTrainsCount || 0,
            averageDelayMinutes: data.averageDelayMinutes || 0,
            timestamp: Date.now(),
            nextFetchAt: nextFetchAt
        };

        _cachedSummaryMap = delaysMap;
        _cachedSummaryMeta = meta;
        _cachedSummaryTimestamp = meta.timestamp;
        _cachedSummaryNextFetchAt = nextFetchAt;

        callback(delaysMap, meta);
    }, function(err) {
        console.warn('[DelaysService] Błąd nasłuchu onSnapshot:', err);
    });
}

/**
 * Klasyfikuje stopień opóźnienia wg standardów kolejowych (PKP PLK Ir-14 / UTK + Rozporządzenie UE 2021/782),
 * bez zaokrąglania w górę (obcięcie ułamków minut przez Math.trunc):
 * - 'ontime'  (<= 0 min):     Punktualnie (0 min / przed planem)
 * - 'planned' (1 – 5 min):    Planowo — próg punktualności PKP PLK / UTK (do 5 min 59 s wg Ir-14)
 * - 'delayed' (6 – 59 min):   Opóźnienie (podstawowe)
 * - 'major'   (60 – 119 min): Znaczne opóźnienie (I próg — 25% zwrotu / rezygnacja 100%)
 * - 'severe'  (>= 120 min):   Duże opóźnienie (II próg — 50% zwrotu, najcięższa kategoria UTK)
 * @param {number|string|null} delayMinutes
 * @returns {Object}
 */
export function klasyfikujStopienOpoznienia(delayMinutes) {
    const raw = Number(delayMinutes);
    const d = isNaN(raw) ? 0 : Math.trunc(raw);

    if (d <= 0) {
        return {
            tier: 'ontime',
            cssKey: 'on-time',
            stickyCls: 'is-ontime',
            isKey: 'is-ok',
            delayPillCls: 'delay-0',
            badgeCls: 'badge-ok',
            label: 'Punktualnie (0 min)',
            subtext: '',
            color: '#10b981',
            lightColor: '#059669',
            badgeBg: '#059669',
            bgColor: 'rgba(16, 185, 129, 0.15)',
            borderColor: 'rgba(16, 185, 129, 0.4)',
            icon: 'check_circle',
            isDelayed: false
        };
    }

    if (d <= 5) {
        return {
            tier: 'planned',
            cssKey: 'minor',
            stickyCls: 'is-minor',
            isKey: 'is-minor',
            delayPillCls: 'delay-planned',
            badgeCls: 'badge-planned',
            label: 'Planowo (≤ 5 min)',
            subtext: '',
            color: '#84cc16',
            lightColor: '#4d7c0f',
            badgeBg: '#65a30d',
            bgColor: 'rgba(132, 204, 22, 0.16)',
            borderColor: 'rgba(132, 204, 22, 0.45)',
            icon: 'schedule',
            isDelayed: false
        };
    }

    if (d < 60) {
        return {
            tier: 'delayed',
            cssKey: 'moderate',
            stickyCls: 'is-moderate',
            isKey: 'is-mod',
            delayPillCls: 'delay-mod',
            badgeCls: 'badge-warn',
            label: 'Opóźnienie (6–59 min)',
            subtext: '',
            color: '#f97316',
            lightColor: '#c2410c',
            badgeBg: '#ea580c',
            bgColor: 'rgba(249, 115, 22, 0.18)',
            borderColor: 'rgba(249, 115, 22, 0.48)',
            icon: 'warning',
            isDelayed: true
        };
    }

    if (d < 120) {
        return {
            tier: 'major',
            cssKey: 'major',
            stickyCls: 'is-major',
            isKey: 'is-major',
            delayPillCls: 'delay-high',
            badgeCls: 'badge-bad',
            label: 'Znaczne opóźnienie (60–119 min)',
            subtext: '',
            color: '#ef4444',
            lightColor: '#dc2626',
            badgeBg: '#dc2626',
            bgColor: 'rgba(239, 68, 68, 0.2)',
            borderColor: 'rgba(239, 68, 68, 0.5)',
            icon: 'report_problem',
            isDelayed: true
        };
    }

    return {
        tier: 'severe',
        cssKey: 'severe',
        stickyCls: 'is-severe',
        isKey: 'is-severe',
        delayPillCls: 'delay-severe',
        badgeCls: 'badge-severe',
        label: 'Duże opóźnienie (≥ 120 min)',
        subtext: '',
        color: '#e879f9',
        lightColor: '#a21caf',
        badgeBg: '#a21caf',
        bgColor: 'rgba(192, 38, 211, 0.2)',
        borderColor: 'rgba(217, 70, 239, 0.55)',
        icon: 'crisis_alert',
        isDelayed: true
    };
}

/**
 * Formatuje liczbę minut opóźnienia do czytelnego obiektu stylu i etykiety
 * @param {number|null} delayMinutes
 * @returns {Object}
 */
export function formatujStatusOpoznienia(delayMinutes) {
    if (delayMinutes === null || delayMinutes === undefined || isNaN(delayMinutes)) {
        return {
            tier: 'none',
            text: 'Brak danych LIVE',
            subtext: 'Pociąg nie wyjechał lub zakończył bieg',
            color: 'var(--text-muted, #94a3b8)',
            badgeBg: '#64748b',
            bgColor: 'rgba(148, 163, 184, 0.12)',
            borderColor: 'rgba(148, 163, 184, 0.3)',
            icon: 'schedule',
            pulseColor: '#94a3b8',
            isDelayed: false,
            isCancelled: false
        };
    }

    const d = Math.trunc(Number(delayMinutes));
    const sev = klasyfikujStopienOpoznienia(d);

    return {
        tier: sev.tier,
        text: d <= 0 ? 'Punktualnie (0 min)' : ('+' + d + ' min'),
        subtext: sev.subtext,
        color: sev.color,
        lightColor: sev.lightColor,
        badgeBg: sev.badgeBg,
        bgColor: sev.bgColor,
        borderColor: sev.borderColor,
        icon: sev.icon,
        pulseColor: sev.color,
        isDelayed: sev.isDelayed,
        isCancelled: false
    };
}

/**
 * Generuje HTML karty banera opóźnień do wklejenia w widok trasy pociągu
 * @param {Object} delayData - wynik z pobierzOpoznienieDlaPociagu
 * @param {string|number} trainNumber
 * @param {string} [trainName]
 * @returns {string} HTML zgodny z regułami IMPORTANT_for_ai.md (bez grawisów, z \x3C i \x3E)
 */
export function generujLiveDelayBannerHTML(delayData, trainNumber, trainName) {
    // Jeśli pociąg nie znajduje się w monitoringu LIVE lub baza jest wyłączona
    if (!delayData || !delayData.found || czyOpoznieniaWylaczone()) {
        return '';
    }

    const curDelay = delayData.currentDelayMinutes;
    const fmt = formatujStatusOpoznienia(curDelay);
    const maxDelay = (delayData.maxDelayMinutes !== null && delayData.maxDelayMinutes !== undefined) 
        ? delayData.maxDelayMinutes 
        : null;
    const lastSt = escapeHTML(delayData.lastStation || '');
    const nextSt = escapeHTML(delayData.nextStation || '');
    const prog = escapeHTML(delayData.progress || '');

    // Wykrycie odwołania (całkowitego / częściowego w środku lub na końcu trasy) oraz zakończenia biegu pociągu
    const stLower = String(delayData.status || '').toLowerCase();
    const isCancelled = (stLower === 'cancelled');
    const partialInfo = delayData.partialCancelInfo || analizujCzescioweOdwolanie(delayData.live, delayData.status, curDelay);
    const isPartialCancelled = partialInfo.isPartialCancelled;
    const partialMode = partialInfo.mode;
    const isTailCancelled = (partialMode === 'tail_cancelled');
    const isActiveMidGap = (partialMode === 'mid_active_gap');
    const isResumedMidCancel = (partialMode === 'mid_resumed');
    const isMidCompleted = (partialMode === 'mid_completed');
    const segFrom = partialInfo.cancelledSegment ? escapeHTML(partialInfo.cancelledSegment.fromStation) : '';
    const segTo = partialInfo.cancelledSegment ? escapeHTML(partialInfo.cancelledSegment.toStation) : '';
    const cancelledSegNoteHtml = (segFrom && segTo)
        ? ('\x3Cdiv class="live-delay-station-step" style="color: #f59e0b;"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #f59e0b;"\x3Ewarning\x3C/span\x3E ' +
            '\x3Cspan style="color: var(--text-muted); font-size: 0.78rem;"\x3EOdwołany odcinek:\x3C/span\x3E ' +
            '\x3Cstrong style="color: #f59e0b; font-size: 0.82rem;"\x3E' + segFrom + '\u00A0\u2192 ' + segTo + '\x3C/strong\x3E' +
          '\x3C/div\x3E')
        : (isPartialCancelled ? (
            '\x3Cdiv class="live-delay-station-step" style="color: #f59e0b;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #f59e0b;"\x3Ewarning\x3C/span\x3E ' +
                '\x3Cspan style="color: var(--text-muted); font-size: 0.78rem;"\x3ECzęść trasy odwołana\x3C/span\x3E' +
            '\x3C/div\x3E'
          ) : '');

    let isCompleted = !isCancelled && !isTailCancelled && !isActiveMidGap && (isMidCompleted || stLower === 'completed' || stLower === 'terminated' || stLower === 'finished');
    if (!isCancelled && !isTailCancelled && !isActiveMidGap && !isCompleted && delayData.progress) {
        const progMatch = String(delayData.progress).match(/^(\d+)\s*\/\s*(\d+)$/);
        if (progMatch) {
            const curStep = parseInt(progMatch[1], 10);
            const totalSteps = parseInt(progMatch[2], 10);
            if (totalSteps > 0 && curStep >= totalSteps) {
                isCompleted = true;
            }
        }
    }
    if (!isCancelled && !isTailCancelled && !isActiveMidGap && !isCompleted && delayData.live && Array.isArray(delayData.live.stations) && delayData.live.stations.length > 0) {
        const lastLiveSt = delayData.live.stations[delayData.live.stations.length - 1];
        if (lastLiveSt && lastLiveSt.isConfirmed === true) {
            isCompleted = true;
        }
    }

    const useCancelBannerStyle = (isCancelled || isTailCancelled || isActiveMidGap);
    const bannerTierCls = useCancelBannerStyle ? 'tier-cancelled' : ('tier-' + (fmt.tier || 'none'));
    const bannerColor = useCancelBannerStyle ? '#ef4444' : fmt.color;
    const bannerBadgeBg = useCancelBannerStyle ? '#dc2626' : (fmt.badgeBg || fmt.color);
    const bannerBg = useCancelBannerStyle ? 'rgba(239, 68, 68, 0.14)' : fmt.bgColor;
    const bannerBorder = useCancelBannerStyle ? 'rgba(239, 68, 68, 0.45)' : fmt.borderColor;
    const badgeIcon = useCancelBannerStyle ? 'block' : (isCompleted ? 'flag' : fmt.icon);
    const badgeTextDisplay = isCancelled
        ? 'ODWOŁANY'
        : (isTailCancelled ? 'ODWOŁANY CZĘŚCIOWO' : (isActiveMidGap ? 'ODWOŁANY ODCINEK' : fmt.text));

    let subtextDisplay = isCompleted ? 'Zakończył bieg' : fmt.subtext;
    if (isCancelled) {
        subtextDisplay = 'Pociąg odwołany na całej trasie';
    } else if (isTailCancelled) {
        subtextDisplay = 'Odwołany na części trasy' + (curDelay && curDelay > 0 ? ' (ost. opóźn.: +' + curDelay + ' min)' : '');
    } else if (isActiveMidGap) {
        subtextDisplay = (segFrom && segTo)
            ? ('Odwołany odcinek: ' + partialInfo.cancelledSegment.fromStation + ' \u2192 ' + partialInfo.cancelledSegment.toStation)
            : 'Odwołany odcinek na trasie';
    } else if (isCompleted && isPartialCancelled) {
        subtextDisplay = 'Zakończył bieg (część trasy była odwołana)';
    } else if (isResumedMidCancel) {
        subtextDisplay = partialInfo.hasFutureCancellation
            ? 'W trasie • Planowane odwołanie dalszego odcinka'
            : 'Bieg wznowiony • Wcześniejszy odcinek odwołany';
    }

    let stationFlowHtml = '';
    if (isCancelled) {
        stationFlowHtml = '\x3Cdiv class="live-delay-stations-flow"\x3E' +
            '\x3Cdiv class="live-delay-station-step"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #ef4444;"\x3Eblock\x3C/span\x3E ' +
                '\x3Cstrong style="color: #ef4444; font-size: 0.84rem;"\x3EBieg pociągu odwołany\x3C/strong\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';
    } else if (isTailCancelled || isActiveMidGap) {
        const gapTargetLabel = isActiveMidGap
            ? ('Odwołany odcinek (wznowienie od: ' + (segTo || nextSt) + ')')
            : ('Dalszy bieg odwołany (od: ' + nextSt + ')');
        stationFlowHtml = '\x3Cdiv class="live-delay-stations-flow"\x3E' +
            (lastSt ? (
                '\x3Cdiv class="live-delay-station-step passed"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #10b981;"\x3Echeck_circle\x3C/span\x3E ' +
                    '\x3Cspan style="color: var(--text-muted); font-size: 0.78rem;"\x3EOstatnia potwierdzona:\x3C/span\x3E ' +
                    '\x3Cstrong style="color: var(--text); font-size: 0.84rem;"\x3E' + lastSt + '\x3C/strong\x3E' +
                '\x3C/div\x3E'
            ) : '') +
            (lastSt && nextSt ? '\x3Cspan class="material-symbols-outlined icon-sm live-delay-flow-arrow" style="color: #ef4444;"\x3Earrow_forward\x3C/span\x3E' : '') +
            ((nextSt || segTo) ? (
                '\x3Cdiv class="live-delay-station-step"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #ef4444;"\x3Eblock\x3C/span\x3E ' +
                    '\x3Cspan style="color: var(--text-muted); font-size: 0.78rem;"\x3E' + gapTargetLabel + '\x3C/span\x3E' +
                '\x3C/div\x3E'
            ) : '') +
        '\x3C/div\x3E';
    } else if (isCompleted && lastSt) {
        if (cancelledSegNoteHtml) {
            stationFlowHtml = '\x3Cdiv class="live-delay-stations-flow"\x3E' +
                cancelledSegNoteHtml +
            '\x3C/div\x3E';
        }
    } else if (lastSt || nextSt) {
        stationFlowHtml = '\x3Cdiv class="live-delay-stations-flow"\x3E' +
            (lastSt ? (
                '\x3Cdiv class="live-delay-station-step passed"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #10b981;"\x3Echeck_circle\x3C/span\x3E ' +
                    '\x3Cspan style="color: var(--text-muted); font-size: 0.78rem;"\x3EOstatnia stacja:\x3C/span\x3E ' +
                    '\x3Cstrong style="color: var(--text); font-size: 0.84rem;"\x3E' + lastSt + '\x3C/strong\x3E' +
                '\x3C/div\x3E'
            ) : '') +
            (lastSt && nextSt ? '\x3Cspan class="material-symbols-outlined icon-sm live-delay-flow-arrow" style="color: var(--text-muted);"\x3Earrow_forward\x3C/span\x3E' : '') +
            (nextSt ? (
                '\x3Cdiv class="live-delay-station-step next"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: var(--primary);"\x3Enear_me\x3C/span\x3E ' +
                    '\x3Cspan style="color: var(--text-muted); font-size: 0.78rem;"\x3ENajbliższa:\x3C/span\x3E ' +
                    '\x3Cstrong style="color: var(--primary); font-size: 0.84rem;"\x3E' + nextSt + '\x3C/strong\x3E' +
                '\x3C/div\x3E'
            ) : '') +
            cancelledSegNoteHtml +
        '\x3C/div\x3E';
    }

    let metaPillsHtml = '';
    if (prog || (maxDelay !== null && maxDelay > 0)) {
        const progIcon = isCompleted ? 'task_alt' : 'route';
        metaPillsHtml = '\x3Cdiv class="live-delay-meta-row"\x3E' +
            (prog ? (
                '\x3Cspan class="live-delay-subpill"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + progIcon + '\x3C/span\x3E Postęp: \x3Cstrong\x3E' + prog + '\x3C/strong\x3E' +
                '\x3C/span\x3E'
            ) : '') +
            (maxDelay !== null && maxDelay > 0 ? (
                '\x3Cspan class="live-delay-subpill"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm"\x3Etimer\x3C/span\x3E Maks.: \x3Cstrong\x3E' + maxDelay + ' min\x3C/strong\x3E' +
                '\x3C/span\x3E'
            ) : '') +
        '\x3C/div\x3E';
    }

    const detourInfo = delayData.detourInfo || analizujObjazdPociagu(
        delayData.live && Array.isArray(delayData.live.stations) ? delayData.live.stations : [],
        delayData.live && Array.isArray(delayData.live.skippedStations) ? delayData.live.skippedStations : []
    );
    let detourNoteHtml = '';
    if (detourInfo && detourInfo.hasDetour) {
        const extraNames = Array.isArray(detourInfo.extraStops)
            ? detourInfo.extraStops.map(function(s) { return s.stationName; }).filter(Boolean)
            : [];
        const skippedNames = Array.isArray(detourInfo.skippedStations) ? detourInfo.skippedStations : [];
        const parts = [];
        if (skippedNames.length > 0) {
            const skipPreview = skippedNames.slice(0, 4).join(', ') + (skippedNames.length > 4 ? ' (+' + (skippedNames.length - 4) + ')' : '');
            parts.push('Pominięte stacje: ' + skipPreview);
        }
        if (extraNames.length > 0) {
            const preview = extraNames.slice(0, 3).join(', ') + (extraNames.length > 3 ? ' (+' + (extraNames.length - 3) + ')' : '');
            parts.push('Dodatkowe postoje: ' + preview);
        } else if (detourInfo.extraStopsCount > 0) {
            parts.push('Dodatkowe postoje: ' + detourInfo.extraStopsCount);
        }
        if (detourInfo.shiftedStopsCount > 0) {
            parts.push('Zmieniona kolejność stacji (' + detourInfo.shiftedStopsCount + ')');
        }
        const detailText = parts.length > 0 ? parts.join(' • ') : 'Wykryto zmianę trasy / objazd';
        detourNoteHtml = '\x3Cdiv class="live-delay-stations-flow live-delay-detour-row" style="margin-top: 6px; padding-top: 6px; border-top: 1px dashed rgba(245, 158, 11, 0.35);"\x3E' +
            '\x3Cdiv class="live-delay-station-step" style="color: #f59e0b;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #f59e0b;"\x3Ealt_route\x3C/span\x3E ' +
                '\x3Cstrong style="color: #f59e0b; font-size: 0.8rem;"\x3EObjazd / zmiana trasy:\x3C/strong\x3E ' +
                '\x3Cspan style="color: var(--text); font-size: 0.8rem;"\x3E' + escapeHTML(detailText) + '\x3C/span\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';
    }

    const showLiveDot = !isCompleted && !isCancelled && !isTailCancelled && !isActiveMidGap;
    const completedStationInline = (isCompleted && lastSt)
        ? (' \x3Cspan style="opacity:0.45;"\x3E\u2022\x3C/span\x3E \x3Cspan class="live-delay-end-station"\x3E' + lastSt + '\x3C/span\x3E')
        : '';
    const subtextHtml = subtextDisplay
        ? ('\x3Cdiv class="live-delay-subtext" style="color: ' + bannerColor + ';"\x3E' + escapeHTML(subtextDisplay) + completedStationInline + '\x3C/div\x3E')
        : '';

    return '\x3Cdiv class="live-delay-banner ' + bannerTierCls + '" style="background: ' + bannerBg + '; border: 1.5px solid ' + bannerBorder + ';"\x3E' +
        '\x3Cdiv class="live-delay-header"\x3E' +
            '\x3Cdiv class="live-delay-status-col"\x3E' +
                '\x3Cdiv class="live-delay-badge" style="background: ' + bannerBadgeBg + '; color: #ffffff;"\x3E' +
                    (showLiveDot ? '\x3Cspan class="live-delay-dot"\x3E\x3C/span\x3E' : '') +
                    '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + badgeIcon + '\x3C/span\x3E ' +
                    escapeHTML(badgeTextDisplay) +
                '\x3C/div\x3E' +
                subtextHtml +
            '\x3C/div\x3E' +
            metaPillsHtml +
        '\x3C/div\x3E' +
        stationFlowHtml +
        detourNoteHtml +
    '\x3C/div\x3E';
}

/**
 * Generuje małą pigułkę opóźnienia dla pojedynczej stacji w tabeli rozkładu
 * @param {number|null} delayMinutes - opóźnienie w minutach
 * @param {boolean} [isConfirmed=false] - czy pociąg już minął tę stację
 * @param {boolean} [isCancelled=false] - czy stacja została odwołana
 * @param {object|null} [options=null] - opcje dodatkowe: { projectedTime: 'HH:MM', showTimeMode: boolean }
 * @returns {string} HTML pigułki
 */
export function generujStacjaDelayBadgeHTML(delayMinutes, isConfirmed = false, isCancelled = false, options = null) {
    if (isCancelled) {
        return '\x3Cspan class="station-delay-pill cancelled" title="Postój odwołany"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eblock\x3C/span\x3E Odwołany' +
        '\x3C/span\x3E';
    }

    if (delayMinutes === null || delayMinutes === undefined || isNaN(delayMinutes)) {
        return '';
    }

    const d = Math.trunc(Number(delayMinutes));
    const confirmedClass = isConfirmed ? ' confirmed' : ' forecast';
    const confirmedTitle = isConfirmed 
        ? 'Rzeczywisty czas (wykonanie potwierdzone przez PKP PLK)' 
        : 'Prognozowane opóźnienie (szacowany czas na stacji)';

    const checkIcon = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Edone\x3C/span\x3E ';
    const projectedTime = (options && options.projectedTime) ? String(options.projectedTime).trim() : '';
    const showTimeMode = Boolean(options && options.showTimeMode && projectedTime);

    if (d <= 0) {
        if (projectedTime) {
            const modeCls = showTimeMode ? ' is-time-mode' : '';
            const ariaPressed = showTimeMode ? 'true' : 'false';
            const labelHtml = showTimeMode
                ? (isConfirmed ? checkIcon + escapeHTML(projectedTime) : '~' + escapeHTML(projectedTime))
                : (isConfirmed ? checkIcon + '0m' : '~0m');
            const tooltipText = showTimeMode
                ? (isConfirmed
                    ? ('Rzeczywisty czas: ' + projectedTime + ' (punktualnie) — kliknij, aby wrócić do opóźnienia')
                    : ('Prognozowany czas: ~' + projectedTime + ' (punktualnie) — kliknij, aby wrócić do opóźnienia'))
                : (confirmedTitle + ': punktualnie — kliknij, aby pokazać godziny (' + projectedTime + ')');

            return '\x3Cbutton type="button" class="station-delay-hit" ' +
                'data-delay-min="0" data-projected-time="' + escapeHTML(projectedTime) + '" data-confirmed="' + (isConfirmed ? '1' : '0') + '" ' +
                'aria-pressed="' + ariaPressed + '" onclick="window.toggleRouteDelayTimeMode(this)" title="' + escapeHTML(tooltipText) + '"\x3E' +
                '\x3Cspan class="station-delay-pill on-time' + confirmedClass + ' is-toggleable' + modeCls + '"\x3E' +
                    labelHtml +
                '\x3C/span\x3E' +
            '\x3C/button\x3E';
        }
        return '\x3Cspan class="station-delay-pill on-time' + confirmedClass + '" title="' + confirmedTitle + ': punktualnie"\x3E' +
            (isConfirmed ? checkIcon + '0m' : '~0m') +
        '\x3C/span\x3E';
    }

    const colorClass = klasyfikujStopienOpoznienia(d).cssKey;

    if (projectedTime) {
        const modeCls = showTimeMode ? ' is-time-mode' : '';
        const ariaPressed = showTimeMode ? 'true' : 'false';
        const labelHtml = showTimeMode
            ? (isConfirmed ? checkIcon + escapeHTML(projectedTime) : '~' + escapeHTML(projectedTime))
            : (isConfirmed ? checkIcon + '+' + d + 'm' : '~+' + d + 'm');
        const tooltipText = showTimeMode
            ? (isConfirmed
                ? ('Rzeczywisty czas: ' + projectedTime + ' (+' + d + ' min) — kliknij, aby wrócić do opóźnienia')
                : ('Prognozowany czas: ~' + projectedTime + ' (+' + d + ' min) — kliknij, aby wrócić do opóźnienia'))
            : (confirmedTitle + ': +' + d + ' min — kliknij, aby pokazać ' + (isConfirmed ? 'rzeczywistą' : 'prognozowaną') + ' godzinę (' + projectedTime + ')');

        return '\x3Cbutton type="button" class="station-delay-hit" ' +
            'data-delay-min="' + d + '" data-projected-time="' + escapeHTML(projectedTime) + '" data-confirmed="' + (isConfirmed ? '1' : '0') + '" ' +
            'aria-pressed="' + ariaPressed + '" onclick="window.toggleRouteDelayTimeMode(this)" title="' + escapeHTML(tooltipText) + '"\x3E' +
            '\x3Cspan class="station-delay-pill ' + colorClass + confirmedClass + ' is-toggleable' + modeCls + '"\x3E' +
                labelHtml +
            '\x3C/span\x3E' +
        '\x3C/button\x3E';
    }

    return '\x3Cspan class="station-delay-pill ' + colorClass + confirmedClass + '" title="' + confirmedTitle + ': +' + d + ' min"\x3E' +
        (isConfirmed ? checkIcon + '+' + d + 'm' : '~+' + d + 'm') +
    '\x3C/span\x3E';
}
