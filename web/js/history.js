import { db, delayDb, trainsDb } from '../firebase-config.js';
import { formatFirebaseError } from './firebase_errors.js';
import './native_bridge.js';
import './app_updater.js';
import {
    pobierzParzystyOdpowiednikNumeru,
    analizujObjazdPociagu,
    analizujCzescioweOdwolanie,
    scalZduplikowaneStacjeLive,
    stacjaMaKomunikatOdwolania,
    stacjaMaKomunikatZka,
    wyodrebnijOdcinekZkaLubOdwolania,
    normalizujPrzyczynyOpoznien,
    normalizujNazwePociaguPlk,
    pobierzMetaStacjiGranicznejPlk,
    klasyfikujStopienOpoznienia,
    getDelayContainerIndex,
    pobierzKontenerDnia,
    expandCompactTrainRecord,
    getScriptCycleMs,
    DELAY_POLL_AFTER_EXPIRE_MS,
    DELAY_CONTAINER_COUNT
} from './delays.js';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    limit,
    onSnapshot,
    query,
    where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const RECENT_STORAGE_KEY = 'AKB_DELAY_HISTORY_RECENT_V1';
const STATIONS_DICT_STORAGE_KEY = 'kasy_biletowe_v6_data_STATIONS_DICT';
const TRAINS_STORAGE_KEY = 'kasy_biletowe_v6_trains';
const IC_DAILY_STATS_CACHE_KEY = 'AKB_HISTORY_IC_DAILY_STATS_V3';
const IC_SCHED_COUNT_CACHE_KEY = 'AKB_HISTORY_IC_SCHED_COUNT_V1';
const MAX_RECENT = 6;

let _historyLeafletMap = null;
let _historyLeafletBounds = null;
let _historyLeafletLoadPromise = null;
let _historyStationCoordsCache = null;
let _currentHistoryMapPoints = [];
let _historySearchMode = 'single'; // 'single' | '7days'
let _lastSearchQuery = null; // { train, date }
let _loadedStatsDate = '';
let _loadedSummaryGeneratedAtMs = 0;
let _loadedSyncLastSyncMs = 0;
let _loadedOperationsVersion = '';
let _hasNewDbAvailable = false;
let _isRefreshingDb = false;
let _syncStatusUnsubscribe = null;
let _autoRefreshPollTimer = null;
let _autoRefreshDebounceTimer = null;
let _lastAutoRefreshAttemptMs = 0;
let _lastAutoCheckAttemptMs = 0;
let _lastWakeHandledMs = 0;
let _sevenDayChartMetric = 'end'; // 'end' | 'max'
let _selectedCancelledDayOffset = 0; // 0 = Dziś, -1 = Wczoraj, -2 = Przedwczoraj (null gdy własna data z kalendarza)
let _selectedCancelledCustomDate = ''; // 'YYYY-MM-DD' dla daty starszej niż przedwczoraj
let _selectedDailyStatsDayOffset = 0; // 0 = Dziś, -1 = Wczoraj, -2 = Przedwczoraj (null gdy własna data z kalendarza)
let _selectedDailyStatsCustomDate = ''; // 'YYYY-MM-DD' dla daty starszej niż przedwczoraj
let _todaySummaryBaseDate = '';
let _todaySummaryGeneratedAt = '';
let _todaySummaryIcStats = null;
let _todaySummaryDailyStatsByDate = null;
let _todaySummaryCancelledList = [];
const _cancelledDayCache = new Map();
const _dailyStatsDayCache = new Map();
const _dailyDelayMetricsCache = new Map();
const _prevCutoffCache = new Map();
const _prevCancelledCutoffCache = new Map();
const _missingArchiveDates = new Set();
let _cancelledDayReqSeq = 0;
let _dailyStatsDayReqSeq = 0;
let _ovCalIsOpen = false;
let _ovCalTarget = ''; // 'dailyStats' | 'cancelled'
let _ovCalAnchorBtn = null;
let _ovCalViewYear = 0;
let _ovCalViewMonth = 0;
const DELAY_STATS_LIMIT_STORAGE_KEY = 'AKB_HISTORY_DELAY_STATS_LIMIT_V1';
const DELAY_STATS_EXCL_CATS_STORAGE_KEY = 'AKB_HISTORY_DELAY_STATS_EXCL_CATS_V1';
const DELAY_STATS_ALLOWED_LIMITS = [10, 50, 100];
const DELAY_STATS_CATEGORY_ORDER = ['EIP', 'EIC', 'EC', 'EN', 'IC+', 'IC', 'TLK', 'MP', 'ICBUS'];

function _loadSavedDelayStatsLimit() {
    try {
        const parsed = parseInt(localStorage.getItem(DELAY_STATS_LIMIT_STORAGE_KEY) || '', 10);
        if (!isNaN(parsed) && DELAY_STATS_ALLOWED_LIMITS.indexOf(parsed) !== -1) {
            return parsed;
        }
    } catch (e) {}
    return 10;
}

function _loadSavedExcludedCategories() {
    const out = new Set();
    try {
        const raw = localStorage.getItem(DELAY_STATS_EXCL_CATS_STORAGE_KEY);
        if (!raw) return out;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            parsed.forEach(function(item) {
                const c = String(item || '').trim().toUpperCase();
                if (c) out.add(c);
            });
        }
    } catch (e) {}
    return out;
}

function _saveExcludedCategories() {
    try {
        localStorage.setItem(DELAY_STATS_EXCL_CATS_STORAGE_KEY, JSON.stringify(Array.from(_excludedTopDelayedCategories)));
    } catch (e) {}
}

let _topDelayedExpanded = false;
let _topDelayedCatsExpanded = false;
let _topDelayedResizeObserver = null;
let _selectedTopDelayedDayOffset = 0; // 0 = Dziś, -1 = Wczoraj, -2 = Przedwczoraj
let _selectedTopDelayedSort = 'max'; // 'max' | 'end'
let _selectedTopDelayedLimit = _loadSavedDelayStatsLimit(); // 10 | 50 | 100
const _excludedTopDelayedCategories = _loadSavedExcludedCategories();
const _topDelayedDayCache = new Map();
let _topDelayedDayReqSeq = 0;
let _calViewYear = 0;
let _calViewMonth = 0; // 0..11
let _calIsOpen = false;
let _currentSelectedVariantId = '';
let _currentMapExpanded = false;
let _isApplyingUrlState = false;
const DEFAULT_HISTORY_PAGE_TITLE = 'Historia Wykonania Pociągów - Asystent Kas Biletowych';

const PL_MONTH_NAMES = [
    'Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec',
    'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'
];

const STATUS_LABELS = {
    'Completed': { text: 'Zakończony', cls: 'badge-ok' },
    'CompletedZka': { text: 'Zakończony (ZKA na odc.)', cls: 'badge-ok' },
    'CompletedUnconfirmed': { text: 'Zakończony (niepełne potw.)', cls: 'badge-warn' },
    'InProgress': { text: 'W trasie', cls: 'badge-info' },
    'NotStarted': { text: 'Nie rozpoczął biegu', cls: 'badge-warn' },
    'Zka': { text: 'Komunikacja zastępcza (ZKA)', cls: 'badge-warn' },
    'Cancelled': { text: 'Odwołany', cls: 'badge-bad' },
    'PartialCancelled': { text: 'Częściowo odwołany', cls: 'badge-warn' }
};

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

function formatTime(isoOrStr) {
    if (!isoOrStr) return '—';
    const raw = String(isoOrStr).trim();
    if (/^\d{2}:\d{2}/.test(raw)) {
        return raw.slice(0, 5);
    }
    const naiveIsoMatch = raw.match(/^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/);
    if (naiveIsoMatch && naiveIsoMatch[1]) {
        return naiveIsoMatch[1];
    }
    const d = new Date(raw);
    if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString('pl-PL', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Europe/Warsaw'
        });
    }
    return escapeHTML(raw);
}

function _shiftHhMmByHours(hhmm, deltaHours) {
    const m = String(hhmm || '').trim().match(/^(\d{2}):(\d{2})$/);
    if (!m) return '';
    const delta = Number(deltaHours || 0);
    if (!delta || isNaN(delta)) return m[1] + ':' + m[2];
    const totalH = (((parseInt(m[1], 10) + delta) % 24) + 24) % 24;
    return String(totalH).padStart(2, '0') + ':' + m[2];
}

function _buildPlTimeHintHtml(hhmm, tzOffsetHours) {
    const offset = Number(tzOffsetHours || 0);
    if (!offset || isNaN(offset)) return '';
    const plTime = _shiftHhMmByHours(hhmm, -offset);
    if (!plTime) return '';
    return ' \x3Cspan class="st-time-pl-hint" title="Przeliczenie na czas polski (CET/CEST)"\x3E(' + escapeHTML(plTime) + ' PL)\x3C/span\x3E';
}

function formatDateTime(isoStr) {
    if (!isoStr) return '—';
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return escapeHTML(isoStr);
    return d.toLocaleString('pl-PL', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Warsaw'
    });
}

function formatDelayBadge(mins, isCancelled, options = null) {
    if (isCancelled) {
        return '\x3Cspan class="delay-pill delay-high"\x3EOdwołany\x3C/span\x3E';
    }
    if (options && options.isZka) {
        return '\x3Cspan class="delay-pill delay-zka"\x3EZKA\x3C/span\x3E';
    }
    if (mins === null || mins === undefined) {
        return '—';
    }
    const raw = Number(mins);
    if (isNaN(raw)) return '—';
    const n = Math.trunc(raw);
    const isForecast = Boolean(options && options.isForecast);
    const isConfirmed = Boolean(options && options.isConfirmed);
    const checkIcon = isConfirmed ? '\x3Cspan class="material-symbols-outlined delay-pill-check"\x3Edone\x3C/span\x3E' : '';
    const prefix = isForecast ? '~' : '';
    const extraCls = isForecast ? ' is-forecast' : (isConfirmed ? ' is-confirmed' : '');
    const sev = klasyfikujStopienOpoznienia(n);
    const valStr = n <= 0 ? (n === 0 ? '0 min' : (n + ' min')) : ('+' + n + ' min');
    const titleAttr = sev.subtext ? (' title="' + escapeHTML(sev.subtext) + '"') : '';
    return '\x3Cspan class="delay-pill ' + sev.delayPillCls + extraCls + '"' + titleAttr + '\x3E' + checkIcon + prefix + valStr + '\x3C/span\x3E';
}

function _addNumberVariant(list, seen, val) {
    if (!val) return;
    const s = String(val).trim();
    if (!s || seen.has(s)) return;
    seen.add(s);
    list.push(s);
}

function _expandPrimaryVariants(tokens) {
    const list = [];
    const seen = new Set();
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        _addNumberVariant(list, seen, tok);
        const stripped = tok.replace(/^0+/, '') || tok;
        _addNumberVariant(list, seen, stripped);
        if (/^\d{4}$/.test(stripped)) {
            _addNumberVariant(list, seen, '0' + stripped);
        }
    }
    return { list: list, seen: seen };
}

function buildTrainSearchCandidates(input) {
    const raw = String(input || '').trim().toUpperCase();
    const tokens = raw.match(/\d+/g) || [];
    if (tokens.length === 0) {
        return { label: '', tokens: [], primary: [], parity: [] };
    }

    const primaryRes = _expandPrimaryVariants(tokens);
    const primary = primaryRes.list;
    const parity = [];
    const paritySeen = new Set(primaryRes.seen);
    const paritySourceMap = {};

    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        const stripped = tok.replace(/^0+/, '') || tok;
        const partner = pobierzParzystyOdpowiednikNumeru(stripped);
        if (partner) {
            if (!paritySeen.has(partner)) {
                paritySourceMap[partner] = tok;
            }
            _addNumberVariant(parity, paritySeen, partner);
            if (/^\d{4}$/.test(partner)) {
                const paddedPartner = '0' + partner;
                if (!paritySeen.has(paddedPartner)) {
                    paritySourceMap[paddedPartner] = tok;
                }
                _addNumberVariant(parity, paritySeen, paddedPartner);
            }
        }
    }

    return {
        label: tokens.join('/'),
        tokens: tokens,
        primary: primary,
        parity: parity,
        paritySourceMap: paritySourceMap
    };
}

function getTodayDateString() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
}

function initThemeToggle() {
    const btn = document.getElementById('theme-toggle');
    const icon = document.getElementById('themeIcon');
    if (!btn || !icon) return;

    function syncIcon() {
        const cur = document.documentElement.getAttribute('data-theme') || 'dark';
        icon.textContent = cur === 'dark' ? 'light_mode' : 'dark_mode';
    }
    syncIcon();

    btn.addEventListener('click', function() {
        const cur = document.documentElement.getAttribute('data-theme') || 'dark';
        const next = cur === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        try {
            localStorage.setItem('AKB_THEME_PREFERENCE', next);
        } catch (e) {}
        syncIcon();
    });
}

function loadRecentQueries() {
    try {
        const raw = localStorage.getItem(RECENT_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function saveRecentQuery(trainNumber, dateStr) {
    const list = loadRecentQueries().filter(function(item) {
        return !(item.trainNumber === trainNumber && item.date === dateStr);
    });
    list.unshift({ trainNumber: trainNumber, date: dateStr });
    if (list.length > MAX_RECENT) {
        list.length = MAX_RECENT;
    }
    try {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(list));
    } catch (e) {}
    renderRecentChips();
}

function renderRecentChips() {
    const wrap = document.getElementById('historyRecentWrap');
    if (!wrap) return;
    const list = loadRecentQueries();
    if (list.length === 0) {
        wrap.style.display = 'none';
        wrap.innerHTML = '';
        return;
    }

    let html = '\x3Cspan style="font-size: 0.8rem; color: var(--text-muted); font-weight: 700;"\x3EOstatnie:\x3C/span\x3E';
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        html += '\x3Cbutton type="button" class="history-chip" data-train="' + escapeHTML(item.trainNumber) + '" data-date="' + escapeHTML(item.date) + '"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="font-size: 1rem;"\x3Etrain\x3C/span\x3E' +
            escapeHTML(item.trainNumber) + ' (' + escapeHTML(item.date) + ')' +
            '\x3C/button\x3E';
    }
    wrap.innerHTML = html;
    wrap.style.display = 'flex';

    const chips = wrap.querySelectorAll('.history-chip');
    chips.forEach(function(chip) {
        chip.addEventListener('click', function() {
            const t = this.dataset.train || '';
            const d = this.dataset.date || '';
            const trainInput = document.getElementById('historyTrainInput');
            setHistoryDateValue(d);
            if (trainInput) trainInput.value = t;
            executeSearch(t, d);
        });
    });
}

function showStatus(message, isError) {
    const box = document.getElementById('historyStatusBox');
    if (!box) return;
    const borderCol = isError ? 'rgba(239, 68, 68, 0.4)' : 'var(--glass-border)';
    const textCol = isError ? '#ef4444' : 'var(--text-muted)';
    box.innerHTML = '\x3Cdiv class="history-card history-empty" style="border-color: ' + borderCol + '; color: ' + textCol + ';"\x3E' +
        escapeHTML(message) +
        '\x3C/div\x3E';
    box.style.display = 'block';
}

function hideStatus() {
    const box = document.getElementById('historyStatusBox');
    if (box) {
        box.style.display = 'none';
        box.innerHTML = '';
    }
}

function _getStationReasonsList(st) {
    if (!st || typeof st !== 'object') return [];
    const rawReasons = Array.isArray(st.disruptions)
        ? st.disruptions
        : (Array.isArray(st.delayReasons)
            ? st.delayReasons
            : (Array.isArray(st.przyczyny) ? st.przyczyny : []));
    return normalizujPrzyczynyOpoznien(rawReasons);
}

function _parseTimeMsSafe(isoOrStr) {
    if (!isoOrStr) return NaN;
    const ms = Date.parse(String(isoOrStr).trim());
    return isNaN(ms) ? NaN : ms;
}

function _buildContiguousRangesLabel(stations, indices) {
    if (!Array.isArray(indices) || indices.length === 0) return '';
    const ranges = [];
    let start = indices[0];
    let prev = indices[0];
    for (let i = 1; i < indices.length; i++) {
        if (indices[i] === prev + 1) {
            prev = indices[i];
        } else {
            ranges.push([start, prev]);
            start = indices[i];
            prev = indices[i];
        }
    }
    ranges.push([start, prev]);

    const parts = [];
    for (let r = 0; r < ranges.length; r++) {
        const a = ranges[r][0];
        const b = ranges[r][1];
        const fromName = stations[a] ? String(stations[a].stationName || '').trim() : '';
        const toName = stations[b] ? String(stations[b].stationName || '').trim() : '';
        if (fromName && toName) {
            parts.push(fromName === toName ? fromName : (fromName + ' \u2192 ' + toName));
        }
    }
    return parts.join(' • ');
}

function analyzeHistoryTrainRun(data) {
    const rawStations = Array.isArray(data && data.stations) ? data.stations : [];
    const stations = scalZduplikowaneStacjeLive(rawStations);
    const stLowerStatus = String((data && data.status) || '').toLowerCase();
    const isFullCancelledRun = (stLowerStatus === 'cancelled' || (data && data.statusCode === 'X'));
    const rawCurDelay = Number((data && data.currentDelayMinutes) || 0);
    const partialInfo = analizujCzescioweOdwolanie({ stations: stations }, data ? data.status : '', rawCurDelay);
    const isPartialCancelledRun = Boolean(partialInfo && partialInfo.isPartialCancelled);
    const hasExplicitStationCancellations = stations.some(function(st) { return st && st.isCancelled === true; });

    let lastConfIdx = -1;
    let firstConfIdx = -1;
    for (let k = 0; k < stations.length; k++) {
        if (stations[k] && stations[k].isConfirmed === true) {
            if (firstConfIdx === -1) firstConfIdx = k;
            lastConfIdx = k;
        }
    }
    if (lastConfIdx === -1 && partialInfo && typeof partialInfo.lastConfIdx === 'number' && partialInfo.lastConfIdx >= 0) {
        lastConfIdx = partialInfo.lastConfIdx;
    }

    const hasMidGapBounds = Boolean(
        isPartialCancelledRun &&
        !partialInfo.isTailCancelled &&
        partialInfo &&
        typeof partialInfo.cancelToIdx === 'number' &&
        partialInfo.cancelToIdx >= 0 &&
        partialInfo.cancelToIdx < stations.length - 1 &&
        (
            (typeof partialInfo.cancelFirstStopIdx === 'number' && partialInfo.cancelFirstStopIdx >= 0) ||
            (typeof partialInfo.cancelFromIdx === 'number' && partialInfo.cancelFromIdx >= 0)
        )
    );
    const resolvedMidGapStart = hasMidGapBounds
        ? ((typeof partialInfo.cancelFirstStopIdx === 'number' && partialInfo.cancelFirstStopIdx >= 0)
            ? partialInfo.cancelFirstStopIdx
            : (partialInfo.cancelFromIdx > 0 ? (partialInfo.cancelFromIdx + 1) : 0))
        : -1;

    const isStationEffectivelyCancelled = function(st, idx) {
        if (!st) return false;
        if (st.isCancelled === true || isFullCancelledRun) return true;
        if (!isPartialCancelledRun || st.isConfirmed === true) return false;
        const hasArr = (st.arrivalDelayMinutes !== null && st.arrivalDelayMinutes !== undefined);
        const hasDep = (st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined);
        if (lastConfIdx >= 0 && idx <= lastConfIdx && (stacjaMaKomunikatOdwolania(st) || (!hasMidGapBounds && !hasArr && !hasDep))) {
            return true;
        }
        if (!hasExplicitStationCancellations) {
            if (partialInfo.isTailCancelled) {
                const startIdx = (typeof partialInfo.tailCancelStartIdx === 'number' && partialInfo.tailCancelStartIdx >= 0)
                    ? partialInfo.tailCancelStartIdx
                    : (lastConfIdx >= 0 ? lastConfIdx + 1 : 0);
                if (idx >= startIdx) return true;
            } else {
                if (typeof partialInfo.tailCancelStartIdx === 'number' && partialInfo.tailCancelStartIdx >= 0 && idx >= partialInfo.tailCancelStartIdx) {
                    return true;
                }
                if (hasMidGapBounds) {
                    if (idx >= resolvedMidGapStart && idx < partialInfo.cancelToIdx) return true;
                } else if (partialInfo.mode === 'mid_active_gap' && typeof partialInfo.cancelToIdx === 'number' && partialInfo.cancelToIdx >= 0) {
                    const startGap = (lastConfIdx >= 0 ? lastConfIdx + 1 : 0);
                    if (idx >= startGap && idx < partialInfo.cancelToIdx) return true;
                }
            }
        }
        return false;
    };

    const cancelledFlags = [];
    const zkaFlags = [];
    let lastNonZkaNonCancIdx = -1;
    let zkaStopCount = 0;
    let cancelledStopCount = 0;

    for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        const isCanc = isStationEffectivelyCancelled(st, i);
        const hasArr = (st && st.arrivalDelayMinutes !== null && st.arrivalDelayMinutes !== undefined);
        const hasDep = (st && st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined);
        const isZka = Boolean(!isCanc && st && st.isConfirmed !== true && !hasArr && !hasDep && stacjaMaKomunikatZka(st));
        cancelledFlags.push(isCanc);
        zkaFlags.push(isZka);
        if (isCanc) cancelledStopCount++;
        if (isZka) zkaStopCount++;
        if (!isCanc && !isZka) lastNonZkaNonCancIdx = i;
    }

    const isFullZkaRun = Boolean(!isFullCancelledRun && stations.length > 0 && lastConfIdx === -1 && zkaStopCount === stations.length);
    const hasAnyZkaStop = (zkaStopCount > 0);

    // Wykrycie wygasłego kursu z poprzednich dób (np. gdy PLK nie domknęło statusu 'P' po zakończeniu jazdy)
    const todayStr = getTodayDateString();
    const opDateStr = String((data && data.operatingDate) || '').trim();
    const isPastOperatingDate = Boolean(opDateStr && opDateStr < todayStr);
    let isExpiredRun = false;
    if (stations.length > 0) {
        let lastPlannedMs = NaN;
        for (let i = stations.length - 1; i >= 0; i--) {
            if (cancelledFlags[i]) continue;
            const tStr = stations[i].plannedArrival || stations[i].plannedDeparture || '';
            const ms = _parseTimeMsSafe(tStr);
            if (!isNaN(ms)) {
                lastPlannedMs = ms;
                break;
            }
        }
        const safeMaxDelay = Math.max(0, Number((data && data.maxDelayMinutes) || 0));
        if (!isNaN(lastPlannedMs) && Date.now() > (lastPlannedMs + safeMaxDelay * 60000 + 120 * 60000)) {
            isExpiredRun = true;
        }
    }

    const allRailStopsReached = Boolean(lastNonZkaNonCancIdx >= 0 && lastConfIdx >= lastNonZkaNonCancIdx);

    let effectiveStatusKey = (data && data.status) || 'Completed';
    if (isFullCancelledRun) {
        effectiveStatusKey = 'Cancelled';
    } else if (isFullZkaRun) {
        effectiveStatusKey = 'Zka';
    } else if (isPartialCancelledRun) {
        effectiveStatusKey = 'PartialCancelled';
    } else if (stLowerStatus === 'inprogress' || (data && data.statusCode === 'P')) {
        if (allRailStopsReached) {
            effectiveStatusKey = hasAnyZkaStop ? 'CompletedZka' : 'Completed';
        } else if (isPastOperatingDate && isExpiredRun) {
            effectiveStatusKey = hasAnyZkaStop ? 'CompletedZka' : 'CompletedUnconfirmed';
        } else {
            effectiveStatusKey = 'InProgress';
        }
    } else if (stLowerStatus === 'notstarted' || (data && data.statusCode === 'S')) {
        effectiveStatusKey = 'NotStarted';
    } else if (hasAnyZkaStop && (stLowerStatus === 'completed' || stLowerStatus === 'terminated' || stLowerStatus === 'finished')) {
        effectiveStatusKey = 'CompletedZka';
    }

    const isActiveRun = Boolean(
        effectiveStatusKey === 'InProgress' ||
        (isPartialCancelledRun && !partialInfo.isCompleted && !partialInfo.isTailCancelled && !isExpiredRun)
    );

    const stopStates = [];
    let nextStopIdx = -1;
    let completedCount = 0;
    let passedUnconfirmedCount = 0;
    let upcomingCount = 0;

    for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        if (cancelledFlags[i]) {
            stopStates.push('cancelled');
            continue;
        }
        if (zkaFlags[i]) {
            stopStates.push('zka');
            continue;
        }
        if (st && st.isConfirmed === true) {
            stopStates.push('completed');
            completedCount++;
            continue;
        }
        if (lastConfIdx >= 0 && i < lastConfIdx) {
            stopStates.push('passed_unconfirmed');
            passedUnconfirmedCount++;
            continue;
        }
        if (isActiveRun && nextStopIdx === -1 && i > lastConfIdx) {
            stopStates.push('next');
            nextStopIdx = i;
            upcomingCount++;
            continue;
        }
        stopStates.push('upcoming');
        upcomingCount++;
    }

    // Wykrycie granic odcinka odwołanego lub ZKA:
    // - odjazd odwołany/ZKA na ostatniej aktywnej stacji bezpośrednio przed odcinkiem odwołanym (np. Grajewo na IC 18107 GRYF, Nowy Tomyśl na IC 7513)
    // - przyjazd odwołany na pierwszej aktywnej stacji wznowienia bezpośrednio za odcinkiem odwołanym (np. Olsztyn Główny 13:10 przy aktywnym odjeździe 13:56)
    const splitDepModes = new Array(stations.length).fill('');
    const splitArrModes = new Array(stations.length).fill('');
    const isAdjacentMidGapPair = Boolean(
        hasMidGapBounds &&
        typeof partialInfo.cancelFromIdx === 'number' &&
        partialInfo.cancelFromIdx >= 0 &&
        partialInfo.cancelToIdx === partialInfo.cancelFromIdx + 1
    );
    for (let i = 0; i < stations.length; i++) {
        const curState = stopStates[i];
        if (curState === 'cancelled' || curState === 'zka') continue;
        const st = stations[i];
        if (!st) continue;

        if (i < stations.length - 1) {
            const nextState = stopStates[i + 1];
            if (nextState === 'cancelled' && isPartialCancelledRun) {
                splitDepModes[i] = 'cancelled';
            } else if (isAdjacentMidGapPair && i === partialInfo.cancelFromIdx && isPartialCancelledRun) {
                splitDepModes[i] = 'cancelled';
            } else if (nextState === 'zka' && i === lastConfIdx && curState === 'completed') {
                const arrMs = _parseTimeMsSafe(st.actualArrival);
                const depMs = _parseTimeMsSafe(st.actualDeparture);
                const depBeforeArr = (!isNaN(arrMs) && !isNaN(depMs) && depMs < arrMs - 60000);
                const ddmZeroOrNull = (st.departureDelayMinutes === null || st.departureDelayMinutes === undefined || Number(st.departureDelayMinutes) === 0);
                if (depBeforeArr || st._plkSplitZeroDep === true || (st._plkSplitDuplicate === true && ddmZeroOrNull)) {
                    splitDepModes[i] = 'zka';
                }
            }
        }

        if (i > 0 && isPartialCancelledRun) {
            const prevState = stopStates[i - 1];
            if (prevState === 'cancelled' || (isAdjacentMidGapPair && i === partialInfo.cancelToIdx)) {
                splitArrModes[i] = 'cancelled';
            }
        }
    }

    // Precyzyjne wyliczenie końcowego / bieżącego oraz maksymalnego dodatniego opóźnienia
    let effectiveCurDelay = null;
    let effectiveMaxDelay = null;
    if (!isFullCancelledRun && !isFullZkaRun) {
        if (lastConfIdx >= 0 && stations[lastConfIdx]) {
            const lastSt = stations[lastConfIdx];
            const isTerm = (lastConfIdx === stations.length - 1);
            const borderMissingDep = Boolean(isTerm && lastSt.plannedDeparture && !lastSt.actualDeparture && lastSt.actualArrival);
            const useArrOnly = isTerm || Boolean(splitDepModes[lastConfIdx]) || borderMissingDep;
            if (useArrOnly && lastSt.arrivalDelayMinutes !== null && lastSt.arrivalDelayMinutes !== undefined && !isNaN(Number(lastSt.arrivalDelayMinutes))) {
                effectiveCurDelay = Number(lastSt.arrivalDelayMinutes);
            } else if (lastSt.departureDelayMinutes !== null && lastSt.departureDelayMinutes !== undefined && !isNaN(Number(lastSt.departureDelayMinutes))) {
                effectiveCurDelay = Number(lastSt.departureDelayMinutes);
            } else if (lastSt.arrivalDelayMinutes !== null && lastSt.arrivalDelayMinutes !== undefined && !isNaN(Number(lastSt.arrivalDelayMinutes))) {
                effectiveCurDelay = Number(lastSt.arrivalDelayMinutes);
            } else {
                effectiveCurDelay = rawCurDelay;
            }
        } else if (effectiveStatusKey !== 'NotStarted') {
            effectiveCurDelay = rawCurDelay;
        }

        let maxPos = 0;
        let maxDelayStation = '';
        let sawAnyConfirmedDelay = false;
        for (let i = 0; i < stations.length; i++) {
            const st = stations[i];
            if (!st) continue;
            if (stopStates[i] !== 'completed' && stopStates[i] !== 'passed_unconfirmed') continue;
            const isOriginMissingArr = (i === 0 && !st.actualArrival && Boolean(st.actualDeparture));
            const isTermMissingDep = (i === stations.length - 1 && !st.actualDeparture && Boolean(st.actualArrival));
            const skipDep = isTermMissingDep || Boolean(splitDepModes[i]);
            if (!isOriginMissingArr && st.arrivalDelayMinutes !== null && st.arrivalDelayMinutes !== undefined && !isNaN(Number(st.arrivalDelayMinutes))) {
                sawAnyConfirmedDelay = true;
                const aVal = Number(st.arrivalDelayMinutes);
                if (aVal > maxPos) {
                    maxPos = aVal;
                    maxDelayStation = st.stationName ? String(st.stationName).trim() : '';
                }
            }
            if (!skipDep && st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined && !isNaN(Number(st.departureDelayMinutes))) {
                sawAnyConfirmedDelay = true;
                const dVal = Number(st.departureDelayMinutes);
                if (dVal > maxPos) {
                    maxPos = dVal;
                    maxDelayStation = st.stationName ? String(st.stationName).trim() : '';
                }
            }
        }
        if (sawAnyConfirmedDelay) {
            effectiveMaxDelay = maxPos;
        } else if (effectiveStatusKey !== 'NotStarted') {
            effectiveMaxDelay = Math.max(0, Number((data && data.maxDelayMinutes) || 0));
        }
        const endDelayStation = (lastConfIdx >= 0 && stations[lastConfIdx] && stations[lastConfIdx].stationName)
            ? String(stations[lastConfIdx].stationName).trim()
            : '';
        if (effectiveCurDelay !== null && !isNaN(Number(effectiveCurDelay)) && Number(effectiveCurDelay) > Number(effectiveMaxDelay || 0)) {
            effectiveMaxDelay = Number(effectiveCurDelay);
            if (endDelayStation) maxDelayStation = endDelayStation;
        }
        var _anMaxDelayStation = maxDelayStation;
        var _anEndDelayStation = endDelayStation;
    }

    // Wyznaczenie opisu odwołanych odcinków i odcinków ZKA na potrzeby banerów
    const _isValidSegmentStation = function(name) {
        const s = String(name || '').trim();
        return Boolean(s && !/\{[^}]*\}/.test(s));
    };
    let cancelledSegmentText = '';
    if (isPartialCancelledRun) {
        if (partialInfo && partialInfo.cancelledSegment && !partialInfo.cancelledSegment.inferred && _isValidSegmentStation(partialInfo.cancelledSegment.fromStation) && _isValidSegmentStation(partialInfo.cancelledSegment.toStation)) {
            cancelledSegmentText = partialInfo.cancelledSegment.fromStation + ' \u2192 ' + partialInfo.cancelledSegment.toStation;
        } else {
            const cancIndices = [];
            for (let i = 0; i < stopStates.length; i++) {
                if (stopStates[i] === 'cancelled') cancIndices.push(i);
            }
            cancelledSegmentText = _buildContiguousRangesLabel(stations, cancIndices);
        }
    }

    let zkaSegmentText = '';
    if (isFullZkaRun || hasAnyZkaStop) {
        const extracted = wyodrebnijOdcinekZkaLubOdwolania(stations);
        if (extracted && _isValidSegmentStation(extracted.fromStation) && _isValidSegmentStation(extracted.toStation)) {
            zkaSegmentText = extracted.fromStation + ' \u2192 ' + extracted.toStation;
        } else {
            const zkaIndices = [];
            for (let i = 0; i < stopStates.length; i++) {
                if (stopStates[i] === 'zka') zkaIndices.push(i);
            }
            zkaSegmentText = _buildContiguousRangesLabel(stations, zkaIndices);
        }
    }

    let trailingUnconfirmedCount = 0;
    for (let i = 0; i < stopStates.length; i++) {
        if (stopStates[i] === 'upcoming' && (lastConfIdx < 0 || i > lastConfIdx)) {
            trailingUnconfirmedCount++;
        }
    }
    const lastConfStationObj = (lastConfIdx >= 0 && stations[lastConfIdx]) ? stations[lastConfIdx] : null;
    const lastConfirmedStationName = lastConfStationObj ? String(lastConfStationObj.stationName || '').trim() : '';
    const lastConfirmedStationTime = lastConfStationObj
        ? formatTime(lastConfStationObj.actualDeparture || lastConfStationObj.actualArrival || lastConfStationObj.plannedDeparture || lastConfStationObj.plannedArrival)
        : '';
    let finalStationName = '';
    for (let i = stations.length - 1; i >= 0; i--) {
        if (stations[i] && !cancelledFlags[i] && stations[i].stationName) {
            finalStationName = String(stations[i].stationName).trim();
            break;
        }
    }
    if (!finalStationName && stations.length > 0 && stations[stations.length - 1]) {
        finalStationName = String(stations[stations.length - 1].stationName || '').trim();
    }
    const hasUnconfirmedTailNotice = Boolean(
        !isActiveRun &&
        !isFullCancelledRun &&
        !isFullZkaRun &&
        effectiveStatusKey !== 'NotStarted' &&
        trailingUnconfirmedCount > 0 &&
        (effectiveStatusKey === 'CompletedUnconfirmed' || !allRailStopsReached)
    );

    return {
        stations: stations,
        partialInfo: partialInfo,
        isFullCancelledRun: isFullCancelledRun,
        isPartialCancelledRun: isPartialCancelledRun,
        isFullZkaRun: isFullZkaRun,
        hasAnyZkaStop: hasAnyZkaStop,
        isActiveRun: isActiveRun,
        effectiveStatusKey: effectiveStatusKey,
        lastConfIdx: lastConfIdx,
        firstConfIdx: firstConfIdx,
        nextStopIdx: nextStopIdx,
        stopStates: stopStates,
        splitDepModes: splitDepModes,
        splitArrModes: splitArrModes,
        effectiveCurDelay: effectiveCurDelay,
        effectiveMaxDelay: effectiveMaxDelay,
        maxDelayStation: typeof _anMaxDelayStation === 'string' ? _anMaxDelayStation : '',
        endDelayStation: typeof _anEndDelayStation === 'string' ? _anEndDelayStation : '',
        cancelledSegmentText: cancelledSegmentText,
        zkaSegmentText: zkaSegmentText,
        trailingUnconfirmedCount: trailingUnconfirmedCount,
        hasUnconfirmedTailNotice: hasUnconfirmedTailNotice,
        lastConfirmedStationName: lastConfirmedStationName,
        lastConfirmedStationTime: lastConfirmedStationTime,
        finalStationName: finalStationName,
        counts: {
            completed: completedCount,
            passedUnconfirmed: passedUnconfirmedCount,
            executedTotal: completedCount + passedUnconfirmedCount,
            upcoming: upcomingCount,
            zka: zkaStopCount,
            cancelled: cancelledStopCount,
            total: stations.length
        }
    };
}

function renderTimeBlock(planned, actual, delayMins, options) {
    const opts = (typeof options === 'object' && options !== null)
        ? options
        : { isCancelled: Boolean(options), isConfirmed: Boolean(arguments[4]) };

    const isCancelled = Boolean(opts.isCancelled);
    const isZka = Boolean(opts.isZka);
    const isConfirmed = Boolean(opts.isConfirmed);
    const isPassedUnconfirmed = Boolean(opts.isPassedUnconfirmed);
    const isNotStarted = Boolean(opts.isNotStarted);
    const isOriginArr = Boolean(opts.isOriginArr);
    const isTerminusDep = Boolean(opts.isTerminusDep);
    const splitDepMode = opts.splitDepMode || '';
    const splitArrMode = opts.splitArrMode || '';
    const tzOffsetHours = Number(opts.tzOffsetHours || 0);
    const isBorderHandover = Boolean(opts.isBorderHandover);

    // Na stacji początkowej bez planowego przyjazdu (podstawienie składu) oraz na końcowej bez planowego odjazdu (zjazd do bazy) nie pokazujemy technicznych czasów manewrowych
    if ((isOriginArr || isTerminusDep) && !planned) {
        return '\x3Cspan style="color: var(--text-muted);"\x3E—\x3C/span\x3E';
    }
    if (!planned && !actual) {
        return '\x3Cspan style="color: var(--text-muted);"\x3E—\x3C/span\x3E';
    }

    const planStr = formatTime(planned);
    const planPlHint = _buildPlTimeHintHtml(planStr, tzOffsetHours);

    // Zagraniczny punkt przekazania granicznego bez rozkładu planowego PLK (np. Mościska II, Jagodzin, Horka, Petrovice u Karvine)
    if (!planned && actual && !isCancelled && !isZka && isBorderHandover) {
        const borderActStr = formatTime(actual);
        const borderActPlHint = _buildPlTimeHintHtml(borderActStr, tzOffsetHours);
        const borderLbl = isConfirmed ? 'Przekaz.' : 'Szac.';
        const borderValCls = isConfirmed ? 'st-time-val' : 'st-time-val is-forecast';
        const dispBorderTime = (!isConfirmed && borderActStr !== '—') ? ('~' + borderActStr) : borderActStr;
        let handoverHtml = '\x3Cdiv class="st-time-block"\x3E';
        handoverHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3E' + borderLbl + '\x3C/span\x3E\x3Cspan class="' + borderValCls + '"\x3E' + dispBorderTime + '\x3C/span\x3E' + borderActPlHint + '\x3C/div\x3E';
        handoverHtml += '\x3Cdiv class="st-border-noplan-note"\x3EBrak planu PLK na granicy\x3C/div\x3E';
        handoverHtml += '\x3C/div\x3E';
        return handoverHtml;
    }

    // Graniczne stacje międzynarodowe (np. Bohumin, Frankfurt/Oder, Mockava), gdzie PLK nie raportuje czasu po zagranicznej stronie
    if ((isOriginArr || isTerminusDep) && planned && !actual && isConfirmed && !isCancelled && !isZka) {
        let borderHtml = '\x3Cdiv class="st-time-block"\x3E';
        borderHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EPlan\x3C/span\x3E\x3Cspan class="st-time-val"\x3E' + planStr + '\x3C/span\x3E' + planPlHint + '\x3C/div\x3E';
        borderHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3ERzecz.\x3C/span\x3E\x3Cspan class="st-time-val" style="color: var(--text-muted);"\x3E—\x3C/span\x3E\x3C/div\x3E';
        borderHtml += '\x3C/div\x3E';
        return borderHtml;
    }

    // Stacja graniczna przed/za odwołanym odcinkiem lub przesiadką na ZKA
    const activeSplitMode = splitDepMode || splitArrMode;
    if (activeSplitMode === 'cancelled' || activeSplitMode === 'zka') {
        const splitBadge = activeSplitMode === 'zka'
            ? formatDelayBadge(null, false, { isZka: true })
            : formatDelayBadge(null, true);
        let splitHtml = '\x3Cdiv class="st-time-block"\x3E';
        splitHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EPlan\x3C/span\x3E\x3Cspan class="st-time-val"\x3E' + planStr + '\x3C/span\x3E' + planPlHint + '\x3C/div\x3E';
        splitHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EStatus\x3C/span\x3E' + splitBadge + '\x3C/div\x3E';
        splitHtml += '\x3C/div\x3E';
        return splitHtml;
    }

    if (isCancelled) {
        let cancHtml = '\x3Cdiv class="st-time-block"\x3E';
        cancHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EPlan\x3C/span\x3E\x3Cspan class="st-time-val"\x3E' + planStr + '\x3C/span\x3E' + planPlHint + '\x3C/div\x3E';
        cancHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EStatus\x3C/span\x3E' + formatDelayBadge(null, true) + '\x3C/div\x3E';
        cancHtml += '\x3C/div\x3E';
        return cancHtml;
    }

    if (isZka) {
        let zkaHtml = '\x3Cdiv class="st-time-block"\x3E';
        zkaHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EPlan\x3C/span\x3E\x3Cspan class="st-time-val"\x3E' + planStr + '\x3C/span\x3E' + planPlHint + '\x3C/div\x3E';
        zkaHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EStatus\x3C/span\x3E' + formatDelayBadge(null, false, { isZka: true }) + '\x3C/div\x3E';
        zkaHtml += '\x3C/div\x3E';
        return zkaHtml;
    }

    const hasExplicitDelay = (delayMins !== null && delayMins !== undefined && !isNaN(Number(delayMins)));
    const samePlanAndActual = Boolean(planned && actual && String(planned).trim() === String(actual).trim());

    // Dla pociągu przed rozpoczęciem biegu bez prognozy opóźnienia nie pokazujemy fałszywego zielonego „0 min”
    if (!isConfirmed && !isPassedUnconfirmed && isNotStarted && !hasExplicitDelay && (!actual || samePlanAndActual)) {
        let nsHtml = '\x3Cdiv class="st-time-block"\x3E';
        nsHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EPlan\x3C/span\x3E\x3Cspan class="st-time-val"\x3E' + planStr + '\x3C/span\x3E' + planPlHint + '\x3C/div\x3E';
        nsHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EProgn.\x3C/span\x3E\x3Cspan class="st-time-val" style="color: var(--text-muted);"\x3E—\x3C/span\x3E\x3C/div\x3E';
        nsHtml += '\x3C/div\x3E';
        return nsHtml;
    }

    // Postój już minięty bez formalnego potwierdzenia PLK i bez konkretnego opóźnienia
    if (isPassedUnconfirmed && !hasExplicitDelay && (!actual || samePlanAndActual)) {
        let passHtml = '\x3Cdiv class="st-time-block"\x3E';
        passHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EPlan\x3C/span\x3E\x3Cspan class="st-time-val"\x3E' + planStr + '\x3C/span\x3E' + planPlHint + '\x3C/div\x3E';
        passHtml += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EWykon.\x3C/span\x3E\x3Cspan class="st-time-val" style="color: var(--text-muted); font-weight: 600;"\x3Ebrak potw.\x3C/span\x3E\x3C/div\x3E';
        passHtml += '\x3C/div\x3E';
        return passHtml;
    }

    const effActual = actual || (isConfirmed && planned ? planned : null);
    let effDelay = hasExplicitDelay ? Number(delayMins) : null;
    if (effDelay === null && planned && actual) {
        if (samePlanAndActual) {
            effDelay = 0;
        } else {
            const pMs = Date.parse(String(planned).trim());
            const aMs = Date.parse(String(actual).trim());
            if (!isNaN(pMs) && !isNaN(aMs) && Math.abs(aMs - pMs) <= 24 * 60 * 60 * 1000) {
                effDelay = Math.trunc((aMs - pMs) / 60000);
            }
        }
    }
    if (effDelay === null && isConfirmed && planned) {
        effDelay = 0;
    }

    const isForecastStyle = !isConfirmed;
    const rawActStr = formatTime(effActual);
    const actPlHint = _buildPlTimeHintHtml(rawActStr, tzOffsetHours);
    const actStr = (isForecastStyle && rawActStr !== '—') ? ('~' + rawActStr) : rawActStr;
    const badge = formatDelayBadge(effDelay, false, { isForecast: isForecastStyle, isConfirmed: isConfirmed });
    const rowLabel = isConfirmed ? 'Rzecz.' : (isPassedUnconfirmed ? 'Szac.' : 'Progn.');
    const valCls = isForecastStyle ? 'st-time-val is-forecast' : 'st-time-val';

    let html = '\x3Cdiv class="st-time-block"\x3E';
    html += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3EPlan\x3C/span\x3E\x3Cspan class="st-time-val"\x3E' + planStr + '\x3C/span\x3E' + planPlHint + '\x3C/div\x3E';
    html += '\x3Cdiv class="st-time-row"\x3E\x3Cspan class="st-time-lbl"\x3E' + rowLabel + '\x3C/span\x3E\x3Cspan class="' + valCls + '"\x3E' + actStr + '\x3C/span\x3E' + actPlHint + ' ' + (badge !== '—' ? badge : '') + '\x3C/div\x3E';
    html += '\x3C/div\x3E';
    return html;
}

function formatTrainDisplayNumber(data, matchMeta) {
    const rawNum = String((data && data.trainNumber) || '').trim();
    const altNum = String((data && data.altTrainNumber) || '').trim();
    if (!rawNum) return altNum || '—';
    if (altNum && altNum !== rawNum && rawNum.indexOf(altNum) === -1) {
        return rawNum + ' / ' + altNum;
    }
    if (matchMeta && matchMeta.matchedType === 'parity' && matchMeta.matchedVia) {
        const via = String(matchMeta.matchedVia).trim();
        if (via && via !== rawNum && rawNum.indexOf(via) === -1) {
            return rawNum + ' / ' + via;
        }
    }
    return rawNum;
}

function _getMatchVariantId(entry) {
    if (!entry) return '';
    const d = entry.data || {};
    return String(entry.id || d.id || d.plkId || '').trim();
}

function buildHistoryShareUrl(overrides) {
    const opts = overrides || {};
    const train = (opts.train !== undefined) ? String(opts.train || '').trim() : String((_lastSearchQuery && _lastSearchQuery.train) || '').trim();
    const date = (opts.date !== undefined) ? String(opts.date || '').trim() : String((_lastSearchQuery && _lastSearchQuery.date) || '').trim();
    const mode = (opts.mode !== undefined) ? String(opts.mode || '') : _historySearchMode;
    const variantId = (opts.variantId !== undefined) ? String(opts.variantId || '').trim() : _currentSelectedVariantId;
    const mapOpen = (opts.mapOpen !== undefined) ? Boolean(opts.mapOpen) : _currentMapExpanded;

    const params = new URLSearchParams();
    if (train && date) {
        params.set('train', train);
        params.set('date', date);
        if (mode === '7days') {
            params.set('mode', '7days');
        } else {
            if (variantId) params.set('variant', variantId);
            if (mapOpen) params.set('map', '1');
        }
    }
    const qs = params.toString();
    const baseUrl = window.location.origin + window.location.pathname;
    return qs ? (baseUrl + '?' + qs) : baseUrl;
}

function syncHistoryUrlState(options) {
    const opts = options || {};
    const shouldPush = Boolean(opts.push) && !_isApplyingUrlState;
    const train = String((_lastSearchQuery && _lastSearchQuery.train) || '').trim();
    const date = String((_lastSearchQuery && _lastSearchQuery.date) || '').trim();

    if (train && date) {
        const plDate = formatPlDateFull(date);
        document.title = (_historySearchMode === '7days')
            ? ('Pociąg ' + train + ' (7 dni do ' + plDate + ') — Historia | AKB')
            : ('Pociąg ' + train + ' (' + plDate + ') — Historia | AKB');
    } else {
        document.title = DEFAULT_HISTORY_PAGE_TITLE;
    }

    try {
        const nextUrl = buildHistoryShareUrl();
        const curUrl = window.location.origin + window.location.pathname + window.location.search;
        if (nextUrl === curUrl) return;
        const stateObj = {
            train: train,
            date: date,
            mode: _historySearchMode,
            variant: _currentSelectedVariantId,
            map: _currentMapExpanded ? '1' : ''
        };
        if (shouldPush) {
            window.history.pushState(stateObj, '', nextUrl);
        } else {
            window.history.replaceState(stateObj, '', nextUrl);
        }
    } catch (e) {}
}

function _fallbackCopyText(text) {
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return Boolean(ok);
    } catch (e) {
        return false;
    }
}

async function copyHistoryShareLink(btnEl) {
    syncHistoryUrlState({ push: false });
    const rawUrl = buildHistoryShareUrl();
    const url = (window.AkbNative && typeof window.AkbNative.toShareableWebUrl === 'function')
        ? window.AkbNative.toShareableWebUrl(rawUrl)
        : rawUrl;
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(url);
            copied = true;
        } catch (e) {
            copied = _fallbackCopyText(url);
        }
    } else {
        copied = _fallbackCopyText(url);
    }

    if (!btnEl) return;
    const prevTimer = Number(btnEl.dataset.resetTimer || 0);
    if (prevTimer) clearTimeout(prevTimer);

    if (copied) {
        btnEl.classList.add('is-copied');
        btnEl.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Echeck\x3C/span\x3E\x3Cspan\x3ESkopiowano link\x3C/span\x3E';
    } else {
        btnEl.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Elink\x3C/span\x3E\x3Cspan\x3EUżyj paska adresu\x3C/span\x3E';
    }
    const timerId = setTimeout(function() {
        btnEl.classList.remove('is-copied');
        btnEl.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Eshare\x3C/span\x3E\x3Cspan\x3EKopiuj link\x3C/span\x3E';
        btnEl.dataset.resetTimer = '';
    }, 2200);
    btnEl.dataset.resetTimer = String(timerId);
}

function buildShareLinkButtonHtml() {
    return '\x3Cbutton type="button" class="history-share-btn js-history-share-btn" title="Skopiuj bezpośredni link do tego widoku" aria-label="Skopiuj bezpośredni link do tego widoku"\x3E' +
        '\x3Cspan class="material-symbols-outlined"\x3Eshare\x3C/span\x3E' +
        '\x3Cspan\x3EKopiuj link\x3C/span\x3E' +
    '\x3C/button\x3E';
}

function bindShareButtons(containerEl) {
    if (!containerEl) return;
    containerEl.querySelectorAll('.js-history-share-btn').forEach(function(btn) {
        btn.addEventListener('click', function() {
            copyHistoryShareLink(this);
        });
    });
}

function renderTrainResult(data, matchMeta) {
    const box = document.getElementById('historyResultBox');
    if (!box) return;
    _currentMapExpanded = false;

    const analysis = analyzeHistoryTrainRun(data);
    const stations = analysis.stations;
    const statusMeta = STATUS_LABELS[analysis.effectiveStatusKey] || STATUS_LABELS[data.status] || { text: data.status || 'Nieznany', cls: 'badge-info' };
    const category = data.trainCategory ? escapeHTML(data.trainCategory) + ' ' : '';
    const number = escapeHTML(formatTrainDisplayNumber(data, matchMeta));
    const cleanTrainName = normalizujNazwePociaguPlk(data.trainName);
    const name = cleanTrainName ? ' „' + escapeHTML(cleanTrainName) + '”' : '';
    const route = escapeHTML(data.routeSummary || 'Brak opisu relacji');
    const opDate = escapeHTML(data.operatingDate || '—');
    const borderMetas = stations.map(function(st) {
        return pobierzMetaStacjiGranicznejPlk(st ? st.stationId : null, st ? st.stationName : '', data.operatingDate || '');
    });
    const isFullCancelledRun = analysis.isFullCancelledRun;
    const isFullZkaRun = analysis.isFullZkaRun;
    const isPartialCancelledRun = analysis.isPartialCancelledRun;
    const isNotStartedRun = (analysis.effectiveStatusKey === 'NotStarted');
    const curDelayBadgeHtml = formatDelayBadge(analysis.effectiveCurDelay, isFullCancelledRun, { isZka: isFullZkaRun });
    const maxDelayBadgeHtml = formatDelayBadge(analysis.effectiveMaxDelay, isFullCancelledRun, { isZka: isFullZkaRun });

    let html = '\x3Cdiv class="history-card"\x3E';
    html += '\x3Cdiv class="history-summary-header"\x3E';
    html += '\x3Cdiv class="history-summary-title-wrap"\x3E';
    html += '\x3Ch2 class="history-train-title"\x3E' + category + number + name + '\x3C/h2\x3E';
    html += '\x3Cp class="history-train-route"\x3E' + route + '\x3C/p\x3E';
    html += '\x3C/div\x3E';
    html += '\x3Cdiv class="history-summary-actions"\x3E';
    html += '\x3Cspan class="history-badge ' + statusMeta.cls + '"\x3E' + escapeHTML(statusMeta.text) + '\x3C/span\x3E';
    html += buildShareLinkButtonHtml();
    html += '\x3C/div\x3E';
    html += '\x3C/div\x3E';

    html += '\x3Cdiv class="history-kpis"\x3E';
    html += '\x3Cdiv class="history-kpi"\x3E\x3Cdiv class="history-kpi-label"\x3EDzień wyjazdu\x3C/div\x3E\x3Cdiv class="history-kpi-val"\x3E' + opDate + '\x3C/div\x3E\x3C/div\x3E';
    html += '\x3Cdiv class="history-kpi"\x3E\x3Cdiv class="history-kpi-label"\x3EKońcowe / bieżące opóźn.\x3C/div\x3E\x3Cdiv class="history-kpi-val"\x3E' + curDelayBadgeHtml + '\x3C/div\x3E\x3C/div\x3E';
    html += '\x3Cdiv class="history-kpi"\x3E\x3Cdiv class="history-kpi-label"\x3EMaks. opóźnienie\x3C/div\x3E\x3Cdiv class="history-kpi-val"\x3E' + maxDelayBadgeHtml + '\x3C/div\x3E\x3C/div\x3E';
    html += '\x3Cdiv class="history-kpi"\x3E\x3Cdiv class="history-kpi-label"\x3EOstatni zapis\x3C/div\x3E\x3Cdiv class="history-kpi-val" style="font-size: 0.88rem;"\x3E' + formatDateTime(data.lastUpdated || data.generatedAt) + '\x3C/div\x3E\x3C/div\x3E';
    html += '\x3C/div\x3E';

    if (isPartialCancelledRun && analysis.cancelledSegmentText) {
        html += '\x3Cdiv class="history-detour-banner" style="border-left-color: #ef4444; background: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.38);"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="color: #ef4444; flex-shrink: 0;"\x3Eblock\x3C/span\x3E' +
            '\x3Cdiv\x3E' +
                '\x3Cdiv style="font-weight: 800; color: #ef4444; margin-bottom: 2px;"\x3EOdwołany odcinek na trasie (PLK PDP)\x3C/div\x3E' +
                '\x3Cdiv\x3E' + escapeHTML(analysis.cancelledSegmentText) + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3C/div\x3E';
    }

    if ((isFullZkaRun || analysis.hasAnyZkaStop) && analysis.zkaSegmentText) {
        const zkaBannerTitle = isFullZkaRun
            ? 'Przejazd zastępczą komunikacją autobusową (ZKA)'
            : 'Zastępcza komunikacja autobusowa (ZKA) na części trasy';
        html += '\x3Cdiv class="history-detour-banner"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="color: #f59e0b; flex-shrink: 0;"\x3Edirections_bus\x3C/span\x3E' +
            '\x3Cdiv\x3E' +
                '\x3Cdiv style="font-weight: 800; color: #f59e0b; margin-bottom: 2px;"\x3E' + escapeHTML(zkaBannerTitle) + '\x3C/div\x3E' +
                '\x3Cdiv\x3E' + escapeHTML(analysis.zkaSegmentText) + ' — brak monitoringu przejazdu autobusów ZKA w systemie PLK.\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3C/div\x3E';
    }

    const detourInfo = analizujObjazdPociagu(stations, Array.isArray(data.skippedStations) ? data.skippedStations : []);
    if (detourInfo.hasDetour) {
        const detourParts = [];
        if (detourInfo.skippedStationsCount > 0) {
            const skipPreview = detourInfo.skippedStations.slice(0, 4).join(', ') + (detourInfo.skippedStations.length > 4 ? ' (+' + (detourInfo.skippedStations.length - 4) + ')' : '');
            detourParts.push('Pominięte stacje planowe (' + detourInfo.skippedStationsCount + '): ' + skipPreview);
        }
        if (detourInfo.extraStopsCount > 0) {
            const extraNames = detourInfo.extraStops.map(function(s) { return s.stationName; }).filter(Boolean);
            const preview = extraNames.slice(0, 4).join(', ') + (extraNames.length > 4 ? ' (+' + (extraNames.length - 4) + ')' : '');
            detourParts.push('Dodatkowe nieplanowane postoje (' + detourInfo.extraStopsCount + '): ' + preview);
        }
        if (detourInfo.shiftedStopsCount > 0) {
            detourParts.push('Zmiana kolejności postojów na trasie (' + detourInfo.shiftedStopsCount + ' stacji)');
        }
        html += '\x3Cdiv class="history-detour-banner"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="color: #f59e0b; flex-shrink: 0;"\x3Ealt_route\x3C/span\x3E' +
            '\x3Cdiv\x3E' +
                '\x3Cdiv style="font-weight: 800; color: #f59e0b; margin-bottom: 2px;"\x3EWykryto objazd lub zmianę trasy (PLK PDP)\x3C/div\x3E' +
                '\x3Cdiv\x3E' + escapeHTML(detourParts.join(' • ')) + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3C/div\x3E';
    }

    const intlTzStations = [];
    const intlNoPlanBorderStations = [];
    const seenIntlTz = new Set();
    const seenIntlNoPlan = new Set();
    for (let bi = 0; bi < stations.length; bi++) {
        const bm = borderMetas[bi];
        const bSt = stations[bi];
        if (!bm || !bSt) continue;
        const bName = String(bSt.stationName || bm.name || '').trim();
        if (bm.tzOffsetHours !== 0 && bName && !seenIntlTz.has(bName)) {
            seenIntlTz.add(bName);
            intlTzStations.push({ name: bName, country: bm.country, offset: bm.tzOffsetHours });
        }
        if (!bSt.plannedArrival && !bSt.plannedDeparture && (bSt.actualArrival || bSt.actualDeparture) && bName && !seenIntlNoPlan.has(bName)) {
            seenIntlNoPlan.add(bName);
            intlNoPlanBorderStations.push(bName);
        }
    }
    if (intlTzStations.length > 0 || intlNoPlanBorderStations.length > 0) {
        const intlParts = [];
        if (intlNoPlanBorderStations.length > 0) {
            intlParts.push('PKP PLK monitoruje odcinek krajowy oraz zagraniczny punkt przekazania (' + intlNoPlanBorderStations.join(', ') + ' — bez rozkładu planowego PLK po stronie zagranicznej).');
        }
        if (intlTzStations.length > 0) {
            const firstTz = intlTzStations[0];
            const sign = firstTz.offset > 0 ? '+' : '';
            const tzNames = intlTzStations.map(function(x) { return x.name; }).join(', ');
            intlParts.push('Godziny na stacji ' + tzNames + ' podawane są przez PLK w czasie lokalnym (' + firstTz.country + ', ' + sign + firstTz.offset + 'h względem Polski) — w nawiasie dodano przeliczenie na czas PL.');
        }
        html += '\x3Cdiv class="history-intl-banner"\x3E' +
            '\x3Cspan class="material-symbols-outlined history-intl-icon"\x3Epublic\x3C/span\x3E' +
            '\x3Cdiv\x3E' +
                '\x3Cdiv class="history-intl-title"\x3EPociąg międzynarodowy — zakres monitoringu PKP PLK\x3C/div\x3E' +
                '\x3Cdiv\x3E' + escapeHTML(intlParts.join(' ')) + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3C/div\x3E';
    }

    if (stations.length === 0) {
        html += '\x3Cdiv class="history-empty"\x3EBrak szczegółowej listy stacji dla tego pociągu.\x3C/div\x3E';
    } else {
        const cnt = analysis.counts;
        const totalSt = Math.max(1, cnt.total);
        const execPct = Math.round((cnt.executedTotal / totalSt) * 100);
        const zkaPct = Math.round((cnt.zka / totalSt) * 100);
        const cancPct = Math.round((cnt.cancelled / totalSt) * 100);

        html += '\x3Cdiv class="history-stops-overview" aria-label="Podsumowanie wykonania postojów"\x3E';
        html += '\x3Cdiv class="history-stops-legend"\x3E';
        html += '\x3Cspan class="history-stops-pill is-done"\x3E\x3Cspan class="history-stops-dot"\x3E\x3C/span\x3E Wykonane: \x3Cstrong\x3E' + cnt.executedTotal + '\x3C/strong\x3E\x3C/span\x3E';
        if (cnt.upcoming > 0 || analysis.isActiveRun) {
            const upcomingLbl = analysis.hasUnconfirmedTailNotice ? 'Brak potw. PLK' : 'Nadchodzące';
            html += '\x3Cspan class="history-stops-pill is-upcoming"\x3E\x3Cspan class="history-stops-dot"\x3E\x3C/span\x3E ' + upcomingLbl + ': \x3Cstrong\x3E' + cnt.upcoming + '\x3C/strong\x3E\x3C/span\x3E';
        }
        if (cnt.zka > 0) {
            html += '\x3Cspan class="history-stops-pill is-zka"\x3E\x3Cspan class="history-stops-dot"\x3E\x3C/span\x3E ZKA: \x3Cstrong\x3E' + cnt.zka + '\x3C/strong\x3E\x3C/span\x3E';
        }
        if (cnt.cancelled > 0) {
            html += '\x3Cspan class="history-stops-pill is-cancelled"\x3E\x3Cspan class="history-stops-dot"\x3E\x3C/span\x3E Odwołane: \x3Cstrong\x3E' + cnt.cancelled + '\x3C/strong\x3E\x3C/span\x3E';
        }
        html += '\x3C/div\x3E';
        html += '\x3Cdiv class="history-stops-progress" role="progressbar" aria-valuemin="0" aria-valuemax="' + cnt.total + '" aria-valuenow="' + cnt.executedTotal + '" aria-label="Postęp wykonania postojów"\x3E';
        if (execPct > 0) html += '\x3Cspan class="history-stops-progress-seg is-done" style="width:' + execPct + '%;"\x3E\x3C/span\x3E';
        if (zkaPct > 0) html += '\x3Cspan class="history-stops-progress-seg is-zka" style="width:' + zkaPct + '%;"\x3E\x3C/span\x3E';
        if (cancPct > 0) html += '\x3Cspan class="history-stops-progress-seg is-cancelled" style="width:' + cancPct + '%;"\x3E\x3C/span\x3E';
        html += '\x3C/div\x3E';
        html += '\x3C/div\x3E';

        html += '\x3Cdiv class="history-table-wrap"\x3E';
        html += '\x3Ctable class="history-table"\x3E';
        html += '\x3Cthead\x3E\x3Ctr\x3E';
        html += '\x3Cth\x3EStacja\x3C/th\x3E';
        html += '\x3Cth\x3EPrzyjazd\x3C/th\x3E';
        html += '\x3Cth\x3EOdjazd\x3C/th\x3E';
        html += '\x3C/tr\x3E\x3C/thead\x3E';
        html += '\x3Ctbody\x3E';

        const reorderedSet = new Set();
        if (detourInfo && Array.isArray(detourInfo.shiftedStops)) {
            detourInfo.shiftedStops.forEach(function(s) {
                if (s && s.stationName) reorderedSet.add(String(s.stationName).toUpperCase().trim());
            });
        }

        for (let i = 0; i < stations.length; i++) {
            const st = stations[i];
            const stopState = analysis.stopStates[i];
            const isEffCancelled = (stopState === 'cancelled');
            const isZkaStop = (stopState === 'zka');
            const isCompletedStop = (stopState === 'completed');
            const isPassedUnconfStop = (stopState === 'passed_unconfirmed');
            const isNextStop = (stopState === 'next');
            const isUpcomingStop = (stopState === 'upcoming');
            const psn = (st.plannedSequenceNumber !== undefined && st.plannedSequenceNumber !== null) ? Number(st.plannedSequenceNumber) : null;
            const asn = (st.actualSequenceNumber !== undefined && st.actualSequenceNumber !== null) ? Number(st.actualSequenceNumber) : null;
            const isExtraStop = (st.isExtraStop === true) || (psn === null && asn !== null && !isEffCancelled);
            const isShiftedStop = !isExtraStop && !isEffCancelled && reorderedSet.has(String(st.stationName || '').toUpperCase().trim());

            const rowClasses = [];
            if (isEffCancelled) rowClasses.push('station-cancelled');
            else if (isZkaStop) rowClasses.push('station-zka');
            else if (isCompletedStop) rowClasses.push('station-completed');
            else if (isPassedUnconfStop) rowClasses.push('station-passed-unconfirmed');
            else if (isNextStop) rowClasses.push('station-next');
            else if (isUpcomingStop) rowClasses.push('station-upcoming');
            if (isNextStop && i > 0 && (analysis.stopStates[i - 1] === 'completed' || analysis.stopStates[i - 1] === 'passed_unconfirmed')) {
                rowClasses.push('station-boundary-next');
            }
            if (isExtraStop) rowClasses.push('station-extra-stop');
            const rowCls = rowClasses.length > 0 ? (' class="' + rowClasses.join(' ') + '"') : '';

            let confirmedMark = '';
            let stopStateBadgeHtml = '';
            if (isEffCancelled) {
                confirmedMark = '\x3Cspan class="material-symbols-outlined st-state-icon is-cancelled" title="Postój odwołany"\x3Eblock\x3C/span\x3E';
            } else if (isZkaStop) {
                confirmedMark = '\x3Cspan class="material-symbols-outlined st-state-icon is-zka" title="Zastępcza komunikacja autobusowa (ZKA)"\x3Edirections_bus\x3C/span\x3E';
                stopStateBadgeHtml = '\x3Cspan class="st-exec-badge is-zka" title="Zastępcza komunikacja autobusowa — brak monitoringu GPS pociągu w PLK"\x3EZKA\x3C/span\x3E';
            } else if (isCompletedStop) {
                confirmedMark = '\x3Cspan class="material-symbols-outlined st-state-icon is-done" title="Postój wykonany (potwierdzony przez PLK)"\x3Echeck_circle\x3C/span\x3E';
            } else if (isPassedUnconfStop) {
                confirmedMark = '\x3Cspan class="material-symbols-outlined st-state-icon is-passed" title="Postój minięty — pociąg potwierdzony na dalszej stacji (brak formalnego potwierdzenia PLK)"\x3Etask_alt\x3C/span\x3E';
            } else if (isNextStop) {
                confirmedMark = '\x3Cspan class="material-symbols-outlined st-state-icon is-next" title="Następny planowy postój pociągu"\x3Enear_me\x3C/span\x3E';
            } else {
                confirmedMark = '\x3Cspan class="material-symbols-outlined st-state-icon is-upcoming" title="Postój nadchodzący (niezrealizowany)"\x3Eschedule\x3C/span\x3E';
            }

            const reasons = _getStationReasonsList(st);
            let stationAnomalyBadgeHtml = '';
            if (isEffCancelled) {
                const cancLabel = stacjaMaKomunikatZka(st) ? 'Odwołany (ZKA)' : 'Odwołany';
                stationAnomalyBadgeHtml = '\x3Cspan class="st-detour-badge is-cancelled" title="Postój odwołany"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Eblock\x3C/span\x3E ' + cancLabel + '\x3C/span\x3E';
            } else if (isExtraStop) {
                stationAnomalyBadgeHtml = '\x3Cspan class="st-detour-badge is-extra" title="Dodatkowy nieplanowany postój (poza rozkładem planowym)"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Eadd_location_alt\x3C/span\x3E Dodatkowy postój\x3C/span\x3E';
            } else if (isShiftedStop) {
                const shiftTitle = (psn !== null && asn !== null)
                    ? ('Zmieniona trasa przejazdu — objazd (planowy punkt PLK #' + psn + ' \u2192 faktyczny #' + asn + ')')
                    : 'Zmieniona trasa przejazdu — objazd';
                stationAnomalyBadgeHtml = '\x3Cspan class="st-detour-badge is-shifted" title="' + escapeHTML(shiftTitle) + '"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Ealt_route\x3C/span\x3E Objazd\x3C/span\x3E';
            }

            let reasonTriggerHtml = '';
            let reasonBoxHtml = '';
            if (reasons.length > 0) {
                const reasonBoxId = 'st-reason-box-' + i;
                const countSuffix = reasons.length > 1 ? ' (' + reasons.length + ')' : '';
                reasonTriggerHtml = '\x3Cbutton type="button" class="st-reason-btn" data-reason-target="' + reasonBoxId + '" aria-expanded="false" aria-controls="' + reasonBoxId + '" title="Kliknij, aby zobaczyć przyczynę opóźnienia PLK"\x3E' +
                    '\x3Cspan class="material-symbols-outlined" style="font-size: 0.95rem;"\x3Ewarning\x3C/span\x3E' +
                    '\x3Cspan\x3EPrzyczyna' + countSuffix + '\x3C/span\x3E' +
                    '\x3Cspan class="material-symbols-outlined st-reason-chev"\x3Eexpand_more\x3C/span\x3E' +
                    '\x3C/button\x3E';

                let listItemsHtml = '';
                for (let rIdx = 0; rIdx < reasons.length; rIdx++) {
                    listItemsHtml += '\x3Cli\x3E' + escapeHTML(reasons[rIdx]) + '\x3C/li\x3E';
                }
                reasonBoxHtml = '\x3Cdiv class="st-reason-box" id="' + reasonBoxId + '" hidden\x3E' +
                    '\x3Cdiv class="st-reason-box-title"\x3E\x3Cspan class="material-symbols-outlined" style="font-size: 0.9rem;"\x3Einfo\x3C/span\x3E Komunikat / przyczyna opóźnienia PLK\x3C/div\x3E' +
                    '\x3Cul class="st-reason-list"\x3E' + listItemsHtml + '\x3C/ul\x3E' +
                    '\x3C/div\x3E';
            }

            const borderMeta = borderMetas[i] || null;
            const borderTzOffset = borderMeta ? Number(borderMeta.tzOffsetHours || 0) : 0;
            const isBorderHandover = Boolean(borderMeta && borderMeta.isBorderHandover);
            const hasAnyPlannedTime = Boolean(st.plannedArrival || st.plannedDeparture);
            let borderBadgeHtml = '';
            if (borderMeta && borderTzOffset !== 0) {
                const tzSign = borderTzOffset > 0 ? '+' : '';
                const tzTip = 'PKP PLK podaje na tej stacji czas lokalny (' + borderMeta.country + ', ' + tzSign + borderTzOffset + 'h względem Polski) — obok podano przeliczenie na czas PL';
                borderBadgeHtml = '\x3Cspan class="st-tz-badge" title="' + escapeHTML(tzTip) + '"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Epublic\x3C/span\x3E' +
                    'Czas lok. ' + escapeHTML(borderMeta.country) + ' (' + tzSign + borderTzOffset + 'h)\x3C/span\x3E';
            } else if (isBorderHandover && !hasAnyPlannedTime) {
                const bTip = 'Zagraniczny punkt przekazania granicznego (' + borderMeta.country + ') — brak rozkładu planowego PLK';
                borderBadgeHtml = '\x3Cspan class="st-tz-badge is-neutral" title="' + escapeHTML(bTip) + '"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Epublic\x3C/span\x3E' +
                    'Granica ' + escapeHTML(borderMeta.country) + '\x3C/span\x3E';
            }

            const arrBlockHtml = renderTimeBlock(st.plannedArrival, st.actualArrival, st.arrivalDelayMinutes, {
                isCancelled: isEffCancelled,
                isZka: isZkaStop,
                isConfirmed: isCompletedStop,
                isPassedUnconfirmed: isPassedUnconfStop,
                isNotStarted: isNotStartedRun,
                isOriginArr: (i === 0),
                splitArrMode: analysis.splitArrModes[i] || '',
                tzOffsetHours: borderTzOffset,
                isBorderHandover: isBorderHandover
            });
            const depBlockHtml = renderTimeBlock(st.plannedDeparture, st.actualDeparture, st.departureDelayMinutes, {
                isCancelled: isEffCancelled,
                isZka: isZkaStop,
                isConfirmed: isCompletedStop,
                isPassedUnconfirmed: isPassedUnconfStop,
                isNotStarted: isNotStartedRun,
                isTerminusDep: (i === stations.length - 1),
                splitDepMode: analysis.splitDepModes[i] || '',
                tzOffsetHours: borderTzOffset,
                isBorderHandover: isBorderHandover
            });

            html += '\x3Ctr' + rowCls + '\x3E';
            html += '\x3Ctd class="st-name-cell"\x3E' +
                '\x3Cdiv class="st-name-head"\x3E' +
                    '\x3Cspan class="st-name-text"\x3E' + confirmedMark + escapeHTML(st.stationName || '—') + '\x3C/span\x3E' +
                    borderBadgeHtml +
                    stopStateBadgeHtml +
                    stationAnomalyBadgeHtml +
                    reasonTriggerHtml +
                '\x3C/div\x3E' +
                reasonBoxHtml +
                '\x3C/td\x3E';
            html += '\x3Ctd data-label="Przyjazd"\x3E' + arrBlockHtml + '\x3C/td\x3E';
            html += '\x3Ctd data-label="Odjazd"\x3E' + depBlockHtml + '\x3C/td\x3E';
            html += '\x3C/tr\x3E';
        }

        html += '\x3C/tbody\x3E\x3C/table\x3E\x3C/div\x3E';

        if (analysis.hasUnconfirmedTailNotice) {
            const unconfCount = analysis.trailingUnconfirmedCount;
            const stopsWord = unconfCount === 1 ? 'postoju' : 'postojów';
            const finalStText = analysis.finalStationName ? (' (' + analysis.finalStationName + ')') : '';
            let unconfBody = '';
            if (analysis.lastConfirmedStationName) {
                const timeSuffix = (analysis.lastConfirmedStationTime && analysis.lastConfirmedStationTime !== '—')
                    ? (' o godz. ' + analysis.lastConfirmedStationTime)
                    : '';
                unconfBody = 'Ostatnie potwierdzenie z PKP PLK API zapisano na stacji ' + analysis.lastConfirmedStationName + timeSuffix +
                    '. Dla pozostałych ' + unconfCount + ' ' + stopsWord + ' aż do stacji końcowej' + finalStText +
                    ' system PLK nie przekazał danych o faktycznym przejeździe ani oficjalnego statusu odwołania — podane godziny są wyłącznie ostatnią prognozą. ' +
                    'Pociąg mógł zostać odwołany bez aktualizacji w systemie PLK (np. przejazd służbowy) lub doszło do przerwy w meldowaniu.';
            } else {
                unconfBody = 'System PKP PLK API nie przekazał potwierdzeń przejazdu dla ' + unconfCount + ' ' + stopsWord +
                    ' aż do stacji końcowej' + finalStText +
                    ' ani oficjalnego statusu odwołania — podane powyżej godziny są wyłącznie planem/prognozą.';
            }
            html += '\x3Cdiv class="history-unconfirmed-footer-banner" role="note"\x3E' +
                '\x3Cspan class="material-symbols-outlined history-unconfirmed-footer-icon"\x3Ecloud_off\x3C/span\x3E' +
                '\x3Cdiv\x3E' +
                    '\x3Cdiv class="history-unconfirmed-footer-title"\x3EBrak danych potwierdzenia z PKP PLK API do stacji końcowej\x3C/div\x3E' +
                    '\x3Cdiv\x3E' + escapeHTML(unconfBody) + '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3C/div\x3E';
        }
    }

    html += '\x3C/div\x3E';

    destroyHistoryRouteMap();
    _currentHistoryMapPoints = stations.map(function(st, idx) {
        const stopState = analysis.stopStates[idx];
        const isEffCancelled = (stopState === 'cancelled');
        const psn = (st.plannedSequenceNumber !== undefined && st.plannedSequenceNumber !== null) ? Number(st.plannedSequenceNumber) : null;
        const asn = (st.actualSequenceNumber !== undefined && st.actualSequenceNumber !== null) ? Number(st.actualSequenceNumber) : null;
        const isExtra = (st.isExtraStop === true) || (psn === null && asn !== null && !isEffCancelled);
        const bm = borderMetas[idx] || null;
        return {
            idx: idx,
            total: stations.length,
            name: String(st.stationName || '').toUpperCase().trim(),
            displayName: String(st.stationName || '—').trim(),
            plannedArr: (idx === 0 && !st.plannedArrival) ? '—' : formatTime(st.plannedArrival),
            actualArr: (idx === 0 && !st.plannedArrival) ? '—' : formatTime(st.actualArrival),
            plannedDep: (idx === stations.length - 1 && !st.plannedDeparture) ? '—' : formatTime(st.plannedDeparture),
            actualDep: (idx === stations.length - 1 && !st.plannedDeparture) ? '—' : formatTime(st.actualDeparture),
            arrDelay: st.arrivalDelayMinutes,
            depDelay: st.departureDelayMinutes,
            tzOffsetHours: bm ? Number(bm.tzOffsetHours || 0) : 0,
            stopState: stopState,
            isConfirmed: st.isConfirmed === true,
            isCancelled: isEffCancelled,
            isZka: (stopState === 'zka'),
            isExtra: isExtra,
            isOrigin: idx === 0,
            isTerminus: idx === stations.length - 1,
            reasons: _getStationReasonsList(st)
        };
    });

    if (_currentHistoryMapPoints.length > 0) {
        html += '\x3Cdiv class="history-card train-route-map-card" id="historyRouteMapCard"\x3E' +
            '\x3Cbutton type="button" class="train-route-map-toggle" id="historyRouteMapToggleBtn" aria-expanded="false" aria-controls="historyRouteMapBody"\x3E' +
                '\x3Cspan class="train-route-map-toggle-left"\x3E' +
                    '\x3Cspan class="material-symbols-outlined" style="color: var(--primary);"\x3Emap\x3C/span\x3E' +
                    '\x3Cspan\x3EMapa trasy (OpenRailwayMap)\x3C/span\x3E' +
                '\x3C/span\x3E' +
                '\x3Cspan class="train-route-map-toggle-right"\x3E' +
                    '\x3Cspan class="train-route-map-meta" id="historyRouteMapMeta"\x3ERozwiń\x3C/span\x3E' +
                    '\x3Cspan class="material-symbols-outlined train-route-map-chevron"\x3Eexpand_more\x3C/span\x3E' +
                '\x3C/span\x3E' +
            '\x3C/button\x3E' +
            '\x3Cdiv class="train-route-map-body" id="historyRouteMapBody" hidden\x3E' +
                '\x3Cdiv class="train-route-map-toolbar"\x3E' +
                    '\x3Cdiv class="train-route-map-legend"\x3E' +
                        '\x3Cspan class="train-route-map-legend-item"\x3E\x3Cspan class="train-route-map-dot is-origin"\x3E\x3C/span\x3E Początkowa\x3C/span\x3E' +
                        '\x3Cspan class="train-route-map-legend-item"\x3E\x3Cspan class="train-route-map-dot is-mid"\x3E\x3C/span\x3E Pośrednia\x3C/span\x3E' +
                        '\x3Cspan class="train-route-map-legend-item"\x3E\x3Cspan class="train-route-map-dot is-terminus"\x3E\x3C/span\x3E Końcowa\x3C/span\x3E' +
                        '\x3Cspan class="train-route-map-legend-item"\x3E\x3Cspan class="train-route-map-dot is-extra"\x3E\x3C/span\x3E Objazd\x3C/span\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cbutton type="button" class="train-route-map-fit-btn" id="historyRouteMapFitBtn" title="Dopasuj widok mapy do całej trasy"\x3E' +
                        '\x3Cspan class="material-symbols-outlined icon-sm"\x3Efit_screen\x3C/span\x3E Dopasuj trasę' +
                    '\x3C/button\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv id="historyRouteOrmMap" class="train-route-orm-map"\x3E\x3C/div\x3E' +
                '\x3Cdiv id="historyRouteMapStatus" class="train-route-map-status"\x3E\x3C/div\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';
    }

    box.innerHTML = html;
    box.style.display = 'block';
    bindShareButtons(box);
    syncHistoryFabDock();

    const mapToggleBtn = document.getElementById('historyRouteMapToggleBtn');
    if (mapToggleBtn) {
        mapToggleBtn.addEventListener('click', toggleHistoryRouteMap);
    }
    const mapFitBtn = document.getElementById('historyRouteMapFitBtn');
    if (mapFitBtn) {
        mapFitBtn.addEventListener('click', fitHistoryRouteMapBounds);
    }

    const reasonBtns = box.querySelectorAll('.st-reason-btn');
    reasonBtns.forEach(function(btn) {
        btn.addEventListener('click', function() {
            const targetId = this.dataset.reasonTarget;
            const targetBox = targetId ? document.getElementById(targetId) : null;
            if (!targetBox) return;
            const willOpen = targetBox.hidden;
            targetBox.hidden = !willOpen;
            this.classList.toggle('is-open', willOpen);
            this.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
    });
}

function destroyHistoryRouteMap() {
    if (_historyLeafletMap) {
        try {
            _historyLeafletMap.remove();
        } catch (e) {}
        _historyLeafletMap = null;
    }
    _historyLeafletBounds = null;
}

function ensureLeafletForHistoryMap() {
    if (typeof window.L !== 'undefined') {
        return Promise.resolve(window.L);
    }
    if (_historyLeafletLoadPromise) {
        return _historyLeafletLoadPromise;
    }
    _historyLeafletLoadPromise = new Promise(function(resolve, reject) {
        if (!document.getElementById('akb-leaflet-css')) {
            const cssLink = document.createElement('link');
            cssLink.id = 'akb-leaflet-css';
            cssLink.rel = 'stylesheet';
            cssLink.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
            document.head.appendChild(cssLink);
        }
        const existingScript = document.getElementById('akb-leaflet-js');
        if (existingScript) {
            existingScript.addEventListener('load', function() { resolve(window.L); }, { once: true });
            existingScript.addEventListener('error', function() {
                _historyLeafletLoadPromise = null;
                reject(new Error('Nie udało się załadować Leaflet'));
            }, { once: true });
            return;
        }
        const script = document.createElement('script');
        script.id = 'akb-leaflet-js';
        script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
        script.async = true;
        script.onload = function() {
            if (typeof window.L !== 'undefined') {
                resolve(window.L);
            } else {
                _historyLeafletLoadPromise = null;
                reject(new Error('Leaflet nie został zainicjalizowany'));
            }
        };
        script.onerror = function() {
            _historyLeafletLoadPromise = null;
            reject(new Error('Brak połączenia z CDN Leaflet'));
        };
        document.head.appendChild(script);
    });
    return _historyLeafletLoadPromise;
}

async function loadStationCoordsForHistory() {
    if (_historyStationCoordsCache && _historyStationCoordsCache.size > 0) {
        return _historyStationCoordsCache;
    }
    const coordsMap = new Map();
    const registerItem = function(item) {
        if (!item || typeof item !== 'object') return;
        let lat = null;
        let lng = null;
        if (item.lokalizacja_gps) {
            lat = item.lokalizacja_gps.latitude !== undefined ? item.lokalizacja_gps.latitude : item.lokalizacja_gps._lat;
            lng = item.lokalizacja_gps.longitude !== undefined ? item.lokalizacja_gps.longitude : item.lokalizacja_gps._long;
        } else if (typeof item.lat === 'number' && typeof item.lng === 'number') {
            lat = item.lat;
            lng = item.lng;
        }
        if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) return;
        const nameKey = item.stacja ? String(item.stacja).toUpperCase().trim() : '';
        if (nameKey && !coordsMap.has(nameKey)) {
            coordsMap.set(nameKey, { lat: lat, lng: lng });
        }
    };

    if (typeof window.localforage !== 'undefined') {
        try {
            let dict = await window.localforage.getItem(STATIONS_DICT_STORAGE_KEY);
            if (typeof dict === 'string') {
                try { dict = JSON.parse(dict); } catch (e) {}
            }
            if (dict && typeof dict === 'object') {
                const list = Array.isArray(dict) ? dict : Object.values(dict);
                list.forEach(registerItem);
            }
        } catch (e) {}
    }

    if (coordsMap.size === 0) {
        try {
            const snap = await getDocs(collection(db, 'stations'));
            snap.forEach(function(docSnap) {
                registerItem(docSnap.data());
            });
        } catch (e) {
            console.warn('[HistoryMap] Nie udało się pobrać współrzędnych stacji z Firestore:', e);
        }
    }

    if (coordsMap.size > 0) {
        _historyStationCoordsCache = coordsMap;
    }
    return coordsMap;
}

function fitHistoryRouteMapBounds() {
    if (_historyLeafletMap && _historyLeafletBounds) {
        _historyLeafletMap.fitBounds(_historyLeafletBounds, { padding: [32, 32], maxZoom: 13 });
    }
}

async function toggleHistoryRouteMap() {
    const toggleBtn = document.getElementById('historyRouteMapToggleBtn');
    const bodyEl = document.getElementById('historyRouteMapBody');
    const metaEl = document.getElementById('historyRouteMapMeta');
    const statusEl = document.getElementById('historyRouteMapStatus');
    const mapEl = document.getElementById('historyRouteOrmMap');
    if (!toggleBtn || !bodyEl || !mapEl) return;

    const isOpen = toggleBtn.getAttribute('aria-expanded') === 'true';
    if (isOpen) {
        toggleBtn.setAttribute('aria-expanded', 'false');
        bodyEl.hidden = true;
        if (metaEl) metaEl.textContent = 'Rozwiń';
        _currentMapExpanded = false;
        syncHistoryUrlState({ push: false });
        return;
    }

    toggleBtn.setAttribute('aria-expanded', 'true');
    bodyEl.hidden = false;
    if (metaEl) metaEl.textContent = 'Zwiń';
    _currentMapExpanded = true;
    syncHistoryUrlState({ push: false });

    if (_historyLeafletMap) {
        setTimeout(function() {
            if (_historyLeafletMap) _historyLeafletMap.invalidateSize();
        }, 120);
        return;
    }

    if (statusEl) statusEl.textContent = 'Ładowanie mapy OpenRailwayMap...';

    try {
        const L = await ensureLeafletForHistoryMap();
        if (!document.getElementById('historyRouteOrmMap')) return;

        const coordsMap = await loadStationCoordsForHistory();
        const points = [];
        let missingCount = 0;

        _currentHistoryMapPoints.forEach(function(pt) {
            const c = coordsMap.get(pt.name) || null;
            if (c) {
                points.push(Object.assign({}, pt, { lat: c.lat, lng: c.lng }));
            } else {
                missingCount++;
            }
        });

        if (points.length === 0) {
            if (statusEl) {
                statusEl.textContent = 'Brak zapisanych współrzędnych GPS dla stacji na tej trasie.';
            }
            return;
        }

        const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
        const osmDarkLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            className: 'map-tiles-dark',
            attribution: '&' + 'copy; OpenStreetMap'
        });
        const osmStandardLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&' + 'copy; OpenStreetMap'
        });
        const esriSatLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 19,
            attribution: 'Satelita: &' + 'copy; Esri'
        });
        const ormStandardLayer = L.tileLayer('https://tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: 'Kolej: &' + 'copy; OpenRailwayMap'
        });
        const ormMaxspeedLayer = L.tileLayer('https://tiles.openrailwaymap.org/maxspeed/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: 'Prędkości: &' + 'copy; OpenRailwayMap'
        });
        const ormSignalsLayer = L.tileLayer('https://tiles.openrailwaymap.org/signals/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: 'Sygnalizacja: &' + 'copy; OpenRailwayMap'
        });

        const defaultBase = currentTheme === 'dark' ? osmDarkLayer : osmStandardLayer;
        const map = L.map('historyRouteOrmMap', {
            center: [points[0].lat, points[0].lng],
            zoom: 7,
            layers: [defaultBase, ormStandardLayer]
        });
        _historyLeafletMap = map;

        L.control.layers({
            'Ciemna (OSM Dark)': osmDarkLayer,
            'Jasna (OSM Standard)': osmStandardLayer,
            'Satelita (Esri)': esriSatLayer
        }, {
            'Infrastruktura torowa (OpenRailwayMap)': ormStandardLayer,
            'Prędkości szlakowe (Maxspeed)': ormMaxspeedLayer,
            'Sygnalizacja (Semafory)': ormSignalsLayer
        }, { position: 'topright' }).addTo(map);

        const latLngs = points.map(function(p) { return [p.lat, p.lng]; });
        if (latLngs.length >= 2) {
            L.polyline(latLngs, {
                color: '#38bdf8',
                weight: 3.5,
                opacity: 0.85,
                dashArray: '8, 6'
            }).addTo(map);
        }

        const formatDelayMini = function(d) {
            if (d === null || d === undefined || isNaN(Number(d))) return '';
            const n = parseInt(d, 10);
            return n > 0 ? (' (+' + n + ' min)') : ' (0 min)';
        };

        points.forEach(function(pt) {
            let roleClass = 'is-mid';
            if (pt.isCancelled) roleClass = 'is-cancelled';
            else if (pt.isExtra) roleClass = 'is-extra';
            else if (pt.isOrigin) roleClass = 'is-origin';
            else if (pt.isTerminus) roleClass = 'is-terminus';

            const stopNum = pt.idx + 1;
            const icon = L.divIcon({
                className: 'train-route-map-pin-wrap',
                html: '\x3Cdiv class="train-route-map-pin ' + roleClass + '"\x3E' + stopNum + '\x3C/div\x3E',
                iconSize: [24, 24],
                iconAnchor: [12, 12],
                popupAnchor: [0, -14]
            });

            const lines = [];
            if (pt.isCancelled) {
                lines.push('\x3Cstrong style="color:#ef4444;"\x3EPostój odwołany\x3C/strong\x3E');
            } else if (pt.isZka) {
                lines.push('\x3Cstrong style="color:#f59e0b;"\x3EZastępcza komunikacja autobusowa (ZKA)\x3C/strong\x3E');
                if (pt.plannedArr !== '—') lines.push('Plan przyj: \x3Cstrong\x3E' + escapeHTML(pt.plannedArr) + '\x3C/strong\x3E');
                if (pt.plannedDep !== '—') lines.push('Plan odj: \x3Cstrong\x3E' + escapeHTML(pt.plannedDep) + '\x3C/strong\x3E');
            } else {
                const stateLabelMap = {
                    completed: '\x3Cstrong style="color:#10b981;"\x3EPostój wykonany\x3C/strong\x3E',
                    passed_unconfirmed: '\x3Cstrong style="color:#10b981;"\x3EPostój minięty (brak potw. PLK)\x3C/strong\x3E',
                    next: '\x3Cstrong style="color:#38bdf8;"\x3ENastępny postój\x3C/strong\x3E',
                    upcoming: '\x3Cstrong style="color:#94a3b8;"\x3EPostój nadchodzący\x3C/strong\x3E'
                };
                if (pt.stopState && stateLabelMap[pt.stopState]) {
                    lines.push(stateLabelMap[pt.stopState]);
                }
                if (pt.isExtra) {
                    lines.push('\x3Cstrong style="color:#f59e0b;"\x3EDodatkowy postój (objazd)\x3C/strong\x3E');
                }
                if (pt.plannedArr !== '—' || pt.actualArr !== '—') {
                    const arrDisp = pt.actualArr !== '—' ? pt.actualArr : pt.plannedArr;
                    const arrPl = pt.tzOffsetHours ? (' (' + _shiftHhMmByHours(arrDisp, -pt.tzOffsetHours) + ' PL)') : '';
                    lines.push('Przyj: \x3Cstrong\x3E' + escapeHTML(arrDisp) + '\x3C/strong\x3E' + escapeHTML(arrPl) + escapeHTML(formatDelayMini(pt.arrDelay)));
                }
                if (pt.plannedDep !== '—' || pt.actualDep !== '—') {
                    const depDisp = pt.actualDep !== '—' ? pt.actualDep : pt.plannedDep;
                    const depPl = pt.tzOffsetHours ? (' (' + _shiftHhMmByHours(depDisp, -pt.tzOffsetHours) + ' PL)') : '';
                    lines.push('Odj: \x3Cstrong\x3E' + escapeHTML(depDisp) + '\x3C/strong\x3E' + escapeHTML(depPl) + escapeHTML(formatDelayMini(pt.depDelay)));
                }
            }
            if (pt.reasons && pt.reasons.length > 0) {
                lines.push('\x3Cspan style="color:#f59e0b;"\x3E' + escapeHTML(pt.reasons[0]) + '\x3C/span\x3E');
            }

            let popupHtml = '\x3Cdiv class="train-route-map-popup"\x3E' +
                '\x3Cdiv class="train-route-map-popup-title"\x3E#' + stopNum + ' ' + escapeHTML(pt.displayName) + '\x3C/div\x3E';
            lines.forEach(function(ln) {
                popupHtml += '\x3Cdiv class="train-route-map-popup-line"\x3E' + ln + '\x3C/div\x3E';
            });
            popupHtml += '\x3C/div\x3E';

            L.marker([pt.lat, pt.lng], { icon: icon })
                .bindPopup(popupHtml)
                .addTo(map);
        });

        const bounds = L.latLngBounds(latLngs);
        _historyLeafletBounds = bounds;

        setTimeout(function() {
            if (_historyLeafletMap === map) {
                map.invalidateSize();
                if (latLngs.length >= 2) {
                    map.fitBounds(bounds, { padding: [32, 32], maxZoom: 13 });
                } else {
                    map.setView(latLngs[0], 13);
                }
            }
        }, 120);

        if (statusEl) {
            statusEl.textContent = 'Zaznaczono ' + points.length + ' z ' + _currentHistoryMapPoints.length + ' punktów trasy' +
                (missingCount > 0 ? (' (brak GPS dla ' + missingCount + ')') : '') +
                ' • Kliknij punkt, aby zobaczyć szczegóły postoju.';
        }
    } catch (err) {
        console.warn('[HistoryMap] Błąd inicjalizacji mapy OpenRailwayMap:', err);
        if (statusEl) {
            statusEl.textContent = 'Nie udało się załadować mapy OpenRailwayMap (sprawdź połączenie z internetem).';
        }
    }
}

function renderVariantSelector(matches, dateStr, searchLabel) {
    const box = document.getElementById('historyResultBox');
    if (!box) return;

    const mod10 = matches.length % 10;
    const mod100 = matches.length % 100;
    const countWord = (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) ? ' wyniki' : ' wyników';

    let html = '\x3Cdiv class="history-card"\x3E';
    html += '\x3Cdiv class="history-summary-header"\x3E';
    html += '\x3Cdiv\x3E';
    html += '\x3Ch2 class="history-train-title"\x3EZnaleziono kilka pociągów dla „' + escapeHTML(searchLabel) + '”\x3C/h2\x3E';
    html += '\x3Cp class="history-train-route"\x3EDzień wyjazdu: ' + escapeHTML(dateStr) + ' — wybierz właściwy przejazd:\x3C/p\x3E';
    html += '\x3C/div\x3E';
    html += '\x3Cspan class="history-badge badge-info"\x3E' + matches.length + countWord + '\x3C/span\x3E';
    html += '\x3C/div\x3E';

    html += '\x3Cdiv class="history-variants-list"\x3E';
    for (let i = 0; i < matches.length; i++) {
        const entry = matches[i];
        const d = entry.data || {};
        const vAnalysis = analyzeHistoryTrainRun(d);
        const statusMeta = STATUS_LABELS[vAnalysis.effectiveStatusKey] || STATUS_LABELS[d.status] || { text: d.status || 'Nieznany', cls: 'badge-info' };
        const category = d.trainCategory ? escapeHTML(d.trainCategory) + ' ' : '';
        const numLabel = escapeHTML(formatTrainDisplayNumber(d, entry));
        const cleanVName = normalizujNazwePociaguPlk(d.trainName);
        const name = cleanVName ? ' „' + escapeHTML(cleanVName) + '”' : '';
        const route = escapeHTML(d.routeSummary || 'Brak opisu relacji');

        html += '\x3Cbutton type="button" class="history-variant-btn" data-variant-idx="' + i + '"\x3E';
        html += '\x3Cdiv style="text-align: left;"\x3E';
        html += '\x3Cdiv style="font-weight: 800; font-size: 1rem;"\x3E' + category + numLabel + name + '\x3C/div\x3E';
        html += '\x3Cdiv style="font-size: 0.84rem; color: var(--text-muted); margin-top: 2px;"\x3E' + route + '\x3C/div\x3E';
        html += '\x3C/div\x3E';
        html += '\x3Cspan class="history-badge ' + statusMeta.cls + '"\x3E' + escapeHTML(statusMeta.text) + '\x3C/span\x3E';
        html += '\x3C/button\x3E';
    }
    html += '\x3C/div\x3E';
    html += '\x3C/div\x3E';

    box.innerHTML = html;
    box.style.display = 'block';
    bindShareButtons(box);
    syncHistoryFabDock();

    const btns = box.querySelectorAll('.history-variant-btn');
    btns.forEach(function(btn) {
        btn.addEventListener('click', function() {
            const idx = Number(this.dataset.variantIdx);
            const selected = matches[idx];
            if (selected && selected.data) {
                _currentSelectedVariantId = _getMatchVariantId(selected);
                renderTrainResult(selected.data, selected);
                syncHistoryUrlState({ push: true });
            }
        });
    });
}

function _dedupeAndSortMatches(entries) {
    const byKey = new Map();
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const d = entry && entry.data;
        if (!d) continue;
        const key = entry.id || d.id || (String(d.trainNumber || '') + '_' + String(d.operatingDate || ''));
        if (!byKey.has(key)) {
            byKey.set(key, entry);
        }
    }
    return Array.from(byKey.values()).sort(function(a, b) {
        const na = String((a.data && a.data.trainNumber) || '');
        const nb = String((b.data && b.data.trainNumber) || '');
        return na.localeCompare(nb, 'pl', { numeric: true });
    });
}

async function _fetchByDocIds(candidatesList, dateStr, matchedType, sourceMap) {
    if (!candidatesList || candidatesList.length === 0) return [];
    const snaps = await Promise.all(candidatesList.map(function(cand) {
        return getDoc(doc(delayDb, 'delays_live', cand + '_' + dateStr));
    }));
    const results = [];
    for (let i = 0; i < snaps.length; i++) {
        const snap = snaps[i];
        if (snap.exists()) {
            const cand = candidatesList[i];
            results.push({
                id: snap.id,
                data: expandCompactTrainRecord(snap.data(), dateStr) || snap.data(),
                matchedType: matchedType,
                matchedVia: sourceMap ? (sourceMap[cand] || '') : ''
            });
        }
    }
    return _dedupeAndSortMatches(results);
}

async function _runEqualityQuery(fieldName, value, dateStr) {
    const q = query(
        collection(delayDb, 'delays_live'),
        where(fieldName, '==', value),
        where('operatingDate', '==', dateStr),
        limit(10)
    );
    const snap = await getDocs(q);
    return snap.docs;
}

async function _safeQueryByField(fieldName, values, dateStr, matchedType, defaultVia) {
    if (!values || values.length === 0) return [];
    const docs = [];
    for (let i = 0; i < values.length; i += 10) {
        const chunk = values.slice(i, i + 10);
        try {
            if (chunk.length === 1) {
                const singleDocs = await _runEqualityQuery(fieldName, chunk[0], dateStr);
                docs.push.apply(docs, singleDocs);
            } else {
                const q = query(
                    collection(delayDb, 'delays_live'),
                    where(fieldName, 'in', chunk),
                    where('operatingDate', '==', dateStr),
                    limit(10)
                );
                const snap = await getDocs(q);
                docs.push.apply(docs, snap.docs);
            }
        } catch (err) {
            console.warn('[History] Zapytanie ' + fieldName + ' IN nie powiodło się, próba zapytań pojedynczych:', err);
            for (let j = 0; j < chunk.length; j++) {
                try {
                    const fallbackDocs = await _runEqualityQuery(fieldName, chunk[j], dateStr);
                    docs.push.apply(docs, fallbackDocs);
                } catch (innerErr) {
                    console.warn('[History] Błąd zapytania ' + fieldName + '=' + chunk[j] + ':', innerErr);
                }
            }
        }
    }
    return docs.map(function(dSnap) {
        const rawDoc = dSnap.data();
        return {
            id: dSnap.id,
            data: expandCompactTrainRecord(rawDoc, dateStr) || rawDoc,
            matchedType: matchedType,
            matchedVia: defaultVia || ''
        };
    });
}

async function _queryByTrainAndAlt(candidatesList, dateStr, matchedType, defaultVia) {
    if (!candidatesList || candidatesList.length === 0) return [];
    const results = await Promise.all([
        _safeQueryByField('trainNumber', candidatesList, dateStr, matchedType, defaultVia),
        _safeQueryByField('altTrainNumber', candidatesList, dateStr, matchedType, defaultVia)
    ]);
    return _dedupeAndSortMatches(results[0].concat(results[1]));
}

function _matchContainerTrains(containerResults, targetList, dateStr, matchedType, sourceMap, defaultVia) {
    if (!Array.isArray(targetList) || targetList.length === 0) return [];
    const targetSet = new Set(targetList.map(function(v) { return String(v).trim(); }));
    const targetStripped = new Set(targetList.map(function(v) { return String(v).replace(/^0+/, '') || String(v); }));
    const results = [];

    for (let c = 0; c < containerResults.length; c++) {
        const cRes = containerResults[c];
        if (!cRes || !cRes.exists || !cRes.trains) continue;
        const entries = Object.values(cRes.trains);
        for (let i = 0; i < entries.length; i++) {
            const raw = entries[i];
            if (!raw || typeof raw !== 'object') continue;
            const nr = String(raw.nr || raw.trainNumber || '').trim();
            const nrStrip = nr.replace(/^0+/, '') || nr;
            const anr = String(raw.anr || raw.altTrainNumber || '').trim();
            const anrStrip = anr.replace(/^0+/, '') || anr;

            let matchedCand = '';
            if (nr && targetSet.has(nr)) matchedCand = nr;
            else if (anr && targetSet.has(anr)) matchedCand = anr;
            else if (nrStrip && targetStripped.has(nrStrip)) matchedCand = nrStrip;
            else if (anrStrip && targetStripped.has(anrStrip)) matchedCand = anrStrip;

            if (matchedCand) {
                const expanded = expandCompactTrainRecord(raw, dateStr);
                if (expanded) {
                    results.push({
                        id: expanded.id || raw.id || (nr + '_' + dateStr),
                        data: expanded,
                        matchedType: matchedType,
                        matchedVia: (sourceMap && sourceMap[matchedCand]) ? sourceMap[matchedCand] : (defaultVia || '')
                    });
                }
            }
        }
    }
    return _dedupeAndSortMatches(results);
}

async function fetchTrainHistory(candidates, dateStr, forceRefresh = false) {
    if (!candidates || !candidates.primary || candidates.primary.length === 0) {
        return [];
    }

    // 1. Architektura v2: pobranie deterministycznego kontenera dziennego delays_live/{YYYY-MM-DD}_{1..10}
    //    Dzięki Math.floor(nr / 2) % 10 wszystkie warianty parzyste/nieparzyste i zera wiodące trafiają do 1 kontenera!
    const bucketSet = new Set();
    candidates.primary.forEach(function(v) { bucketSet.add(getDelayContainerIndex(v)); });
    if (candidates.parity) {
        candidates.parity.forEach(function(v) { bucketSet.add(getDelayContainerIndex(v)); });
    }
    const bucketIndexes = Array.from(bucketSet);
    const containerResults = await Promise.all(bucketIndexes.map(function(bIdx) {
        return pobierzKontenerDnia(dateStr, bIdx, forceRefresh === true, { ignoreDisabled: true });
    }));
    const anyContainerExists = containerResults.some(function(r) { return r && r.exists; });

    if (anyContainerExists) {
        const containerPrimary = _matchContainerTrains(containerResults, candidates.primary, dateStr, 'exact', null, '');
        if (containerPrimary.length > 0) {
            return containerPrimary;
        }
        if (candidates.parity && candidates.parity.length > 0) {
            const defaultVia = (candidates.tokens && candidates.tokens[0]) || '';
            const containerParity = _matchContainerTrains(containerResults, candidates.parity, dateStr, 'parity', candidates.paritySourceMap, defaultVia);
            if (containerParity.length > 0) {
                return containerParity;
            }
        }
        return [];
    }

    // 2. Fallback wsteczny: stare pojedyncze dokumenty delays_live/{nr}_{date} (dla dni sprzed migracji)
    const directPrimary = await _fetchByDocIds(candidates.primary, dateStr, 'exact', null);
    if (directPrimary.length > 0) {
        return directPrimary;
    }

    const queryPrimary = await _queryByTrainAndAlt(candidates.primary, dateStr, 'exact', '');
    if (queryPrimary.length > 0) {
        return queryPrimary;
    }

    if (candidates.parity && candidates.parity.length > 0) {
        const directParity = await _fetchByDocIds(candidates.parity, dateStr, 'parity', candidates.paritySourceMap);
        if (directParity.length > 0) {
            return directParity;
        }

        const defaultVia = (candidates.tokens && candidates.tokens[0]) || '';
        return await _queryByTrainAndAlt(candidates.parity, dateStr, 'parity', defaultVia);
    }

    return [];
}

function buildLastSevenDates(endDateStr) {
    const parts = String(endDateStr || '').split('-').map(Number);
    const baseDate = (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2]))
        ? new Date(parts[0], parts[1] - 1, parts[2])
        : new Date();
    const dates = [];
    for (let offset = 6; offset >= 0; offset--) {
        const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() - offset);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        dates.push(y + '-' + m + '-' + day);
    }
    return dates;
}

function formatShortPlDateAndDay(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3) return { shortDate: dateStr, fullDate: dateStr, weekdayShort: '', weekdayLong: '' };
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    const shortDays = ['Nd', 'Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb'];
    const longDays = ['Niedziela', 'Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota'];
    const dd = String(parts[2]).padStart(2, '0');
    const mm = String(parts[1]).padStart(2, '0');
    return {
        shortDate: dd + '.' + mm,
        fullDate: dd + '.' + mm + '.' + parts[0],
        weekdayShort: shortDays[d.getDay()] || '',
        weekdayLong: longDays[d.getDay()] || ''
    };
}

function setHistorySearchMode(mode, reRunIfReady = false) {
    const nextMode = (mode === '7days') ? '7days' : 'single';
    _historySearchMode = nextMode;

    const btnSingle = document.getElementById('historyModeSingleBtn');
    const btn7d = document.getElementById('historyMode7dBtn');
    const dateLabel = document.getElementById('historyDateLabel');
    const submitBtn = document.getElementById('historySearchBtn');

    if (btnSingle) {
        btnSingle.classList.toggle('active', nextMode === 'single');
        btnSingle.setAttribute('aria-selected', nextMode === 'single' ? 'true' : 'false');
    }
    if (btn7d) {
        btn7d.classList.toggle('active', nextMode === '7days');
        btn7d.setAttribute('aria-selected', nextMode === '7days' ? 'true' : 'false');
    }
    if (dateLabel) {
        dateLabel.textContent = nextMode === '7days' ? 'Data końcowa (7 dni wstecz)' : 'Dzień wyjazdu pociągu';
    }
    if (submitBtn) {
        submitBtn.innerHTML = nextMode === '7days'
            ? '\x3Cspan class="material-symbols-outlined"\x3Edate_range\x3C/span\x3E Sprawdź 7 dni'
            : '\x3Cspan class="material-symbols-outlined"\x3Esearch\x3C/span\x3E Sprawdź wykonanie';
    }
    if (_calIsOpen) {
        renderHistoryCalendar();
    }

    if (reRunIfReady) {
        const trainInput = document.getElementById('historyTrainInput');
        const dateInput = document.getElementById('historyDateInput');
        const t = trainInput ? String(trainInput.value || '').trim() : '';
        const d = dateInput ? String(dateInput.value || '').trim() : '';
        if (t && d) {
            executeSearch(t, d);
        }
    }
}

function renderSevenDayReport(dayRows, searchLabel) {
    const box = document.getElementById('historyResultBox');
    if (!box) return;
    destroyHistoryRouteMap();

    const firstFound = dayRows.find(function(r) { return r && r.record; }) || null;
    const sampleData = firstFound ? firstFound.record.data : null;

    const numStr = sampleData
        ? (sampleData.altTrainNumber ? (sampleData.trainNumber + ' / ' + sampleData.altTrainNumber) : (sampleData.trainNumber || searchLabel))
        : searchLabel;
    const clean7dName = sampleData ? normalizujNazwePociaguPlk(sampleData.trainName) : '';
    const trainTitle = clean7dName
        ? ('Pociąg ' + numStr + ' „' + clean7dName + '”')
        : ('Pociąg ' + numStr);
    const routeSummary = (sampleData && sampleData.routeSummary) ? sampleData.routeSummary : '';

    const rangeStart = dayRows.length > 0 ? formatShortPlDateAndDay(dayRows[0].date).fullDate : '';
    const rangeEnd = dayRows.length > 0 ? formatShortPlDateAndDay(dayRows[dayRows.length - 1].date).fullDate : '';

    let ranDays = 0;
    let onTimeDays = 0;
    let cancelledDays = 0;
    let sumFinalDelay = 0;
    let countDelayDays = 0;
    let peakDelay = 0;
    let peakDate = '';

    const dayAnalyses = dayRows.map(function(r) {
        return (r && r.record && r.record.data) ? analyzeHistoryTrainRun(r.record.data) : null;
    });

    dayRows.forEach(function(r, idx) {
        if (!r || !r.record || !r.record.data) return;
        const an = dayAnalyses[idx];
        ranDays++;
        if (an && an.isFullCancelledRun) {
            cancelledDays++;
            return;
        }
        if (an && (an.isFullZkaRun || an.effectiveCurDelay === null)) {
            return;
        }
        const cur = Math.max(0, Number(an ? an.effectiveCurDelay : (r.record.data.currentDelayMinutes || 0)));
        const mx = Math.max(cur, Number(an && an.effectiveMaxDelay !== null ? an.effectiveMaxDelay : (r.record.data.maxDelayMinutes || 0)));
        sumFinalDelay += cur;
        countDelayDays++;
        if (cur <= 5) onTimeDays++;
        if (mx > peakDelay) {
            peakDelay = mx;
            peakDate = formatShortPlDateAndDay(r.date).shortDate;
        }
    });

    const avgDelay = countDelayDays > 0 ? Math.round((sumFinalDelay / countDelayDays) * 10) / 10 : 0;
    const onTimePct = countDelayDays > 0 ? Math.round((onTimeDays / countDelayDays) * 100) : 0;

    const buildSevenDayChartBarsHtml = function(metricMode) {
        const useMax = (metricMode === 'max');
        let scaleMax = 20;
        dayRows.forEach(function(r, idx) {
            const an = dayAnalyses[idx];
            if (!r || !r.record || !r.record.data || !an || an.isFullCancelledRun || an.isFullZkaRun || an.effectiveCurDelay === null) return;
            const cur = Math.max(0, Number(an.effectiveCurDelay || 0));
            const mx = Math.max(cur, Number(an.effectiveMaxDelay !== null ? an.effectiveMaxDelay : cur));
            const v = useMax ? mx : cur;
            if (v > scaleMax) scaleMax = v;
        });

        let cHtml = '\x3Cdiv class="history-7d-chart" aria-label="Wykres opóźnień z ostatnich 7 dni"\x3E';
        dayRows.forEach(function(r, idx) {
            const info = formatShortPlDateAndDay(r.date);
            const rec = r.record ? r.record.data : null;
            const an = dayAnalyses[idx];
            let barCls = 'is-empty';
            let heightPct = 8;
            let valText = '—';
            let titleTxt = info.fullDate + ': brak danych';

            if (rec && an) {
                if (an.isFullCancelledRun) {
                    barCls = 'is-cancelled';
                    heightPct = 100;
                    valText = 'ODW';
                    titleTxt = info.fullDate + ': pociąg odwołany (X)';
                } else if (an.isFullZkaRun) {
                    barCls = 'is-zka';
                    heightPct = 35;
                    valText = 'ZKA';
                    titleTxt = info.fullDate + ': komunikacja zastępcza (ZKA) — kliknij po szczegóły';
                } else if (an.effectiveCurDelay === null) {
                    barCls = 'is-empty';
                    heightPct = 12;
                    valText = '—';
                    titleTxt = info.fullDate + ': nie rozpoczął biegu — kliknij po szczegóły';
                } else {
                    const cur = Math.max(0, Math.trunc(Number(an.effectiveCurDelay || 0)));
                    const mx = Math.max(cur, Math.trunc(Number(an.effectiveMaxDelay !== null ? an.effectiveMaxDelay : cur)));
                    const shownVal = useMax ? mx : cur;
                    const isLiveBar = Boolean(an.isActiveRun);
                    valText = (isLiveBar ? '~' : '') + (shownVal > 0 ? ('+' + shownVal + 'm') : '0m');
                    heightPct = shownVal === 0 ? 12 : Math.max(16, Math.min(100, Math.round((shownVal / scaleMax) * 100)));
                    barCls = klasyfikujStopienOpoznienia(shownVal).isKey;
                    if (isLiveBar) barCls += ' is-live';
                    const metricDesc = useMax
                        ? (isLiveBar ? ': w trasie — maks. dotąd ' : ': maks. na trasie ')
                        : (isLiveBar ? ': w trasie — bieżące ' : ': przyjazd końcowy ');
                    const otherDesc = useMax
                        ? ((isLiveBar ? ', bieżące +' : ', końcowe +') + cur + 'm')
                        : (', maks. na trasie +' + mx + 'm');
                    titleTxt = info.fullDate + metricDesc + valText + otherDesc + ' — kliknij po szczegóły';
                }
            }

            cHtml += '\x3Cbutton type="button" class="history-7d-col" data-date="' + escapeHTML(r.date) + '" data-has-rec="' + (rec ? '1' : '0') + '" title="' + escapeHTML(titleTxt) + '"\x3E' +
                '\x3Cspan class="history-7d-val"\x3E' + escapeHTML(valText) + '\x3C/span\x3E' +
                '\x3Cdiv class="history-7d-bar-wrap"\x3E\x3Cdiv class="history-7d-bar ' + barCls + '" style="height:' + heightPct + '%;"\x3E\x3C/div\x3E\x3C/div\x3E' +
                '\x3Cspan class="history-7d-lbl"\x3E' + escapeHTML(info.weekdayShort) + '\x3Cbr\x3E' + escapeHTML(info.shortDate) + '\x3C/span\x3E' +
            '\x3C/button\x3E';
        });
        cHtml += '\x3C/div\x3E';
        return cHtml;
    };

    const getChartMetricSubtitle = function(metricMode) {
        return (metricMode === 'max')
            ? 'Maksymalne opóźnienie zanotowane na całej trasie w danym dniu (dla kursu w trasie: dotychczasowe ~)'
            : 'Opóźnienie na stacji końcowej (dla kursu w trasie: bieżące z ostatniej potwierdzonej stacji ~)';
    };

    const activeChartMetric = (_sevenDayChartMetric === 'max') ? 'max' : 'end';
    const chartSectionHtml =
        '\x3Cdiv class="history-7d-chart-head"\x3E' +
            '\x3Cdiv class="history-7d-chart-title-wrap"\x3E' +
                '\x3Ch3 class="history-7d-chart-title"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color:var(--primary);"\x3Ebar_chart\x3C/span\x3E' +
                    'Wykres opóźnień (7 dni)' +
                '\x3C/h3\x3E' +
                '\x3Cdiv id="history7dChartSub" class="history-7d-chart-sub"\x3E' + escapeHTML(getChartMetricSubtitle(activeChartMetric)) + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="history-7d-chart-toggle" role="group" aria-label="Metryka wykresu 7 dni"\x3E' +
                '\x3Cbutton type="button" class="history-7d-chart-metric-btn' + (activeChartMetric === 'end' ? ' active' : '') + '" data-chart-metric="end" aria-pressed="' + (activeChartMetric === 'end' ? 'true' : 'false') + '"\x3EStacja końcowa\x3C/button\x3E' +
                '\x3Cbutton type="button" class="history-7d-chart-metric-btn' + (activeChartMetric === 'max' ? ' active' : '') + '" data-chart-metric="max" aria-pressed="' + (activeChartMetric === 'max' ? 'true' : 'false') + '"\x3EMaks. na trasie\x3C/button\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv id="history7dChartWrap"\x3E' + buildSevenDayChartBarsHtml(activeChartMetric) + '\x3C/div\x3E';

    let rowsHtml = '\x3Cdiv class="history-7d-list"\x3E';
    for (let i = dayRows.length - 1; i >= 0; i--) {
        const r = dayRows[i];
        const info = formatShortPlDateAndDay(r.date);
        const rec = r.record ? r.record.data : null;
        const an = dayAnalyses[i];

        if (!rec || !an) {
            rowsHtml += '\x3Cdiv class="history-7d-row is-empty"\x3E' +
                '\x3Cdiv class="history-7d-row-left"\x3E' +
                    '\x3Cdiv\x3E' +
                        '\x3Cdiv class="history-7d-date"\x3E' + escapeHTML(info.fullDate) + '\x3C/div\x3E' +
                        '\x3Cdiv class="history-7d-weekday"\x3E' + escapeHTML(info.weekdayLong) + '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="history-7d-row-right"\x3E' +
                    '\x3Cspan style="font-size:0.8rem; color:var(--text-muted);"\x3ENie kursował / brak zapisu\x3C/span\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E';
            continue;
        }

        const stInfo = STATUS_LABELS[an.effectiveStatusKey] || STATUS_LABELS[rec.status] || { text: rec.status || 'Brak', cls: 'badge-info' };
        const isCanc = an.isFullCancelledRun;
        const hasNumericCur = (!isCanc && !an.isFullZkaRun && an.effectiveCurDelay !== null);
        const cur = hasNumericCur ? Math.max(0, Number(an.effectiveCurDelay || 0)) : 0;
        const mx = hasNumericCur ? Math.max(cur, Number(an.effectiveMaxDelay || 0)) : 0;
        const detour = analizujObjazdPociagu(an.stations, Array.isArray(rec.skippedStations) ? rec.skippedStations : []);

        let delayBadgeHtml = '';
        if (hasNumericCur) {
            const dCls = klasyfikujStopienOpoznienia(cur).badgeCls;
            const livePrefix = an.isActiveRun ? '~' : '';
            delayBadgeHtml = '\x3Cspan class="history-badge ' + dCls + ' history-7d-delay-badge"\x3E' + livePrefix + (cur > 0 ? ('+' + cur + ' min') : '0 min') + '\x3C/span\x3E';
        }
        const maxHtml = hasNumericCur
            ? ('\x3Cspan class="history-7d-max"\x3E' + (mx > 0 ? ('Maks: +' + mx + ' min') : 'Maks: 0 min') + '\x3C/span\x3E')
            : '';
        const detourHtml = detour.hasDetour ? '\x3Cspan class="st-detour-badge is-extra"\x3EObjazd\x3C/span\x3E' : '';
        const progressText = an.counts.total > 0 ? (an.counts.executedTotal + ' / ' + an.counts.total) : (rec.progress || '');

        rowsHtml += '\x3Cbutton type="button" class="history-7d-row" data-date="' + escapeHTML(r.date) + '" title="Kliknij, aby otworzyć pełny rozkład i mapę dla dnia ' + escapeHTML(info.fullDate) + '"\x3E' +
            '\x3Cdiv class="history-7d-row-main"\x3E' +
                '\x3Cdiv class="history-7d-row-left"\x3E' +
                    '\x3Cdiv\x3E' +
                        '\x3Cdiv class="history-7d-date"\x3E' + escapeHTML(info.fullDate) + '\x3C/div\x3E' +
                        '\x3Cdiv class="history-7d-weekday"\x3E' + escapeHTML(info.weekdayLong) + (progressText ? (' • ' + escapeHTML(progressText)) : '') + '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="history-7d-row-right"\x3E' +
                    detourHtml +
                    '\x3Cspan class="history-badge ' + stInfo.cls + ' history-7d-status-badge"\x3E' + escapeHTML(stInfo.text) + '\x3C/span\x3E' +
                    delayBadgeHtml +
                    maxHtml +
                '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm history-7d-row-chev"\x3Echevron_right\x3C/span\x3E' +
        '\x3C/button\x3E';
    }
    rowsHtml += '\x3C/div\x3E';

    let html = '\x3Cdiv class="history-card"\x3E' +
        '\x3Cdiv class="history-summary-header"\x3E' +
            '\x3Cdiv class="history-summary-title-wrap"\x3E' +
                '\x3Ch2 style="margin:0; font-size:1.15rem; font-weight:800;"\x3E' + escapeHTML(trainTitle) + '\x3C/h2\x3E' +
                '\x3Cdiv style="font-size:0.84rem; color:var(--text-muted); margin-top:3px;"\x3E' +
                    'Zestawienie 7 dni: ' + escapeHTML(rangeStart) + ' – ' + escapeHTML(rangeEnd) +
                    (routeSummary ? (' • ' + escapeHTML(routeSummary)) : '') +
                '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="history-summary-actions"\x3E' +
                '\x3Cspan class="history-badge badge-info"\x3E7 dni\x3C/span\x3E' +
                buildShareLinkButtonHtml() +
            '\x3C/div\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv class="history-meta-grid" style="margin-bottom: 10px;"\x3E' +
            '\x3Cdiv class="history-meta-item"\x3E\x3Cspan class="lbl"\x3EKursował\x3C/span\x3E\x3Cspan class="val"\x3E' + ranDays + ' / 7 dni' + (cancelledDays > 0 ? (' (' + cancelledDays + ' odw.)') : '') + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-meta-item"\x3E\x3Cspan class="lbl"\x3EPunktualnie (≤ 5 min)\x3C/span\x3E\x3Cspan class="val"\x3E' + onTimeDays + ' / ' + countDelayDays + ' (' + onTimePct + '%)\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-meta-item"\x3E\x3Cspan class="lbl"\x3EŚrednie opóźn. końcowe\x3C/span\x3E\x3Cspan class="val"\x3E' + (avgDelay > 0 ? ('+' + avgDelay + ' min') : '0 min') + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-meta-item"\x3E\x3Cspan class="lbl"\x3EMaks. opóźnienie (7d)\x3C/span\x3E\x3Cspan class="val"\x3E' + (peakDelay > 0 ? ('+' + peakDelay + ' min' + (peakDate ? (' (' + peakDate + ')') : '')) : '0 min') + '\x3C/span\x3E\x3C/div\x3E' +
        '\x3C/div\x3E' +
        chartSectionHtml;

    // Macierz opóźnień stacja po stacji w rozbiciu na 7 odrębnych dni
    let spineStations = [];
    for (let i = dayRows.length - 1; i >= 0; i--) {
        const rec = dayRows[i] && dayRows[i].record ? dayRows[i].record.data : null;
        if (!rec || !Array.isArray(rec.stations) || rec.stations.length === 0) continue;
        const nonCancCount = rec.stations.filter(function(s) { return s && !s.isCancelled; }).length;
        const spineNonCanc = spineStations.filter(function(s) { return s && !s.isCancelled; }).length;
        if (nonCancCount > spineNonCanc || (nonCancCount === spineNonCanc && rec.stations.length > spineStations.length)) {
            spineStations = rec.stations;
        }
    }

    const orderedStations = [];
    const seenStationKeys = new Set();
    spineStations.forEach(function(s) {
        if (!s || !s.stationName) return;
        const key = String(s.stationName).toUpperCase().trim();
        if (key && !seenStationKeys.has(key)) {
            seenStationKeys.add(key);
            orderedStations.push({ key: key, name: String(s.stationName).trim() });
        }
    });

    const dayStationMaps = dayRows.map(function(r, dIdx) {
        const map = new Map();
        const an = dayAnalyses[dIdx];
        if (!an || !Array.isArray(an.stations)) return map;
        const stArr = an.stations;
        stArr.forEach(function(s, sIdx) {
            if (!s || !s.stationName) return;
            const key = String(s.stationName).toUpperCase().trim();
            if (!key) return;
            const isTerm = (sIdx === stArr.length - 1);
            const stopState = an.stopStates[sIdx] || 'upcoming';
            const splitMode = an.splitDepModes[sIdx] || '';
            const prev = map.get(key);
            if (!prev) {
                map.set(key, { st: s, isTerm: isTerm, stopState: stopState, splitMode: splitMode });
            } else {
                const merged = Object.assign({}, prev.st);
                merged.isConfirmed = (prev.st.isConfirmed === true || s.isConfirmed === true);
                merged.isCancelled = (prev.st.isCancelled === true && s.isCancelled === true);
                if (s.departureDelayMinutes !== null && s.departureDelayMinutes !== undefined) merged.departureDelayMinutes = s.departureDelayMinutes;
                if (merged.arrivalDelayMinutes === null || merged.arrivalDelayMinutes === undefined) merged.arrivalDelayMinutes = s.arrivalDelayMinutes;
                map.set(key, { st: merged, isTerm: isTerm, stopState: stopState, splitMode: splitMode });
            }
        });
        return map;
    });

    if (orderedStations.length > 0) {
        const doneIconHtml = '\x3Cspan class="material-symbols-outlined history-7d-check-icon"\x3Edone\x3C/span\x3E';
        let matrixHtml = '\x3Ch3 style="margin: 14px 0 6px; font-size: 0.95rem; font-weight: 800; display:flex; align-items:center; gap:6px;"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm" style="color:var(--primary);"\x3Etable_chart\x3C/span\x3E ' +
            'Opóźnienia na stacjach w kolejnych dniach' +
        '\x3C/h3\x3E' +
        '\x3Cdiv class="history-7d-matrix-legend" aria-label="Legenda wykonania w macierzy"\x3E' +
            '\x3Cspan class="history-7d-legend-item"\x3E\x3Cspan class="history-7d-cell-pill is-ok is-confirmed"\x3E' + doneIconHtml + '0m\x3C/span\x3E Wykonane (potwierdzone PLK)\x3C/span\x3E' +
            '\x3Cspan class="history-7d-legend-item"\x3E\x3Cspan class="history-7d-cell-pill is-ok is-forecast"\x3E~0m\x3C/span\x3E Prognoza (nadchodzące)\x3C/span\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv class="history-7d-matrix-wrap"\x3E' +
            '\x3Ctable class="history-7d-matrix"\x3E' +
                '\x3Cthead\x3E\x3Ctr\x3E' +
                    '\x3Cth class="is-sticky-st"\x3EStacja\x3C/th\x3E';

        dayRows.forEach(function(r, dIdx) {
            const info = formatShortPlDateAndDay(r.date);
            const hasRec = Boolean(r && r.record);
            const an = dayAnalyses[dIdx];
            const isLiveDay = Boolean(an && an.isActiveRun);
            const hdrBtnCls = isLiveDay ? 'history-7d-day-hdr-btn is-live' : 'history-7d-day-hdr-btn';
            const hdrTitle = isLiveDay
                ? ('Pociąg w trasie (' + info.fullDate + ') — kliknij, aby otworzyć pełny widok')
                : ('Otwórz pełny widok z dnia ' + info.fullDate);
            matrixHtml += '\x3Cth\x3E' +
                (hasRec
                    ? ('\x3Cbutton type="button" class="' + hdrBtnCls + '" data-date="' + escapeHTML(r.date) + '" title="' + escapeHTML(hdrTitle) + '"\x3E' + escapeHTML(info.weekdayShort) + '\x3Cbr\x3E' + escapeHTML(info.shortDate) + '\x3C/button\x3E')
                    : (escapeHTML(info.weekdayShort) + '\x3Cbr\x3E' + escapeHTML(info.shortDate))) +
            '\x3C/th\x3E';
        });
        matrixHtml += '\x3Cth class="history-7d-avg-cell"\x3EŚr.\x3C/th\x3E\x3C/tr\x3E\x3C/thead\x3E\x3Ctbody\x3E';

        orderedStations.forEach(function(stMeta) {
            matrixHtml += '\x3Ctr\x3E\x3Ctd class="is-sticky-st" title="' + escapeHTML(stMeta.name) + '"\x3E\x3Cspan class="history-7d-st-name"\x3E' + escapeHTML(stMeta.name) + '\x3C/span\x3E\x3C/td\x3E';
            let stSum = 0;
            let stCnt = 0;

            dayRows.forEach(function(r, dIdx) {
                const rec = r && r.record ? r.record.data : null;
                if (!rec) {
                    matrixHtml += '\x3Ctd\x3E\x3Cspan class="history-7d-cell-empty"\x3E—\x3C/span\x3E\x3C/td\x3E';
                    return;
                }
                const an = dayAnalyses[dIdx];
                const isFullCanc = Boolean(an && an.isFullCancelledRun);
                const hit = dayStationMaps[dIdx].get(stMeta.key);
                if (isFullCanc || (hit && (hit.stopState === 'cancelled' || (hit.st && hit.st.isCancelled)))) {
                    matrixHtml += '\x3Ctd\x3E\x3Cspan class="history-7d-cell-pill is-cancelled" title="Odwołany"\x3EODW\x3C/span\x3E\x3C/td\x3E';
                    return;
                }
                if ((an && an.isFullZkaRun) || (hit && hit.stopState === 'zka')) {
                    matrixHtml += '\x3Ctd\x3E\x3Cspan class="history-7d-cell-pill is-zka" title="Zastępcza komunikacja autobusowa (ZKA)"\x3EZKA\x3C/span\x3E\x3C/td\x3E';
                    return;
                }
                if (!hit || !hit.st) {
                    matrixHtml += '\x3Ctd\x3E\x3Cspan class="history-7d-cell-empty"\x3E—\x3C/span\x3E\x3C/td\x3E';
                    return;
                }
                const s = hit.st;
                const isConfirmedStop = (hit.stopState === 'completed' || s.isConfirmed === true);
                const isPassedUnconf = (hit.stopState === 'passed_unconfirmed');
                const isNotStartedDay = Boolean(an && an.effectiveStatusKey === 'NotStarted');
                const preferArrival = hit.isTerm || Boolean(hit.splitMode) || (s.plannedDeparture && !s.actualDeparture && Boolean(s.actualArrival));
                const hasPlannedTime = Boolean(preferArrival ? (s.plannedArrival || s.plannedDeparture) : (s.plannedDeparture || s.plannedArrival));
                let rawDelay = preferArrival
                    ? (s.arrivalDelayMinutes !== null && s.arrivalDelayMinutes !== undefined ? s.arrivalDelayMinutes : s.departureDelayMinutes)
                    : (s.departureDelayMinutes !== null && s.departureDelayMinutes !== undefined ? s.departureDelayMinutes : s.arrivalDelayMinutes);

                if ((rawDelay === null || rawDelay === undefined) && isConfirmedStop && hasPlannedTime) {
                    rawDelay = 0;
                }
                // Dla nadchodzących postojów aktywnego kursu (InProgress), gdy PLK /shortened pomija zerową prognozę (aa === pa / ad === pd)
                if ((rawDelay === null || rawDelay === undefined) && !isConfirmedStop && !isPassedUnconf && !isNotStartedDay && an && an.isActiveRun) {
                    const pTime = preferArrival ? (s.plannedArrival || s.plannedDeparture) : (s.plannedDeparture || s.plannedArrival);
                    const aTime = preferArrival ? (s.actualArrival || s.actualDeparture) : (s.actualDeparture || s.actualArrival);
                    if (pTime && aTime) {
                        if (String(pTime).trim() === String(aTime).trim()) {
                            rawDelay = 0;
                        } else {
                            const pMs = Date.parse(String(pTime).trim());
                            const aMs = Date.parse(String(aTime).trim());
                            if (!isNaN(pMs) && !isNaN(aMs) && Math.abs(aMs - pMs) <= 24 * 60 * 60 * 1000) {
                                rawDelay = Math.trunc((aMs - pMs) / 60000);
                            }
                        }
                    }
                }
                if (rawDelay === null || rawDelay === undefined || isNaN(Number(rawDelay))) {
                    const emptyTip = (isConfirmedStop && !hasPlannedTime)
                        ? ' title="Punkt przekazania granicznego — brak rozkładu planowego PLK"'
                        : '';
                    matrixHtml += '\x3Ctd\x3E\x3Cspan class="history-7d-cell-empty"' + emptyTip + '\x3E—\x3C/span\x3E\x3C/td\x3E';
                    return;
                }
                const val = Math.max(0, Math.trunc(Number(rawDelay)));
                if (isConfirmedStop || isPassedUnconf) {
                    stSum += val;
                    stCnt++;
                }

                const sevCell = klasyfikujStopienOpoznienia(val);
                const pCls = sevCell.isKey;

                const modeCls = isConfirmedStop ? 'is-confirmed' : 'is-forecast';
                const valText = val > 0 ? ('+' + val + 'm') : '0m';
                const cellInnerHtml = isConfirmedStop
                    ? (doneIconHtml + escapeHTML(valText))
                    : ('~' + escapeHTML(valText));
                const statusDesc = isConfirmedStop
                    ? 'wykonanie potwierdzone przez PLK'
                    : (isPassedUnconf ? 'postój minięty (brak formalnego potw. PLK)' : 'prognoza — postój nadchodzący');
                const tip = stMeta.name + ' (' + formatShortPlDateAndDay(r.date).fullDate + '): ' + (val > 0 ? ('+' + val + ' min') : 'punktualnie (0 min)') + ' • ' + statusDesc;
                matrixHtml += '\x3Ctd\x3E\x3Cspan class="history-7d-cell-pill ' + pCls + ' ' + modeCls + '" title="' + escapeHTML(tip) + '"\x3E' + cellInnerHtml + '\x3C/span\x3E\x3C/td\x3E';
            });

            if (stCnt > 0) {
                const stAvg = Math.round((stSum / stCnt) * 10) / 10;
                const avgCls = (stAvg <= 0)
                    ? 'is-ok'
                    : (stAvg <= 5 ? 'is-minor' : (stAvg < 60 ? 'is-mod' : (stAvg < 120 ? 'is-major' : 'is-severe')));
                matrixHtml += '\x3Ctd class="history-7d-avg-cell ' + avgCls + '"\x3E' + (stAvg > 0 ? ('+' + stAvg + 'm') : '0m') + '\x3C/td\x3E';
            } else {
                matrixHtml += '\x3Ctd class="history-7d-avg-cell"\x3E\x3Cspan class="history-7d-cell-empty"\x3E—\x3C/span\x3E\x3C/td\x3E';
            }
            matrixHtml += '\x3C/tr\x3E';
        });

        matrixHtml += '\x3C/tbody\x3E\x3C/table\x3E\x3C/div\x3E';
        html += matrixHtml;
    }

    html += '\x3Cdiv style="font-size:0.8rem; color:var(--text-muted); margin-bottom:8px;"\x3EKliknij wybrany dzień, aby zobaczyć szczegółowe czasy stacja po stacji i mapę trasy.\x3C/div\x3E' +
        rowsHtml +
    '\x3C/div\x3E';

    box.innerHTML = html;
    box.style.display = 'block';
    bindShareButtons(box);
    syncHistoryFabDock();

    const openDayDetails = async function(targetDate) {
        if (!targetDate) return;
        setHistoryDateValue(targetDate);
        setHistorySearchMode('single', false);
        await executeSearch(searchLabel, targetDate);
        scrollToHistoryResult();
    };

    const bindChartCols = function() {
        box.querySelectorAll('.history-7d-col[data-has-rec="1"]').forEach(function(btn) {
            btn.addEventListener('click', function() {
                openDayDetails(this.dataset.date);
            });
        });
    };

    box.querySelectorAll('.history-7d-row[data-date], .history-7d-day-hdr-btn[data-date]').forEach(function(btn) {
        btn.addEventListener('click', function() {
            openDayDetails(this.dataset.date);
        });
    });
    bindChartCols();

    box.querySelectorAll('.history-7d-chart-metric-btn[data-chart-metric]').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const nextMetric = (this.dataset.chartMetric === 'max') ? 'max' : 'end';
            if (nextMetric === _sevenDayChartMetric) return;
            _sevenDayChartMetric = nextMetric;
            box.querySelectorAll('.history-7d-chart-metric-btn[data-chart-metric]').forEach(function(b) {
                const isAct = (b.dataset.chartMetric === nextMetric);
                b.classList.toggle('active', isAct);
                b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
            });
            const chartWrap = document.getElementById('history7dChartWrap');
            if (chartWrap) {
                chartWrap.innerHTML = buildSevenDayChartBarsHtml(nextMetric);
                bindChartCols();
            }
            const chartSub = document.getElementById('history7dChartSub');
            if (chartSub) {
                chartSub.textContent = getChartMetricSubtitle(nextMetric);
            }
        });
    });
}

async function executeSearch(rawTrain, dateStr, options = {}) {
    syncHistoryTrainClearBtn();
    const silentRefresh = Boolean(options && options.silentRefresh === true);
    const resultBox = document.getElementById('historyResultBox');
    const savedScrollY = (options && typeof options.preserveScrollY === 'number')
        ? options.preserveScrollY
        : (silentRefresh ? window.scrollY : 0);
    const savedOpenReasonIds = [];
    if (silentRefresh && resultBox) {
        resultBox.querySelectorAll('.st-reason-box:not([hidden])').forEach(function(el) {
            if (el && el.id) savedOpenReasonIds.push(el.id);
        });
    }

    if (!silentRefresh) {
        if (resultBox) {
            resultBox.style.display = 'none';
            resultBox.innerHTML = '';
        }
        destroyHistoryRouteMap();
    }

    const candidates = buildTrainSearchCandidates(rawTrain);
    if (!candidates.label || !dateStr) {
        if (!silentRefresh) {
            showStatus('Podaj prawidłowy dzień wyjazdu oraz numer pociągu.', true);
        }
        return;
    }

    const prevVariantId = _currentSelectedVariantId;
    const prevMapExpanded = _currentMapExpanded;
    _lastSearchQuery = { train: candidates.label, date: dateStr };
    if (!silentRefresh) {
        _currentSelectedVariantId = '';
        _currentMapExpanded = false;
    }
    const fromUrl = Boolean(options && options.fromUrl === true);
    const preferredVariantId = (options && options.preferredVariantId)
        ? String(options.preferredVariantId).trim()
        : (silentRefresh ? prevVariantId : '');
    const autoOpenMap = Boolean((options && options.autoOpenMap === true) || (silentRefresh && prevMapExpanded));
    const shouldPushUrl = !fromUrl && !silentRefresh && !(options && options.forceRefresh === true);
    if (!silentRefresh) {
        syncHistoryUrlState({ push: shouldPushUrl });
    }
    const forceRefresh = options && options.forceRefresh === true;
    const skipForceDate = (options && options.skipForceDate) ? String(options.skipForceDate) : '';
    const todayStr = getTodayDateString();
    const yestObj = new Date();
    yestObj.setDate(yestObj.getDate() - 1);
    const yestStr = yestObj.getFullYear() + '-' + String(yestObj.getMonth() + 1).padStart(2, '0') + '-' + String(yestObj.getDate()).padStart(2, '0');
    const shouldForceDate = function(dt) {
        if (!forceRefresh) return false;
        if (skipForceDate && dt === skipForceDate) return false;
        return (dt === todayStr || dt === yestStr);
    };

    const restoreOpenReasonsAndScroll = function() {
        if (!silentRefresh) return;
        if (savedOpenReasonIds.length > 0 && resultBox) {
            savedOpenReasonIds.forEach(function(rId) {
                const targetBox = document.getElementById(rId);
                const triggerBtn = resultBox.querySelector('.st-reason-btn[data-reason-target="' + rId + '"]');
                if (targetBox) targetBox.hidden = false;
                if (triggerBtn) {
                    triggerBtn.classList.add('is-open');
                    triggerBtn.setAttribute('aria-expanded', 'true');
                }
            });
        }
        try {
            window.scrollTo({ top: savedScrollY, behavior: 'instant' });
        } catch (e) {
            window.scrollTo(0, savedScrollY);
        }
    };

    const btn = document.getElementById('historySearchBtn');
    if (btn && !silentRefresh) btn.disabled = true;

    if (_historySearchMode === '7days') {
        if (!silentRefresh) {
            showStatus('Pobieranie wykonania pociągu ' + candidates.label + ' z ostatnich 7 dni...', false);
        }
        try {
            const dates = buildLastSevenDates(dateStr);
            const allDayMatches = await Promise.all(dates.map(function(dt) {
                return fetchTrainHistory(candidates, dt, shouldForceDate(dt)).then(function(list) {
                    return { date: dt, record: (list && list.length > 0) ? list[0] : null };
                }).catch(function() {
                    return { date: dt, record: null };
                });
            }));
            const anyFound = allDayMatches.some(function(r) { return Boolean(r.record); });
            if (!anyFound) {
                if (!silentRefresh) {
                    showStatus('Nie znaleziono żadnych przejazdów pociągu nr ' + candidates.label + ' w ostatnich 7 dniach (do ' + dateStr + ').', false);
                }
                return;
            }
            hideStatus();
            if (!silentRefresh) {
                saveRecentQuery(candidates.label, dateStr);
            }
            renderSevenDayReport(allDayMatches, candidates.label);
            restoreOpenReasonsAndScroll();
        } catch (err) {
            console.error('[History 7d] Błąd pobierania:', err);
            if (!silentRefresh) {
                showStatus('Błąd połączenia z bazą opóźnień: ' + formatFirebaseError(err), true);
            }
        } finally {
            if (btn && !silentRefresh) btn.disabled = false;
        }
        return;
    }

    if (!silentRefresh) {
        showStatus('Pobieranie historycznego wykonania z bazy...', false);
    }

    try {
        const matches = await fetchTrainHistory(candidates, dateStr, shouldForceDate(dateStr));
        if (!matches || matches.length === 0) {
            if (!silentRefresh) {
                showStatus('Nie znaleziono wykonania dla pociągu nr ' + candidates.label + ' z dnia ' + dateStr + '. Pociąg mógł nie kursować w tym dniu lub data wykracza poza zapisaną historię.', false);
            }
            return;
        }
        hideStatus();
        if (!silentRefresh) {
            saveRecentQuery(candidates.label, dateStr);
        }
        if (matches.length === 1) {
            renderTrainResult(matches[0].data, matches[0]);
            if (autoOpenMap) {
                toggleHistoryRouteMap();
            }
            restoreOpenReasonsAndScroll();
        } else {
            const matchedVariant = preferredVariantId
                ? (matches.find(function(m) { return _getMatchVariantId(m) === preferredVariantId; }) || null)
                : null;
            if (matchedVariant && matchedVariant.data) {
                _currentSelectedVariantId = _getMatchVariantId(matchedVariant);
                renderTrainResult(matchedVariant.data, matchedVariant);
                syncHistoryUrlState({ push: false });
                if (autoOpenMap) {
                    toggleHistoryRouteMap();
                }
                restoreOpenReasonsAndScroll();
            } else {
                renderVariantSelector(matches, dateStr, candidates.label);
                restoreOpenReasonsAndScroll();
            }
        }
    } catch (err) {
        console.error('[History] Błąd pobierania:', err);
        if (!silentRefresh) {
            showStatus('Błąd połączenia z bazą opóźnień: ' + formatFirebaseError(err), true);
        }
    } finally {
        if (btn && !silentRefresh) btn.disabled = false;
    }
}

function _parseIsoToMsSafe(isoStr) {
    if (!isoStr) return 0;
    const ms = new Date(isoStr).getTime();
    return isNaN(ms) ? 0 : ms;
}

function _isSearchQueryLiveMutable(queryObj) {
    if (!queryObj || !queryObj.train || !queryObj.date) return false;
    const todayStr = getTodayDateString();
    const yestStr = shiftDateString(todayStr, -1);
    const qDate = String(queryObj.date).trim();
    if (_historySearchMode === '7days') {
        const dates = buildLastSevenDates(qDate);
        return dates.indexOf(todayStr) !== -1 || dates.indexOf(yestStr) !== -1;
    }
    return (qDate === todayStr || qDate === yestStr);
}

function _isRemoteSyncStatusNewer(remoteLastSyncMs, remoteOpsVer) {
    if (!remoteLastSyncMs) return false;
    if (_loadedSyncLastSyncMs > 0) {
        if (remoteLastSyncMs > _loadedSyncLastSyncMs + 1000) {
            return true;
        }
        if (remoteOpsVer && _loadedOperationsVersion && remoteOpsVer !== _loadedOperationsVersion && remoteLastSyncMs >= _loadedSyncLastSyncMs) {
            return true;
        }
        return false;
    }
    if (_loadedSummaryGeneratedAtMs > 0) {
        // Tolerancja 25 s dla zapisu delay_sync_status pod koniec tego samego cyklu
        return (remoteLastSyncMs > _loadedSummaryGeneratedAtMs + 25000);
    }
    return false;
}

function renderDbRefreshButtonState() {
    const btn = document.getElementById('historyDbRefreshBtn');
    if (!btn) return;
    const stateKey = _isRefreshingDb
        ? 'syncing'
        : (_hasNewDbAvailable ? 'update' : ('fresh:' + (_loadedSummaryGeneratedAtMs || 0)));
    if (btn.dataset.renderSig === stateKey) return;
    btn.dataset.renderSig = stateKey;
    btn.classList.remove('is-fresh', 'is-update-available', 'is-syncing');
    if (_isRefreshingDb) {
        btn.classList.add('is-syncing');
        btn.disabled = true;
        btn.title = 'Trwa automatyczne pobieranie najnowszych danych PLK-API_DELAY...';
        btn.innerHTML =
            '\x3Cspan class="history-db-dot"\x3E\x3C/span\x3E' +
            '\x3Cspan class="material-symbols-outlined"\x3Esync\x3C/span\x3E' +
            '\x3Cspan\x3EAktualizuję...\x3C/span\x3E';
    } else if (_hasNewDbAvailable) {
        btn.classList.add('is-update-available');
        btn.disabled = false;
        btn.title = 'W Firestore dostępna jest nowsza baza PLK-API_DELAY — kliknij, aby zaktualizować od razu';
        btn.innerHTML =
            '\x3Cspan class="history-db-dot"\x3E\x3C/span\x3E' +
            '\x3Cspan class="material-symbols-outlined"\x3Esync\x3C/span\x3E' +
            '\x3Cspan\x3ENowa baza\x3C/span\x3E';
    } else {
        const lastSyncLabel = _loadedSummaryGeneratedAtMs
            ? ('Ostatnia paczka: ' + formatDateTime(new Date(_loadedSummaryGeneratedAtMs).toISOString()) + ' • ')
            : '';
        btn.classList.add('is-fresh');
        btn.disabled = false;
        btn.title = lastSyncLabel + 'Automatyczne odświeżanie aktywne — kliknij, aby wymusić teraz';
        btn.innerHTML =
            '\x3Cspan class="history-db-dot"\x3E\x3C/span\x3E' +
            '\x3Cspan class="material-symbols-outlined"\x3Echeck_circle\x3C/span\x3E' +
            '\x3Cspan\x3EBaza aktualna\x3C/span\x3E';
    }
}

function stopAutoRefreshTimer() {
    if (_autoRefreshPollTimer) {
        clearInterval(_autoRefreshPollTimer);
        _autoRefreshPollTimer = null;
    }
    if (_autoRefreshDebounceTimer) {
        clearTimeout(_autoRefreshDebounceTimer);
        _autoRefreshDebounceTimer = null;
    }
}

function scheduleSilentAutoDbRefresh(reason, delayMs = 1200) {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (_isRefreshingDb) return;

    const nowMs = Date.now();
    if (reason !== 'manual' && _lastAutoRefreshAttemptMs && (nowMs - _lastAutoRefreshAttemptMs < 15000)) {
        return;
    }
    if (_autoRefreshDebounceTimer) {
        clearTimeout(_autoRefreshDebounceTimer);
    }
    _autoRefreshDebounceTimer = setTimeout(function() {
        _autoRefreshDebounceTimer = null;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (_isRefreshingDb) return;
        _lastAutoRefreshAttemptMs = Date.now();
        handleManualDbRefresh({ silentAuto: true });
    }, Math.max(0, Number(delayMs || 0)));
}

async function checkRemoteSyncAndAutoRefresh(reason) {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (_isRefreshingDb) return;

    if (_hasNewDbAvailable) {
        scheduleSilentAutoDbRefresh(reason || 'pending', 200);
        return;
    }

    const nowMs = Date.now();
    if (reason !== 'online' && _lastAutoCheckAttemptMs && (nowMs - _lastAutoCheckAttemptMs < 25000)) {
        return;
    }
    _lastAutoCheckAttemptMs = nowMs;

    try {
        const syncSnap = await getDoc(doc(delayDb, 'system', 'delay_sync_status'));
        if (syncSnap && syncSnap.exists()) {
            const d = syncSnap.data() || {};
            const remoteLastSyncMs = _parseIsoToMsSafe(d.lastSync);
            const remoteOpsVer = d.operationsVersion ? String(d.operationsVersion) : '';
            if (_isRemoteSyncStatusNewer(remoteLastSyncMs, remoteOpsVer)) {
                _hasNewDbAvailable = true;
                renderDbRefreshButtonState();
                scheduleSilentAutoDbRefresh(reason || 'poll', 200);
                return;
            }
        }
    } catch (e) {
        // Fallback: cichy błąd sieciowy — następna próba w kolejnym cyklu
    }

    // Jeśli paczka LIVE przekroczyła cykl bez aktualizacji delay_sync_status, sprawdź bezpośrednio delays_summary/current
    const cycleMs = getScriptCycleMs();
    const expireThresholdMs = cycleMs + DELAY_POLL_AFTER_EXPIRE_MS;
    if (_loadedSummaryGeneratedAtMs > 0 && (Date.now() - _loadedSummaryGeneratedAtMs) >= expireThresholdMs) {
        try {
            const sumSnap = await getDoc(doc(delayDb, 'delays_summary', 'current'));
            if (sumSnap && sumSnap.exists()) {
                const sData = sumSnap.data() || {};
                const remoteGenMs = _parseIsoToMsSafe(sData.generatedAt);
                if (remoteGenMs > _loadedSummaryGeneratedAtMs + 1000) {
                    _hasNewDbAvailable = true;
                    renderDbRefreshButtonState();
                    scheduleSilentAutoDbRefresh(reason || 'summary_poll', 150);
                }
            }
        } catch (e) {}
    }
}

function startAutoRefreshTimer() {
    if (_autoRefreshPollTimer) {
        clearInterval(_autoRefreshPollTimer);
        _autoRefreshPollTimer = null;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    _autoRefreshPollTimer = setInterval(function() {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (_isRefreshingDb) return;

        if (_hasNewDbAvailable) {
            scheduleSilentAutoDbRefresh('timer', 150);
            return;
        }

        const cycleMs = getScriptCycleMs();
        const expireThresholdMs = cycleMs + DELAY_POLL_AFTER_EXPIRE_MS;
        if (_loadedSummaryGeneratedAtMs > 0 && (Date.now() - _loadedSummaryGeneratedAtMs) >= expireThresholdMs) {
            checkRemoteSyncAndAutoRefresh('cycle');
        }
    }, 15000);
}

function stopSyncStatusWatcher() {
    if (typeof _syncStatusUnsubscribe === 'function') {
        try { _syncStatusUnsubscribe(); } catch (e) {}
        _syncStatusUnsubscribe = null;
    }
}

function startSyncStatusWatcher(forceRestart = false) {
    if (!forceRestart && typeof _syncStatusUnsubscribe === 'function') {
        return;
    }
    stopSyncStatusWatcher();
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
        _syncStatusUnsubscribe = onSnapshot(doc(delayDb, 'system', 'delay_sync_status'), function(snap) {
            if (!snap.exists()) return;
            const d = snap.data() || {};
            const remoteLastSyncMs = _parseIsoToMsSafe(d.lastSync);
            const remoteOpsVer = d.operationsVersion ? String(d.operationsVersion) : '';
            if (!remoteLastSyncMs) return;

            if (_isRemoteSyncStatusNewer(remoteLastSyncMs, remoteOpsVer)) {
                _hasNewDbAvailable = true;
                renderDbRefreshButtonState();
                // Samoczynna aktualizacja danych natychmiast po opublikowaniu nowej paczki PLK (jak w index.html)
                scheduleSilentAutoDbRefresh('snapshot', 1200);
            }
        }, function(err) {
            console.warn('[History] Błąd nasłuchu delay_sync_status:', err);
        });
    } catch (e) {
        console.warn('[History] Nie udało się uruchomić nasłuchu delay_sync_status:', e);
    }
}

async function handleManualDbRefresh(options = {}) {
    const silentAuto = Boolean(options && options.silentAuto === true);
    if (_isRefreshingDb) return;
    _isRefreshingDb = true;
    renderDbRefreshButtonState();

    const savedScrollY = silentAuto ? window.scrollY : null;

    try {
        try {
            sessionStorage.removeItem(IC_DAILY_STATS_CACHE_KEY);
            sessionStorage.removeItem(IC_SCHED_COUNT_CACHE_KEY);
        } catch (e) {}
        await loadTodayOverview({ force: true, silentAuto: silentAuto });

        const resultBox = document.getElementById('historyResultBox');
        const hasOpenResult = Boolean(resultBox && resultBox.style.display !== 'none' && _lastSearchQuery && _lastSearchQuery.train && _lastSearchQuery.date);
        const shouldRefreshResult = hasOpenResult && (!silentAuto || _isSearchQueryLiveMutable(_lastSearchQuery));
        if (shouldRefreshResult) {
            await executeSearch(_lastSearchQuery.train, _lastSearchQuery.date, {
                forceRefresh: true,
                silentRefresh: silentAuto,
                preserveScrollY: savedScrollY
            });
        } else if (silentAuto && savedScrollY !== null) {
            try {
                window.scrollTo({ top: savedScrollY, behavior: 'instant' });
            } catch (e) {
                window.scrollTo(0, savedScrollY);
            }
        }
    } catch (err) {
        console.warn('[History] Błąd ' + (silentAuto ? 'automatycznego' : 'ręcznego') + ' odświeżenia bazy:', err);
    } finally {
        _isRefreshingDb = false;
        renderDbRefreshButtonState();
    }
}

function _countScheduledTrainsInList(trainsList, targetDateStr) {
    if (!Array.isArray(trainsList) || trainsList.length === 0 || !targetDateStr) return 0;
    const seen = new Set();
    let count = 0;
    for (let i = 0; i < trainsList.length; i++) {
        const t = trainsList[i];
        if (!t || typeof t !== 'object') continue;
        const rawDates = t.daty_kursowania;
        let runsOnDate = false;
        if (Array.isArray(rawDates)) {
            runsOnDate = rawDates.indexOf(targetDateStr) !== -1;
        } else if (typeof rawDates === 'string' && rawDates) {
            runsOnDate = rawDates.indexOf(targetDateStr) !== -1;
        }
        if (!runsOnDate) continue;
        const stArr = Array.isArray(t.stacje) ? t.stacje : [];
        const firstSt = stArr.length > 0 ? (stArr[0].nazwa || '') : '';
        const lastSt = stArr.length > 0 ? (stArr[stArr.length - 1].nazwa || '') : '';
        const dedupKey = String(t.id || ((t.numer || '') + '|' + firstSt + '|' + lastSt)).trim();
        if (!dedupKey || seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        count++;
    }
    return count;
}

async function getScheduledPkpIcCountForDate(dateStr, force = false) {
    const dt = String(dateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) return 0;

    if (!force) {
        try {
            const raw = sessionStorage.getItem(IC_SCHED_COUNT_CACHE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.date === dt && Number(parsed.count) > 0 && parsed.ts && (Date.now() - Number(parsed.ts) < 6 * 60 * 60 * 1000)) {
                    return Number(parsed.count);
                }
            }
        } catch (e) {}
    }

    let scheduledCount = 0;

    // 1. Offline-first: lokalny rozkład PKP IC zapisany przez AKB w localForage (0 zapytań sieciowych)
    if (typeof window.localforage !== 'undefined') {
        try {
            let localTrains = await window.localforage.getItem(TRAINS_STORAGE_KEY);
            if (typeof localTrains === 'string') {
                try { localTrains = JSON.parse(localTrains); } catch (e) {}
            }
            if (Array.isArray(localTrains) && localTrains.length > 0) {
                scheduledCount = _countScheduledTrainsInList(localTrains, dt);
            }
        } catch (e) {}
    }

    // 2. Jednorazowy fallback do koszyków trasy-ic (wyłącznie gdy użytkownik otworzył history.html bez cache index.html)
    if (scheduledCount === 0 && trainsDb) {
        try {
            const allCloudTrains = [];
            for (let idx = 0; idx < 10; idx++) {
                const bSnap = await getDoc(doc(trainsDb, 'pociagi_ic', 'bucket_' + idx));
                if (!bSnap.exists()) break;
                const bData = bSnap.data();
                if (bData && Array.isArray(bData.dane)) {
                    allCloudTrains.push.apply(allCloudTrains, bData.dane);
                }
            }
            if (allCloudTrains.length > 0) {
                scheduledCount = _countScheduledTrainsInList(allCloudTrains, dt);
            }
        } catch (e) {
            console.warn('[History] Fallback rozkładu trasy-ic nieudany:', e);
        }
    }

    if (scheduledCount > 0) {
        try {
            sessionStorage.setItem(IC_SCHED_COUNT_CACHE_KEY, JSON.stringify({
                date: dt,
                count: scheduledCount,
                ts: Date.now()
            }));
        } catch (e) {}
    }

    return scheduledCount;
}

function _createEmptyDelayTiers() {
    return {
        le5: 0,
        d6_15: 0,
        d16_30: 0,
        d31_59: 0,
        d60_119: 0,
        ge120: 0
    };
}

function _normalizeDelayTiers(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const keys = ['le5', 'd6_15', 'd16_30', 'd31_59', 'd60_119', 'ge120'];
    const hasAny = keys.some(function(k) {
        return raw[k] !== undefined && raw[k] !== null;
    });
    if (!hasAny) return null;
    const out = _createEmptyDelayTiers();
    keys.forEach(function(k) {
        const n = Number(raw[k]);
        out[k] = (!isNaN(n) && n > 0) ? Math.trunc(n) : 0;
    });
    return out;
}

function _extractCompactCurrentDelay(t) {
    if (!t || typeof t !== 'object') return 0;
    let raw = null;
    if (t.cd !== undefined && t.cd !== null && t.cd !== '') {
        raw = t.cd;
    } else if (t.currentDelayMinutes !== undefined && t.currentDelayMinutes !== null && t.currentDelayMinutes !== '') {
        raw = t.currentDelayMinutes;
    } else if (t.lc && t.lc.d !== undefined && t.lc.d !== null && t.lc.d !== '') {
        raw = t.lc.d;
    } else if (t.lastConfirmedStation && t.lastConfirmedStation.delayMinutes !== undefined && t.lastConfirmedStation.delayMinutes !== null) {
        raw = t.lastConfirmedStation.delayMinutes;
    }
    const n = Number(raw);
    if (isNaN(n) || n <= 0) return 0;
    return Math.trunc(n);
}

function _incrementDelayTier(tiers, delayMinutes) {
    const d = (isNaN(Number(delayMinutes)) || Number(delayMinutes) <= 0) ? 0 : Math.trunc(Number(delayMinutes));
    if (d <= 5) {
        tiers.le5++;
    } else if (d <= 15) {
        tiers.d6_15++;
    } else if (d <= 30) {
        tiers.d16_30++;
    } else if (d <= 59) {
        tiers.d31_59++;
    } else if (d <= 119) {
        tiers.d60_119++;
    } else {
        tiers.ge120++;
    }
}

function _formatTierShare(count, total) {
    const c = Number(count || 0);
    const t = Number(total || 0);
    if (t <= 0 || c <= 0) return '0%';
    const pct = (c / t) * 100;
    if (pct < 1) return '<1%';
    return Math.round(pct) + '%';
}

function _parseCompactStampMs(str) {
    if (!str) return null;
    const m = String(str).trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
    const ms = d.getTime();
    return Number.isFinite(ms) ? ms : null;
}

function _compactStationHasZkaMsg(st) {
    if (!st || typeof st !== 'object') return false;
    const arr = Array.isArray(st.ds) ? st.ds : (Array.isArray(st.disruptions) ? st.disruptions : (Array.isArray(st.przyczyny) ? st.przyczyny : null));
    if (!arr || arr.length === 0) return false;
    return arr.some(function(p) {
        return /komunikacj[aę] zastępcz|\bZKA\b/i.test(String(p || ''));
    });
}

function _isCompactFullZkaTrain(t) {
    if (!t || typeof t !== 'object') return false;
    const rawSc = String(t.sc || t.statusCode || t.status || '').trim();
    if (rawSc === 'X' || rawSc === 'Cancelled' || rawSc === 'Q' || rawSc === 'PartialCancelled' || rawSc === 'Partial_Cancelled') {
        return false;
    }
    const catUp = String(t.ct || t.cat || t.category || t.kategoria || '').toUpperCase().trim();
    const nameUp = String(t.nm || t.name || t.trainName || t.nazwa || '').toUpperCase();
    if (catUp === 'ICBUS' || catUp === 'ZKA' || /\bZKA\b/.test(nameUp)) return true;
    const sts = Array.isArray(t.s) ? t.s : (Array.isArray(t.stations) ? t.stations : (Array.isArray(t.wykonanie) ? t.wykonanie : []));
    if (sts.length === 0) return false;
    let confirmedCnt = 0;
    let zkaCnt = 0;
    for (let i = 0; i < sts.length; i++) {
        const s = sts[i];
        if (!s) continue;
        if (s.ac === true || s.ac === 1 || s.c === 1 || s.isConfirmed === true || s.potwierdzone === true) {
            confirmedCnt++;
        }
        if (_compactStationHasZkaMsg(s)) {
            zkaCnt++;
        }
    }
    if (confirmedCnt > 0) return false;
    return zkaCnt > 0 && zkaCnt >= Math.ceil(sts.length * 0.5);
}

function _resolveCompactEffectiveStatus(t, dateStr, nowMs) {
    const rawSc = String((t && (t.sc || t.statusCode || t.status)) || 'S').trim();
    if (rawSc !== 'P' && rawSc !== 'InProgress') return rawSc;
    const todayStr = getTodayDateString();
    const isPastDay = Boolean(dateStr && todayStr && dateStr < todayStr);
    const sts = Array.isArray(t.s) ? t.s : (Array.isArray(t.stations) ? t.stations : (Array.isArray(t.wykonanie) ? t.wykonanie : []));
    if (sts.length > 0) {
        const last = sts[sts.length - 1];
        if (last && (last.ac === true || last.ac === 1 || last.c === 1 || last.isConfirmed === true || last.potwierdzone === true)) {
            return 'C';
        }
        const lastTimeMs = _parseCompactStampMs(
            (last && (last.aa || last.actualArrival || last.wykonaniePrzyjazd || last.pa || last.plannedArrival || last.planPrzyjazd || last.pd || last.plannedDeparture || last.planOdjazd)) || ''
        );
        if (lastTimeMs !== null) {
            const lastName = String((last && (last.n || last.sn || last.stationName || last.stacja)) || '');
            const isLastUnconfirmedByDesign = _compactStationHasZkaMsg(last) || /mockava|mościska|mosciska|jagodzin|horka|petrovice|bohum|frankfurt|berlin|wien|praha|vilnius|kyiv|lviv|rava/i.test(lastName);
            if (isLastUnconfirmedByDesign && nowMs > (lastTimeMs + 90 * 60 * 1000)) {
                return 'C';
            }
            if (isPastDay && nowMs > (lastTimeMs + 4 * 60 * 60 * 1000)) {
                return 'C';
            }
        }
    }
    if (isPastDay) {
        const endOfDayMs = _parseCompactStampMs(dateStr + ' 23:59');
        if (endOfDayMs !== null && nowMs > (endOfDayMs + 16 * 60 * 60 * 1000)) {
            return 'C';
        }
    }
    return rawSc;
}

function _normalizeSummaryDailyStatsEntry(raw, fallbackDate) {
    if (!raw || typeof raw !== 'object') return null;
    const total = Number(raw.totalTrains || 0);
    const tiers = _normalizeDelayTiers(raw.delayTiers);
    if (total <= 0 || !tiers) return null;
    return {
        date: String(raw.date || fallbackDate || ''),
        totalTrains: total,
        inProgress: Number(raw.inProgress || 0),
        completed: Number(raw.completed || 0),
        notStarted: Number(raw.notStarted || 0),
        cancelled: Number(raw.cancelled || 0),
        partialCancelled: Number(raw.partialCancelled || 0),
        fromSchedulePlan: Boolean(raw.scheduledCount && Number(raw.scheduledCount) > 0),
        delayTiers: tiers,
        delayTiersSource: 'summary'
    };
}

async function computeTodayPkpIcStats(dateStr, summaryData, force = false, opts = {}) {
    const dt = String(dateStr || '').trim() || getTodayDateString();
    const genAt = (summaryData && summaryData.generatedAt) ? String(summaryData.generatedAt) : '';
    const isHistoricalDay = Boolean(opts && opts.isHistoricalDay === true);

    // 0. Priorytet: gotowy 4-dniowy słownik dailyStatsByDate z delays_summary/current (0 dodatkowych odczytów)
    const byDateMap = (summaryData && summaryData.dailyStatsByDate && typeof summaryData.dailyStatsByDate === 'object')
        ? summaryData.dailyStatsByDate
        : (_todaySummaryDailyStatsByDate && typeof _todaySummaryDailyStatsByDate === 'object' ? _todaySummaryDailyStatsByDate : null);
    if (byDateMap && byDateMap[dt]) {
        const normalizedFromMap = _normalizeSummaryDailyStatsEntry(byDateMap[dt], dt);
        if (normalizedFromMap) {
            return normalizedFromMap;
        }
    }

    // 1. Priorytet: gotowe statystyki PKP IC z delays_summary/current wraz z delayTiers (1 odczyt Firestore zamiast 11)
    const directIc = (!isHistoricalDay && summaryData && summaryData.icStats && typeof summaryData.icStats === 'object')
        ? summaryData.icStats
        : ((!isHistoricalDay && summaryData && summaryData.pkpIcStats && typeof summaryData.pkpIcStats === 'object') ? summaryData.pkpIcStats : null);
    const directHasValidDate = Boolean(directIc && directIc.totalTrains !== undefined && directIc.totalTrains !== null && Number(directIc.totalTrains) > 0 && (!directIc.date || String(directIc.date) === dt));
    const directDelayTiers = directHasValidDate ? _normalizeDelayTiers(directIc.delayTiers) : null;
    if (directHasValidDate && directDelayTiers) {
        return {
            date: directIc.date || dt,
            totalTrains: Number(directIc.totalTrains || 0),
            inProgress: Number(directIc.inProgress || 0),
            completed: Number(directIc.completed || 0),
            notStarted: Number(directIc.notStarted || 0),
            cancelled: Number(directIc.cancelled || 0),
            partialCancelled: Number(directIc.partialCancelled || 0),
            fromSchedulePlan: Boolean(directIc.scheduledCount && Number(directIc.scheduledCount) > 0),
            delayTiers: directDelayTiers,
            delayTiersSource: 'summary'
        };
    }

    // 2. Cache sesji (ważny przez ten sam cykl generatedAt lub do 10 min) — wyłącznie dla bieżącej doby
    if (!force && !isHistoricalDay) {
        try {
            const raw = sessionStorage.getItem(IC_DAILY_STATS_CACHE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.date === dt && parsed.stats && _normalizeDelayTiers(parsed.stats.delayTiers)) {
                    const sameCycle = Boolean(genAt && parsed.generatedAt && parsed.generatedAt === genAt);
                    const freshAge = Boolean(parsed.ts && (Date.now() - Number(parsed.ts) < 10 * 60 * 1000));
                    if (sameCycle || (!genAt && freshAge)) {
                        return parsed.stats;
                    }
                }
            }
        } catch (e) {}
    }

    // 3. Agregacja pociągów PKP IC z 10 kontenerów dziennych delays_live/{date}_1..10 (+ plan dobowy dla dzisiejszej doby)
    const bucketNums = [];
    const totalBuckets = Number(DELAY_CONTAINER_COUNT) || 10;
    for (let b = 1; b <= totalBuckets; b++) {
        bucketNums.push(b);
    }

    const [results, scheduledCount] = await Promise.all([
        Promise.all(bucketNums.map(function(bIdx) {
            return pobierzKontenerDnia(dt, bIdx, force === true, { ignoreDisabled: true }).catch(function() {
                return { exists: false, trains: {} };
            });
        })),
        isHistoricalDay ? Promise.resolve(0) : getScheduledPkpIcCountForDate(dt, force)
    ]);

    const seenKeys = new Set();
    const delayTiers = _createEmptyDelayTiers();
    const stats = {
        date: dt,
        totalTrains: 0,
        inProgress: 0,
        completed: 0,
        notStarted: 0,
        cancelled: 0,
        partialCancelled: 0,
        fromSchedulePlan: false,
        delayTiers: delayTiers,
        delayTiersSource: 'live_fallback'
    };

    let anyBucketExists = false;
    const nowMsForEval = Date.now();
    results.forEach(function(res) {
        if (!res || !res.exists || !res.trains || typeof res.trains !== 'object') return;
        anyBucketExists = true;
        Object.keys(res.trains).forEach(function(tid) {
            const t = res.trains[tid];
            if (!t || typeof t !== 'object') return;
            if (_isCompactFullZkaTrain(t)) return;
            const dedupKey = String(t.pid || t.plkId || t.id || tid).trim();
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            stats.totalTrains++;
            const sc = _resolveCompactEffectiveStatus(t, dt, nowMsForEval);
            let includeInDelayTiers = false;
            if (sc === 'P' || sc === 'InProgress') {
                stats.inProgress++;
                includeInDelayTiers = true;
            } else if (sc === 'C' || sc === 'Completed' || sc === 'Terminated' || sc === 'Finished') {
                stats.completed++;
                includeInDelayTiers = true;
            } else if (sc === 'S' || sc === 'NotStarted') {
                stats.notStarted++;
            } else if (sc === 'X' || sc === 'Cancelled') {
                stats.cancelled++;
            } else if (sc === 'Q' || sc === 'PartialCancelled' || sc === 'Partial_Cancelled') {
                stats.partialCancelled++;
                includeInDelayTiers = true;
            }

            if (includeInDelayTiers) {
                _incrementDelayTier(delayTiers, _extractCompactCurrentDelay(t));
            }
        });
    });

    // Uzupełnienie brakujących pociągów planowanych (które nie weszły jeszcze w kroczące okno /operations PLK)
    if (scheduledCount > 0) {
        stats.fromSchedulePlan = true;
        const activeAndDone = stats.inProgress + stats.completed + stats.cancelled + stats.partialCancelled;
        const targetTotal = Math.max(scheduledCount, stats.totalTrains);
        stats.notStarted = Math.max(stats.notStarted, Math.max(0, targetTotal - activeAndDone));
        stats.totalTrains = activeAndDone + stats.notStarted;
    }

    // Jeśli serwer opublikował już gotowe liczniki statusów w icStats (ale jeszcze bez delayTiers),
    // zachowujemy spójność górnego rzędu statusów (bez dosypywania planowanych/odwołanych do delayTiers).
    if (directHasValidDate) {
        stats.totalTrains = Number(directIc.totalTrains || stats.totalTrains);
        stats.inProgress = Number(directIc.inProgress || stats.inProgress);
        stats.completed = Number(directIc.completed || stats.completed);
        stats.notStarted = Number(directIc.notStarted || stats.notStarted);
        stats.cancelled = Number(directIc.cancelled || stats.cancelled);
        stats.partialCancelled = Number(directIc.partialCancelled || stats.partialCancelled);
    }

    if (anyBucketExists) {
        _missingArchiveDates.delete(dt);
    } else if (isHistoricalDay) {
        _missingArchiveDates.add(dt);
    }

    if (stats.totalTrains <= 0) {
        return null;
    }

    if (!isHistoricalDay) {
        try {
            sessionStorage.setItem(IC_DAILY_STATS_CACHE_KEY, JSON.stringify({
                date: dt,
                generatedAt: genAt,
                ts: Date.now(),
                stats: stats
            }));
        } catch (e) {}
    }

    return stats;
}

function shiftDateString(baseDateStr, deltaDays) {
    const clean = String(baseDateStr || '').trim();
    const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return getTodayDateString();
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
    d.setUTCDate(d.getUTCDate() + Number(deltaDays || 0));
    const y = d.getUTCFullYear();
    const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
    const da = String(d.getUTCDate()).padStart(2, '0');
    return y + '-' + mo + '-' + da;
}

function formatPlDateFull(dateStr) {
    const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return String(dateStr || '');
    return m[3] + '.' + m[2] + '.' + m[1];
}

function sortCancelledTrainsList(list) {
    return (Array.isArray(list) ? list.slice() : []).sort(function(a, b) {
        const aFull = (a && (a.status === 'Cancelled' || a.statusCode === 'X')) ? 0 : 1;
        const bFull = (b && (b.status === 'Cancelled' || b.statusCode === 'X')) ? 0 : 1;
        if (aFull !== bFull) return aFull - bFull;
        const aNum = parseInt(String((a && a.trainNumber) || '').replace(/\D/g, ''), 10);
        const bNum = parseInt(String((b && b.trainNumber) || '').replace(/\D/g, ''), 10);
        if (!isNaN(aNum) && !isNaN(bNum) && aNum !== bNum) return aNum - bNum;
        return String((a && a.trainNumber) || '').localeCompare(String((b && b.trainNumber) || ''));
    });
}

function _normalizeCancelledRecordFromContainer(rawCompact, fallbackDateStr) {
    const exp = expandCompactTrainRecord(rawCompact, fallbackDateStr);
    if (!exp || !exp.trainNumber) return null;
    const stations = Array.isArray(exp.stations) ? exp.stations : [];
    const cancelledStations = [];
    const cancelledSeen = new Set();
    const disruptions = [];
    const disSeen = new Set();

    for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        if (!st) continue;
        if (st.isCancelled === true && st.stationName) {
            const stKey = String(st.stationName).trim();
            if (stKey && !cancelledSeen.has(stKey)) {
                cancelledSeen.add(stKey);
                cancelledStations.push(stKey);
            }
        }
        const normReasons = _getStationReasonsList(st);
        for (let j = 0; j < normReasons.length; j++) {
            const txt = normReasons[j];
            if (txt && !disSeen.has(txt)) {
                disSeen.add(txt);
                disruptions.push(txt);
            }
        }
    }

    const sc = String(exp.statusCode || exp.status || '').trim();
    const isFullX = (sc === 'X' || sc === 'Cancelled');
    const isPartQ = (sc === 'Q' || sc === 'PartialCancelled' || Number(exp.cancelledStopsCount || 0) > 0 || cancelledStations.length > 0);
    if (!isFullX && !isPartQ) return null;

    let cancelledSegmentText = '';
    if (!isFullX && cancelledStations.length === 0 && stations.length > 0) {
        const pInfo = analizujCzescioweOdwolanie({ stations: stations }, 'PartialCancelled', Number(exp.currentDelayMinutes || 0));
        if (pInfo && pInfo.cancelledSegment && pInfo.cancelledSegment.fromStation && pInfo.cancelledSegment.toStation) {
            cancelledSegmentText = String(pInfo.cancelledSegment.fromStation).trim() + ' \u2192 ' + String(pInfo.cancelledSegment.toStation).trim();
        }
    }

    return {
        trainNumber: String(exp.trainNumber).trim(),
        altTrainNumber: exp.altTrainNumber ? String(exp.altTrainNumber).trim() : null,
        trainCategory: exp.trainCategory ? String(exp.trainCategory).trim() : '',
        trainName: normalizujNazwePociaguPlk(exp.trainName) || null,
        status: isFullX ? 'Cancelled' : 'PartialCancelled',
        statusCode: isFullX ? 'X' : 'Q',
        operatingDate: exp.operatingDate || fallbackDateStr,
        routeSummary: exp.routeSummary || '',
        cancelledStations: cancelledStations,
        cancelledSegmentText: cancelledSegmentText,
        disruptions: disruptions
    };
}

async function loadCancelledTrainsForDate(targetDateStr, force = false) {
    const dt = String(targetDateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) return [];

    if (!force && _cancelledDayCache.has(dt)) {
        return _cancelledDayCache.get(dt);
    }

    // Dla dnia dzisiejszego korzystamy natychmiast z delays_summary/current (0 dodatkowych odczytów),
    // odfiltrowując ewentualne pociągi nocne z doby poprzedniej (te są dostępne w zakładce „Wczoraj”)
    if (dt === _todaySummaryBaseDate && Array.isArray(_todaySummaryCancelledList)) {
        const seenToday = new Set();
        const filteredToday = [];
        for (let i = 0; i < _todaySummaryCancelledList.length; i++) {
            const ct = _todaySummaryCancelledList[i];
            if (!ct || !ct.trainNumber) continue;
            const ctDate = ct.operatingDate ? String(ct.operatingDate).trim() : dt;
            if (ctDate !== dt) continue;
            const key = String(ct.trainNumber).trim() + '|' + ctDate;
            if (seenToday.has(key)) continue;
            seenToday.add(key);
            filteredToday.push(ct);
        }
        const sortedToday = sortCancelledTrainsList(filteredToday);
        _cancelledDayCache.set(dt, sortedToday);
        return sortedToday;
    }

    // Dni historyczne (Wczoraj / Przedwczoraj): leniwe pobranie z 10 kontenerów dziennych (cache RAM w delays.js)
    const totalBuckets = Number(DELAY_CONTAINER_COUNT) || 10;
    const bucketNums = [];
    for (let b = 1; b <= totalBuckets; b++) {
        bucketNums.push(b);
    }

    const results = await Promise.all(bucketNums.map(function(bIdx) {
        return pobierzKontenerDnia(dt, bIdx, force === true, { ignoreDisabled: true }).catch(function() {
            return { exists: false, trains: {} };
        });
    }));

    const seenKeys = new Set();
    const collected = [];
    let anyBucketExists = false;
    results.forEach(function(res) {
        if (!res || !res.exists || !res.trains || typeof res.trains !== 'object') return;
        anyBucketExists = true;
        Object.keys(res.trains).forEach(function(tid) {
            const raw = res.trains[tid];
            if (!raw || typeof raw !== 'object') return;
            const sc = String(raw.sc || raw.statusCode || raw.status || '').trim();
            const hasCancelledFlag = (sc === 'X' || sc === 'Cancelled' || sc === 'Q' || sc === 'PartialCancelled' || Number(raw.cs || 0) > 0);
            const hasCancelledSt = !hasCancelledFlag && Array.isArray(raw.st) && raw.st.some(function(s) { return s && Boolean(s.cl); });
            if (!hasCancelledFlag && !hasCancelledSt) return;

            const dedupKey = String(raw.pid || raw.plkId || raw.id || tid).trim();
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            const rec = _normalizeCancelledRecordFromContainer(raw, dt);
            if (rec) collected.push(rec);
        });
    });

    if (anyBucketExists) {
        _missingArchiveDates.delete(dt);
    } else {
        _missingArchiveDates.add(dt);
    }

    const sorted = sortCancelledTrainsList(collected);
    _cancelledDayCache.set(dt, sorted);
    return sorted;
}

function buildCancelledListItemsHtml(list, fallbackDateStr) {
    if (!Array.isArray(list) || list.length === 0) {
        if (_missingArchiveDates.has(fallbackDateStr)) {
            return '\x3Cdiv class="history-cancelled-empty"\x3EBrak zapisanych danych dla dnia ' + escapeHTML(formatPlDateFull(fallbackDateStr)) + ' w archiwum bazy.\x3C/div\x3E';
        }
        return '\x3Cdiv class="history-cancelled-empty"\x3EBrak odwołanych lub częściowo odwołanych pociągów PKP IC dla dnia ' + escapeHTML(formatPlDateFull(fallbackDateStr)) + '.\x3C/div\x3E';
    }

    let html = '';
    for (let i = 0; i < list.length; i++) {
        const ct = list[i];
        if (!ct || !ct.trainNumber) continue;
        const isFullX = (ct.status === 'Cancelled' || ct.statusCode === 'X');
        const itemCls = isFullX ? 'history-cancelled-item' : 'history-cancelled-item is-partial';
        const badgeCls = isFullX ? 'badge-bad' : 'badge-warn';
        const badgeTxt = isFullX ? 'Odwołany (X)' : 'Częściowo (Q)';
        const catRaw = ct.trainCategory || ct.cat || ct.category || '';
        const catPrefix = catRaw ? (String(catRaw).trim() + ' ') : '';
        const numDisp = ct.altTrainNumber ? (ct.trainNumber + ' / ' + ct.altTrainNumber) : ct.trainNumber;
        const cleanCancName = normalizujNazwePociaguPlk(ct.trainName);
        const nameDisp = cleanCancName ? (' „' + cleanCancName + '”') : '';
        const opDateStr = ct.operatingDate || fallbackDateStr || getTodayDateString();
        const routeDisp = ct.routeSummary || '';
        const cancSts = Array.isArray(ct.cancelledStations) ? ct.cancelledStations : [];
        const normDisList = normalizujPrzyczynyOpoznien(Array.isArray(ct.disruptions) ? ct.disruptions : [], {
            routeSummary: routeDisp,
            cancelledStations: cancSts,
            isFullCancelled: isFullX
        });
        let cancPreview = '';
        if (!isFullX && ct.cancelledSegmentText) {
            cancPreview = 'Odwołany odcinek: ' + ct.cancelledSegmentText;
        } else if (!isFullX && cancSts.length > 0) {
            const previewList = cancSts.slice(0, 3).join(', ') + (cancSts.length > 3 ? (' (+' + (cancSts.length - 3) + ')') : '');
            cancPreview = 'Odwołane postoje: ' + previewList;
        } else if (normDisList.length > 0) {
            cancPreview = normDisList[0];
        }

        html += '\x3Cbutton type="button" class="' + itemCls + '" data-train="' + escapeHTML(ct.trainNumber) + '" data-date="' + escapeHTML(opDateStr) + '"\x3E' +
            '\x3Cdiv style="min-width: 0; flex: 1;"\x3E' +
                '\x3Cdiv style="font-weight: 800; font-size: 0.96rem;"\x3E' + escapeHTML(catPrefix + numDisp + nameDisp) + '\x3C/div\x3E' +
                (routeDisp ? ('\x3Cdiv class="history-cancelled-sub"\x3E' + escapeHTML(routeDisp) + ' (' + escapeHTML(opDateStr) + ')\x3C/div\x3E') : '') +
                (cancPreview ? ('\x3Cdiv class="history-cancelled-sub" style="color: #f59e0b;"\x3E' + escapeHTML(cancPreview) + '\x3C/div\x3E') : '') +
            '\x3C/div\x3E' +
            '\x3Cspan class="history-badge ' + badgeCls + '"\x3E' + escapeHTML(badgeTxt) + '\x3C/span\x3E' +
        '\x3C/button\x3E';
    }
    return html;
}

function scrollToHistoryResult() {
    requestAnimationFrame(function() {
        const resultEl = document.getElementById('historyResultBox');
        const statusEl = document.getElementById('historyStatusBox');
        const el = (resultEl && resultEl.style.display !== 'none')
            ? resultEl
            : ((statusEl && statusEl.style.display !== 'none') ? statusEl : null);
        const topY = el ? Math.max(0, el.getBoundingClientRect().top + window.scrollY - 14) : 0;
        try {
            window.scrollTo({ top: topY, behavior: 'smooth' });
        } catch (e) {
            window.scrollTo(0, topY);
        }
    });
}

function bindCancelledItemsClickHandlers(containerEl) {
    if (!containerEl) return;
    containerEl.querySelectorAll('.history-cancelled-item').forEach(function(btn) {
        btn.addEventListener('click', async function() {
            const t = this.dataset.train || '';
            const d = this.dataset.date || getTodayDateString();
            const trainInput = document.getElementById('historyTrainInput');
            setHistoryDateValue(d);
            if (trainInput) trainInput.value = t;
            setHistorySearchMode('single', false);
            const searchPromise = executeSearch(t, d);
            scrollToHistoryResult();
            await searchPromise;
            scrollToHistoryResult();
        });
    });
}

function _delayValSeverityClass(mins) {
    const n = Number(mins);
    if (isNaN(n) || n <= 0) return 'is-ok';
    return klasyfikujStopienOpoznienia(n).isKey;
}

function _normalizePrimaryTrainCategory(rawCat) {
    const raw = String(rawCat || '').trim().toUpperCase();
    if (!raw) return 'INNE';
    const tokens = raw.split('/').map(function(t) { return t.trim(); }).filter(Boolean);
    if (tokens.length === 0) return 'INNE';
    if (tokens.indexOf('MP') !== -1) return 'MP';
    if (tokens.indexOf('IC+') !== -1) return 'IC+';
    if (tokens.indexOf('EIP') !== -1) return 'EIP';
    if (tokens.indexOf('EC') !== -1) return 'EC';
    if (tokens.indexOf('EN') !== -1) return 'EN';
    if (tokens.indexOf('EIC') !== -1) return 'EIC';
    if (tokens.indexOf('ICBUS') !== -1) return 'ICBUS';
    if (tokens.indexOf('TLK') !== -1) return 'TLK';
    if (tokens.indexOf('IC') !== -1) return 'IC';
    return tokens[0];
}

function _compareCategoryKeys(a, b) {
    const ia = DELAY_STATS_CATEGORY_ORDER.indexOf(a);
    const ib = DELAY_STATS_CATEGORY_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    if (a === 'INNE' && b !== 'INNE') return 1;
    if (b === 'INNE' && a !== 'INNE') return -1;
    return String(a).localeCompare(String(b), 'pl');
}

function _buildDelayStatsCategoryBarHtml(allItems) {
    const countsMap = new Map();
    (allItems || []).forEach(function(item) {
        const key = item.primaryCategory || _normalizePrimaryTrainCategory(item.trainCategory);
        countsMap.set(key, (countsMap.get(key) || 0) + 1);
    });
    _excludedTopDelayedCategories.forEach(function(exclKey) {
        if (!countsMap.has(exclKey)) {
            countsMap.set(exclKey, 0);
        }
    });

    const catKeys = Array.from(countsMap.keys()).sort(_compareCategoryKeys);
    if (catKeys.length === 0) return '';

    const excludedKeys = catKeys.filter(function(k) { return _excludedTopDelayedCategories.has(k); });
    const hasExcluded = excludedKeys.length > 0;
    let chipsHtml = '';
    for (let i = 0; i < catKeys.length; i++) {
        const k = catKeys[i];
        const cnt = countsMap.get(k) || 0;
        const isExcluded = _excludedTopDelayedCategories.has(k);
        const chipCls = isExcluded ? 'history-delay-cat-chip is-excluded' : 'history-delay-cat-chip';
        const iconName = isExcluded ? 'close' : 'check';
        const labelDisp = (k === 'INNE') ? 'Inne' : k;
        const tip = isExcluded
            ? ('Kategoria ' + labelDisp + ' jest wyłączona — kliknij, aby włączyć')
            : ('Kategoria ' + labelDisp + ' jest włączona (' + cnt + ' opóźn. poc.) — kliknij, aby wyłączyć');
        chipsHtml += '\x3Cbutton type="button" class="' + chipCls + '" data-cat-key="' + escapeHTML(k) + '" aria-pressed="' + (!isExcluded ? 'true' : 'false') + '" title="' + escapeHTML(tip) + '"\x3E' +
            '\x3Cspan class="material-symbols-outlined"\x3E' + iconName + '\x3C/span\x3E' +
            '\x3Cspan class="history-delay-cat-chip-code"\x3E' + escapeHTML(labelDisp) + '\x3C/span\x3E' +
            '\x3Cspan class="history-delay-cat-chip-cnt"\x3E(' + cnt + ')\x3C/span\x3E' +
        '\x3C/button\x3E';
    }

    let statusBadgeHtml = '';
    if (hasExcluded) {
        const excludedLabels = excludedKeys.map(function(k) { return k === 'INNE' ? 'Inne' : k; });
        const badgeTxt = excludedLabels.length <= 2
            ? ('Bez: ' + excludedLabels.join(', '))
            : ('Wykluczono: ' + excludedLabels.length);
        statusBadgeHtml = '\x3Cspan class="history-delay-cat-status-badge" title="' + escapeHTML('Wykluczone kategorie: ' + excludedLabels.join(', ')) + '"\x3E' +
            escapeHTML(badgeTxt) + '\x3C/span\x3E';
    }

    const actionsHtml = hasExcluded
        ? ('\x3Cdiv class="history-delay-cat-actions"\x3E' +
            '\x3Cbutton type="button" id="historyTopDelayedResetCatsBtn" class="history-delay-cat-reset-btn"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3Erestart_alt\x3C/span\x3E Pokaż wszystkie' +
            '\x3C/button\x3E' +
           '\x3C/div\x3E')
        : '';

    return '\x3Cbutton type="button" id="historyTopDelayedCatToggleBtn" class="history-delay-cat-toggle-btn" aria-expanded="' + (_topDelayedCatsExpanded ? 'true' : 'false') + '" aria-controls="historyTopDelayedCatBody"\x3E' +
            '\x3Cspan class="history-delay-cat-lbl"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3Efilter_alt\x3C/span\x3E' +
                '\x3Cspan\x3EKategorie handlowe (kliknij, aby wyłączyć)\x3C/span\x3E' +
            '\x3C/span\x3E' +
            '\x3Cspan class="history-delay-cat-toggle-right"\x3E' +
                statusBadgeHtml +
                '\x3Cspan class="material-symbols-outlined history-delay-cat-chev"\x3Eexpand_more\x3C/span\x3E' +
            '\x3C/span\x3E' +
        '\x3C/button\x3E' +
        '\x3Cdiv id="historyTopDelayedCatBody" class="history-delay-cat-body"' + (_topDelayedCatsExpanded ? '' : ' hidden') + '\x3E' +
            '\x3Cdiv class="history-delay-cat-chips" role="group" aria-label="Filtr kategorii handlowych"\x3E' +
                chipsHtml +
            '\x3C/div\x3E' +
            actionsHtml +
        '\x3C/div\x3E';
}

function syncTopDelayedControlsLayout() {
    const controlsEl = document.getElementById('historyTopDelayedControls');
    const bodyEl = document.getElementById('historyTopDelayedBody');
    if (!controlsEl || !bodyEl || bodyEl.hidden) return;
    controlsEl.classList.remove('is-stacked');
    const availableW = controlsEl.clientWidth;
    if (availableW > 0 && controlsEl.scrollWidth > availableW + 1) {
        controlsEl.classList.add('is-stacked');
    }
}

function bindTopDelayedControlsResizeObserver() {
    if (_topDelayedResizeObserver) {
        try { _topDelayedResizeObserver.disconnect(); } catch (e) {}
        _topDelayedResizeObserver = null;
    }
    const bodyEl = document.getElementById('historyTopDelayedBody');
    if (!bodyEl) return;
    if (typeof ResizeObserver !== 'undefined') {
        _topDelayedResizeObserver = new ResizeObserver(function() {
            syncTopDelayedControlsLayout();
        });
        _topDelayedResizeObserver.observe(bodyEl);
    }
}

function _sortTopDelayedItems(items, sortMode) {
    const list = Array.isArray(items) ? items.slice() : [];
    const byEnd = (sortMode === 'end');
    return list.sort(function(a, b) {
        const aMax = Number(a.maxDelay || 0);
        const bMax = Number(b.maxDelay || 0);
        const aEnd = (a.endDelay !== null && a.endDelay !== undefined) ? Number(a.endDelay) : -1;
        const bEnd = (b.endDelay !== null && b.endDelay !== undefined) ? Number(b.endDelay) : -1;
        if (byEnd) {
            if (bEnd !== aEnd) return bEnd - aEnd;
            if (bMax !== aMax) return bMax - aMax;
        } else {
            if (bMax !== aMax) return bMax - aMax;
            if (bEnd !== aEnd) return bEnd - aEnd;
        }
        return String(a.trainNumber || '').localeCompare(String(b.trainNumber || ''));
    });
}

async function loadTopDelayedTrainsForDate(targetDateStr, force = false) {
    const dt = String(targetDateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) return [];

    if (!force && _topDelayedDayCache.has(dt)) {
        return _topDelayedDayCache.get(dt);
    }

    const totalBuckets = Number(DELAY_CONTAINER_COUNT) || 10;
    const bucketNums = [];
    for (let b = 1; b <= totalBuckets; b++) {
        bucketNums.push(b);
    }

    const results = await Promise.all(bucketNums.map(function(bIdx) {
        return pobierzKontenerDnia(dt, bIdx, force === true, { ignoreDisabled: true }).catch(function() {
            return { exists: false, trains: {} };
        });
    }));

    const seenKeys = new Set();
    const collected = [];
    results.forEach(function(res) {
        if (!res || !res.exists || !res.trains || typeof res.trains !== 'object') return;
        Object.keys(res.trains).forEach(function(tid) {
            const raw = res.trains[tid];
            if (!raw || typeof raw !== 'object') return;
            const dedupKey = String(raw.pid || raw.plkId || raw.id || tid).trim();
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            const exp = expandCompactTrainRecord(raw, dt);
            if (!exp || !exp.trainNumber) return;
            const an = analyzeHistoryTrainRun(exp);
            if (!an || an.isFullCancelledRun || an.isFullZkaRun || an.effectiveStatusKey === 'NotStarted') return;

            const rawEnd = (an.effectiveCurDelay !== null && an.effectiveCurDelay !== undefined && !isNaN(Number(an.effectiveCurDelay)))
                ? Math.max(0, Math.trunc(Number(an.effectiveCurDelay)))
                : null;
            const rawMax = (an.effectiveMaxDelay !== null && an.effectiveMaxDelay !== undefined && !isNaN(Number(an.effectiveMaxDelay)))
                ? Math.max(0, Math.trunc(Number(an.effectiveMaxDelay)))
                : 0;
            const effMax = Math.max(rawMax, rawEnd || 0);
            if (effMax <= 0 && (rawEnd === null || rawEnd <= 0)) return;

            const stInfo = STATUS_LABELS[an.effectiveStatusKey] || STATUS_LABELS[exp.status] || { text: exp.status || '', cls: 'badge-info' };
            const rawCatStr = exp.trainCategory ? String(exp.trainCategory).trim() : '';
            collected.push({
                trainNumber: String(exp.trainNumber).trim(),
                altTrainNumber: exp.altTrainNumber ? String(exp.altTrainNumber).trim() : '',
                trainCategory: rawCatStr,
                primaryCategory: _normalizePrimaryTrainCategory(rawCatStr),
                trainName: normalizujNazwePociaguPlk(exp.trainName),
                routeSummary: exp.routeSummary ? String(exp.routeSummary).trim() : '',
                operatingDate: exp.operatingDate || dt,
                isActiveRun: Boolean(an.isActiveRun),
                statusText: stInfo.text,
                statusCls: stInfo.cls,
                maxDelay: effMax,
                endDelay: rawEnd,
                maxDelayStation: an.maxDelayStation || '',
                endDelayStation: an.endDelayStation || ''
            });
        });
    });

    _topDelayedDayCache.set(dt, collected);
    return collected;
}

function buildTopDelayedListHtml(filteredItems, targetDateStr, sortMode, limitCount, totalUnfilteredCount) {
    const safeLimit = DELAY_STATS_ALLOWED_LIMITS.indexOf(Number(limitCount)) !== -1 ? Number(limitCount) : 10;
    const sorted = _sortTopDelayedItems(filteredItems, sortMode).slice(0, safeLimit);
    if (sorted.length === 0) {
        if (totalUnfilteredCount > 0 && _excludedTopDelayedCategories.size > 0) {
            return '\x3Cdiv class="history-cancelled-empty"\x3EBrak pociągów dla wybranych kategorii handlowych (ukryto wszystkie kategorie z dnia ' + escapeHTML(formatPlDateFull(targetDateStr)) + ').' +
                '\x3Cdiv style="margin-top: 10px;"\x3E\x3Cbutton type="button" class="history-delay-cat-reset-btn js-reset-delay-cats-empty"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Erestart_alt\x3C/span\x3E Pokaż wszystkie kategorie\x3C/button\x3E\x3C/div\x3E' +
            '\x3C/div\x3E';
        }
        return '\x3Cdiv class="history-cancelled-empty"\x3EBrak opóźnionych pociągów PKP IC dla dnia ' + escapeHTML(formatPlDateFull(targetDateStr)) + '.\x3C/div\x3E';
    }

    const isEndSort = (sortMode === 'end');
    let html = '';
    for (let i = 0; i < sorted.length; i++) {
        const item = sorted[i];
        const rankNum = i + 1;
        const rankCls = rankNum === 1 ? ' is-top1' : (rankNum === 2 ? ' is-top2' : (rankNum === 3 ? ' is-top3' : ''));
        const catPrefix = item.trainCategory ? (item.trainCategory + ' ') : '';
        const numDisp = (item.altTrainNumber && item.altTrainNumber !== item.trainNumber)
            ? (item.trainNumber + ' / ' + item.altTrainNumber)
            : item.trainNumber;
        const nameDisp = item.trainName ? (' „' + item.trainName + '”') : '';
        const maxValTxt = '+' + item.maxDelay + ' min';
        const maxSevCls = _delayValSeverityClass(item.maxDelay);

        let endValTxt = '—';
        let endSevCls = 'is-ok';
        if (item.endDelay !== null && item.endDelay !== undefined) {
            const pref = item.isActiveRun ? '~' : '';
            endValTxt = item.endDelay > 0 ? (pref + '+' + item.endDelay + ' min') : (pref + '0 min');
            endSevCls = _delayValSeverityClass(item.endDelay);
        }
        const endLblTxt = item.isActiveRun ? 'Bieżące (w trasie)' : 'Stacja końcowa';
        const peakHint = item.maxDelayStation ? ('Maks. na stacji: ' + item.maxDelayStation) : '';
        const endHint = item.endDelayStation ? ((item.isActiveRun ? 'Ostatnia potw.: ' : 'Końcowa: ') + item.endDelayStation) : '';
        const stationsHint = (peakHint && endHint && item.maxDelayStation !== item.endDelayStation)
            ? (peakHint + ' • ' + endHint)
            : (peakHint || endHint);

        html += '\x3Cbutton type="button" class="history-top10-item" data-train="' + escapeHTML(item.trainNumber) + '" data-date="' + escapeHTML(item.operatingDate || targetDateStr) + '" title="Kliknij, aby otworzyć pełny przebieg pociągu"\x3E' +
            '\x3Cspan class="history-top10-rank' + rankCls + '"\x3E#' + rankNum + '\x3C/span\x3E' +
            '\x3Cdiv class="history-top10-main"\x3E' +
                '\x3Cdiv class="history-top10-info"\x3E' +
                    '\x3Cdiv class="history-top10-title-row"\x3E' +
                        '\x3Cspan class="history-top10-train-name"\x3E' + escapeHTML(catPrefix + numDisp + nameDisp) + '\x3C/span\x3E' +
                        (item.statusText ? ('\x3Cspan class="history-badge ' + escapeHTML(item.statusCls) + '" style="font-size:0.7rem; padding:2px 8px;"\x3E' + escapeHTML(item.statusText) + '\x3C/span\x3E') : '') +
                    '\x3C/div\x3E' +
                    (item.routeSummary ? ('\x3Cdiv class="history-top10-route"\x3E' + escapeHTML(item.routeSummary) + '\x3C/div\x3E') : '') +
                    (stationsHint ? ('\x3Cdiv class="history-top10-peak-st"\x3E' + escapeHTML(stationsHint) + '\x3C/div\x3E') : '') +
                '\x3C/div\x3E' +
                '\x3Cdiv class="history-top10-metrics"\x3E' +
                    '\x3Cdiv class="history-top10-metric' + (!isEndSort ? ' is-primary' : '') + '"\x3E' +
                        '\x3Cspan class="history-top10-metric-lbl"\x3EMaks. na trasie\x3C/span\x3E' +
                        '\x3Cspan class="history-top10-metric-val ' + maxSevCls + '"\x3E' + escapeHTML(maxValTxt) + '\x3C/span\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="history-top10-metric' + (isEndSort ? ' is-primary' : '') + '"\x3E' +
                        '\x3Cspan class="history-top10-metric-lbl"\x3E' + escapeHTML(endLblTxt) + '\x3C/span\x3E' +
                        '\x3Cspan class="history-top10-metric-val ' + endSevCls + '"\x3E' + escapeHTML(endValTxt) + '\x3C/span\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm history-top10-chev-row"\x3Echevron_right\x3C/span\x3E' +
        '\x3C/button\x3E';
    }
    return html;
}

function bindTopDelayedClickHandlers(containerEl) {
    if (!containerEl) return;
    containerEl.querySelectorAll('.history-top10-item').forEach(function(btn) {
        btn.addEventListener('click', async function() {
            const t = this.dataset.train || '';
            const d = this.dataset.date || getTodayDateString();
            const trainInput = document.getElementById('historyTrainInput');
            setHistoryDateValue(d);
            if (trainInput) trainInput.value = t;
            setHistorySearchMode('single', false);
            const searchPromise = executeSearch(t, d);
            scrollToHistoryResult();
            await searchPromise;
            scrollToHistoryResult();
        });
    });
}

async function selectTopDelayedDay(dayOffset, force = false, options = {}) {
    const offsetNum = Number(dayOffset);
    if (offsetNum !== 0 && offsetNum !== -1 && offsetNum !== -2) return;
    const silent = Boolean(options && options.silent === true);
    _selectedTopDelayedDayOffset = offsetNum;

    const baseDate = _todaySummaryBaseDate || _loadedStatsDate || getTodayDateString();
    const targetDate = shiftDateString(baseDate, offsetNum);
    const reqId = ++_topDelayedDayReqSeq;

    const tabsWrap = document.getElementById('historyTopDelayedDayTabs');
    const sortWrap = document.getElementById('historyTopDelayedSortTabs');
    const limitWrap = document.getElementById('historyTopDelayedLimitTabs');
    const catWrap = document.getElementById('historyTopDelayedCatWrap');
    const listWrap = document.getElementById('historyTopDelayedListContainer');
    const badgeEl = document.getElementById('historyTopDelayedCountBadge');
    const subEl = document.getElementById('historyTopDelayedSubtitle');
    if (!listWrap) return;

    if (tabsWrap) {
        tabsWrap.querySelectorAll('.history-cancelled-day-btn').forEach(function(btn) {
            const isAct = (Number(btn.dataset.dayOffset) === offsetNum);
            btn.classList.toggle('active', isAct);
            btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
    }
    if (sortWrap) {
        sortWrap.querySelectorAll('.history-top10-sort-btn').forEach(function(btn) {
            const isAct = (btn.dataset.sort === _selectedTopDelayedSort);
            btn.classList.toggle('active', isAct);
            btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
    }
    if (limitWrap) {
        limitWrap.querySelectorAll('.history-top10-limit-btn').forEach(function(btn) {
            const isAct = (Number(btn.dataset.limit) === _selectedTopDelayedLimit);
            btn.classList.toggle('active', isAct);
            btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
    }

    const updateSubtitle = function(shownCount, matchingTotal, rawTotal) {
        if (!subEl) return;
        const sortDesc = _selectedTopDelayedSort === 'end' ? 'opóźnienia na stacji końcowej' : 'maks. opóźnienia na trasie';
        let countDesc = '';
        if (typeof shownCount === 'number' && typeof matchingTotal === 'number') {
            countDesc = ' • Wyświetlono ' + shownCount + ' z ' + matchingTotal;
            if (typeof rawTotal === 'number' && rawTotal > matchingTotal) {
                countDesc += ' (odfiltrowano ' + (rawTotal - matchingTotal) + ')';
            }
        }
        subEl.textContent = 'Data: ' + formatPlDateFull(targetDate) + ' • Sortowanie wg ' + sortDesc + countDesc + ' • Kliknij pociąg po szczegóły.';
    };

    const isCached = (!force && _topDelayedDayCache.has(targetDate));
    if (!silent) {
        updateSubtitle();
    }
    if (!isCached && !silent) {
        if (badgeEl) {
            badgeEl.className = 'history-badge badge-info';
            badgeEl.textContent = '...';
        }
        if (catWrap) {
            catWrap.hidden = true;
            catWrap.innerHTML = '';
        }
        listWrap.innerHTML = '\x3Cdiv class="history-cancelled-empty"\x3EŁadowanie statystyki opóźnień z dnia ' + escapeHTML(formatPlDateFull(targetDate)) + '...\x3C/div\x3E';
    }

    try {
        const allItems = await loadTopDelayedTrainsForDate(targetDate, force);
        if (reqId !== _topDelayedDayReqSeq) return;

        const filteredItems = allItems.filter(function(item) {
            const catKey = item.primaryCategory || _normalizePrimaryTrainCategory(item.trainCategory);
            return !_excludedTopDelayedCategories.has(catKey);
        });

        if (catWrap) {
            const catBarHtml = _buildDelayStatsCategoryBarHtml(allItems);
            if (catBarHtml) {
                catWrap.hidden = false;
                if (catWrap.innerHTML !== catBarHtml) {
                    catWrap.innerHTML = catBarHtml;
                    const catToggleBtn = document.getElementById('historyTopDelayedCatToggleBtn');
                    const catBodyEl = document.getElementById('historyTopDelayedCatBody');
                    if (catToggleBtn && catBodyEl) {
                        catToggleBtn.addEventListener('click', function() {
                            _topDelayedCatsExpanded = !_topDelayedCatsExpanded;
                            catToggleBtn.setAttribute('aria-expanded', _topDelayedCatsExpanded ? 'true' : 'false');
                            catBodyEl.hidden = !_topDelayedCatsExpanded;
                        });
                    }
                    catWrap.querySelectorAll('.history-delay-cat-chip[data-cat-key]').forEach(function(chip) {
                        chip.addEventListener('click', function() {
                            const key = String(this.dataset.catKey || '').trim().toUpperCase();
                            if (!key) return;
                            if (_excludedTopDelayedCategories.has(key)) {
                                _excludedTopDelayedCategories.delete(key);
                            } else {
                                _excludedTopDelayedCategories.add(key);
                            }
                            _saveExcludedCategories();
                            selectTopDelayedDay(_selectedTopDelayedDayOffset, false);
                        });
                    });
                    const resetBtn = document.getElementById('historyTopDelayedResetCatsBtn');
                    if (resetBtn) {
                        resetBtn.addEventListener('click', function() {
                            _excludedTopDelayedCategories.clear();
                            _saveExcludedCategories();
                            selectTopDelayedDay(_selectedTopDelayedDayOffset, false);
                        });
                    }
                }
            } else {
                catWrap.hidden = true;
                if (catWrap.innerHTML !== '') catWrap.innerHTML = '';
            }
        }

        const shownCount = Math.min(_selectedTopDelayedLimit, filteredItems.length);
        if (badgeEl) {
            badgeEl.className = 'history-badge ' + (shownCount > 0 ? 'badge-warn' : 'badge-ok');
            badgeEl.textContent = shownCount > 0 ? ('Top ' + shownCount) : '0 poc.';
        }
        updateSubtitle(shownCount, filteredItems.length, allItems.length);
        const nextListHtml = buildTopDelayedListHtml(filteredItems, targetDate, _selectedTopDelayedSort, _selectedTopDelayedLimit, allItems.length);
        if (listWrap.innerHTML !== nextListHtml) {
            listWrap.innerHTML = nextListHtml;
            bindTopDelayedClickHandlers(listWrap);
            const emptyResetBtn = listWrap.querySelector('.js-reset-delay-cats-empty');
            if (emptyResetBtn) {
                emptyResetBtn.addEventListener('click', function() {
                    _excludedTopDelayedCategories.clear();
                    _saveExcludedCategories();
                    selectTopDelayedDay(_selectedTopDelayedDayOffset, false);
                });
            }
        }
    } catch (err) {
        if (reqId !== _topDelayedDayReqSeq) return;
        console.warn('[History] Błąd ładowania statystyki opóźnień dla dnia ' + targetDate + ':', err);
        if (!silent) {
            if (badgeEl) {
                badgeEl.className = 'history-badge badge-bad';
                badgeEl.textContent = 'Błąd';
            }
            listWrap.innerHTML = '\x3Cdiv class="history-cancelled-empty"\x3ENie udało się pobrać statystyki opóźnień dla dnia ' + escapeHTML(formatPlDateFull(targetDate)) + '.\x3C/div\x3E';
        }
    }
}

function toggleTopDelayedPanel(forceState) {
    const toggleBtn = document.getElementById('historyTopDelayedToggleBtn');
    const bodyEl = document.getElementById('historyTopDelayedBody');
    if (!toggleBtn || !bodyEl) return;

    const nextExpanded = (typeof forceState === 'boolean') ? forceState : !_topDelayedExpanded;
    _topDelayedExpanded = nextExpanded;
    toggleBtn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
    bodyEl.hidden = !nextExpanded;

    if (nextExpanded) {
        syncTopDelayedControlsLayout();
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(syncTopDelayedControlsLayout);
        }
        selectTopDelayedDay(_selectedTopDelayedDayOffset, false);
    }
}

function _formatTotalDelayDuration(totalMin) {
    const m = Math.max(0, Math.round(Number(totalMin) || 0));
    if (m === 0) return '0 min';
    const h = Math.floor(m / 60);
    const rem = m % 60;
    if (h === 0) return rem + ' min';
    return rem > 0 ? (h + ' h ' + rem + ' min') : (h + ' h');
}

function _getCurrentWarsawCutoffHHMM() {
    const refDate = _todaySummaryGeneratedAt ? new Date(_todaySummaryGeneratedAt) : new Date();
    const d = isNaN(refDate.getTime()) ? new Date() : refDate;
    try {
        const parts = new Intl.DateTimeFormat('pl-PL', {
            timeZone: 'Europe/Warsaw',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).formatToParts(d);
        const hh = (parts.find(function(p) { return p.type === 'hour'; }) || {}).value || '00';
        const mm = (parts.find(function(p) { return p.type === 'minute'; }) || {}).value || '00';
        return hh + ':' + mm;
    } catch (e) {
        return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }
}

function _computeDelayMetricsFromContainers(results, dateStr, nowMs) {
    const seenKeys = new Set();
    const delayedValues = [];
    let evaluatedCount = 0;
    let totalDelayMinutes = 0;
    let delayedSum = 0;

    results.forEach(function(res) {
        if (!res || !res.exists || !res.trains || typeof res.trains !== 'object') return;
        Object.keys(res.trains).forEach(function(tid) {
            const t = res.trains[tid];
            if (!t || typeof t !== 'object') return;
            if (_isCompactFullZkaTrain(t)) return;
            const dedupKey = String(t.pid || t.plkId || t.id || tid).trim();
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            const sc = _resolveCompactEffectiveStatus(t, dateStr, nowMs);
            if (sc !== 'P' && sc !== 'InProgress' && sc !== 'C' && sc !== 'Completed' && sc !== 'Terminated' && sc !== 'Finished' && sc !== 'Q' && sc !== 'PartialCancelled' && sc !== 'Partial_Cancelled') {
                return;
            }
            evaluatedCount++;
            const d = _extractCompactCurrentDelay(t);
            if (d > 0) totalDelayMinutes += d;
            if (d > 5) {
                delayedValues.push(d);
                delayedSum += d;
            }
        });
    });

    delayedValues.sort(function(a, b) { return a - b; });
    const delayedCount = delayedValues.length;
    const avgDelayedMin = delayedCount > 0 ? Math.round(delayedSum / delayedCount) : 0;
    let medianDelayedMin = 0;
    if (delayedCount > 0) {
        const mid = Math.floor(delayedCount / 2);
        medianDelayedMin = (delayedCount % 2 === 1)
            ? delayedValues[mid]
            : Math.round((delayedValues[mid - 1] + delayedValues[mid]) / 2);
    }

    return {
        evaluatedCount: evaluatedCount,
        delayedCount: delayedCount,
        avgDelayedMin: avgDelayedMin,
        medianDelayedMin: medianDelayedMin,
        totalDelayMinutes: totalDelayMinutes
    };
}

function _computeSameTimeCutoffTiers(results, prevDateStr, cutoffHHMM) {
    const cutoffMs = _parseCompactStampMs(prevDateStr + ' ' + cutoffHHMM);
    if (cutoffMs === null) return null;

    const seenKeys = new Set();
    const tiers = _createEmptyDelayTiers();
    const delayedValues = [];
    let evaluatedCount = 0;
    let totalDelayMinutes = 0;
    let delayedSum = 0;

    results.forEach(function(res) {
        if (!res || !res.exists || !res.trains || typeof res.trains !== 'object') return;
        Object.keys(res.trains).forEach(function(tid) {
            const t = res.trains[tid];
            if (!t || typeof t !== 'object') return;
            if (_isCompactFullZkaTrain(t)) return;
            const dedupKey = String(t.pid || t.plkId || t.id || tid).trim();
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            const rawSc = String((t.sc || t.statusCode || t.status) || 'S').trim();
            if (rawSc === 'X' || rawSc === 'Cancelled' || rawSc === 'S' || rawSc === 'NotStarted') return;

            const sts = Array.isArray(t.st) ? t.st : (Array.isArray(t.s) ? t.s : (Array.isArray(t.stations) ? t.stations : []));
            let delayAtCutoff = null;

            if (sts.length > 0) {
                const first = sts[0];
                const last = sts[sts.length - 1];
                const firstMs = _parseCompactStampMs(
                    (first && (first.pd || first.pa || first.ad || first.aa || first.plannedDeparture || first.plannedArrival)) || ''
                );
                if (firstMs !== null && firstMs > cutoffMs) {
                    return; // Pociąg wczoraj o tej godzinie jeszcze nie ruszył
                }
                const lastMs = _parseCompactStampMs(
                    (last && (last.aa || last.ad || last.pa || last.pd || last.actualArrival || last.plannedArrival)) || ''
                );
                if (lastMs !== null && lastMs <= cutoffMs) {
                    delayAtCutoff = _extractCompactCurrentDelay(t);
                } else {
                    for (let i = sts.length - 1; i >= 0; i--) {
                        const s = sts[i];
                        if (!s) continue;
                        const stMs = _parseCompactStampMs(s.aa || s.ad || s.pa || s.pd || s.actualArrival || s.plannedArrival || '');
                        if (stMs !== null && stMs <= cutoffMs) {
                            const rawD = (s.adm !== undefined && s.adm !== null && s.adm !== '')
                                ? s.adm
                                : ((s.ddm !== undefined && s.ddm !== null && s.ddm !== '') ? s.ddm : null);
                            if (rawD !== null) {
                                const dn = Number(rawD);
                                delayAtCutoff = (isNaN(dn) || dn <= 0) ? 0 : Math.trunc(dn);
                                break;
                            }
                        }
                    }
                    if (delayAtCutoff === null) {
                        delayAtCutoff = _extractCompactCurrentDelay(t);
                    }
                }
            } else {
                delayAtCutoff = _extractCompactCurrentDelay(t);
            }

            evaluatedCount++;
            _incrementDelayTier(tiers, delayAtCutoff);
            if (delayAtCutoff > 0) totalDelayMinutes += delayAtCutoff;
            if (delayAtCutoff > 5) {
                delayedValues.push(delayAtCutoff);
                delayedSum += delayAtCutoff;
            }
        });
    });

    delayedValues.sort(function(a, b) { return a - b; });
    const delayedCount = delayedValues.length;
    const avgDelayedMin = delayedCount > 0 ? Math.round(delayedSum / delayedCount) : 0;
    let medianDelayedMin = 0;
    if (delayedCount > 0) {
        const mid = Math.floor(delayedCount / 2);
        medianDelayedMin = (delayedCount % 2 === 1)
            ? delayedValues[mid]
            : Math.round((delayedValues[mid - 1] + delayedValues[mid]) / 2);
    }

    return {
        date: prevDateStr,
        delayTiers: tiers,
        delayMetrics: {
            evaluatedCount: evaluatedCount,
            delayedCount: delayedCount,
            avgDelayedMin: avgDelayedMin,
            medianDelayedMin: medianDelayedMin,
            totalDelayMinutes: totalDelayMinutes
        },
        cutoffLabel: 'do ' + cutoffHHMM
    };
}

async function _fetchAllDayContainers(dt, force = false) {
    const totalBuckets = Number(DELAY_CONTAINER_COUNT) || 10;
    const bucketNums = [];
    for (let b = 1; b <= totalBuckets; b++) {
        bucketNums.push(b);
    }
    return Promise.all(bucketNums.map(function(bIdx) {
        return pobierzKontenerDnia(dt, bIdx, force === true, { ignoreDisabled: true }).catch(function() {
            return { exists: false, trains: {} };
        });
    }));
}

function _aggregateDailyStatsFromContainers(results, dt, nowMs) {
    const seenKeys = new Set();
    const delayTiers = _createEmptyDelayTiers();
    const stats = {
        date: dt,
        totalTrains: 0,
        inProgress: 0,
        completed: 0,
        notStarted: 0,
        cancelled: 0,
        partialCancelled: 0,
        fromSchedulePlan: false,
        delayTiers: delayTiers,
        delayTiersSource: 'live_fallback'
    };
    const evalMs = nowMs || Date.now();
    (results || []).forEach(function(res) {
        if (!res || !res.exists || !res.trains || typeof res.trains !== 'object') return;
        Object.keys(res.trains).forEach(function(tid) {
            const t = res.trains[tid];
            if (!t || typeof t !== 'object') return;
            if (_isCompactFullZkaTrain(t)) return;
            const dedupKey = String(t.pid || t.plkId || t.id || tid).trim();
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            stats.totalTrains++;
            const sc = _resolveCompactEffectiveStatus(t, dt, evalMs);
            let includeInDelayTiers = false;
            if (sc === 'P' || sc === 'InProgress') {
                stats.inProgress++;
                includeInDelayTiers = true;
            } else if (sc === 'C' || sc === 'Completed' || sc === 'Terminated' || sc === 'Finished') {
                stats.completed++;
                includeInDelayTiers = true;
            } else if (sc === 'S' || sc === 'NotStarted') {
                stats.notStarted++;
            } else if (sc === 'X' || sc === 'Cancelled') {
                stats.cancelled++;
            } else if (sc === 'Q' || sc === 'PartialCancelled' || sc === 'Partial_Cancelled') {
                stats.partialCancelled++;
                includeInDelayTiers = true;
            }
            if (includeInDelayTiers) {
                _incrementDelayTier(delayTiers, _extractCompactCurrentDelay(t));
            }
        });
    });
    return stats.totalTrains > 0 ? stats : null;
}

async function _enrichDailyStatsView(targetDate, isToday, reqId, force = false) {
    const gridWrap = document.getElementById('historyDailyStatsGridWrap');
    if (!gridWrap) return;

    const prevDate = shiftDateString(targetDate, -1);
    const cutoffHHMM = isToday ? _getCurrentWarsawCutoffHHMM() : '';
    const cutoffBucket = isToday ? (prevDate + '_' + cutoffHHMM.slice(0, 4)) : '';

    const needMetrics = force || !_dailyDelayMetricsCache.has(targetDate);
    const needPrevCutoff = isToday && prevDate && (force || !_prevCutoffCache.has(cutoffBucket));
    const cachedPrevStatsInitially = isToday ? null : _getPrevDayStatsFromCache(targetDate);
    const needPrevFullBundle = !isToday && Boolean(prevDate) && (force || !_dailyDelayMetricsCache.has(prevDate) || !cachedPrevStatsInitially);

    try {
        const tasks = [];
        tasks.push(needMetrics
            ? _fetchAllDayContainers(targetDate, force).then(function(res) {
                const m = _computeDelayMetricsFromContainers(res, targetDate, Date.now());
                _dailyDelayMetricsCache.set(targetDate, m);
                return m;
            })
            : Promise.resolve(_dailyDelayMetricsCache.get(targetDate)));

        tasks.push(isToday
            ? (needPrevCutoff
                ? _fetchAllDayContainers(prevDate, false).then(function(res) {
                    const c = _computeSameTimeCutoffTiers(res, prevDate, cutoffHHMM);
                    if (c) _prevCutoffCache.set(cutoffBucket, c);
                    return c;
                })
                : Promise.resolve(_prevCutoffCache.get(cutoffBucket) || null))
            : Promise.resolve(cachedPrevStatsInitially));

        tasks.push(isToday
            ? Promise.resolve(null)
            : (needPrevFullBundle
                ? _fetchAllDayContainers(prevDate, false).then(function(res) {
                    const nowEval = Date.now();
                    const pm = _computeDelayMetricsFromContainers(res, prevDate, nowEval);
                    _dailyDelayMetricsCache.set(prevDate, pm);
                    let ps = _getPrevDayStatsFromCache(targetDate);
                    if (!ps) {
                        ps = _aggregateDailyStatsFromContainers(res, prevDate, nowEval);
                        if (ps) _dailyStatsDayCache.set(prevDate, ps);
                    }
                    return { metrics: pm, stats: ps };
                })
                : Promise.resolve({
                    metrics: prevDate ? (_dailyDelayMetricsCache.get(prevDate) || null) : null,
                    stats: cachedPrevStatsInitially
                })));

        const [metrics, prevTodayCmp, prevHistBundle] = await Promise.all(tasks);
        if (reqId !== _dailyStatsDayReqSeq) return;
        const curStats = _dailyStatsDayCache.get(targetDate);
        if (!curStats) return;
        const prevForCmp = isToday ? prevTodayCmp : ((prevHistBundle && prevHistBundle.stats) ? prevHistBundle.stats : cachedPrevStatsInitially);
        const resolvedPrevMetrics = isToday
            ? ((prevForCmp && prevForCmp.delayMetrics) ? prevForCmp.delayMetrics : null)
            : ((prevHistBundle && prevHistBundle.metrics) ? prevHistBundle.metrics : null);
        const nextGridHtml = _buildDailyStatsGridHtml(curStats, prevForCmp, metrics, isToday, resolvedPrevMetrics);
        if (gridWrap.innerHTML !== nextGridHtml) {
            gridWrap.innerHTML = nextGridHtml;
        }
    } catch (err) {
        console.warn('[History] Błąd wzbogacania statystyk dobowych:', err);
    }
}

function _buildSummaryMetricTrendBadgeHtml(curVal, prevVal, unitMode, prevDateStr, cutoffLabel, curEvaluated, prevEvaluated) {
    if (curVal === null || curVal === undefined || prevVal === null || prevVal === undefined) return '';
    if (isNaN(Number(curVal)) || isNaN(Number(prevVal))) return '';
    if (Number(curEvaluated || 0) < 15 || Number(prevEvaluated || 0) < 15) return '';

    const c = Math.round(Number(curVal));
    const p = Math.round(Number(prevVal));
    const diff = c - p;
    const prevLbl = (prevDateStr ? formatPlDateFull(prevDateStr) : 'dzień poprzedni') + (cutoffLabel ? (' (' + cutoffLabel + ')') : '');
    const isDuration = (unitMode === 'duration');
    const curDisp = isDuration ? _formatTotalDelayDuration(c) : (c + ' min');
    const prevDisp = isDuration ? _formatTotalDelayDuration(p) : (p + ' min');

    if (diff === 0) {
        const flatTitle = 'Bez zmian względem ' + prevLbl + ': ' + curDisp + ' vs ' + prevDisp + ' (0 min)';
        return ' \x3Cspan class="history-tier-trend is-flat" title="' + escapeHTML(flatTitle) + '"\x3E0 min\x3C/span\x3E';
    }
    const isUp = diff > 0;
    const cls = isUp ? 'is-bad' : 'is-good';
    const arrow = isUp ? '▲' : '▼';
    const absDiff = Math.abs(diff);
    const absDiffDisp = isDuration ? _formatTotalDelayDuration(absDiff) : (absDiff + ' min');
    const sign = isUp ? '+' : '-';
    const signed = sign + absDiffDisp;
    const extraMinTip = (isDuration && absDiff >= 60) ? (' / ' + sign + absDiff.toLocaleString('pl-PL') + ' min') : '';
    const tip = 'Tendencja względem ' + prevLbl + ': ' + curDisp + ' vs ' + prevDisp + ' (' + signed + extraMinTip + ')';
    return ' \x3Cspan class="history-tier-trend ' + cls + '" title="' + escapeHTML(tip) + '"\x3E' + arrow + ' ' + escapeHTML(signed) + '\x3C/span\x3E';
}

function _buildTierTrendBadgeHtml(curCount, curTotal, prevCount, prevTotal, isPositiveGood, prevDateStr, cutoffLabel) {
    if (!curTotal || curTotal < 15 || !prevTotal || prevTotal < 15) return '';
    const curPct = Math.round((Number(curCount || 0) / curTotal) * 100);
    const prevPct = Math.round((Number(prevCount || 0) / prevTotal) * 100);
    const diff = curPct - prevPct;
    const prevLbl = (prevDateStr ? formatPlDateFull(prevDateStr) : 'dzień poprzedni') + (cutoffLabel ? (' (' + cutoffLabel + ')') : '');
    if (diff === 0) {
        const flatTitle = 'Bez zmian względem ' + prevLbl + ': ' + curPct + '% vs ' + prevPct + '% (0 p.p.)';
        return ' \x3Cspan class="history-tier-trend is-flat" title="' + escapeHTML(flatTitle) + '"\x3E0 p.p.\x3C/span\x3E';
    }
    const isUp = diff > 0;
    const isGood = isUp ? Boolean(isPositiveGood) : !Boolean(isPositiveGood);
    const cls = isGood ? 'is-good' : 'is-bad';
    const arrow = isUp ? '▲' : '▼';
    const signed = (isUp ? '+' : '') + diff + ' p.p.';
    const tip = 'Tendencja względem ' + prevLbl + ': ' + curPct + '% vs ' + prevPct + '% (' + signed + ')';
    return ' \x3Cspan class="history-tier-trend ' + cls + '" title="' + escapeHTML(tip) + '"\x3E' + arrow + ' ' + signed + '\x3C/span\x3E';
}

function _buildDailyStatsGridHtml(icStats, prevStats, extraMetrics = null, isToday = false, prevExtraMetrics = null) {
    if (!icStats) {
        return '\x3Cdiv class="history-cancelled-empty"\x3EBrak zapisanych statystyk dobowych dla wybranego dnia.\x3C/div\x3E';
    }
    let out = '\x3Cdiv class="history-net-stats-grid"\x3E' +
            '\x3Cdiv class="history-net-stat is-total" title="Łączna liczba kolejowych połączeń PKP IC w dobie (bez całodziennych autobusów ZKA)"\x3E\x3Cspan class="history-net-stat-lbl"\x3EWszystkie (doba)\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + Number(icStats.totalTrains || 0) + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-net-stat is-info"\x3E\x3Cspan class="history-net-stat-lbl"\x3EW trasie\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + Number(icStats.inProgress || 0) + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-net-stat is-ok"\x3E\x3Cspan class="history-net-stat-lbl"\x3EZakończone\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + Number(icStats.completed || 0) + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-net-stat is-planned"\x3E\x3Cspan class="history-net-stat-lbl"\x3EPlanowane\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + Number(icStats.notStarted || 0) + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-net-stat is-bad is-jumpable" data-jump-cancelled="1" title="Kliknij, aby przejść do listy odwołanych pociągów"\x3E\x3Cspan class="history-net-stat-lbl"\x3EOdwołane (X)\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + Number(icStats.cancelled || 0) + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3Cdiv class="history-net-stat is-warn is-jumpable" data-jump-cancelled="1" title="Kliknij, aby przejść do listy odwołanych i częściowo odwołanych pociągów"\x3E\x3Cspan class="history-net-stat-lbl"\x3ECzęśc. odwoł. (Q)\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + Number(icStats.partialCancelled || 0) + '\x3C/span\x3E\x3C/div\x3E' +
        '\x3C/div\x3E';
    const dt = _normalizeDelayTiers(icStats.delayTiers);
    if (dt) {
        const dtTotal = dt.le5 + dt.d6_15 + dt.d16_30 + dt.d31_59 + dt.d60_119 + dt.ge120;
        // Dla "Dziś" porównujemy wyłącznie po załadowaniu wczorajszego odcięcia "do tej samej godziny", aby nie mylić rano z całą wczorajszą dobą
        const validPrev = (isToday && (!prevStats || !prevStats.cutoffLabel)) ? null : prevStats;
        const prevDt = (validPrev && validPrev.delayTiers) ? _normalizeDelayTiers(validPrev.delayTiers) : null;
        const prevTotal = prevDt ? (prevDt.le5 + prevDt.d6_15 + prevDt.d16_30 + prevDt.d31_59 + prevDt.d60_119 + prevDt.ge120) : 0;
        const prevDateStr = (validPrev && validPrev.date) ? String(validPrev.date) : '';
        const cutoffLabel = (validPrev && validPrev.cutoffLabel) ? String(validPrev.cutoffLabel) : (prevDateStr ? 'cała doba' : '');

        let cmpPillHtml = '';
        if (prevDt && prevTotal >= 15 && dtTotal >= 15 && prevDateStr) {
            const shortPrev = prevDateStr.slice(8, 10) + '.' + prevDateStr.slice(5, 7);
            const cmpTxt = validPrev.cutoffLabel ? ('vs ' + shortPrev + ' ' + validPrev.cutoffLabel) : ('vs ' + shortPrev + ' (cała doba)');
            cmpPillHtml = '\x3Cspan class="history-net-stats-cmp-pill" title="Porównanie udziałów procentowych (w punktach procentowych p.p.) względem dnia poprzedniego"\x3E' + escapeHTML(cmpTxt) + '\x3C/span\x3E';
        }

        const segDefs = [
            { cls: 'is-tier-ok', lbl: '≤ 5 min', val: dt.le5 },
            { cls: 'is-tier-low', lbl: '6–15 min', val: dt.d6_15 },
            { cls: 'is-tier-mod-lo', lbl: '16–30 min', val: dt.d16_30 },
            { cls: 'is-tier-mod-hi', lbl: '31–59 min', val: dt.d31_59 },
            { cls: 'is-tier-high', lbl: '60–119 min', val: dt.d60_119 },
            { cls: 'is-tier-severe', lbl: '120+ min', val: dt.ge120 }
        ];
        const stackedBarHtml = dtTotal > 0
            ? ('\x3Cdiv class="history-delay-stacked-bar" role="img" aria-label="Proporcje opóźnień"\x3E' +
                segDefs.filter(function(s) { return s.val > 0; }).map(function(s) {
                    const wPct = ((s.val / dtTotal) * 100).toFixed(2);
                    const tip = s.lbl + ': ' + s.val + ' (' + _formatTierShare(s.val, dtTotal) + ')';
                    return '\x3Cdiv class="history-delay-stacked-seg ' + s.cls + '" style="width:' + wPct + '%;" title="' + escapeHTML(tip) + '"\x3E\x3C/div\x3E';
                }).join('') +
            '\x3C/div\x3E')
            : '';

        out += '\x3Cdiv class="history-net-stats-subhdr"\x3E' +
                '\x3Cspan class="history-net-stats-subhdr-title"\x3E\x3Cspan class="material-symbols-outlined"\x3Eschedule\x3C/span\x3ERozkład opóźnień (aktualne / końcowe)\x3C/span\x3E' +
                '\x3Cspan class="history-net-stats-subhdr-right"\x3E' + cmpPillHtml + '\x3Cspan\x3EŁącznie (' + dtTotal + ')\x3C/span\x3E\x3C/span\x3E' +
            '\x3C/div\x3E' +
            stackedBarHtml +
            '\x3Cdiv class="history-net-stats-grid"\x3E' +
                '\x3Cdiv class="history-net-stat is-tier-ok" title="Pociągi w trasie, zakończone lub częściowo odwołane (Q) z opóźnieniem aktualnym lub końcowym do 5 min (bez planowanych, ZKA i odwołanych X)"\x3E\x3Cspan class="history-net-stat-lbl"\x3E≤ 5 min\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + dt.le5 + '\x3C/span\x3E\x3Cspan class="history-net-stat-sub"\x3E\x3Cspan\x3E' + _formatTierShare(dt.le5, dtTotal) + '\x3C/span\x3E' + _buildTierTrendBadgeHtml(dt.le5, dtTotal, prevDt ? prevDt.le5 : 0, prevTotal, true, prevDateStr, cutoffLabel) + '\x3C/span\x3E\x3C/div\x3E' +
                '\x3Cdiv class="history-net-stat is-tier-low" title="Pociągi z opóźnieniem aktualnym lub końcowym 6–15 min"\x3E\x3Cspan class="history-net-stat-lbl"\x3E6–15 min\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + dt.d6_15 + '\x3C/span\x3E\x3Cspan class="history-net-stat-sub"\x3E\x3Cspan\x3E' + _formatTierShare(dt.d6_15, dtTotal) + '\x3C/span\x3E' + _buildTierTrendBadgeHtml(dt.d6_15, dtTotal, prevDt ? prevDt.d6_15 : 0, prevTotal, false, prevDateStr, cutoffLabel) + '\x3C/span\x3E\x3C/div\x3E' +
                '\x3Cdiv class="history-net-stat is-tier-mod-lo" title="Pociągi z opóźnieniem aktualnym lub końcowym 16–30 min"\x3E\x3Cspan class="history-net-stat-lbl"\x3E16–30 min\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + dt.d16_30 + '\x3C/span\x3E\x3Cspan class="history-net-stat-sub"\x3E\x3Cspan\x3E' + _formatTierShare(dt.d16_30, dtTotal) + '\x3C/span\x3E' + _buildTierTrendBadgeHtml(dt.d16_30, dtTotal, prevDt ? prevDt.d16_30 : 0, prevTotal, false, prevDateStr, cutoffLabel) + '\x3C/span\x3E\x3C/div\x3E' +
                '\x3Cdiv class="history-net-stat is-tier-mod-hi" title="Pociągi z opóźnieniem aktualnym lub końcowym 31–59 min"\x3E\x3Cspan class="history-net-stat-lbl"\x3E31–59 min\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + dt.d31_59 + '\x3C/span\x3E\x3Cspan class="history-net-stat-sub"\x3E\x3Cspan\x3E' + _formatTierShare(dt.d31_59, dtTotal) + '\x3C/span\x3E' + _buildTierTrendBadgeHtml(dt.d31_59, dtTotal, prevDt ? prevDt.d31_59 : 0, prevTotal, false, prevDateStr, cutoffLabel) + '\x3C/span\x3E\x3C/div\x3E' +
                '\x3Cdiv class="history-net-stat is-tier-high" title="Pociągi z opóźnieniem aktualnym lub końcowym 60–119 min (I próg zwrotu 25%)"\x3E\x3Cspan class="history-net-stat-lbl"\x3E60–119 min\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + dt.d60_119 + '\x3C/span\x3E\x3Cspan class="history-net-stat-sub"\x3E\x3Cspan\x3E' + _formatTierShare(dt.d60_119, dtTotal) + '\x3C/span\x3E' + _buildTierTrendBadgeHtml(dt.d60_119, dtTotal, prevDt ? prevDt.d60_119 : 0, prevTotal, false, prevDateStr, cutoffLabel) + '\x3C/span\x3E\x3C/div\x3E' +
                '\x3Cdiv class="history-net-stat is-tier-severe" title="Pociągi z opóźnieniem aktualnym lub końcowym 120 min i więcej (II próg zwrotu 50%)"\x3E\x3Cspan class="history-net-stat-lbl"\x3E120+ min\x3C/span\x3E\x3Cspan class="history-net-stat-val"\x3E' + dt.ge120 + '\x3C/span\x3E\x3Cspan class="history-net-stat-sub"\x3E\x3Cspan\x3E' + _formatTierShare(dt.ge120, dtTotal) + '\x3C/span\x3E' + _buildTierTrendBadgeHtml(dt.ge120, dtTotal, prevDt ? prevDt.ge120 : 0, prevTotal, false, prevDateStr, cutoffLabel) + '\x3C/span\x3E\x3C/div\x3E' +
            '\x3C/div\x3E';

        if (extraMetrics) {
            const avgTxt = extraMetrics.delayedCount > 0 ? (extraMetrics.avgDelayedMin + ' min') : '0 min';
            const medTxt = extraMetrics.delayedCount > 0 ? (extraMetrics.medianDelayedMin + ' min') : '0 min';
            const totTxt = _formatTotalDelayDuration(extraMetrics.totalDelayMinutes);
            const totMinFormatted = Number(extraMetrics.totalDelayMinutes || 0).toLocaleString('pl-PL') + ' min w sieci';
            const prevMetrics = prevExtraMetrics || (validPrev && validPrev.delayMetrics ? validPrev.delayMetrics : null);
            const metricsPrevDate = prevDateStr || (icStats && icStats.date ? shiftDateString(icStats.date, -1) : '');
            const metricsCutoffLabel = (validPrev && validPrev.cutoffLabel) ? String(validPrev.cutoffLabel) : (metricsPrevDate ? 'cała doba' : '');
            const curEvalCount = (extraMetrics.evaluatedCount !== undefined) ? extraMetrics.evaluatedCount : dtTotal;
            const prevEvalCount = prevMetrics ? ((prevMetrics.evaluatedCount !== undefined) ? prevMetrics.evaluatedCount : prevTotal) : 0;
            const allowMetricCmp = Boolean(prevMetrics && (!isToday || (validPrev && validPrev.cutoffLabel)));
            const avgTrendHtml = allowMetricCmp
                ? _buildSummaryMetricTrendBadgeHtml(extraMetrics.avgDelayedMin, prevMetrics.avgDelayedMin, 'minutes', metricsPrevDate, metricsCutoffLabel, curEvalCount, prevEvalCount)
                : '';
            const medTrendHtml = allowMetricCmp
                ? _buildSummaryMetricTrendBadgeHtml(extraMetrics.medianDelayedMin, prevMetrics.medianDelayedMin, 'minutes', metricsPrevDate, metricsCutoffLabel, curEvalCount, prevEvalCount)
                : '';
            const totTrendHtml = allowMetricCmp
                ? _buildSummaryMetricTrendBadgeHtml(extraMetrics.totalDelayMinutes, prevMetrics.totalDelayMinutes, 'duration', metricsPrevDate, metricsCutoffLabel, curEvalCount, prevEvalCount)
                : '';
            out += '\x3Cdiv class="history-delay-summary-strip"\x3E' +
                '\x3Cdiv class="history-delay-summary-item" title="Średnie opóźnienie obliczone dla pociągów opóźnionych powyżej 5 min"\x3E' +
                    '\x3Cspan class="history-delay-summary-lbl"\x3EŚrednie opóźn. (' + '&' + 'gt;5m)\x3C/span\x3E' +
                    '\x3Cspan class="history-delay-summary-val"\x3E' + escapeHTML(avgTxt) + '\x3C/span\x3E' +
                    '\x3Cspan class="history-delay-summary-sub"\x3E\x3Cspan\x3Edla ' + extraMetrics.delayedCount + ' opóźnionych\x3C/span\x3E' + avgTrendHtml + '\x3C/span\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="history-delay-summary-item" title="Mediana opóźnień powyżej 5 min — połowa opóźnionych pociągów mieści się poniżej tej wartości"\x3E' +
                    '\x3Cspan class="history-delay-summary-lbl"\x3EMediana (' + '&' + 'gt;5m)\x3C/span\x3E' +
                    '\x3Cspan class="history-delay-summary-val"\x3E' + escapeHTML(medTxt) + '\x3C/span\x3E' +
                    '\x3Cspan class="history-delay-summary-sub"\x3E\x3Cspan\x3Epołowa ≤ ' + escapeHTML(medTxt) + '\x3C/span\x3E' + medTrendHtml + '\x3C/span\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="history-delay-summary-item is-wide" title="Łączna suma minut opóźnień (aktualnych/końcowych) wszystkich pociągów PKP IC w dobie"\x3E' +
                    '\x3Cspan class="history-delay-summary-lbl"\x3EŁączny czas opóźnień\x3C/span\x3E' +
                    '\x3Cspan class="history-delay-summary-val"\x3E' + escapeHTML(totTxt) + '\x3C/span\x3E' +
                    '\x3Cspan class="history-delay-summary-sub"\x3E\x3Cspan\x3E' + escapeHTML(totMinFormatted) + '\x3C/span\x3E' + totTrendHtml + '\x3C/span\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E';
        }
    }
    return out;
}

function _getPrevDayStatsFromCache(targetDate) {
    const prevDate = shiftDateString(targetDate, -1);
    if (!prevDate) return null;
    if (_dailyStatsDayCache.has(prevDate)) {
        return _dailyStatsDayCache.get(prevDate);
    }
    if (_todaySummaryDailyStatsByDate && _todaySummaryDailyStatsByDate[prevDate]) {
        const parsed = _normalizeSummaryDailyStatsEntry(_todaySummaryDailyStatsByDate[prevDate], prevDate);
        if (parsed) {
            _dailyStatsDayCache.set(prevDate, parsed);
            return parsed;
        }
    }
    return null;
}

function _formatShortCalDate(isoDate, baseDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
    const ddmm = isoDate.slice(8, 10) + '.' + isoDate.slice(5, 7);
    const refYear = (baseDate && baseDate.length >= 4) ? baseDate.slice(0, 4) : getTodayDateString().slice(0, 4);
    return (isoDate.slice(0, 4) !== refYear) ? (ddmm + '.' + isoDate.slice(2, 4)) : ddmm;
}

function _resolveOverviewDaySelection(selection, baseDate) {
    const refDate = (baseDate && /^\d{4}-\d{2}-\d{2}$/.test(baseDate)) ? baseDate : getTodayDateString();
    if (typeof selection === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(selection.trim())) {
        const chosen = selection.trim();
        if (chosen > refDate) return null;
        if (chosen === refDate) {
            return { targetDate: refDate, offsetNum: 0, customDate: '', isToday: true };
        }
        if (chosen === shiftDateString(refDate, -1)) {
            return { targetDate: chosen, offsetNum: -1, customDate: '', isToday: false };
        }
        return { targetDate: chosen, offsetNum: null, customDate: chosen, isToday: false };
    }
    const offsetNum = Number(selection);
    if (offsetNum === 0 || offsetNum === -1) {
        return {
            targetDate: shiftDateString(refDate, offsetNum),
            offsetNum: offsetNum,
            customDate: '',
            isToday: (offsetNum === 0)
        };
    }
    if (offsetNum === -2) {
        const dt2 = shiftDateString(refDate, -2);
        return { targetDate: dt2, offsetNum: null, customDate: dt2, isToday: false };
    }
    return null;
}

function _buildCardCalTabButtonHtml(btnId, targetKind, customDate, baseDate, titlePrefix) {
    const isCustom = Boolean(customDate && /^\d{4}-\d{2}-\d{2}$/.test(customDate));
    const shortTxt = isCustom ? _formatShortCalDate(customDate, baseDate) : '';
    const btnTitle = isCustom
        ? (titlePrefix + formatPlDateFull(customDate) + ' (kliknij, aby zmienić dzień)')
        : 'Wybierz dowolny dzień z kalendarza';
    return '\x3Cbutton type="button" id="' + btnId + '" class="history-cancelled-day-btn history-cal-tab-btn' + (isCustom ? ' active' : '') + '" data-cal-target="' + targetKind + '" aria-haspopup="dialog" aria-expanded="false" aria-controls="historyOverviewCalPopover" aria-pressed="' + (isCustom ? 'true' : 'false') + '" aria-label="' + escapeHTML(btnTitle) + '" title="' + escapeHTML(btnTitle) + '"\x3E' +
        '\x3Cspan class="material-symbols-outlined"\x3Ecalendar_month\x3C/span\x3E' +
        (shortTxt ? ('\x3Cspan class="history-cal-tab-date"\x3E' + escapeHTML(shortTxt) + '\x3C/span\x3E') : '') +
    '\x3C/button\x3E';
}

function _syncCardCalTabButton(btnId, customDate, baseDate, titlePrefix) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    const isCustom = Boolean(customDate && /^\d{4}-\d{2}-\d{2}$/.test(customDate));
    const shortTxt = isCustom ? _formatShortCalDate(customDate, baseDate) : '';
    const btnTitle = isCustom
        ? (titlePrefix + formatPlDateFull(customDate) + ' (kliknij, aby zmienić dzień)')
        : 'Wybierz dowolny dzień z kalendarza';
    btn.classList.toggle('active', isCustom);
    btn.setAttribute('aria-pressed', isCustom ? 'true' : 'false');
    btn.setAttribute('aria-label', btnTitle);
    btn.title = btnTitle;
    btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Ecalendar_month\x3C/span\x3E' +
        (shortTxt ? ('\x3Cspan class="history-cal-tab-date"\x3E' + escapeHTML(shortTxt) + '\x3C/span\x3E') : '');
}

async function selectDailyStatsDay(dayOrDate, force = false, options = {}) {
    const baseDate = _todaySummaryBaseDate || _loadedStatsDate || getTodayDateString();
    const resolved = _resolveOverviewDaySelection(dayOrDate, baseDate);
    if (!resolved) return;

    const silent = Boolean(options && options.silent === true);
    const skipCancelled = Boolean(options && options.skipCancelled === true);
    const offsetNum = resolved.offsetNum;
    const targetDate = resolved.targetDate;
    const isToday = resolved.isToday;
    _selectedDailyStatsDayOffset = offsetNum;
    _selectedDailyStatsCustomDate = resolved.customDate;
    _selectedCancelledDayOffset = offsetNum;
    _selectedCancelledCustomDate = resolved.customDate;

    const reqId = ++_dailyStatsDayReqSeq;
    const cancelledPromise = skipCancelled
        ? Promise.resolve()
        : selectCancelledTrainsDay(resolved.customDate || offsetNum, force, { silent: silent });

    const tabsWrap = document.getElementById('historyDailyStatsDayTabs');
    const dateEl = document.getElementById('historyDailyStatsDateLabel');
    const updatedEl = document.getElementById('historyDailyStatsUpdatedLabel');
    const gridWrap = document.getElementById('historyDailyStatsGridWrap');
    if (!gridWrap) {
        await cancelledPromise;
        return;
    }

    if (tabsWrap) {
        tabsWrap.querySelectorAll('.history-cancelled-day-btn[data-day-offset]').forEach(function(btn) {
            const btnOff = Number(btn.dataset.dayOffset);
            const isAct = (offsetNum !== null && btnOff === offsetNum);
            btn.classList.toggle('active', isAct);
            btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
        _syncCardCalTabButton('historyDailyStatsCalBtn', resolved.customDate, baseDate, 'Dobowe statystyki i odwołane z dnia ');
    }

    if (dateEl) {
        dateEl.textContent = '(' + targetDate + ')';
    }
    if (updatedEl) {
        if (isToday) {
            updatedEl.textContent = _todaySummaryGeneratedAt ? ('Aktualizacja: ' + formatDateTime(_todaySummaryGeneratedAt)) : '';
            updatedEl.style.display = updatedEl.textContent ? '' : 'none';
        } else {
            updatedEl.textContent = 'Archiwum dobowe • ' + formatPlDateFull(targetDate);
            updatedEl.style.display = '';
        }
    }

    const isCached = (!force && _dailyStatsDayCache.has(targetDate));
    if (isCached) {
        const cachedStats = _dailyStatsDayCache.get(targetDate);
        if (!silent) {
            const prevInitial = isToday ? null : _getPrevDayStatsFromCache(targetDate);
            const prevDateStrCached = shiftDateString(targetDate, -1);
            const prevMetricsInitial = isToday ? null : (prevDateStrCached ? (_dailyDelayMetricsCache.get(prevDateStrCached) || null) : null);
            const cachedHtml = _buildDailyStatsGridHtml(cachedStats, prevInitial, _dailyDelayMetricsCache.get(targetDate) || null, isToday, prevMetricsInitial);
            if (gridWrap.innerHTML !== cachedHtml) {
                gridWrap.innerHTML = cachedHtml;
            }
        }
        await Promise.all([
            cachedStats ? _enrichDailyStatsView(targetDate, isToday, reqId, force) : Promise.resolve(),
            cancelledPromise
        ]);
        return;
    }

    if (!silent) {
        gridWrap.innerHTML = '\x3Cdiv class="history-cancelled-empty"\x3EŁadowanie statystyk dobowych z dnia ' + escapeHTML(formatPlDateFull(targetDate)) + '...\x3C/div\x3E';
    }

    try {
        const stats = await computeTodayPkpIcStats(
            targetDate,
            {
                icStats: isToday ? _todaySummaryIcStats : null,
                dailyStatsByDate: _todaySummaryDailyStatsByDate,
                generatedAt: _todaySummaryGeneratedAt
            },
            force,
            { isHistoricalDay: !isToday }
        );
        if (reqId !== _dailyStatsDayReqSeq) return;
        _dailyStatsDayCache.set(targetDate, stats || null);
        if (!silent) {
            const prevInitial = isToday ? null : _getPrevDayStatsFromCache(targetDate);
            const prevDateStrLoaded = shiftDateString(targetDate, -1);
            const prevMetricsInitial = isToday ? null : (prevDateStrLoaded ? (_dailyDelayMetricsCache.get(prevDateStrLoaded) || null) : null);
            gridWrap.innerHTML = _buildDailyStatsGridHtml(stats, prevInitial, _dailyDelayMetricsCache.get(targetDate) || null, isToday, prevMetricsInitial);
        }
        await Promise.all([
            stats ? _enrichDailyStatsView(targetDate, isToday, reqId, force) : Promise.resolve(),
            cancelledPromise
        ]);
    } catch (err) {
        if (reqId !== _dailyStatsDayReqSeq) return;
        console.warn('[History] Błąd ładowania statystyk dobowych dla dnia ' + targetDate + ':', err);
        if (!silent) {
            gridWrap.innerHTML = '\x3Cdiv class="history-cancelled-empty"\x3ENie udało się pobrać statystyk dobowych dla dnia ' + escapeHTML(formatPlDateFull(targetDate)) + '.\x3C/div\x3E';
        }
        await cancelledPromise;
    }
}

function _countCancelledAtCutoff(results, prevDateStr, cutoffHHMM) {
    const cutoffMs = cutoffHHMM ? _parseCompactStampMs(prevDateStr + ' ' + cutoffHHMM) : null;
    const seenKeys = new Set();
    let count = 0;

    results.forEach(function(res) {
        if (!res || !res.exists || !res.trains || typeof res.trains !== 'object') return;
        Object.keys(res.trains).forEach(function(tid) {
            const t = res.trains[tid];
            if (!t || typeof t !== 'object') return;
            if (_isCompactFullZkaTrain(t)) return;
            const sc = String(t.sc || t.statusCode || t.status || '').trim();
            const isCanc = (sc === 'X' || sc === 'Cancelled' || sc === 'Q' || sc === 'PartialCancelled' || Number(t.cs || 0) > 0)
                || (Array.isArray(t.st) && t.st.some(function(s) { return s && Boolean(s.cl); }));
            if (!isCanc) return;

            const dedupKey = String(t.pid || t.plkId || t.id || tid).trim();
            if (!dedupKey || seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            if (cutoffMs !== null) {
                const sts = Array.isArray(t.st) ? t.st : (Array.isArray(t.s) ? t.s : (Array.isArray(t.stations) ? t.stations : []));
                if (sts.length > 0) {
                    const first = sts[0];
                    const firstMs = _parseCompactStampMs(
                        (first && (first.pd || first.pa || first.ad || first.aa || first.plannedDeparture || first.plannedArrival)) || ''
                    );
                    if (firstMs !== null && firstMs > cutoffMs) {
                        return;
                    }
                }
            }
            count++;
        });
    });

    return count;
}

function _buildCancelledTrendHtml(curCount, prevCount, prevDateStr, cutoffLabel) {
    if (prevCount === null || prevCount === undefined || isNaN(Number(prevCount))) return '';
    const c = Number(curCount || 0);
    const p = Number(prevCount || 0);
    const diff = c - p;
    const prevFull = prevDateStr ? formatPlDateFull(prevDateStr) : 'dzień poprzedni';
    const shortPrev = prevDateStr ? (prevDateStr.slice(8, 10) + '.' + prevDateStr.slice(5, 7)) : '';
    const cmpScope = cutoffLabel ? cutoffLabel : 'cała doba';
    const cmpText = shortPrev ? ('vs ' + shortPrev + (cutoffLabel ? (' ' + cutoffLabel) : ' (cała doba)')) : '';

    let badgeHtml = '';
    if (diff === 0) {
        const tip = 'Bez zmian względem ' + prevFull + ' (' + cmpScope + '): ' + c + ' vs ' + p + ' poc.';
        badgeHtml = '\x3Cspan class="history-tier-trend is-flat" title="' + escapeHTML(tip) + '"\x3E0\x3C/span\x3E';
    } else {
        const isUp = diff > 0;
        const cls = isUp ? 'is-bad' : 'is-good';
        const arrow = isUp ? '▲' : '▼';
        const signed = (isUp ? '+' : '') + diff;
        const tip = 'Tendencja względem ' + prevFull + ' (' + cmpScope + '): ' + c + ' vs ' + p + ' poc. (' + signed + ')';
        badgeHtml = '\x3Cspan class="history-tier-trend ' + cls + '" title="' + escapeHTML(tip) + '"\x3E' + arrow + ' ' + signed + '\x3C/span\x3E';
    }
    const pillHtml = cmpText
        ? ('\x3Cspan class="history-net-stats-cmp-pill" title="Zakres porównania liczby pociągów odwołanych i częściowo odwołanych"\x3E' + escapeHTML(cmpText) + '\x3C/span\x3E')
        : '';
    return badgeHtml + pillHtml;
}

async function _updateCancelledTrendBadge(targetDate, isToday, curCount, reqId, force = false) {
    const trendEl = document.getElementById('historyCancelledTrendBadge');
    if (!trendEl) return;
    if (_missingArchiveDates.has(targetDate)) {
        trendEl.innerHTML = '';
        return;
    }
    const prevDate = shiftDateString(targetDate, -1);
    if (!prevDate) {
        trendEl.innerHTML = '';
        return;
    }

    const cutoffHHMM = isToday ? _getCurrentWarsawCutoffHHMM() : '';
    const cacheKey = prevDate + '_' + (isToday ? cutoffHHMM.slice(0, 4) : 'full');

    try {
        let prevCount = null;
        if (!force && _prevCancelledCutoffCache.has(cacheKey)) {
            prevCount = _prevCancelledCutoffCache.get(cacheKey);
        } else if (!isToday) {
            const cachedPrevStats = _getPrevDayStatsFromCache(targetDate);
            if (cachedPrevStats && cachedPrevStats.date === prevDate) {
                prevCount = Number(cachedPrevStats.cancelled || 0) + Number(cachedPrevStats.partialCancelled || 0);
            } else {
                const prevList = await loadCancelledTrainsForDate(prevDate, false);
                if (_missingArchiveDates.has(prevDate)) {
                    prevCount = null;
                } else {
                    prevCount = Array.isArray(prevList) ? prevList.length : null;
                }
            }
            if (prevCount !== null) _prevCancelledCutoffCache.set(cacheKey, prevCount);
        } else {
            const prevContainers = await _fetchAllDayContainers(prevDate, false);
            prevCount = _countCancelledAtCutoff(prevContainers, prevDate, cutoffHHMM);
            _prevCancelledCutoffCache.set(cacheKey, prevCount);
        }

        if (reqId !== _cancelledDayReqSeq) return;
        const nextTrendHtml = _buildCancelledTrendHtml(curCount, prevCount, prevDate, isToday ? ('do ' + cutoffHHMM) : '');
        if (trendEl.innerHTML !== nextTrendHtml) {
            trendEl.innerHTML = nextTrendHtml;
        }
    } catch (err) {
        console.warn('[History] Błąd wyliczania trendu odwołanych:', err);
    }
}

async function selectCancelledTrainsDay(dayOrDate, force = false, options = {}) {
    const baseDate = _todaySummaryBaseDate || _loadedStatsDate || getTodayDateString();
    const resolved = _resolveOverviewDaySelection(dayOrDate, baseDate);
    if (!resolved) return;

    const silent = Boolean(options && options.silent === true);
    const offsetNum = resolved.offsetNum;
    const targetDate = resolved.targetDate;
    const isToday = resolved.isToday;
    _selectedCancelledDayOffset = offsetNum;
    _selectedCancelledCustomDate = resolved.customDate;

    const reqId = ++_cancelledDayReqSeq;

    const tabsWrap = document.getElementById('historyCancelledDayTabs');
    const listWrap = document.getElementById('historyCancelledListContainer');
    const badgeEl = document.getElementById('historyCancelledCountBadge');
    const trendEl = document.getElementById('historyCancelledTrendBadge');
    const subEl = document.getElementById('historyCancelledSubtitle');
    if (!listWrap) return;

    if (tabsWrap) {
        tabsWrap.querySelectorAll('.history-cancelled-day-btn[data-day-offset]').forEach(function(btn) {
            const btnOff = Number(btn.dataset.dayOffset);
            const isAct = (offsetNum !== null && btnOff === offsetNum);
            btn.classList.toggle('active', isAct);
            btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
        _syncCardCalTabButton('historyCancelledCalBtn', resolved.customDate, baseDate, 'Odwołane pociągi z dnia ');
    }

    if (subEl) {
        subEl.textContent = 'Data: ' + formatPlDateFull(targetDate) + ' • Kliknij wybrany pociąg, aby sprawdzić szczegóły wykonania i przyczyny.';
    }
    if (trendEl && !silent) {
        trendEl.innerHTML = '';
    }

    const isCached = (!force && _cancelledDayCache.has(targetDate));
    if (!isCached && !silent) {
        if (badgeEl) {
            badgeEl.className = 'history-badge badge-info';
            badgeEl.textContent = '...';
        }
        listWrap.innerHTML = '\x3Cdiv class="history-cancelled-empty"\x3EŁadowanie listy odwołanych pociągów z dnia ' + escapeHTML(formatPlDateFull(targetDate)) + '...\x3C/div\x3E';
    }

    try {
        const list = await loadCancelledTrainsForDate(targetDate, force);
        if (reqId !== _cancelledDayReqSeq) return;

        if (badgeEl) {
            if (_missingArchiveDates.has(targetDate)) {
                badgeEl.className = 'history-badge badge-warn';
                badgeEl.textContent = 'Brak danych';
            } else {
                badgeEl.className = 'history-badge ' + (list.length > 0 ? 'badge-bad' : 'badge-ok');
                badgeEl.textContent = list.length + ' poc.';
            }
        }
        const nextCancelledHtml = buildCancelledListItemsHtml(list, targetDate);
        if (listWrap.innerHTML !== nextCancelledHtml) {
            listWrap.innerHTML = nextCancelledHtml;
            bindCancelledItemsClickHandlers(listWrap);
        }
        await _updateCancelledTrendBadge(targetDate, isToday, list.length, reqId, force);
    } catch (err) {
        if (reqId !== _cancelledDayReqSeq) return;
        console.warn('[History] Błąd ładowania odwołanych pociągów dla dnia ' + targetDate + ':', err);
        if (!silent) {
            if (badgeEl) {
                badgeEl.className = 'history-badge badge-warn';
                badgeEl.textContent = 'Błąd';
            }
            listWrap.innerHTML = '\x3Cdiv class="history-cancelled-empty"\x3ENie udało się pobrać listy odwołanych pociągów dla dnia ' + escapeHTML(formatPlDateFull(targetDate)) + '.\x3C/div\x3E';
        }
    }
}

async function loadTodayOverview(options = {}) {
    const wrap = document.getElementById('historyTodayOverview');
    if (!wrap) return;
    const force = Boolean(options && options.force === true);

    try {
        const [snap, syncSnap] = await Promise.all([
            getDoc(doc(delayDb, 'delays_summary', 'current')),
            getDoc(doc(delayDb, 'system', 'delay_sync_status')).catch(function() { return null; })
        ]);
        if (!snap.exists()) return;
        const data = snap.data() || {};
        const syncData = (syncSnap && syncSnap.exists()) ? (syncSnap.data() || {}) : null;

        const netStats = (data.networkStats && typeof data.networkStats === 'object') ? data.networkStats : null;
        const statsDateStr = (netStats && netStats.date) ? String(netStats.date) : getTodayDateString();
        const icStats = await computeTodayPkpIcStats(statsDateStr, data, force);
        const cancelledList = Array.isArray(data.cancelledTrains) ? data.cancelledTrains : [];

        _loadedStatsDate = statsDateStr;
        _todaySummaryBaseDate = statsDateStr;
        _todaySummaryGeneratedAt = data.generatedAt ? String(data.generatedAt) : '';
        _todaySummaryIcStats = (data.icStats && typeof data.icStats === 'object') ? data.icStats : ((data.pkpIcStats && typeof data.pkpIcStats === 'object') ? data.pkpIcStats : null);
        _todaySummaryDailyStatsByDate = (data.dailyStatsByDate && typeof data.dailyStatsByDate === 'object') ? data.dailyStatsByDate : null;
        _todaySummaryCancelledList = cancelledList;
        if (force) {
            _cancelledDayCache.clear();
            _dailyStatsDayCache.clear();
            _topDelayedDayCache.clear();
        } else {
            _cancelledDayCache.delete(statsDateStr);
            _dailyStatsDayCache.delete(statsDateStr);
            _topDelayedDayCache.delete(statsDateStr);
        }
        if (_todaySummaryDailyStatsByDate) {
            Object.keys(_todaySummaryDailyStatsByDate).forEach(function(dKey) {
                const normEntry = _normalizeSummaryDailyStatsEntry(_todaySummaryDailyStatsByDate[dKey], dKey);
                if (normEntry) {
                    _dailyStatsDayCache.set(dKey, normEntry);
                }
            });
        }
        if (icStats) {
            _dailyStatsDayCache.set(statsDateStr, icStats);
        }
        if (typeof syncHistoryMenuStatus === 'function') {
            syncHistoryMenuStatus();
        }

        _loadedSummaryGeneratedAtMs = _parseIsoToMsSafe(data.generatedAt);
        const syncMs = (syncData && syncData.lastSync) ? _parseIsoToMsSafe(syncData.lastSync) : 0;
        if (syncMs > 0 && (!_loadedSummaryGeneratedAtMs || syncMs >= _loadedSummaryGeneratedAtMs - 5000)) {
            _loadedSyncLastSyncMs = syncMs;
            _loadedOperationsVersion = syncData.operationsVersion ? String(syncData.operationsVersion) : '';
        } else {
            _loadedSyncLastSyncMs = 0;
            _loadedOperationsVersion = '';
        }
        _hasNewDbAvailable = false;

        const dateDayBeforeYest = shiftDateString(statsDateStr, -2);
        const dateYesterday = shiftDateString(statsDateStr, -1);
        const dateToday = statsDateStr;
        const dailyStatsSelection = _selectedDailyStatsCustomDate
            ? _selectedDailyStatsCustomDate
            : (_selectedDailyStatsDayOffset === -1 ? -1 : 0);
        const resolvedDailyStats = _resolveOverviewDaySelection(dailyStatsSelection, statsDateStr) || { targetDate: statsDateStr, offsetNum: 0, customDate: '', isToday: true };
        const dailyStatsOffset = resolvedDailyStats.offsetNum;
        _selectedCancelledDayOffset = dailyStatsOffset;
        _selectedCancelledCustomDate = resolvedDailyStats.customDate;
        const topDelayedOffset = (_selectedTopDelayedDayOffset === -2 || _selectedTopDelayedDayOffset === -1) ? _selectedTopDelayedDayOffset : 0;

        if (force) {
            _dailyDelayMetricsCache.delete(dateToday);
            _dailyDelayMetricsCache.delete(dateYesterday);
            _prevCutoffCache.clear();
            _prevCancelledCutoffCache.clear();
            _missingArchiveDates.clear();
        }

        const hasExistingShell = Boolean(
            wrap.style.display !== 'none' &&
            document.getElementById('historyTopDelayedCard') &&
            document.getElementById('historyDailyStatsCard') &&
            document.getElementById('historyCancelledCard')
        );

        if (hasExistingShell) {
            const updateDayTabTitles = function(containerId, prefix) {
                const el = document.getElementById(containerId);
                if (!el) return;
                el.querySelectorAll('.history-cancelled-day-btn[data-day-offset]').forEach(function(btn) {
                    const off = Number(btn.dataset.dayOffset);
                    const dtStr = (off === -2) ? dateDayBeforeYest : ((off === -1) ? dateYesterday : dateToday);
                    btn.title = prefix + formatPlDateFull(dtStr);
                });
            };
            updateDayTabTitles('historyTopDelayedDayTabs', 'Statystyka opóźnień z dnia ');
            updateDayTabTitles('historyDailyStatsDayTabs', 'Dobowe statystyki i odwołane z dnia ');

            const activeStatsDate = resolvedDailyStats.targetDate;
            const dateEl = document.getElementById('historyDailyStatsDateLabel');
            if (dateEl) {
                dateEl.textContent = '(' + activeStatsDate + ')';
            }
            const updatedEl = document.getElementById('historyDailyStatsUpdatedLabel');
            if (updatedEl) {
                const updatedLabel = resolvedDailyStats.isToday
                    ? (data.generatedAt ? ('Aktualizacja: ' + formatDateTime(data.generatedAt)) : '')
                    : ('Archiwum dobowe • ' + formatPlDateFull(activeStatsDate));
                updatedEl.textContent = updatedLabel;
                updatedEl.style.display = updatedLabel ? '' : 'none';
            }

            const refreshTasks = [];
            if (!resolvedDailyStats.isToday) {
                refreshTasks.push(selectDailyStatsDay(dailyStatsSelection, force, { silent: true, skipCancelled: true }));
            } else if (icStats) {
                const reqId = ++_dailyStatsDayReqSeq;
                refreshTasks.push(_enrichDailyStatsView(statsDateStr, true, reqId, force));
            }
            refreshTasks.push(selectCancelledTrainsDay(dailyStatsSelection, force, { silent: true }));
            if (_topDelayedExpanded) {
                refreshTasks.push(selectTopDelayedDay(topDelayedOffset, force, { silent: true }));
            }
            await Promise.all(refreshTasks);

            syncHistoryFabDock();
            renderDbRefreshButtonState();
            startSyncStatusWatcher(false);
            startAutoRefreshTimer();
            return;
        }

        let html = '';

        html += '\x3Cdiv class="history-card history-top10-card" id="historyTopDelayedCard"\x3E' +
            '\x3Cbutton type="button" class="history-top10-toggle-btn" id="historyTopDelayedToggleBtn" aria-expanded="' + (_topDelayedExpanded ? 'true' : 'false') + '" aria-controls="historyTopDelayedBody"\x3E' +
                '\x3Cdiv class="history-top10-hdr-left"\x3E' +
                    '\x3Cspan class="material-symbols-outlined history-top10-hdr-icon"\x3Eleaderboard\x3C/span\x3E' +
                    '\x3Cdiv style="min-width: 0;"\x3E' +
                        '\x3Ch2 class="history-top10-hdr-title"\x3EStatystyka opóźnień\x3C/h2\x3E' +
                        '\x3Cdiv class="history-top10-hdr-sub"\x3E10 / 50 / 100 pociągów • Kategorie handlowe • Przedwczoraj / Wczoraj / Dziś\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="history-top10-hdr-right"\x3E' +
                    '\x3Cspan id="historyTopDelayedCountBadge" class="history-badge badge-warn"\x3ETop ' + _selectedTopDelayedLimit + '\x3C/span\x3E' +
                    '\x3Cspan class="material-symbols-outlined history-top10-chev"\x3Eexpand_more\x3C/span\x3E' +
                '\x3C/div\x3E' +
            '\x3C/button\x3E' +
            '\x3Cdiv class="history-top10-body" id="historyTopDelayedBody"' + (_topDelayedExpanded ? '' : ' hidden') + '\x3E' +
                '\x3Cdiv id="historyTopDelayedControls" class="history-top10-controls"\x3E' +
                    '\x3Cdiv id="historyTopDelayedDayTabs" class="history-cancelled-day-tabs" role="group" aria-label="Wybierz dzień statystyki opóźnień"\x3E' +
                        '\x3Cbutton type="button" class="history-cancelled-day-btn' + (topDelayedOffset === -2 ? ' active' : '') + '" data-day-offset="-2" aria-pressed="' + (topDelayedOffset === -2 ? 'true' : 'false') + '" title="Statystyka opóźnień z dnia ' + escapeHTML(formatPlDateFull(dateDayBeforeYest)) + '"\x3EPrzedwczoraj\x3C/button\x3E' +
                        '\x3Cbutton type="button" class="history-cancelled-day-btn' + (topDelayedOffset === -1 ? ' active' : '') + '" data-day-offset="-1" aria-pressed="' + (topDelayedOffset === -1 ? 'true' : 'false') + '" title="Statystyka opóźnień z dnia ' + escapeHTML(formatPlDateFull(dateYesterday)) + '"\x3EWczoraj\x3C/button\x3E' +
                        '\x3Cbutton type="button" class="history-cancelled-day-btn' + (topDelayedOffset === 0 ? ' active' : '') + '" data-day-offset="0" aria-pressed="' + (topDelayedOffset === 0 ? 'true' : 'false') + '" title="Statystyka opóźnień z dnia ' + escapeHTML(formatPlDateFull(dateToday)) + '"\x3EDziś\x3C/button\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv id="historyTopDelayedSortTabs" class="history-top10-sort-tabs" role="group" aria-label="Kryterium sortowania statystyki opóźnień"\x3E' +
                        '\x3Cbutton type="button" class="history-top10-sort-btn' + (_selectedTopDelayedSort === 'max' ? ' active' : '') + '" data-sort="max" aria-pressed="' + (_selectedTopDelayedSort === 'max' ? 'true' : 'false') + '"\x3EMaks. na trasie\x3C/button\x3E' +
                        '\x3Cbutton type="button" class="history-top10-sort-btn' + (_selectedTopDelayedSort === 'end' ? ' active' : '') + '" data-sort="end" aria-pressed="' + (_selectedTopDelayedSort === 'end' ? 'true' : 'false') + '"\x3EStacja końcowa\x3C/button\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv id="historyTopDelayedLimitTabs" class="history-top10-limit-tabs" role="group" aria-label="Liczba pociągów w zestawieniu"\x3E' +
                        '\x3Cspan class="history-top10-limit-lbl"\x3EIlość:\x3C/span\x3E' +
                        '\x3Cbutton type="button" class="history-top10-limit-btn' + (_selectedTopDelayedLimit === 10 ? ' active' : '') + '" data-limit="10" aria-pressed="' + (_selectedTopDelayedLimit === 10 ? 'true' : 'false') + '"\x3E10\x3C/button\x3E' +
                        '\x3Cbutton type="button" class="history-top10-limit-btn' + (_selectedTopDelayedLimit === 50 ? ' active' : '') + '" data-limit="50" aria-pressed="' + (_selectedTopDelayedLimit === 50 ? 'true' : 'false') + '"\x3E50\x3C/button\x3E' +
                        '\x3Cbutton type="button" class="history-top10-limit-btn' + (_selectedTopDelayedLimit === 100 ? ' active' : '') + '" data-limit="100" aria-pressed="' + (_selectedTopDelayedLimit === 100 ? 'true' : 'false') + '"\x3E100\x3C/button\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv id="historyTopDelayedCatWrap" class="history-delay-cat-wrap" hidden\x3E\x3C/div\x3E' +
                '\x3Cdiv id="historyTopDelayedSubtitle" style="font-size: 0.78rem; color: var(--text-muted);"\x3EData: ' + escapeHTML(formatPlDateFull(shiftDateString(statsDateStr, topDelayedOffset))) + ' • Kliknij wybrany pociąg, aby sprawdzić szczegóły wykonania.\x3C/div\x3E' +
                '\x3Cdiv id="historyTopDelayedListContainer" class="history-top10-list"\x3E\x3C/div\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';

        const activeStatsDate = resolvedDailyStats.targetDate;
        const statDate = ' \x3Cspan id="historyDailyStatsDateLabel" style="white-space: nowrap;"\x3E(' + escapeHTML(activeStatsDate) + ')\x3C/span\x3E';
        const updatedLabel = resolvedDailyStats.isToday
            ? (data.generatedAt ? ('Aktualizacja: ' + formatDateTime(data.generatedAt)) : '')
            : ('Archiwum dobowe • ' + formatPlDateFull(activeStatsDate));
        const initialDailyStats = resolvedDailyStats.isToday ? icStats : (_dailyStatsDayCache.get(activeStatsDate) || null);
        html += '\x3Cdiv class="history-card" id="historyDailyStatsCard"\x3E' +
            '\x3Cdiv class="history-summary-header" style="margin-bottom: 4px; padding-bottom: 8px;"\x3E' +
                '\x3Cdiv\x3E' +
                    '\x3Ch2 style="margin: 0; font-size: 1.05rem; font-weight: 800; display: flex; align-items: center; gap: 8px;"\x3E' +
                        '\x3Cspan class="material-symbols-outlined" style="color: var(--primary); flex-shrink: 0;"\x3Equery_stats\x3C/span\x3E' +
                        '\x3Cspan\x3EDobowe statystyki PKP IC' + statDate + '\x3C/span\x3E' +
                    '\x3C/h2\x3E' +
                    '\x3Cdiv id="historyDailyStatsUpdatedLabel" style="font-size: 0.78rem; color: var(--text-muted); margin-top: 2px;' + (updatedLabel ? '' : ' display: none;') + '"\x3E' + escapeHTML(updatedLabel) + '\x3C/div\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv id="historyDailyStatsDayTabs" class="history-cancelled-day-tabs" role="group" aria-label="Wybierz dzień statystyk dobowych i odwołanych pociągów"\x3E' +
                _buildCardCalTabButtonHtml('historyDailyStatsCalBtn', 'dailyStats', resolvedDailyStats.customDate, statsDateStr, 'Dobowe statystyki i odwołane z dnia ') +
                '\x3Cbutton type="button" class="history-cancelled-day-btn' + (dailyStatsOffset === -1 ? ' active' : '') + '" data-day-offset="-1" aria-pressed="' + (dailyStatsOffset === -1 ? 'true' : 'false') + '" title="Dobowe statystyki i odwołane z dnia ' + escapeHTML(formatPlDateFull(dateYesterday)) + '"\x3EWczoraj\x3C/button\x3E' +
                '\x3Cbutton type="button" class="history-cancelled-day-btn' + (dailyStatsOffset === 0 ? ' active' : '') + '" data-day-offset="0" aria-pressed="' + (dailyStatsOffset === 0 ? 'true' : 'false') + '" title="Dobowe statystyki i odwołane z dnia ' + escapeHTML(formatPlDateFull(dateToday)) + '"\x3EDziś\x3C/button\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv id="historyDailyStatsGridWrap"\x3E' + _buildDailyStatsGridHtml(initialDailyStats, resolvedDailyStats.isToday ? null : _getPrevDayStatsFromCache(activeStatsDate), _dailyDelayMetricsCache.get(activeStatsDate) || null, resolvedDailyStats.isToday, resolvedDailyStats.isToday ? null : (_dailyDelayMetricsCache.get(shiftDateString(activeStatsDate, -1)) || null)) + '\x3C/div\x3E' +
            '\x3Cdiv class="history-cancelled-subsection" id="historyCancelledCard"\x3E' +
                '\x3Cdiv class="history-cancelled-subhdr"\x3E' +
                    '\x3Cdiv\x3E' +
                        '\x3Ch3 class="history-cancelled-subhdr-title"\x3E' +
                            '\x3Cspan class="material-symbols-outlined" style="color: #ef4444; flex-shrink: 0;"\x3Eblock\x3C/span\x3E' +
                            '\x3Cspan\x3EPociągi odwołane lub z odwołanymi odcinkami\x3C/span\x3E' +
                        '\x3C/h3\x3E' +
                        '\x3Cdiv id="historyCancelledSubtitle" style="font-size: 0.78rem; color: var(--text-muted); margin-top: 2px;"\x3EData: ' + escapeHTML(formatPlDateFull(activeStatsDate)) + ' • Kliknij wybrany pociąg, aby sprawdzić szczegóły wykonania i przyczyny.\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="history-cancelled-badges-wrap"\x3E' +
                        '\x3Cspan id="historyCancelledTrendBadge" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;"\x3E\x3C/span\x3E' +
                        '\x3Cspan id="historyCancelledCountBadge" class="history-badge badge-info"\x3E...\x3C/span\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv id="historyCancelledListContainer" class="history-cancelled-list"\x3E\x3C/div\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';

        wrap.innerHTML = html;
        wrap.style.display = 'block';
        syncHistoryFabDock();

        const topToggleBtn = document.getElementById('historyTopDelayedToggleBtn');
        if (topToggleBtn) {
            topToggleBtn.addEventListener('click', function() {
                toggleTopDelayedPanel();
            });
        }
        const topDayTabs = document.getElementById('historyTopDelayedDayTabs');
        if (topDayTabs) {
            topDayTabs.querySelectorAll('.history-cancelled-day-btn').forEach(function(btn) {
                btn.addEventListener('click', function() {
                    selectTopDelayedDay(this.dataset.dayOffset, false);
                });
            });
        }
        const topSortTabs = document.getElementById('historyTopDelayedSortTabs');
        if (topSortTabs) {
            topSortTabs.querySelectorAll('.history-top10-sort-btn').forEach(function(btn) {
                btn.addEventListener('click', function() {
                    const nextSort = this.dataset.sort === 'end' ? 'end' : 'max';
                    if (nextSort === _selectedTopDelayedSort) return;
                    _selectedTopDelayedSort = nextSort;
                    selectTopDelayedDay(_selectedTopDelayedDayOffset, false);
                });
            });
        }
        const topLimitTabs = document.getElementById('historyTopDelayedLimitTabs');
        if (topLimitTabs) {
            topLimitTabs.querySelectorAll('.history-top10-limit-btn').forEach(function(btn) {
                btn.addEventListener('click', function() {
                    const nextLimit = parseInt(this.dataset.limit || '', 10);
                    if (DELAY_STATS_ALLOWED_LIMITS.indexOf(nextLimit) === -1 || nextLimit === _selectedTopDelayedLimit) return;
                    _selectedTopDelayedLimit = nextLimit;
                    try { localStorage.setItem(DELAY_STATS_LIMIT_STORAGE_KEY, String(nextLimit)); } catch (e) {}
                    selectTopDelayedDay(_selectedTopDelayedDayOffset, false);
                });
            });
        }

        const dailyStatsTabsWrap = document.getElementById('historyDailyStatsDayTabs');
        if (dailyStatsTabsWrap) {
            dailyStatsTabsWrap.querySelectorAll('.history-cancelled-day-btn[data-day-offset]').forEach(function(btn) {
                btn.addEventListener('click', function() {
                    toggleOverviewCalendar('', null, false);
                    selectDailyStatsDay(this.dataset.dayOffset, false);
                });
            });
            const dailyStatsCalBtn = document.getElementById('historyDailyStatsCalBtn');
            if (dailyStatsCalBtn) {
                dailyStatsCalBtn.addEventListener('click', function(ev) {
                    ev.stopPropagation();
                    toggleOverviewCalendar('dailyStats', this);
                });
            }
        }
        const dailyStatsGridWrap = document.getElementById('historyDailyStatsGridWrap');
        if (dailyStatsGridWrap) {
            dailyStatsGridWrap.addEventListener('click', function(ev) {
                if (!ev.target || !ev.target.closest) return;
                if (ev.target.closest('[data-jump-cancelled="1"]')) {
                    const cancEl = document.getElementById('historyCancelledCard');
                    if (cancEl) cancEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            });
        }
        if (!resolvedDailyStats.isToday) {
            await selectDailyStatsDay(dailyStatsSelection, force);
        } else {
            await Promise.all([
                icStats ? _enrichDailyStatsView(statsDateStr, true, _dailyStatsDayReqSeq, force) : Promise.resolve(),
                selectCancelledTrainsDay(0, force)
            ]);
        }
        bindTopDelayedControlsResizeObserver();
        if (_topDelayedExpanded) {
            syncTopDelayedControlsLayout();
            await selectTopDelayedDay(topDelayedOffset, force);
        }

        renderDbRefreshButtonState();
        startSyncStatusWatcher();
        startAutoRefreshTimer();
    } catch (err) {
        console.warn('[History] Nie udało się pobrać dzisiejszego podsumowania sieci:', err);
        renderDbRefreshButtonState();
        startAutoRefreshTimer();
    }
}

function handleHistoryWakeUp(reason) {
    if (typeof document !== 'undefined' && document.hidden) return;
    const nowMs = Date.now();
    if (reason !== 'online' && _lastWakeHandledMs && (nowMs - _lastWakeHandledMs < 400)) {
        return;
    }
    _lastWakeHandledMs = nowMs;

    if (_loadedSummaryGeneratedAtMs > 0 || _loadedSyncLastSyncMs > 0) {
        startSyncStatusWatcher();
        startAutoRefreshTimer();
        const cycleMs = getScriptCycleMs();
        const expireThresholdMs = cycleMs + DELAY_POLL_AFTER_EXPIRE_MS;
        const isExpired = (_loadedSummaryGeneratedAtMs > 0 && (nowMs - _loadedSummaryGeneratedAtMs) >= expireThresholdMs);
        if (_hasNewDbAvailable || isExpired || reason === 'online') {
            checkRemoteSyncAndAutoRefresh(reason || 'wake');
        }
    }
}

document.addEventListener('visibilitychange', function() {
    if (document.hidden) {
        stopSyncStatusWatcher();
        stopAutoRefreshTimer();
    } else {
        handleHistoryWakeUp('visibilitychange');
    }
});

window.addEventListener('pageshow', function(ev) {
    if (ev.persisted || !document.hidden) {
        handleHistoryWakeUp('pageshow');
    }
});

window.addEventListener('focus', function() {
    if (!document.hidden) {
        handleHistoryWakeUp('focus');
    }
});

window.addEventListener('online', function() {
    handleHistoryWakeUp('online');
});

window.addEventListener('pagehide', function() {
    stopSyncStatusWatcher();
    stopAutoRefreshTimer();
});

function syncHistoryMenuStatus() {
    const dbTimeEl = document.getElementById('historyMenuDbTime');
    const netEl = document.getElementById('historyMenuNetState');
    const fontEl = document.getElementById('historyMenuFontVal');
    if (dbTimeEl) {
        dbTimeEl.textContent = _todaySummaryGeneratedAt ? formatDateTime(_todaySummaryGeneratedAt) : 'Brak danych';
    }
    if (netEl) {
        const isOn = (typeof navigator === 'undefined') ? true : navigator.onLine !== false;
        netEl.textContent = isOn ? 'Online' : 'Offline';
        netEl.style.color = isOn ? '#10b981' : '#ef4444';
    }
    if (fontEl) {
        const curSize = parseInt(window.getComputedStyle(document.documentElement).fontSize || '16', 10) || 16;
        fontEl.textContent = curSize + 'px';
    }
}

function adjustHistoryFontSize(delta) {
    const curSize = parseInt(localStorage.getItem('fontSize') || window.getComputedStyle(document.documentElement).fontSize || '16', 10) || 16;
    const nextSize = Math.max(12, Math.min(24, curSize + Number(delta || 0)));
    document.documentElement.style.fontSize = nextSize + 'px';
    try { localStorage.setItem('fontSize', String(nextSize)); } catch (e) {}
    syncHistoryMenuStatus();
    if (typeof syncTopDelayedControlsLayout === 'function') {
        syncTopDelayedControlsLayout();
    }
}

function initHistoryMenu() {
    const overlay = document.getElementById('historyMenuOverlay');
    const menuBtn = document.getElementById('historyMenuBtn');
    const closeBtn = document.getElementById('historyMenuCloseBtn');
    if (!overlay) return;

    const setMenuOpen = function(isOpen) {
        overlay.classList.toggle('active', Boolean(isOpen));
        overlay.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
        if (menuBtn) {
            menuBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        }
        if (isOpen) {
            syncHistoryMenuStatus();
        }
    };

    window.toggleHistoryMenu = function(forceState) {
        const nextOpen = (typeof forceState === 'boolean')
            ? forceState
            : !overlay.classList.contains('active');
        setMenuOpen(nextOpen);
    };

    if (menuBtn) {
        menuBtn.addEventListener('click', function() {
            window.toggleHistoryMenu();
        });
    }
    if (closeBtn) {
        closeBtn.addEventListener('click', function() {
            window.toggleHistoryMenu(false);
        });
    }
    overlay.addEventListener('click', function(e) {
        if (e.target === overlay) {
            window.toggleHistoryMenu(false);
        }
    });
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && overlay.classList.contains('active')) {
            window.toggleHistoryMenu(false);
        }
    });

    const refreshBtn = document.getElementById('historyMenuRefreshBtn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', function() {
            window.toggleHistoryMenu(false);
            handleManualDbRefresh({ silentAuto: false });
        });
    }

    const clearCacheBtn = document.getElementById('historyMenuClearCacheBtn');
    if (clearCacheBtn) {
        clearCacheBtn.addEventListener('click', function() {
            _cancelledDayCache.clear();
            _dailyStatsDayCache.clear();
            _topDelayedDayCache.clear();
            try { sessionStorage.removeItem(IC_DAILY_STATS_CACHE_KEY); } catch (e) {}
            try { localStorage.removeItem(RECENT_STORAGE_KEY); } catch (e) {}
            renderRecentChips();
            window.toggleHistoryMenu(false);
            handleManualDbRefresh({ silentAuto: false });
        });
    }

    const fontDecBtn = document.getElementById('historyMenuFontDecBtn');
    const fontIncBtn = document.getElementById('historyMenuFontIncBtn');
    if (fontDecBtn) {
        fontDecBtn.addEventListener('click', function() { adjustHistoryFontSize(-1); });
    }
    if (fontIncBtn) {
        fontIncBtn.addEventListener('click', function() { adjustHistoryFontSize(1); });
    }

    const copyLinkBtn = document.getElementById('historyMenuCopyLinkBtn');
    if (copyLinkBtn) {
        copyLinkBtn.addEventListener('click', function() {
            const url = window.location.href;
            const origHtml = copyLinkBtn.innerHTML;
            const showCopied = function() {
                copyLinkBtn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="color:#10b981;"\x3Echeck\x3C/span\x3E Skopiowano link do schowka!';
                setTimeout(function() { copyLinkBtn.innerHTML = origHtml; }, 1800);
            };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url).then(showCopied).catch(function() {
                    window.prompt('Skopiuj link:', url);
                });
            } else {
                window.prompt('Skopiuj link:', url);
            }
        });
    }

    const guideBtn = document.getElementById('historyMenuGuideToggleBtn');
    const guideBody = document.getElementById('historyMenuGuideBody');
    if (guideBtn && guideBody) {
        guideBtn.addEventListener('click', function() {
            const nextExpanded = guideBtn.getAttribute('aria-expanded') !== 'true';
            guideBtn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
            guideBody.hidden = !nextExpanded;
        });
    }

    overlay.querySelectorAll('.js-history-menu-jump').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const target = String(this.dataset.jumpTarget || '');
            window.toggleHistoryMenu(false);
            jumpToHistorySection(target);
        });
    });

    window.addEventListener('online', syncHistoryMenuStatus);
    window.addEventListener('offline', syncHistoryMenuStatus);
    syncHistoryMenuStatus();
}

function jumpToHistorySection(target) {
    if (target === 'search') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        const inp = document.getElementById('historyTrainInput');
        if (inp) setTimeout(function() { inp.focus(); }, 250);
        return;
    }
    if (target === 'topDelayed') {
        if (!_topDelayedExpanded && typeof toggleTopDelayedPanel === 'function') {
            toggleTopDelayedPanel(true);
        }
        const el = document.getElementById('historyTopDelayedCard');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
    }
    if (target === 'dailyStats') {
        const el = document.getElementById('historyDailyStatsCard');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
    }
    if (target === 'cancelled') {
        const el = document.getElementById('historyCancelledCard');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

function setHistoryDateValue(dateStr) {
    const clean = String(dateStr || '').trim();
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : getTodayDateString();
    const dateInput = document.getElementById('historyDateInput');
    if (dateInput) dateInput.value = valid;

    const labelEl = document.getElementById('historyDateTriggerLabel');
    if (labelEl) {
        const info = formatShortPlDateAndDay(valid);
        labelEl.textContent = info.fullDate + (info.weekdayShort ? (' (' + info.weekdayShort + ')') : '');
    }

    const parts = valid.split('-').map(Number);
    if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1])) {
        _calViewYear = parts[0];
        _calViewMonth = parts[1] - 1;
    }
    if (_calIsOpen) {
        renderHistoryCalendar();
    }
}

function positionHistoryCalendarPopover() {
    const pop = document.getElementById('historyCalendarPopover');
    const trig = document.getElementById('historyDateTriggerBtn');
    if (!pop || !trig || pop.hidden) return;
    pop.classList.remove('is-open-up', 'is-viewport-fit');
    const vpH = window.innerHeight || document.documentElement.clientHeight || 800;
    const trigRect = trig.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const popH = Math.ceil(popRect.height || 398);
    const spaceBelow = vpH - trigRect.bottom - 10;
    const spaceAbove = trigRect.top - 10;
    if (spaceBelow >= popH) return;
    if (spaceAbove >= popH) {
        pop.classList.add('is-open-up');
    } else {
        pop.classList.add('is-viewport-fit');
    }
}

function toggleHistoryCalendar(forceState) {
    const pop = document.getElementById('historyCalendarPopover');
    const trig = document.getElementById('historyDateTriggerBtn');
    if (!pop || !trig) return;

    const nextOpen = (typeof forceState === 'boolean') ? forceState : !_calIsOpen;
    _calIsOpen = nextOpen;
    pop.hidden = !nextOpen;
    trig.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');

    if (nextOpen) {
        if (_ovCalIsOpen) {
            toggleOverviewCalendar('', null, false);
        }
        const curVal = (document.getElementById('historyDateInput') || {}).value || getTodayDateString();
        const parts = String(curVal).split('-').map(Number);
        if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1])) {
            _calViewYear = parts[0];
            _calViewMonth = parts[1] - 1;
        }
        renderHistoryCalendar();
        positionHistoryCalendarPopover();
    } else {
        pop.classList.remove('is-open-up', 'is-viewport-fit');
    }
}

function renderHistoryCalendar() {
    const gridEl = document.getElementById('historyCalGrid');
    const titleEl = document.getElementById('historyCalMonthTitle');
    const nextBtn = document.getElementById('historyCalNextBtn');
    if (!gridEl || !titleEl) return;

    const todayStr = getTodayDateString();
    const todayParts = todayStr.split('-').map(Number);
    const todayYear = todayParts[0];
    const todayMonth = todayParts[1] - 1;

    if (!_calViewYear) {
        _calViewYear = todayYear;
        _calViewMonth = todayMonth;
    }

    titleEl.textContent = (PL_MONTH_NAMES[_calViewMonth] || '') + ' ' + _calViewYear;

    if (nextBtn) {
        const isAtOrAfterCurrentMonth = (_calViewYear > todayYear) || (_calViewYear === todayYear && _calViewMonth >= todayMonth);
        nextBtn.disabled = isAtOrAfterCurrentMonth;
    }

    const selectedStr = (document.getElementById('historyDateInput') || {}).value || todayStr;
    const rangeStartStr = (_historySearchMode === '7days' && /^\d{4}-\d{2}-\d{2}$/.test(selectedStr))
        ? shiftDateString(selectedStr, -6)
        : '';

    const firstOfMonth = new Date(Date.UTC(_calViewYear, _calViewMonth, 1, 12, 0, 0));
    const jsDay = firstOfMonth.getUTCDay(); // 0=Sun..6=Sat
    const mondayOffset = (jsDay + 6) % 7; // 0=Mon..6=Sun
    const startUtc = new Date(Date.UTC(_calViewYear, _calViewMonth, 1 - mondayOffset, 12, 0, 0));

    let html = '';
    for (let i = 0; i < 42; i++) {
        const cellDate = new Date(startUtc.getTime() + i * 86400000);
        const cy = cellDate.getUTCFullYear();
        const cm = cellDate.getUTCMonth();
        const cd = cellDate.getUTCDate();
        const iso = cy + '-' + String(cm + 1).padStart(2, '0') + '-' + String(cd).padStart(2, '0');

        const isOutside = (cm !== _calViewMonth);
        const isFuture = (iso > todayStr);
        const isSelected = (iso === selectedStr);
        const isToday = (iso === todayStr);
        const isInRange = Boolean(rangeStartStr && iso >= rangeStartStr && iso < selectedStr);

        let cls = 'history-cal-day';
        if (isOutside) cls += ' is-outside';
        if (isSelected) cls += ' is-selected';
        if (isToday) cls += ' is-today';
        if (isInRange) cls += ' is-in-range';

        html += '\x3Cbutton type="button" class="' + cls + '" data-cal-date="' + iso + '"' +
            (isFuture ? ' disabled' : '') +
            ' aria-pressed="' + (isSelected ? 'true' : 'false') + '"' +
            ' title="' + escapeHTML(formatPlDateFull(iso)) + '"\x3E' + cd + '\x3C/button\x3E';
    }

    gridEl.innerHTML = html;
    gridEl.querySelectorAll('.history-cal-day[data-cal-date]:not(:disabled)').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const chosen = this.dataset.calDate || '';
            if (!chosen) return;
            setHistoryDateValue(chosen);
            toggleHistoryCalendar(false);
        });
    });
}

function _getOverviewCalendarActiveDate(targetKind) {
    const baseDate = _todaySummaryBaseDate || _loadedStatsDate || getTodayDateString();
    if (targetKind === 'dailyStats') {
        if (_selectedDailyStatsCustomDate) return _selectedDailyStatsCustomDate;
        const off = (_selectedDailyStatsDayOffset === -2 || _selectedDailyStatsDayOffset === -1) ? _selectedDailyStatsDayOffset : 0;
        return shiftDateString(baseDate, off);
    }
    if (targetKind === 'cancelled') {
        if (_selectedCancelledCustomDate) return _selectedCancelledCustomDate;
        const off = (_selectedCancelledDayOffset === -2 || _selectedCancelledDayOffset === -1) ? _selectedCancelledDayOffset : 0;
        return shiftDateString(baseDate, off);
    }
    return baseDate;
}

function positionOverviewCalendarPopover() {
    const pop = document.getElementById('historyOverviewCalPopover');
    if (!pop || !_ovCalIsOpen) return;

    pop.classList.remove('is-open-up', 'is-viewport-fit');
    pop.style.left = '';
    pop.style.top = '';

    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    if (!_ovCalAnchorBtn || !document.body.contains(_ovCalAnchorBtn) || (vh > 0 && vh <= 520)) {
        pop.classList.add('is-viewport-fit');
        return;
    }

    const trigRect = _ovCalAnchorBtn.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const popW = popRect.width || 310;
    const popH = popRect.height || 340;
    const margin = 8;

    const spaceBelow = vh - trigRect.bottom - margin;
    const spaceAbove = trigRect.top - margin;

    let topPos = null;
    if (spaceBelow >= popH + 6) {
        topPos = trigRect.bottom + 6;
    } else if (spaceAbove >= popH + 6) {
        topPos = trigRect.top - popH - 6;
    } else {
        pop.classList.add('is-viewport-fit');
        return;
    }

    let leftPos = trigRect.left;
    if (leftPos + popW > vw - margin) {
        leftPos = Math.max(margin, vw - popW - margin);
    }
    if (leftPos < margin) leftPos = margin;

    pop.style.left = Math.round(leftPos) + 'px';
    pop.style.top = Math.round(topPos) + 'px';
}

function toggleOverviewCalendar(targetKind, anchorBtn, forceState) {
    const pop = document.getElementById('historyOverviewCalPopover');
    if (!pop) return;

    const isSameOpen = (_ovCalIsOpen && targetKind && targetKind === _ovCalTarget && forceState !== true);
    const nextOpen = (typeof forceState === 'boolean') ? forceState : !isSameOpen;

    if (_ovCalAnchorBtn && (!nextOpen || _ovCalAnchorBtn !== anchorBtn)) {
        _ovCalAnchorBtn.setAttribute('aria-expanded', 'false');
    }

    if (!nextOpen) {
        _ovCalIsOpen = false;
        _ovCalTarget = '';
        _ovCalAnchorBtn = null;
        pop.hidden = true;
        pop.classList.remove('is-open-up', 'is-viewport-fit');
        return;
    }

    if (_calIsOpen) {
        toggleHistoryCalendar(false);
    }

    _ovCalIsOpen = true;
    _ovCalTarget = targetKind;
    _ovCalAnchorBtn = anchorBtn || null;
    pop.hidden = false;
    if (_ovCalAnchorBtn) {
        _ovCalAnchorBtn.setAttribute('aria-expanded', 'true');
    }

    const activeDate = _getOverviewCalendarActiveDate(targetKind);
    const parts = String(activeDate).split('-').map(Number);
    if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1])) {
        _ovCalViewYear = parts[0];
        _ovCalViewMonth = parts[1] - 1;
    }
    renderOverviewCalendar();
    positionOverviewCalendarPopover();
}

function renderOverviewCalendar() {
    const gridEl = document.getElementById('historyOvCalGrid');
    const titleEl = document.getElementById('historyOvCalMonthTitle');
    const nextBtn = document.getElementById('historyOvCalNextBtn');
    if (!gridEl || !titleEl) return;

    const maxDateStr = _todaySummaryBaseDate || _loadedStatsDate || getTodayDateString();
    const maxParts = maxDateStr.split('-').map(Number);
    const maxYear = maxParts[0];
    const maxMonth = maxParts[1] - 1;

    if (!_ovCalViewYear) {
        _ovCalViewYear = maxYear;
        _ovCalViewMonth = maxMonth;
    }

    titleEl.textContent = (PL_MONTH_NAMES[_ovCalViewMonth] || '') + ' ' + _ovCalViewYear;

    if (nextBtn) {
        const isAtOrAfterCurrentMonth = (_ovCalViewYear > maxYear) || (_ovCalViewYear === maxYear && _ovCalViewMonth >= maxMonth);
        nextBtn.disabled = isAtOrAfterCurrentMonth;
    }

    const selectedStr = _getOverviewCalendarActiveDate(_ovCalTarget);
    const firstOfMonth = new Date(Date.UTC(_ovCalViewYear, _ovCalViewMonth, 1, 12, 0, 0));
    const jsDay = firstOfMonth.getUTCDay();
    const mondayOffset = (jsDay + 6) % 7;
    const startUtc = new Date(Date.UTC(_ovCalViewYear, _ovCalViewMonth, 1 - mondayOffset, 12, 0, 0));

    let html = '';
    for (let i = 0; i < 42; i++) {
        const cellDate = new Date(startUtc.getTime() + i * 86400000);
        const cy = cellDate.getUTCFullYear();
        const cm = cellDate.getUTCMonth();
        const cd = cellDate.getUTCDate();
        const iso = cy + '-' + String(cm + 1).padStart(2, '0') + '-' + String(cd).padStart(2, '0');

        const isOutside = (cm !== _ovCalViewMonth);
        const isFuture = (iso > maxDateStr);
        const isSelected = (iso === selectedStr);
        const isToday = (iso === maxDateStr);

        let cls = 'history-cal-day';
        if (isOutside) cls += ' is-outside';
        if (isSelected) cls += ' is-selected';
        if (isToday) cls += ' is-today';

        html += '\x3Cbutton type="button" class="' + cls + '" data-ov-cal-date="' + iso + '"' +
            (isFuture ? ' disabled' : '') +
            ' aria-pressed="' + (isSelected ? 'true' : 'false') + '"' +
            ' title="' + escapeHTML(formatPlDateFull(iso)) + '"\x3E' + cd + '\x3C/button\x3E';
    }

    gridEl.innerHTML = html;
    gridEl.querySelectorAll('.history-cal-day[data-ov-cal-date]:not(:disabled)').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const chosen = this.dataset.ovCalDate || '';
            const target = _ovCalTarget;
            toggleOverviewCalendar('', null, false);
            if (!chosen) return;
            if (target === 'dailyStats') {
                selectDailyStatsDay(chosen, false);
            } else if (target === 'cancelled') {
                selectCancelledTrainsDay(chosen, false);
            }
        });
    });
}

function initOverviewCalendar() {
    const pop = document.getElementById('historyOverviewCalPopover');
    const prevBtn = document.getElementById('historyOvCalPrevBtn');
    const nextBtn = document.getElementById('historyOvCalNextBtn');
    const todayBtn = document.getElementById('historyOvCalTodayBtn');
    const closeBtn = document.getElementById('historyOvCalCloseBtn');
    if (!pop) return;

    if (prevBtn) {
        prevBtn.addEventListener('click', function() {
            _ovCalViewMonth--;
            if (_ovCalViewMonth < 0) {
                _ovCalViewMonth = 11;
                _ovCalViewYear--;
            }
            renderOverviewCalendar();
        });
    }
    if (nextBtn) {
        nextBtn.addEventListener('click', function() {
            const maxParts = (_todaySummaryBaseDate || _loadedStatsDate || getTodayDateString()).split('-').map(Number);
            if (_ovCalViewYear > maxParts[0] || (_ovCalViewYear === maxParts[0] && _ovCalViewMonth >= maxParts[1] - 1)) return;
            _ovCalViewMonth++;
            if (_ovCalViewMonth > 11) {
                _ovCalViewMonth = 0;
                _ovCalViewYear++;
            }
            renderOverviewCalendar();
        });
    }
    if (todayBtn) {
        todayBtn.addEventListener('click', function() {
            const target = _ovCalTarget;
            toggleOverviewCalendar('', null, false);
            if (target === 'dailyStats') {
                selectDailyStatsDay(0, false);
            } else if (target === 'cancelled') {
                selectCancelledTrainsDay(0, false);
            }
        });
    }
    if (closeBtn) {
        closeBtn.addEventListener('click', function() {
            toggleOverviewCalendar('', null, false);
        });
    }
    document.addEventListener('click', function(e) {
        if (!_ovCalIsOpen) return;
        if (pop.contains(e.target)) return;
        if (_ovCalAnchorBtn && _ovCalAnchorBtn.contains(e.target)) return;
        toggleOverviewCalendar('', null, false);
    });
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && _ovCalIsOpen) {
            toggleOverviewCalendar('', null, false);
        }
    });
    window.addEventListener('resize', function() {
        if (_ovCalIsOpen) positionOverviewCalendarPopover();
    });
    window.addEventListener('scroll', function() {
        if (_ovCalIsOpen && !pop.classList.contains('is-viewport-fit')) {
            positionOverviewCalendarPopover();
        }
    }, { passive: true });
}

function initHistoryCalendar() {
    const trigBtn = document.getElementById('historyDateTriggerBtn');
    const prevBtn = document.getElementById('historyCalPrevBtn');
    const nextBtn = document.getElementById('historyCalNextBtn');
    const todayBtn = document.getElementById('historyCalTodayBtn');
    const closeBtn = document.getElementById('historyCalCloseBtn');
    const wrap = document.getElementById('historyDatePickerWrap');

    if (trigBtn) {
        trigBtn.addEventListener('click', function() {
            toggleHistoryCalendar();
        });
    }
    if (prevBtn) {
        prevBtn.addEventListener('click', function() {
            _calViewMonth--;
            if (_calViewMonth < 0) {
                _calViewMonth = 11;
                _calViewYear--;
            }
            renderHistoryCalendar();
        });
    }
    if (nextBtn) {
        nextBtn.addEventListener('click', function() {
            const todayParts = getTodayDateString().split('-').map(Number);
            if (_calViewYear > todayParts[0] || (_calViewYear === todayParts[0] && _calViewMonth >= todayParts[1] - 1)) return;
            _calViewMonth++;
            if (_calViewMonth > 11) {
                _calViewMonth = 0;
                _calViewYear++;
            }
            renderHistoryCalendar();
        });
    }
    if (todayBtn) {
        todayBtn.addEventListener('click', function() {
            setHistoryDateValue(getTodayDateString());
            toggleHistoryCalendar(false);
        });
    }
    if (closeBtn) {
        closeBtn.addEventListener('click', function() {
            toggleHistoryCalendar(false);
        });
    }
    document.addEventListener('click', function(e) {
        if (_calIsOpen && wrap && !wrap.contains(e.target)) {
            toggleHistoryCalendar(false);
        }
    });
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && _calIsOpen) {
            toggleHistoryCalendar(false);
        }
    });
    window.addEventListener('resize', function() {
        if (_calIsOpen) positionHistoryCalendarPopover();
    });
}

function syncHistoryFabDock() {
    const fabWrap = document.getElementById('historyFabContainer');
    const navTopBtn = document.getElementById('historyFabNavTopBtn');
    const navStatsBtn = document.getElementById('historyFabNavStatsBtn');
    const navCancBtn = document.getElementById('historyFabNavCancelledBtn');
    const sepEl = document.getElementById('historyFabSep');
    const topBtn = document.getElementById('historyFabScrollTopBtn');
    const clearBtn = document.getElementById('historyFabClearFormBtn');
    if (!fabWrap) return;

    const hasTopCard = Boolean(document.getElementById('historyTopDelayedCard'));
    const hasStatsCard = Boolean(document.getElementById('historyDailyStatsCard'));
    const hasCancCard = Boolean(document.getElementById('historyCancelledCard'));
    if (navTopBtn) navTopBtn.hidden = !hasTopCard;
    if (navStatsBtn) navStatsBtn.hidden = !hasStatsCard;
    if (navCancBtn) navCancBtn.hidden = !hasCancCard;

    const scrolledDown = (window.scrollY || document.documentElement.scrollTop || 0) > 240;
    const trainInput = document.getElementById('historyTrainInput');
    const resultBox = document.getElementById('historyResultBox');
    const hasInput = Boolean(trainInput && String(trainInput.value || '').trim().length > 0);
    const hasResult = Boolean(resultBox && resultBox.style.display !== 'none' && String(resultBox.innerHTML || '').trim().length > 0);
    const showClear = hasInput || hasResult;

    if (topBtn) topBtn.hidden = !scrolledDown;
    if (clearBtn) clearBtn.hidden = !showClear;
    if (sepEl) sepEl.hidden = (!scrolledDown && !showClear);
    fabWrap.hidden = false;
}

const HISTORY_FAB_COLLAPSED_STORAGE_KEY = 'AKB_HISTORY_FAB_COLLAPSED_V1';

function isCompactHistoryFabViewport() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(max-width: 1120px), (max-height: 500px)').matches;
}

function applyHistoryFabCollapsedUi(collapsed) {
    const fabWrap = document.getElementById('historyFabContainer');
    const btn = document.getElementById('historyFabCollapseToggleBtn');
    const icon = document.getElementById('historyFabCollapseToggleIcon');
    const isCollapsed = Boolean(collapsed);
    if (fabWrap) {
        fabWrap.classList.toggle('is-collapsed', isCollapsed);
    }
    if (btn) {
        btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        btn.title = isCollapsed ? 'Rozwiń pasek szybkich akcji' : 'Zwiń pasek szybkich akcji';
    }
    if (icon) {
        icon.textContent = isCollapsed ? 'tune' : 'keyboard_arrow_down';
    }
}

function toggleHistoryFabCollapsed(forceState) {
    const fabWrap = document.getElementById('historyFabContainer');
    const current = Boolean(fabWrap && fabWrap.classList.contains('is-collapsed'));
    const next = (typeof forceState === 'boolean') ? forceState : !current;
    try { localStorage.setItem(HISTORY_FAB_COLLAPSED_STORAGE_KEY, next ? '1' : '0'); } catch (e) {}
    applyHistoryFabCollapsedUi(next);
}

function initHistoryFabCollapsedState() {
    let rawSaved = null;
    try { rawSaved = localStorage.getItem(HISTORY_FAB_COLLAPSED_STORAGE_KEY); } catch (e) {}
    const shouldCollapse = (rawSaved === '1')
        ? true
        : ((rawSaved === '0') ? false : isCompactHistoryFabViewport());
    applyHistoryFabCollapsedUi(shouldCollapse);
}

function initHistoryFabDock() {
    const fabWrap = document.getElementById('historyFabContainer');
    const topBtn = document.getElementById('historyFabScrollTopBtn');
    const clearBtn = document.getElementById('historyFabClearFormBtn');
    const collapseBtn = document.getElementById('historyFabCollapseToggleBtn');
    if (fabWrap) {
        fabWrap.querySelectorAll('[data-fab-jump]').forEach(function(btn) {
            btn.addEventListener('click', function() {
                jumpToHistorySection(String(this.dataset.fabJump || ''));
            });
        });
    }
    if (topBtn) {
        topBtn.addEventListener('click', function() {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }
    if (clearBtn) {
        clearBtn.addEventListener('click', function() {
            clearHistoryTrainSearch();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }
    if (collapseBtn) {
        collapseBtn.addEventListener('click', function() {
            toggleHistoryFabCollapsed();
        });
    }
    initHistoryFabCollapsedState();
    window.addEventListener('resize', function() {
        let rawSaved = null;
        try { rawSaved = localStorage.getItem(HISTORY_FAB_COLLAPSED_STORAGE_KEY); } catch (e) {}
        if (rawSaved === null) {
            applyHistoryFabCollapsedUi(isCompactHistoryFabViewport());
        }
    });
    window.addEventListener('scroll', syncHistoryFabDock, { passive: true });
    syncHistoryFabDock();
}

function syncHistoryTrainClearBtn() {
    const trainInput = document.getElementById('historyTrainInput');
    const clearBtn = document.getElementById('historyTrainClearBtn');
    if (clearBtn) {
        const hasValue = Boolean(trainInput && String(trainInput.value || '').trim().length > 0);
        clearBtn.hidden = !hasValue;
    }
    syncHistoryFabDock();
}

function clearHistoryTrainSearch() {
    const trainInput = document.getElementById('historyTrainInput');
    if (trainInput) {
        trainInput.value = '';
    }
    syncHistoryTrainClearBtn();
    _lastSearchQuery = null;
    _currentSelectedVariantId = '';
    _currentMapExpanded = false;
    destroyHistoryRouteMap();
    hideStatus();
    const resultBox = document.getElementById('historyResultBox');
    if (resultBox) {
        resultBox.style.display = 'none';
        resultBox.innerHTML = '';
    }
    syncHistoryFabDock();
    syncHistoryUrlState(false);
    if (trainInput) {
        trainInput.focus();
    }
}

function applyUrlStateFromLocation() {
    const params = new URLSearchParams(window.location.search);
    const qDate = String(params.get('date') || '').trim();
    const qTrain = String(params.get('train') || '').trim();
    const qMode = String(params.get('mode') || '').trim();
    const qVariant = String(params.get('variant') || '').trim();
    const qMap = String(params.get('map') || '').trim();
    const trainInput = document.getElementById('historyTrainInput');

    _isApplyingUrlState = true;
    try {
        setHistorySearchMode(qMode === '7days' ? '7days' : 'single', false);
        setHistoryDateValue(/^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : getTodayDateString());
        if (trainInput) {
            trainInput.value = qTrain;
        }
        syncHistoryTrainClearBtn();

        if (qTrain && /^\d{4}-\d{2}-\d{2}$/.test(qDate)) {
            executeSearch(qTrain, qDate, {
                fromUrl: true,
                preferredVariantId: qVariant,
                autoOpenMap: (qMap === '1')
            });
        } else {
            _lastSearchQuery = null;
            _currentSelectedVariantId = '';
            _currentMapExpanded = false;
            destroyHistoryRouteMap();
            hideStatus();
            const resultBox = document.getElementById('historyResultBox');
            if (resultBox) {
                resultBox.style.display = 'none';
                resultBox.innerHTML = '';
            }
            document.title = DEFAULT_HISTORY_PAGE_TITLE;
        }
    } finally {
        _isApplyingUrlState = false;
    }
}

document.addEventListener('DOMContentLoaded', function() {
    initThemeToggle();
    initHistoryMenu();
    initHistoryCalendar();
    initOverviewCalendar();
    initHistoryFabDock();
    renderRecentChips();
    const dbRefreshBtn = document.getElementById('historyDbRefreshBtn');
    if (dbRefreshBtn) {
        dbRefreshBtn.addEventListener('click', function() {
            handleManualDbRefresh({ silentAuto: false });
        });
    }
    loadTodayOverview();

    const dateInput = document.getElementById('historyDateInput');
    const trainInput = document.getElementById('historyTrainInput');
    const trainClearBtn = document.getElementById('historyTrainClearBtn');
    const form = document.getElementById('historySearchForm');
    if (trainInput) {
        trainInput.addEventListener('input', syncHistoryTrainClearBtn);
    }
    if (trainClearBtn) {
        trainClearBtn.addEventListener('click', function() {
            clearHistoryTrainSearch();
        });
    }
    syncHistoryTrainClearBtn();
    const modeBtns = document.querySelectorAll('.history-mode-btn[data-mode]');
    modeBtns.forEach(function(btn) {
        btn.addEventListener('click', function() {
            setHistorySearchMode(this.dataset.mode, true);
        });
    });

    if (form) {
        form.addEventListener('submit', function(e) {
            e.preventDefault();
            toggleHistoryCalendar(false);
            const d = dateInput ? dateInput.value : '';
            const t = trainInput ? trainInput.value : '';
            executeSearch(t, d);
        });
    }

    window.addEventListener('popstate', function() {
        applyUrlStateFromLocation();
    });
    window.addEventListener('resize', syncTopDelayedControlsLayout);

    applyUrlStateFromLocation();
});
