window.showGlobalProgress = function() {
    const el = document.getElementById('global-progress-bar');
    if (el) el.style.display = 'block';
};
window.hideGlobalProgress = function() {
    const el = document.getElementById('global-progress-bar');
    if (el) el.style.display = 'none';
};
import { stacjaDb, db, trainsDb, publicDb } from '../firebase-config.js';
import { formatFirebaseError } from './firebase_errors.js';
import './native_bridge.js';
import './app_updater.js';
import './beta_logger.js';
import { 
    pobierzSzybkieOpoznienia, 
    pobierzAktywnyKursZCache,
    pobierzSzczegolyPociagu, 
    pobierzOpoznienieDlaPociagu, 
    pobierzStanPakietuOpoznien,
    generujLiveDelayBannerHTML, 
    generujStacjaDelayBadgeHTML,
    formatujStatusOpoznienia,
    klasyfikujStopienOpoznienia,
    czyOpoznieniaWylaczone,
    analizujCzescioweOdwolanie,
    analizujObjazdPociagu,
    scalZduplikowaneStacjeLive,
    stacjaMaKomunikatOdwolania
} from './delays.js';
import { collection, getDocs, addDoc, getDoc, doc, setDoc, arrayUnion, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// GLOBALNY MOTYW DLA KLIENTA (ZGODNY Z SYSTEMEM LUB DOMYŚLNIE CIEMNY)
const themeToggle = document.getElementById('theme-toggle');
const themeIcon = document.getElementById('themeIcon');

function getSystemTheme() {
    try {
        if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
            return 'dark';
        }
        if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
            return 'light';
        }
    } catch (e) {}
    return 'dark'; // Domyślny fallback gdy brak możliwości odczytu
}

function syncThemeUI(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    if (themeIcon) {
        themeIcon.innerText = theme === 'dark' ? 'light_mode' : 'dark_mode';
    }
    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) {
        const isMourning = document.documentElement.getAttribute('data-mourning') === 'true';
        if (isMourning) {
            metaThemeColor.setAttribute('content', '#000000');
        } else {
            metaThemeColor.setAttribute('content', theme === 'dark' ? '#0f172a' : '#2563eb');
        }
    }
}

window.resetThemeToAuto = function() {
    if (document.documentElement.getAttribute('data-mourning') === 'true') {
        alert('W trakcie aktywnego trybu żałoby obowiązuje wyłącznie motyw ciemny.');
        return;
    }
    localStorage.removeItem('AKB_THEME_PREFERENCE');
    localStorage.removeItem('theme');
    const sysTheme = getSystemTheme();
    syncThemeUI(sysTheme);
    alert('Przywrócono motyw automatyczny (' + (sysTheme === 'dark' ? 'Tryb Ciemny' : 'Tryb Jasny') + '), zgodny z systemem Twojego urządzenia.');
};

window.toggleMenuSettingsSection = function(forceOpen) {
    const btn = document.getElementById('btnToggleMenuSettings');
    const body = document.getElementById('menuSettingsCollapsible');
    if (!btn || !body) return;
    const isCurrentlyOpen = !body.hidden;
    const nextOpen = (typeof forceOpen === 'boolean') ? forceOpen : !isCurrentlyOpen;
    body.hidden = !nextOpen;
    btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    if (nextOpen) {
        if (typeof window.syncSearchAbandonTtlUI === 'function') window.syncSearchAbandonTtlUI();
        if (typeof window.syncRouteDelayDisplayModeUI === 'function') window.syncRouteDelayDisplayModeUI();
        if (typeof window.updateStationAlertsMenuButton === 'function') window.updateStationAlertsMenuButton();
    }
};

window.resetDefaultSettings = function() {
    const confirmMsg =
        'Czy przywrócić ustawienia domyślne?\n\n' +
        '• Czcionka: domyślna (16 px)\n' +
        '• Motyw: systemowy (Auto)\n' +
        '• Auto-czyszczenie: po 60 min\n' +
        '• Format opóźnień na trasie: Minuty (+15m)\n' +
        '• Alarm stacyjny, lektor TTS i kanał krytyczny: WŁĄCZONE\n\n' +
        'Twoja sekcja DK, Ulubione i pobrane bazy offline zostaną zachowane.';
    if (!confirm(confirmMsg)) return;

    // 1. Czcionka domyślna (16 px)
    try { localStorage.removeItem('fontSize'); } catch (e) {}
    if (typeof window.applySavedFontSize === 'function') {
        window.applySavedFontSize();
    } else {
        document.documentElement.style.fontSize = '16px';
    }
    if (typeof window.updateStickyTrainHeaderHeight === 'function') {
        window.updateStickyTrainHeaderHeight();
    }

    // 2. Motyw systemowy (Auto) z poszanowaniem trybu żałoby
    const isMourning = document.documentElement.getAttribute('data-mourning') === 'true';
    let themeSummary = 'ciemny (aktywny tryb żałoby)';
    if (!isMourning) {
        try {
            localStorage.removeItem('AKB_THEME_PREFERENCE');
            localStorage.removeItem('theme');
        } catch (e) {}
        const sysTheme = getSystemTheme();
        syncThemeUI(sysTheme);
        themeSummary = 'systemowy (' + (sysTheme === 'dark' ? 'Tryb Ciemny' : 'Tryb Jasny') + ')';
    }

    // 3. Auto-czyszczenie po bezczynności -> 60 min
    try { localStorage.removeItem('AKB_SEARCH_ABANDON_TTL_MIN'); } catch (e) {}
    if (typeof window.syncSearchAbandonTtlUI === 'function') {
        window.syncSearchAbandonTtlUI();
    }

    // 4. Format opóźnień na trasie -> Minuty (+15m)
    try { localStorage.removeItem('AKB_ROUTE_DELAY_DISPLAY_MODE'); } catch (e) {}
    if (typeof window.setRouteDelayDisplayMode === 'function') {
        window.setRouteDelayDisplayMode('minutes');
    }

    // 5. Alarm stacyjny + Lektor TTS + Kanał krytyczny -> WŁĄCZONE (domyślny stan Stacja Alert)
    try {
        localStorage.setItem('AKB_STATION_ALERTS_ENABLED', 'true');
        localStorage.setItem('SA_TTS_APPROACH_ENABLED', 'true');
        localStorage.setItem('SA_CRITICAL_ALERTS_MODE', 'true');
    } catch (e) {}
    const native = window.StacjaNative || window.AkbNative;
    if (native && native.isNative) {
        if (typeof native.setBackgroundAlertsEnabled === 'function') native.setBackgroundAlertsEnabled(true);
        if (typeof native.setBackgroundTtsEnabled === 'function') native.setBackgroundTtsEnabled(true);
        if (typeof native.setCriticalModeEnabled === 'function') native.setCriticalModeEnabled(true);
    }
    if (typeof window.updateStationAlertsMenuButton === 'function') {
        window.updateStationAlertsMenuButton();
    }
    if (typeof window.refreshPermissionsReadinessUi === 'function') {
        window.refreshPermissionsReadinessUi(false);
    }
    if (typeof window.syncDutyQueueFromNative === 'function') {
        window.syncDutyQueueFromNative();
    }

    alert('Przywrócono ustawienia domyślne:\n• Czcionka: 16 px\n• Motyw: ' + themeSummary + '\n• Auto-czyszczenie: 60 min\n• Opóźnienia: Minuty (+15m)\n• Alarm stacyjny, TTS i kanał krytyczny: włączone');
};

if (themeToggle && themeIcon) {
    const isMourningInit = (document.documentElement.getAttribute('data-mourning') === 'true' || localStorage.getItem('AKB_MOURNING_ACTIVE') === 'true');
    let savedPref = localStorage.getItem('AKB_THEME_PREFERENCE');
    let effectiveTheme = 'dark';
    if (isMourningInit) {
        effectiveTheme = 'dark';
    } else if (savedPref === 'dark' || savedPref === 'light') {
        effectiveTheme = savedPref;
    } else {
        effectiveTheme = getSystemTheme();
    }
    syncThemeUI(effectiveTheme);
    
    themeToggle.addEventListener('click', () => {
        if (document.documentElement.getAttribute('data-mourning') === 'true') {
            return; // W trybie żałoby tryb jasny jest dezaktywowany
        }
        const themeNow = document.documentElement.getAttribute('data-theme') || 'dark';
        const newTheme = themeNow === 'dark' ? 'light' : 'dark';
        localStorage.setItem('AKB_THEME_PREFERENCE', newTheme);
        localStorage.setItem('theme', newTheme);
        syncThemeUI(newTheme);
    });

    if (window.matchMedia) {
        const mqlDark = window.matchMedia('(prefers-color-scheme: dark)');
        const mqlHandler = (e) => {
            if (document.documentElement.getAttribute('data-mourning') === 'true') return;
            if (!localStorage.getItem('AKB_THEME_PREFERENCE')) {
                const sysTheme = e.matches ? 'dark' : 'light';
                syncThemeUI(sysTheme);
            }
        };
        if (mqlDark.addEventListener) {
            mqlDark.addEventListener('change', mqlHandler);
        } else if (mqlDark.addListener) {
            mqlDark.addListener(mqlHandler);
        }
    }
}

window.addEventListener('click', (e) => {
    if (e.target.classList.contains('menu-overlay')) {
        if (e.target.id === 'telemetryModal') {
            const modalBox = e.target.querySelector('.glass-modal');
            if (modalBox) {
                modalBox.style.transition = 'transform 0.15s ease';
                modalBox.style.transform = 'scale(1.05)';
                setTimeout(() => modalBox.style.transform = 'scale(1)', 150);
            }
            return;
        }
        if (e.target.id === 'sectionModal') {
            if (!hasValidUserSection()) {
                const modalBox = e.target.querySelector('.glass-modal');
                if (modalBox) {
                    modalBox.style.transition = 'transform 0.15s ease';
                    modalBox.style.transform = 'scale(1.05)';
                    setTimeout(() => modalBox.style.transform = 'scale(1)', 150);
                }
                return;
            }
            e.target.classList.remove('active');
            setTimeout(() => {
                if (!e.target.classList.contains('active')) e.target.style.display = 'none';
            }, 200);
            return;
        }
        if (e.target.id === 'pwaInstallSheet') {
            if (typeof window.closePwaInstallSheet === 'function') {
                window.closePwaInstallSheet(true);
            }
            return;
        }
        e.target.classList.remove('active');
    }
});

const STORAGE_KEY = 'kasy_biletowe_v6_data';
const SYNC_KEY = 'kasy_biletowe_v6_sync';
const TRAINS_KEY = 'kasy_biletowe_v6_trains';
const RESERVATIONS_KEY = 'kasy_biletowe_v6_reservations_zrj';
let bazaDanych = [];
let bazaPociagow = [];
let bazaRezerwacjiZRJ = [];

const DEFAULT_DOMESTIC_NOTICE_FULL = 'Pociąg {numer} objęty jest obowiązkową rezerwacją miejsc. Brak możliwości wystawienia biletów BEZ GWARANCJI MIEJSCA DO SIEDZENIA.';
const DEFAULT_DOMESTIC_NOTICE_PARTIAL = 'Pociąg {numer} objęty jest obowiązkową rezerwacją miejsc na odcinku: {odcinek}. Na tym odcinku brak możliwości wystawienia biletów BEZ GWARANCJI MIEJSCA DO SIEDZENIA.';
const DEFAULT_INTL_NOTICE_FULL = 'Pociąg {numer} {nazwa} (granica: {stacja_graniczna}, kierunek: {stacja_koncowa}) jest pociągiem międzynarodowym objętym obowiązkową rezerwacją miejsc.';
const DEFAULT_INTL_NOTICE_PARTIAL = 'Pociąg {numer} {nazwa} objęty jest obowiązkową rezerwacją miejsc na odcinku międzynarodowym: {odcinek}.';

let bazaKomunikatowRezerwacji = {
    domesticFull: DEFAULT_DOMESTIC_NOTICE_FULL,
    domesticPartial: DEFAULT_DOMESTIC_NOTICE_PARTIAL,
    defaultIntlId: '',
    international: []
};

function normalizeReservationNoticesConfig(rawNotices) {
    const src = (rawNotices && typeof rawNotices === 'object') ? rawNotices : {};
    const domFull = String(src.domesticFull || '').trim() || DEFAULT_DOMESTIC_NOTICE_FULL;
    const domPartial = String(src.domesticPartial || '').trim() || DEFAULT_DOMESTIC_NOTICE_PARTIAL;
    const rawIntl = Array.isArray(src.international) ? src.international : [];
    const seen = new Set();
    const international = [];
    rawIntl.forEach(item => {
        if (!item || typeof item !== 'object') return;
        const id = String(item.id || '').trim();
        if (!id || seen.has(id)) return;
        seen.add(id);
        international.push({
            id: id,
            nazwa: String(item.nazwa || '').trim(),
            tresc: String(item.tresc || '').trim()
        });
    });
    let defaultIntlId = String(src.defaultIntlId || '').trim();
    if (defaultIntlId && !seen.has(defaultIntlId)) {
        defaultIntlId = '';
    }
    return {
        domesticFull: domFull,
        domesticPartial: domPartial,
        defaultIntlId: defaultIntlId,
        international: international
    };
}

function applyCachedReservationsPayload(payload) {
    if (Array.isArray(payload)) {
        bazaRezerwacjiZRJ = normalizeReservationsZrjList(payload);
        bazaKomunikatowRezerwacji = normalizeReservationNoticesConfig(null);
    } else if (payload && typeof payload === 'object') {
        const list = Array.isArray(payload.zrjList) ? payload.zrjList : [];
        bazaRezerwacjiZRJ = normalizeReservationsZrjList(list);
        bazaKomunikatowRezerwacji = normalizeReservationNoticesConfig(payload.notices);
    }
}

function normalizeReservationScope(raw) {
    const val = String(raw || '').trim().toLowerCase();
    if (val === 'international' || val === 'intl' || val === 'miedzynarodowy') return 'international';
    if (val === 'domestic' || val === 'krajowy' || val === 'pl') return 'domestic';
    return 'auto';
}

function normalizeReservationsZrjList(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList.map(z => {
        const numList = Array.isArray(z && z.numery) ? z.numery : [];
        const cleanNums = numList.map(n => String(n || '').trim()).filter(Boolean);
        const rawTypes = (z && z.typyNumerow && typeof z.typyNumerow === 'object') ? z.typyNumerow : {};
        const typyNumerow = {};
        Object.keys(rawTypes).forEach(k => {
            const cleanKey = String(k || '').trim();
            const sc = normalizeReservationScope(rawTypes[k]);
            if (cleanKey && sc !== 'auto') {
                typyNumerow[cleanKey] = sc;
            }
        });
        const rawNoticesMap = (z && z.komunikatyNumerow && typeof z.komunikatyNumerow === 'object') ? z.komunikatyNumerow : {};
        const komunikatyNumerow = {};
        Object.keys(rawNoticesMap).forEach(k => {
            const cleanKey = String(k || '').trim();
            const nId = String(rawNoticesMap[k] || '').trim();
            if (cleanKey && nId) {
                komunikatyNumerow[cleanKey] = nId;
            }
        });
        const rawSegs = Array.isArray(z && z.odcinki) ? z.odcinki : [];
        const odcinki = [];
        const odcinkiByNum = new Map();
        const seenSegKeys = new Set();

        rawSegs.forEach(s => {
            if (!s || typeof s !== 'object') return;
            const numer = String(s.numer || '').trim();
            const odStacji = String(s.odStacji || '').trim().toUpperCase();
            const doStacji = String(s.doStacji || '').trim().toUpperCase();
            if (!numer || !odStacji || !doStacji || odStacji === doStacji) return;
            const key = numer + '|' + odStacji + '|' + doStacji;
            if (seenSegKeys.has(key)) return;
            seenSegKeys.add(key);
            const segTyp = normalizeReservationScope(s.typ);
            const segNoticeId = String(s.komunikatId || '').trim();
            const cleanSeg = { numer: numer, odStacji: odStacji, doStacji: doStacji };
            if (segTyp !== 'auto') cleanSeg.typ = segTyp;
            if (segNoticeId) cleanSeg.komunikatId = segNoticeId;
            odcinki.push(cleanSeg);
            if (!odcinkiByNum.has(numer)) {
                odcinkiByNum.set(numer, []);
            }
            const segEntry = { odStacji: odStacji, doStacji: doStacji };
            if (segTyp !== 'auto') segEntry.typ = segTyp;
            if (segNoticeId) segEntry.komunikatId = segNoticeId;
            odcinkiByNum.get(numer).push(segEntry);
        });

        return {
            id: String((z && z.id) || ''),
            nazwa: String((z && z.nazwa) || ''),
            odData: String((z && z.odData) || ''),
            doData: String((z && z.doData) || ''),
            numery: cleanNums,
            numerySet: new Set(cleanNums),
            typyNumerow: typyNumerow,
            komunikatyNumerow: komunikatyNumerow,
            odcinki: odcinki,
            odcinkiByNum: odcinkiByNum
        };
    }).filter(z => z.numerySet.size > 0 || z.odcinkiByNum.size > 0);
}

window.formatReservationSegmentsText = function(segments) {
    if (!Array.isArray(segments) || segments.length === 0) return '';
    return segments
        .map(s => String((s && s.odStacji) || '').trim() + ' \u2013 ' + String((s && s.doStacji) || '').trim())
        .filter(Boolean)
        .join(', ');
};

window.getTrainCategoryForNumber = function(trainNumber) {
    const cleanNum = String(trainNumber || '').split('/')[0].trim();
    if (!cleanNum || !Array.isArray(bazaPociagow) || bazaPociagow.length === 0) return '';
    for (let i = 0; i < bazaPociagow.length; i++) {
        const p = bazaPociagow[i];
        if (!p || !p.numer || !p.kategoria) continue;
        const pNum = String(p.numer).split('/')[0].trim();
        if (pNum === cleanNum) {
            return String(p.kategoria).trim();
        }
    }
    return '';
};

window.getTrainCategoryBadgeHTML = function(kategoria, extraClass = '') {
    const raw = String(kategoria || '').trim().toUpperCase();
    if (!raw) return '';
    const primary = raw.split(/[\/,\s-]+/)[0].trim();
    let catCls = 'cat-other';
    if (primary === 'EIP') catCls = 'cat-eip';
    else if (primary === 'EIC') catCls = 'cat-eic';
    else if (primary === 'EC') catCls = 'cat-ec';
    else if (primary === 'EN') catCls = 'cat-en';
    else if (primary === 'IC' || primary === 'IC+') catCls = 'cat-ic';
    else if (primary === 'TLK') catCls = 'cat-tlk';
    else if (primary === 'ICBUS') catCls = 'cat-icbus';
    const cls = 'train-cat-badge ' + catCls + (extraClass ? (' ' + extraClass) : '');
    return '\x3Cspan class="' + cls + '" title="Kategoria handlowa pociągu: ' + escapeHTML(raw) + '"\x3E' + escapeHTML(raw) + '\x3C/span\x3E';
};

window.formatPlatformRoman = function(rawPeron) {
    const raw = String(rawPeron || '').trim();
    if (!raw) return '';
    const toRoman = function(num) {
        if (!num || num < 1 || num > 39) return String(num);
        const vals = [10, 9, 5, 4, 1];
        const syms = ['X', 'IX', 'V', 'IV', 'I'];
        let n = num;
        let out = '';
        for (let i = 0; i < vals.length; i++) {
            while (n >= vals[i]) {
                out += syms[i];
                n -= vals[i];
            }
        }
        return out;
    };
    return raw.split('/').map(function(seg) {
        const s = seg.trim();
        const m = s.match(/^(\d+)([a-zA-Z]*)$/);
        if (m) {
            return toRoman(parseInt(m[1], 10)) + (m[2] || '');
        }
        return s;
    }).join('/');
};

window.resolveStationPlatformForDate = function(stacjaObj, dateStr = '') {
    if (!stacjaObj || typeof stacjaObj !== 'object') return null;
    if (dateStr && Array.isArray(stacjaObj.peron_warianty) && stacjaObj.peron_warianty.length > 0) {
        for (let i = 0; i < stacjaObj.peron_warianty.length; i++) {
            const v = stacjaObj.peron_warianty[i];
            if (v && Array.isArray(v.d) && v.d.includes(dateStr)) {
                const vp = v.p ? String(v.p).trim() : '';
                const vt = v.t ? String(v.t).trim() : '';
                if (vp || vt) {
                    return { peron: vp, tor: vt, isVariant: true };
                }
            }
        }
    }
    const baseP = stacjaObj.peron ? String(stacjaObj.peron).trim() : '';
    const baseT = stacjaObj.tor ? String(stacjaObj.tor).trim() : '';
    if (baseP || baseT) {
        return { peron: baseP, tor: baseT, isVariant: false };
    }
    return null;
};

window.isForeignStationName = function(stationName) {
    const norm = String(stationName || '').trim().toUpperCase();
    if (!norm || !window.stationCountries || typeof window.stationCountries !== 'object') return false;
    const country = window.stationCountries[norm];
    return Boolean(country && country !== 'Polska');
};

function _resolveTargetDateYmd(refDate = null) {
    if (refDate instanceof Date && !isNaN(refDate.getTime())) {
        return getLocalYYYYMMDD(refDate);
    }
    if (typeof refDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(refDate.trim())) {
        return refDate.trim();
    }
    return getLocalYYYYMMDD(new Date());
}

function findBestTrainForReservation(cleanNum, refDate = null, explicitTrainObj = null) {
    if (explicitTrainObj && typeof explicitTrainObj === 'object') {
        return explicitTrainObj;
    }
    const num = String(cleanNum || '').split('/')[0].trim();
    if (!num || !Array.isArray(bazaPociagow) || bazaPociagow.length === 0) return null;

    const candidates = [];
    for (let i = 0; i < bazaPociagow.length; i++) {
        const p = bazaPociagow[i];
        if (!p || !p.numer) continue;
        const pNum = String(p.numer).split('/')[0].trim();
        if (pNum === num) {
            candidates.push(p);
        }
    }
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];

    const targetDateStr = _resolveTargetDateYmd(refDate);
    const hasExtract = (typeof extractTrainRunDates === 'function');

    // 1. Preferuj wariant kursujący dokładnie w dniu targetDateStr
    if (hasExtract) {
        for (let i = 0; i < candidates.length; i++) {
            const dates = extractTrainRunDates(candidates[i]);
            if (dates.length > 0 && dates.includes(targetDateStr)) {
                return candidates[i];
            }
        }
        // 2. Jeśli brak kursu dokładnie w targetDateStr, wybierz wariant z najbliższą przyszłą datą (aktualny/nowy rozkład, nie archiwalny)
        let bestUpcoming = null;
        let bestUpcomingDate = '';
        let bestLatest = null;
        let bestLatestDate = '';
        for (let i = 0; i < candidates.length; i++) {
            const dates = extractTrainRunDates(candidates[i]).slice().sort();
            if (dates.length === 0) continue;
            const maxD = dates[dates.length - 1];
            if (!bestLatest || maxD > bestLatestDate) {
                bestLatest = candidates[i];
                bestLatestDate = maxD;
            }
            const nextD = dates.find(d => d >= targetDateStr);
            if (nextD && (!bestUpcoming || nextD < bestUpcomingDate)) {
                bestUpcoming = candidates[i];
                bestUpcomingDate = nextD;
            }
        }
        if (bestUpcoming) return bestUpcoming;
        if (bestLatest) return bestLatest;
    }

    return candidates[candidates.length - 1];
}

window.detectTrainInternationalAuto = function(trainNumber, segments = [], trainObj = null, refDate = null) {
    if (Array.isArray(segments) && segments.length > 0) {
        return segments.some(function(seg) {
            if (!seg || typeof seg !== 'object') return false;
            return window.isForeignStationName(seg.odStacji) || window.isForeignStationName(seg.doStacji);
        });
    }
    const cleanNum = String(trainNumber || '').split('/')[0].trim();
    const matched = findBestTrainForReservation(cleanNum, refDate, trainObj);
    const cat = (matched && matched.kategoria)
        ? String(matched.kategoria).trim()
        : (typeof window.getTrainCategoryForNumber === 'function' ? window.getTrainCategoryForNumber(cleanNum) : '');
    if (cat && /(^|[\/,\s-])(EC|EN)($|[\/,\s-])/i.test(cat)) {
        return true;
    }
    if (matched && Array.isArray(matched.stacje)) {
        for (let j = 0; j < matched.stacje.length; j++) {
            const stObj = matched.stacje[j];
            const stName = typeof stObj === 'string' ? stObj : (stObj && stObj.nazwa ? stObj.nazwa : '');
            if (window.isForeignStationName(stName)) return true;
        }
    }
    return false;
};

const BORDER_TARIFF_POINTS_MAP = {
    'CHAŁUPKI': 'Chałupki (Gr) [8802]',
    'RZEPIN': 'Kunowice (Gr) [8809]',
    'KUNOWICE': 'Kunowice (Gr) [8809]',
    'WĘGLINIEC': 'Horka (Gr) [8832]',
    'HORKA': 'Horka (Gr) [8832]',
    'MIĘDZYLESIE': 'Międzylesie (Gr) [8814]',
    'ZEBRZYDOWICE': 'Zebrzydowice (Gr) [8821]',
    'TRAKISZKI': 'Trakiszki (Gr) [8819]',
    'ZGORZELEC': 'Zgorzelec (Gr)',
    'SZCZECIN GUMIEŃCE': 'Szczecin Gumieńce (Gr)',
    'ZWARDOŃ': 'Zwardoń (Gr)',
    'MUSZYNA': 'Muszyna (Gr)',
    'PRZEMYŚL GŁÓWNY': 'Medyka (Gr)',
    'MEDYKA': 'Medyka (Gr)',
    'CHEŁM': 'Dorohusk (Gr)',
    'DOROHUSK': 'Dorohusk (Gr)',
    'HREBENNE': 'Hrebenne (Gr)',
    'TERESPOL': 'Terespol (Gr)'
};

function mapStationToBorderTariffPoint(stationName, strictOnly = false) {
    const clean = String(stationName || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const upper = clean.toUpperCase();
    if (BORDER_TARIFF_POINTS_MAP[upper]) {
        return BORDER_TARIFF_POINTS_MAP[upper];
    }
    const stripped = upper.replace(/\s*\(GR\.?[^)]*\)\s*$/i, '').replace(/\s+GR\.?$/i, '').trim();
    if (stripped && BORDER_TARIFF_POINTS_MAP[stripped]) {
        return BORDER_TARIFF_POINTS_MAP[stripped];
    }
    if (/\(gr\.?[^)]*\)/i.test(clean)) return clean;
    if (strictOnly) return '';
    return clean + ' (Gr)';
}

window.resolveTrainReservationContext = function(trainNumber, displayTrainNum = '', segmentsText = '', trainObj = null, refDate = null) {
    const cleanNum = String(trainNumber || displayTrainNum || '').split('/')[0].trim();
    const numTxt = String(displayTrainNum || trainNumber || '').trim() || 'ten';
    const segTxt = String(segmentsText || '').trim();
    let trainName = '';
    let endStation = '';
    let borderStation = '';

    const matched = findBestTrainForReservation(cleanNum, refDate, trainObj);
    if (matched) {
        trainName = String(matched.nazwa || '').trim();
        const stList = Array.isArray(matched.stacje) ? matched.stacje : [];
        const names = stList.map(stObj => {
            const raw = typeof stObj === 'string' ? stObj : (stObj && stObj.nazwa ? stObj.nazwa : '');
            return String(raw || '').trim();
        }).filter(Boolean);

        if (names.length > 0) {
            endStation = names[names.length - 1];

            // 1. Jawny punkt graniczny np. "(Gr)" / "(gr. DE)" / "Granica"
            for (let k = 0; k < names.length; k++) {
                if (/\(gr\.?[^)]*\)|granica/i.test(names[k])) {
                    borderStation = mapStationToBorderTariffPoint(names[k]);
                    break;
                }
            }
            // 2. Ostatnia stacja w Polsce przed pierwszą stacją zagraniczną (lub pierwsza w Polsce po zagranicznej)
            if (!borderStation) {
                for (let k = 0; k < names.length - 1; k++) {
                    const curForeign = window.isForeignStationName(names[k]);
                    const nextForeign = window.isForeignStationName(names[k + 1]);
                    if (!curForeign && nextForeign) {
                        borderStation = mapStationToBorderTariffPoint(names[k]);
                        break;
                    }
                    if (curForeign && !nextForeign) {
                        borderStation = mapStationToBorderTariffPoint(names[k + 1]);
                        break;
                    }
                }
            }
            // 3. Fallback: stacja znana z mapy punktów granicznych (gdy brak kraju w słowniku stacji)
            if (!borderStation) {
                for (let k = 0; k < names.length; k++) {
                    const upper = names[k].toUpperCase();
                    if (BORDER_TARIFF_POINTS_MAP[upper]) {
                        borderStation = BORDER_TARIFF_POINTS_MAP[upper];
                        break;
                    }
                }
            }
            // 4. Fallback: pierwsza stacja zagraniczna
            if (!borderStation) {
                for (let k = 0; k < names.length; k++) {
                    if (window.isForeignStationName(names[k])) {
                        borderStation = mapStationToBorderTariffPoint(names[k]);
                        break;
                    }
                }
            }
        }
    }

    return {
        numer: numTxt,
        nazwa: trainName,
        odcinek: segTxt,
        stacja_graniczna: borderStation || 'stacja graniczna',
        stacja_koncowa: endStation || 'stacja końcowa'
    };
};

window.formatReservationNoticeTemplate = function(templateStr, ctx) {
    const c = ctx || {};
    const out = String(templateStr || '')
        .replace(/\{numer\}/gi, String(c.numer || ''))
        .replace(/\{nazwa\}/gi, String(c.nazwa || ''))
        .replace(/\{odcinek\}/gi, String(c.odcinek || ''))
        .replace(/\{stacja_graniczna\}/gi, String(c.stacja_graniczna || ''))
        .replace(/\{stacja_koncowa\}/gi, String(c.stacja_koncowa || ''));
    return out.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();
};

function _findIntlNoticeTemplateById(noticeId) {
    const list = (bazaKomunikatowRezerwacji && Array.isArray(bazaKomunikatowRezerwacji.international))
        ? bazaKomunikatowRezerwacji.international
        : [];
    const targetId = String(noticeId || '').trim();
    if (targetId) {
        const found = list.find(n => n && n.id === targetId);
        if (found) return found;
    }
    const defId = (bazaKomunikatowRezerwacji && bazaKomunikatowRezerwacji.defaultIntlId)
        ? String(bazaKomunikatowRezerwacji.defaultIntlId).trim()
        : '';
    if (defId) {
        const foundDef = list.find(n => n && n.id === defId);
        if (foundDef) return foundDef;
    }
    return list.length > 0 ? list[0] : null;
}

window.getTrainReservationInfo = function(trainNumber, refDate = null, trainObj = null) {
    const empty = { hasReservation: false, isFull: false, isPartial: false, segments: [], scope: 'domestic', isInternational: false, noticeId: '' };
    const cleanNum = String(trainNumber || '').split('/')[0].trim();
    if (!cleanNum) return empty;

    // Automatyczna obowiązkowa rezerwacja dla pociągów kategorii EIP (Pendolino)
    const trainCat = (trainObj && trainObj.kategoria)
        ? String(trainObj.kategoria).trim()
        : (typeof window.getTrainCategoryForNumber === 'function' ? window.getTrainCategoryForNumber(cleanNum) : '');
    if (trainCat && /(^|[\/,\s-])EIP($|[\/,\s-])/i.test(trainCat)) {
        return { hasReservation: true, isFull: true, isPartial: false, segments: [], scope: 'domestic', isInternational: false, noticeId: '' };
    }

    if (!Array.isArray(bazaRezerwacjiZRJ) || bazaRezerwacjiZRJ.length === 0) return empty;

    const targetDateStr = _resolveTargetDateYmd(refDate);

    let isFull = false;
    let fullScopeOverride = 'auto';
    let fullNoticeId = '';
    const segments = [];
    const seenSeg = new Set();

    bazaRezerwacjiZRJ.forEach(z => {
        if (!z) return;
        if (z.odData && targetDateStr < z.odData) return;
        if (z.doData && targetDateStr > z.doData) return;

        if (z.numerySet && z.numerySet.has(cleanNum)) {
            isFull = true;
            const ov = (z.typyNumerow && z.typyNumerow[cleanNum]) ? normalizeReservationScope(z.typyNumerow[cleanNum]) : 'auto';
            if (ov !== 'auto') {
                fullScopeOverride = ov;
            }
            if (z.komunikatyNumerow && z.komunikatyNumerow[cleanNum]) {
                fullNoticeId = String(z.komunikatyNumerow[cleanNum]).trim();
            }
        }
        if (z.odcinkiByNum && z.odcinkiByNum.has(cleanNum)) {
            const list = z.odcinkiByNum.get(cleanNum) || [];
            list.forEach(seg => {
                const key = seg.odStacji + '|' + seg.doStacji;
                if (!seenSeg.has(key)) {
                    seenSeg.add(key);
                    const segOv = normalizeReservationScope(seg.typ);
                    const segIsIntl = (segOv === 'international')
                        ? true
                        : (segOv === 'domestic' ? false : window.detectTrainInternationalAuto(cleanNum, [seg], trainObj, refDate));
                    segments.push({
                        odStacji: seg.odStacji,
                        doStacji: seg.doStacji,
                        scope: segIsIntl ? 'international' : 'domestic',
                        isInternational: segIsIntl,
                        noticeId: seg.komunikatId ? String(seg.komunikatId).trim() : ''
                    });
                }
            });
        }
    });

    if (isFull) {
        const isIntl = (fullScopeOverride === 'international')
            ? true
            : (fullScopeOverride === 'domestic' ? false : window.detectTrainInternationalAuto(cleanNum, [], trainObj, refDate));
        return {
            hasReservation: true,
            isFull: true,
            isPartial: false,
            segments: [],
            scope: isIntl ? 'international' : 'domestic',
            isInternational: isIntl,
            noticeId: isIntl ? fullNoticeId : ''
        };
    }
    if (segments.length > 0) {
        const intlSeg = segments.find(function(s) { return Boolean(s.isInternational); });
        const anyIntl = Boolean(intlSeg);
        return {
            hasReservation: true,
            isFull: false,
            isPartial: true,
            segments: segments,
            scope: anyIntl ? 'international' : 'domestic',
            isInternational: anyIntl,
            noticeId: (intlSeg && intlSeg.noticeId) ? intlSeg.noticeId : ''
        };
    }
    return empty;
};

window.czyPociagZObowiazkowaRezerwacja = function(trainNumber, refDate = null) {
    return Boolean(window.getTrainReservationInfo(trainNumber, refDate).hasReservation);
};

window.getTrainReservationNoticeText = function(displayTrainNum, segmentsText = '', isInternational = false, noticeId = '', rawTrainNum = '', trainObj = null, refDate = null) {
    const ctx = window.resolveTrainReservationContext(rawTrainNum || displayTrainNum, displayTrainNum, segmentsText, trainObj, refDate);
    const hasSeg = Boolean(ctx.odcinek);
    if (isInternational) {
        const tplObj = _findIntlNoticeTemplateById(noticeId);
        const tplText = (tplObj && tplObj.tresc)
            ? tplObj.tresc
            : (hasSeg ? DEFAULT_INTL_NOTICE_PARTIAL : DEFAULT_INTL_NOTICE_FULL);
        return window.formatReservationNoticeTemplate(tplText, ctx);
    }
    const domTpl = hasSeg
        ? ((bazaKomunikatowRezerwacji && bazaKomunikatowRezerwacji.domesticPartial) || DEFAULT_DOMESTIC_NOTICE_PARTIAL)
        : ((bazaKomunikatowRezerwacji && bazaKomunikatowRezerwacji.domesticFull) || DEFAULT_DOMESTIC_NOTICE_FULL);
    return window.formatReservationNoticeTemplate(domTpl, ctx);
};

window.hideTrainReservationPopover = function() {
    const pop = document.getElementById('trainReservationPopover');
    if (pop) {
        pop.hidden = true;
    }
    window._trainReservationPopoverPinned = false;
    window._trainReservationPopoverTrigger = null;
};

window.showTrainReservationPopover = function(triggerEl, pinByClick = false) {
    if (!triggerEl || typeof document === 'undefined') return;
    let pop = document.getElementById('trainReservationPopover');
    if (!pop) {
        pop = document.createElement('div');
        pop.id = 'trainReservationPopover';
        pop.className = 'train-r-popover';
        pop.setAttribute('role', 'status');
        pop.hidden = true;
        document.body.appendChild(pop);
    }

    if (pinByClick && !pop.hidden && window._trainReservationPopoverPinned && window._trainReservationPopoverTrigger === triggerEl) {
        window.hideTrainReservationPopover();
        return;
    }

    const numLabel = (triggerEl.dataset && triggerEl.dataset.resNum) ? triggerEl.dataset.resNum : '';
    const rawNum = (triggerEl.dataset && triggerEl.dataset.resRawNum) ? triggerEl.dataset.resRawNum : numLabel;
    const segLabel = (triggerEl.dataset && triggerEl.dataset.resSegments) ? triggerEl.dataset.resSegments : '';
    const isIntl = Boolean(triggerEl.dataset && triggerEl.dataset.resScope === 'international');
    const noticeId = (triggerEl.dataset && triggerEl.dataset.resNoticeId) ? triggerEl.dataset.resNoticeId : '';
    const preResolved = (triggerEl.dataset && triggerEl.dataset.resResolvedText) ? triggerEl.dataset.resResolvedText : '';

    pop.classList.toggle('is-intl', isIntl);

    const headIcon = isIntl ? 'public' : 'event_seat';
    const intlTplObj = isIntl ? _findIntlNoticeTemplateById(noticeId) : null;
    const headTitle = isIntl
        ? ((intlTplObj && intlTplObj.nazwa) ? ('Rezerwacja INT: ' + escapeHTML(intlTplObj.nazwa)) : (segLabel ? 'Rezerwacja międzynarodowa (odcinek)' : 'Rezerwacja — pociąg międzynarodowy'))
        : (segLabel ? 'Obowiązkowa rezerwacja na odcinku' : 'Obowiązkowa rezerwacja miejsc');
    const resolvedText = preResolved || window.getTrainReservationNoticeText(numLabel, segLabel, isIntl, noticeId, rawNum);
    const bodyHtml = escapeHTML(resolvedText).replace(/\n/g, '\x3Cbr\x3E');

    pop.innerHTML =
        '\x3Cdiv class="train-r-popover-head"\x3E' +
            '\x3Cspan style="display:inline-flex; align-items:center; gap:6px;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + headIcon + '\x3C/span\x3E ' + headTitle +
            '\x3C/span\x3E' +
            '\x3Cbutton type="button" class="train-r-popover-close" onclick="event.stopPropagation(); window.hideTrainReservationPopover()" aria-label="Zamknij"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
            '\x3C/button\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv\x3E' + bodyHtml + '\x3C/div\x3E';

    pop.hidden = false;
    window._trainReservationPopoverPinned = Boolean(pinByClick);
    window._trainReservationPopoverTrigger = triggerEl;

    const rect = triggerEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 360;
    const vh = window.innerHeight || document.documentElement.clientHeight || 640;

    let left = rect.left + (rect.width / 2) - (popRect.width / 2);
    left = Math.max(12, Math.min(left, vw - popRect.width - 12));

    let top = rect.bottom + 8;
    if (top + popRect.height > vh - 12) {
        top = Math.max(12, rect.top - popRect.height - 8);
    }

    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.setAttribute('aria-label', msg);
};

window.hoverTrainReservationPopover = function(triggerEl, entering) {
    if (typeof window.matchMedia === 'function' && !window.matchMedia('(hover: hover)').matches) return;
    if (entering) {
        if (window._trainResHoverTimer) {
            clearTimeout(window._trainResHoverTimer);
            window._trainResHoverTimer = null;
        }
        if (!window._trainReservationPopoverPinned) {
            window.showTrainReservationPopover(triggerEl, false);
        }
    } else if (!window._trainReservationPopoverPinned) {
        window._trainResHoverTimer = setTimeout(() => {
            if (!window._trainReservationPopoverPinned) {
                window.hideTrainReservationPopover();
            }
        }, 120);
    }
};

if (typeof document !== 'undefined' && !window._trainResPopoverDismissBound) {
    window._trainResPopoverDismissBound = true;
    document.addEventListener('click', function(ev) {
        const pop = document.getElementById('trainReservationPopover');
        if (!pop || pop.hidden) return;
        if (ev.target && ev.target.closest && (ev.target.closest('#trainReservationPopover') || ev.target.closest('.train-r-hit') || ev.target.closest('.train-r-badge.is-interactive'))) {
            return;
        }
        window.hideTrainReservationPopover();
    });
}

window.getTrainReservationBadgeHTML = function(trainNumber, refDate = null, extraClass = '', displayTrainNum = '', interactive = true, trainObj = null) {
    const resInfo = window.getTrainReservationInfo(trainNumber, refDate, trainObj);
    if (!resInfo || !resInfo.hasReservation) return '';
    const isPartial = Boolean(resInfo.isPartial && !resInfo.isFull);
    const isIntl = Boolean(resInfo.isInternational);
    const segText = isPartial ? window.formatReservationSegmentsText(resInfo.segments) : '';
    const scopeVal = isIntl ? 'international' : 'domestic';
    const noticeId = resInfo.noticeId ? String(resInfo.noticeId).trim() : '';
    const cls = (extraClass ? (' ' + extraClass.trim()) : '') + (isPartial ? ' is-partial' : '') + (isIntl ? ' is-intl' : '') + (interactive ? ' is-interactive' : '');
    const labelNum = String(displayTrainNum || trainNumber || '').trim();
    const escNum = escapeHTML(labelNum);
    const escRawNum = escapeHTML(String(trainNumber || labelNum).trim());
    const escSeg = escapeHTML(segText);
    const noticeText = escapeHTML(window.getTrainReservationNoticeText(labelNum, segText, isIntl, noticeId, trainNumber, trainObj, refDate));

    if (!interactive) {
        return '\x3Cspan class="train-r-badge' + cls + '" title="' + noticeText + '" aria-label="' + noticeText + '"\x3ER\x3C/span\x3E';
    }
    const segAttr = isPartial ? (' data-res-segments="' + escSeg + '"') : '';
    const noticeAttr = noticeId ? (' data-res-notice-id="' + escapeHTML(noticeId) + '"') : '';
    const innerCls = (extraClass ? (' ' + extraClass.trim()) : '') + (isPartial ? ' is-partial' : '') + (isIntl ? ' is-intl' : '');
    return '\x3Cbutton type="button" class="train-r-hit is-interactive" data-res-num="' + escNum + '" data-res-raw-num="' + escRawNum + '" data-res-scope="' + scopeVal + '" data-res-resolved-text="' + noticeText + '"' + segAttr + noticeAttr + ' title="' + noticeText + '" aria-label="' + noticeText + '" onclick="event.stopPropagation(); window.showTrainReservationPopover(this, true);" onmouseenter="window.hoverTrainReservationPopover(this, true)" onmouseleave="window.hoverTrainReservationPopover(this, false)"\x3E\x3Cspan class="train-r-badge' + innerCls + '"\x3ER\x3C/span\x3E\x3C/button\x3E';
};

window.syncReservationsDictionary = async function(force = false) {
    const isTrainsDisabled = localStorage.getItem('AKB_CFG_TRAINS_DISABLED') === 'true';
    if (isTrainsDisabled || (typeof navigator !== 'undefined' && navigator.onLine === false)) return false;
    if (window._isSyncingReservations) return false;
    window._isSyncingReservations = true;
    try {
        const resSnap = await getDoc(doc(trainsDb, 'system', 'reservations_zrj'));
        if (resSnap.exists()) {
            const raw = resSnap.data() || {};
            const list = Array.isArray(raw.zrjList) ? raw.zrjList : [];
            const payload = { zrjList: list, notices: raw.notices || null };
            applyCachedReservationsPayload(payload);
            await localforage.setItem(RESERVATIONS_KEY, payload);
            const serverTs = Math.max(
                Date.now(),
                Number(raw.lastUpdateReservations || 0),
                Number(window.pendingServerVersionReservations || 0),
                Number(window.pendingForceSyncReservationsAt || 0)
            );
            window.pendingServerVersionReservations = null;
            localStorage.setItem('RESERVATIONS_SYNC_TIMESTAMP', String(serverTs));
            if (window.pendingForceSyncReservationsAt) {
                localStorage.setItem('AKB_ACK_FORCE_SYNC_RESERVATIONS', String(Math.max(serverTs, Number(window.pendingForceSyncReservationsAt || 0))));
                window.pendingForceSyncReservationsAt = null;
            }

            if (currentMode === 'train' && document.querySelector('.train-route-table')) {
                const currentScroll = window.scrollY;
                window.triggerSearch();
                setTimeout(() => window.scrollTo(0, currentScroll), 40);
            } else if (currentMode === 'recent' && typeof window.renderRecentView === 'function') {
                window.renderRecentView();
            }
            return true;
        }
    } catch (e) {
        console.warn('[Reservations] Nie udało się pobrać słownika ZRJ:', e);
    } finally {
        window._isSyncingReservations = false;
    }
    return false;
};
window.stationCountries = {};
window.stationZaklady = {};
window.zakladBorderPoints = [];
window.zakladBorderOverrides = [];
window.PKP_IC_ZAKLADY = {
    '891': { code: '891', short: 'Centralny', full: 'Zakład Centralny' },
    '892': { code: '892', short: 'Zachodni', full: 'Zakład Zachodni' },
    '893': { code: '893', short: 'Południowy', full: 'Zakład Południowy' },
    '894': { code: '894', short: 'Północny', full: 'Zakład Północny' }
};
const WOJ_DEFAULT_ZAKLAD_MAP = {
    'MAZOWIECKIE': '891',
    'ŁÓDZKIE': '891',
    'PODLASKIE': '891',
    'LUBELSKIE': '891',
    'ŚWIĘTOKRZYSKIE': '891',
    'WIELKOPOLSKIE': '892',
    'DOLNOŚLĄSKIE': '892',
    'LUBUSKIE': '892',
    'OPOLSKIE': '892',
    'MAŁOPOLSKIE': '893',
    'ŚLĄSKIE': '893',
    'PODKARPACKIE': '893',
    'POMORSKIE': '894',
    'ZACHODNIOPOMORSKIE': '894',
    'KUJAWSKO-POMORSKIE': '894',
    'WARMIŃSKO-MAZURSKIE': '894'
};

window.normalizeCanonicalStationName = function(raw) {
    if (!raw && raw !== 0) return '';
    let s = String(raw).trim().toUpperCase().replace(/\s+/g, ' ');
    if (!s) return '';
    s = s.replace(/\bGŁÓWNY\b|\bGŁÓWNA\b|\bGŁÓWNE\b|\bGŁ\.(?=\s|$)|\bGŁ(?=\s|$)/g, 'GL')
        .replace(/\bCENTRALNY\b|\bCENTRALNA\b|\bCENTRALNE\b|\bCENTR\.(?=\s|$)|\bCENTR(?=\s|$)/g, 'CENTR')
        .replace(/\bWSCHODNI\b|\bWSCHODNIA\b|\bWSCH\.(?=\s|$)|\bWSCH(?=\s|$)/g, 'WSCH')
        .replace(/\bZACHODNI\b|\bZACHODNIA\b|\bZACH\.(?=\s|$)|\bZACH(?=\s|$)/g, 'ZACH')
        .replace(/\bPÓŁNOCNY\b|\bPÓŁNOCNA\b|\bPŁN\.(?=\s|$)|\bPŁN(?=\s|$)/g, 'PLN')
        .replace(/\bPOŁUDNIOWY\b|\bPOŁUDNIOWA\b|\bPŁD\.(?=\s|$)|\bPOŁ\.(?=\s|$)/g, 'PLD')
        .replace(/\bOSOBOWY\b|\bOSOBOWA\b|\bOSOB\.(?=\s|$)/g, 'OSOB')
        .replace(/\bFABRYCZNA\b|\bFABRYCZNY\b|\bFABR\.(?=\s|$)/g, 'FABR')
        .replace(/\bKALISKA\b|\bKALISKI\b|\bKAL\.(?=\s|$)/g, 'KAL')
        .replace(/\bOSIEDLE\b|\bOS\.(?=\s|$)/g, 'OS')
        .replace(/\bMIASTO\b|\bM\.(?=\s|$)/g, 'M')
        .replace(/\bZDRÓJ\b|\bZDR\.(?=\s|$)/g, 'ZDR')
        .replace(/Ł/g, 'L');
    try {
        s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    } catch (e) {}
    return s.replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
};

window._stationDictIndexCache = { ref: null, len: -1, byUpper: new Map(), byCanon: new Map(), byEpa: new Map() };

window._getStationDictIndex = function() {
    const list = Array.isArray(window._cachedStationList) ? window._cachedStationList : [];
    const cache = window._stationDictIndexCache;
    if (cache.ref === list && cache.len === list.length) {
        return cache;
    }
    const byUpper = new Map();
    const byCanon = new Map();
    const byEpa = new Map();
    for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (!s) continue;
        if (s.epa !== undefined && s.epa !== null && s.epa !== '') {
            byEpa.set(String(s.epa).trim(), s);
        }
        if (s.stacja) {
            const up = String(s.stacja).toUpperCase().trim();
            if (up) {
                byUpper.set(up, s);
                const can = window.normalizeCanonicalStationName(up);
                if (can && !byCanon.has(can)) byCanon.set(can, s);
            }
        }
    }
    window._stationDictIndexCache = { ref: list, len: list.length, byUpper: byUpper, byCanon: byCanon, byEpa: byEpa };
    return window._stationDictIndexCache;
};

window.findStationInDictFast = function(stationName, stationEpa) {
    const idx = window._getStationDictIndex();
    const epaClean = stationEpa !== undefined && stationEpa !== null ? String(stationEpa).trim() : '';
    if (epaClean && idx.byEpa.has(epaClean)) return idx.byEpa.get(epaClean);
    const norm = String(stationName || '').toUpperCase().trim();
    if (!norm) return null;
    if (idx.byUpper.has(norm)) return idx.byUpper.get(norm);
    const can = window.normalizeCanonicalStationName(norm);
    return (can && idx.byCanon.has(can)) ? idx.byCanon.get(can) : null;
};

window.resolveStationZakladIc = function(stationName, stationEpa, fallbackWoj) {
    const norm = String(stationName || '').trim().toUpperCase();
    if (norm && window.stationCountries && window.stationCountries[norm] && window.stationCountries[norm] !== 'Polska') {
        return '';
    }
    if (norm && window.stationZaklady && window.stationZaklady[norm] && window.PKP_IC_ZAKLADY[window.stationZaklady[norm]]) {
        return window.stationZaklady[norm];
    }
    let woj = String(fallbackWoj || '').trim();
    const found = window.findStationInDictFast(norm, stationEpa);
    if (found) {
        if (found.poland === 'NO') return '';
        if (found.zakladIc && window.PKP_IC_ZAKLADY[String(found.zakladIc)]) {
            return String(found.zakladIc);
        }
        if (!woj && found.wojewodztwo) woj = String(found.wojewodztwo).trim();
    }
    const wojKey = woj.toUpperCase();
    return (wojKey && WOJ_DEFAULT_ZAKLAD_MAP[wojKey]) ? WOJ_DEFAULT_ZAKLAD_MAP[wojKey] : '';
};

window.buildZakladPillHtml = function(code, fullLabel, opts) {
    const info = window.PKP_IC_ZAKLADY[String(code || '')];
    if (!info) return '';
    const shortWithCode = Boolean(opts && opts.shortWithCode);
    const txt = shortWithCode
        ? (info.short + ' (' + info.code + ')')
        : (fullLabel ? (info.full + ' (' + info.code + ')') : (info.code + ' ' + info.short));
    const onStatus = Boolean(opts && opts.onStatusBg);
    const isBreak = Boolean(opts && opts.isBreakBg);
    const cls = 'zaklad-pill is-' + info.code + (onStatus ? ' is-on-status' : '') + (isBreak ? ' is-break-bg' : '');
    const dotHtml = onStatus ? ('\x3Cspan class="zaklad-dot is-' + info.code + '"\x3E\x3C/span\x3E') : '';
    return '\x3Cspan class="' + cls + '" title="' + escapeHTML(info.full + ' (' + info.code + ')') + '"\x3E' + dotHtml + escapeHTML(txt) + '\x3C/span\x3E';
};

function resolveStationCoordsForZakladBorder(stationName, stationEpa) {
    const norm = String(stationName || '').trim().toUpperCase();
    const epaClean = String(stationEpa || '').trim();
    const extractCoords = (obj) => {
        if (!obj) return null;
        if (obj.lokalizacja_gps) {
            const la = obj.lokalizacja_gps.latitude !== undefined ? Number(obj.lokalizacja_gps.latitude) : Number(obj.lokalizacja_gps._lat);
            const lo = obj.lokalizacja_gps.longitude !== undefined ? Number(obj.lokalizacja_gps.longitude) : Number(obj.lokalizacja_gps._long);
            if (!isNaN(la) && !isNaN(lo)) return { lat: la, lng: lo };
        }
        if (obj.lat !== undefined && obj.lat !== null && obj.lng !== undefined && obj.lng !== null) {
            const la = Number(obj.lat);
            const lo = Number(obj.lng);
            if (!isNaN(la) && !isNaN(lo)) return { lat: la, lng: lo };
        }
        return null;
    };

    if (Array.isArray(window._cachedStationList) && window._cachedStationList.length > 0) {
        const found = window._cachedStationList.find(s => s && (
            (epaClean && String(s.epa || '').trim() === epaClean) ||
            (norm && s.stacja && String(s.stacja).toUpperCase().trim() === norm)
        ));
        const c = extractCoords(found);
        if (c) return c;
    }
    if (norm && Array.isArray(bazaDanych) && bazaDanych.length > 0) {
        const kMatch = bazaDanych.find(k => k && k.stacja && String(k.stacja).toUpperCase().trim() === norm);
        const c = extractCoords(kMatch);
        if (c) return c;
    }
    return null;
}

function pointToSegmentDistanceKm(pLat, pLng, aLat, aLng, bLat, bLng) {
    const cosMid = Math.cos(((aLat + bLat) * 0.5) * Math.PI / 180);
    const ax = aLng * cosMid, ay = aLat;
    const bx = bLng * cosMid, by = bLat;
    const px = pLng * cosMid, py = pLat;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = 0;
    if (len2 > 1e-10) {
        t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    }
    const projLat = aLat + (bLat - aLat) * t;
    const projLng = aLng + (bLng - aLng) * t;
    return getDistance(pLat, pLng, projLat, projLng);
}

function turnAngleDegForZakladBorder(uFrom, uTo, vFrom, vTo) {
    if (!uFrom || !uTo || !vFrom || !vTo) return 0;
    const midLat = (uFrom.lat + uTo.lat + vFrom.lat + vTo.lat) * 0.25;
    const cosMid = Math.cos(midLat * Math.PI / 180);
    const ux = (uTo.lng - uFrom.lng) * cosMid, uy = uTo.lat - uFrom.lat;
    const vx = (vTo.lng - vFrom.lng) * cosMid, vy = vTo.lat - vFrom.lat;
    const uLen = Math.hypot(ux, uy);
    const vLen = Math.hypot(vx, vy);
    if (uLen < 1e-6 || vLen < 1e-6) return 0;
    const dot = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (uLen * vLen)));
    return Math.acos(dot) * 180 / Math.PI;
}

function findAdjacentStopCoordsForBorder(stacjeArray, startIdx, step, anchorCoords) {
    if (!Array.isArray(stacjeArray) || !anchorCoords) return null;
    for (let k = startIdx; k >= 0 && k < stacjeArray.length; k += step) {
        const sObj = stacjeArray[k];
        const sName = typeof sObj === 'string' ? sObj : (sObj && sObj.nazwa ? String(sObj.nazwa) : '');
        const sEpa = typeof sObj === 'object' && sObj !== null && sObj.epa ? String(sObj.epa).trim() : '';
        const c = resolveStationCoordsForZakladBorder(sName, sEpa);
        if (c && getDistance(anchorCoords.lat, anchorCoords.lng, c.lat, c.lng) >= 2) {
            return c;
        }
    }
    return null;
}

window.resolveZakladBorderPointsForSegment = function(trainNumber, prevZaklad, nextZaklad, prevStationName, prevStationEpa, nextStationName, nextStationEpa, routeContext) {
    const list = Array.isArray(window.zakladBorderPoints) ? window.zakladBorderPoints : [];
    const overrides = Array.isArray(window.zakladBorderOverrides) ? window.zakladBorderOverrides : [];

    // Priorytet 1 i 2: ręczne nadpisania (dla pociągu, potem dla odcinka)
    if (overrides.length > 0 && list.length > 0) {
        const byId = new Map();
        list.forEach(bp => {
            if (bp && bp.id) byId.set(String(bp.id).trim(), bp);
        });
        const resolveIds = (ids, reverseOrder) => {
            if (!Array.isArray(ids) || ids.length === 0) return [];
            const ordered = reverseOrder ? ids.slice().reverse() : ids.slice();
            const out = [];
            ordered.forEach(id => {
                const bp = byId.get(String(id || '').trim());
                if (bp && bp.nazwa) out.push(bp);
            });
            return out;
        };

        const nr = String(trainNumber || '').trim().toUpperCase();
        const f = String(prevStationName || '').trim().toUpperCase();
        const t = String(nextStationName || '').trim().toUpperCase();

        if (f && t) {
            if (nr) {
                for (let i = 0; i < overrides.length; i++) {
                    const ov = overrides[i];
                    if (!ov || ov.scope !== 'train') continue;
                    const ovNr = String(ov.trainNumber || '').trim().toUpperCase();
                    if (ovNr !== nr) continue;
                    const ovFrom = String(ov.fromStation || '').trim().toUpperCase();
                    const ovTo = String(ov.toStation || '').trim().toUpperCase();
                    if (ovFrom === f && ovTo === t) {
                        const pts = resolveIds(ov.borderIds, false);
                        if (pts.length > 0) return pts;
                    }
                    if (ov.bidirectional === true && ovFrom === t && ovTo === f) {
                        const pts = resolveIds(ov.borderIds, true);
                        if (pts.length > 0) return pts;
                    }
                }
            }
            for (let i = 0; i < overrides.length; i++) {
                const ov = overrides[i];
                if (!ov || ov.scope !== 'segment') continue;
                const ovFrom = String(ov.fromStation || '').trim().toUpperCase();
                const ovTo = String(ov.toStation || '').trim().toUpperCase();
                if (ovFrom === f && ovTo === t) {
                    const pts = resolveIds(ov.borderIds, false);
                    if (pts.length > 0) return pts;
                }
                if (ov.bidirectional !== false && ovFrom === t && ovTo === f) {
                    const pts = resolveIds(ov.borderIds, true);
                    if (pts.length > 0) return pts;
                }
            }
        }
    }

    // Priorytet 3: automat geometryczny (z pominięciem punktów oznaczonych manualOnly = linia boczna / objazdowa)
    if (list.length === 0 || !prevZaklad || !nextZaklad || prevZaklad === nextZaklad) return [];

    const z1 = String(prevZaklad).trim();
    const z2 = String(nextZaklad).trim();
    const candidates = list.filter(bp => {
        if (!bp || !bp.nazwa || bp.manualOnly === true) return false;
        const a = String(bp.zakladA || '').trim();
        const b = String(bp.zakladB || '').trim();
        return (a === z1 && b === z2) || (a === z2 && b === z1);
    });
    if (candidates.length === 0) return [];

    const getBpCoords = (bp) => {
        const gps = bp.lokalizacja_gps || {};
        const la = gps.latitude !== undefined ? Number(gps.latitude) : (bp.lat !== undefined ? Number(bp.lat) : NaN);
        const lo = gps.longitude !== undefined ? Number(gps.longitude) : (bp.lng !== undefined ? Number(bp.lng) : NaN);
        return (!isNaN(la) && !isNaN(lo)) ? { lat: la, lng: lo } : null;
    };

    const coordsA = resolveStationCoordsForZakladBorder(prevStationName, prevStationEpa);
    const coordsB = resolveStationCoordsForZakladBorder(nextStationName, nextStationEpa);

    if (coordsA && coordsB) {
        const segLen = getDistance(coordsA.lat, coordsA.lng, coordsB.lat, coordsB.lng);
        const maxDistKm = Math.max(24, Math.min(55, segLen * 0.30));
        const prevPrevCoords = (routeContext && Array.isArray(routeContext.stacjeArray) && typeof routeContext.prevIdx === 'number')
            ? findAdjacentStopCoordsForBorder(routeContext.stacjeArray, routeContext.prevIdx - 1, -1, coordsA)
            : null;
        const nextNextCoords = (routeContext && Array.isArray(routeContext.stacjeArray) && typeof routeContext.nextIdx === 'number')
            ? findAdjacentStopCoordsForBorder(routeContext.stacjeArray, routeContext.nextIdx + 1, 1, coordsB)
            : null;
        let bestBp = null;
        let bestScore = Infinity;

        candidates.forEach(bp => {
            const p = getBpCoords(bp);
            if (!p) return;
            const dSeg = pointToSegmentDistanceKm(p.lat, p.lng, coordsA.lat, coordsA.lng, coordsB.lat, coordsB.lng);
            if (dSeg > maxDistKm) return;
            const dAP = getDistance(coordsA.lat, coordsA.lng, p.lat, p.lng);
            const dPB = getDistance(p.lat, p.lng, coordsB.lat, coordsB.lng);
            const detour = Math.max(0, (dAP + dPB) - segLen);
            if (segLen > 25) {
                const ratio = (dAP + dPB) / Math.max(segLen, 1);
                if (ratio > 1.32 && dSeg > 14) return;
            } else if (dSeg > 20) {
                return;
            }
            let headingPenalty = 0;
            if (prevPrevCoords) {
                const degA = turnAngleDegForZakladBorder(prevPrevCoords, coordsA, coordsA, p);
                headingPenalty += Math.max(0, degA - 25) * 0.14;
            }
            if (nextNextCoords) {
                const degB = turnAngleDegForZakladBorder(p, coordsB, coordsB, nextNextCoords);
                headingPenalty += Math.max(0, degB - 25) * 0.14;
            }
            const score = dSeg + 0.35 * detour + headingPenalty;
            if (score < bestScore) {
                bestScore = score;
                bestBp = bp;
            }
        });
        return bestBp ? [bestBp] : [];
    }

    const knownCoords = coordsA || coordsB;
    if (knownCoords) {
        let bestBp = null;
        let bestDist = 25;
        candidates.forEach(bp => {
            const p = getBpCoords(bp);
            if (!p) return;
            const d = getDistance(knownCoords.lat, knownCoords.lng, p.lat, p.lng);
            if (d <= bestDist) {
                bestDist = d;
                bestBp = bp;
            }
        });
        return bestBp ? [bestBp] : [];
    }

    const normPrev = String(prevStationName || '').trim().toUpperCase();
    const normNext = String(nextStationName || '').trim().toUpperCase();
    const byName = candidates.find(bp => {
        const bpName = String(bp.nazwa || '').trim().toUpperCase();
        return bpName && (bpName === normPrev || bpName === normNext);
    }) || null;
    return byName ? [byName] : [];
};

window.findZakladBorderPointForSegment = function(prevZaklad, nextZaklad, prevStationName, prevStationEpa, nextStationName, nextStationEpa, routeContext) {
    const pts = window.resolveZakladBorderPointsForSegment('', prevZaklad, nextZaklad, prevStationName, prevStationEpa, nextStationName, nextStationEpa, routeContext);
    return (Array.isArray(pts) && pts.length > 0) ? pts[0] : null;
};

function formatZakladBorderLineLabel(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^lk\.?\s*/i.test(s)) {
        const rest = s.replace(/^lk\.?\s*/i, '').trim();
        return rest ? ('LK. ' + rest) : '';
    }
    return 'LK. ' + s;
}

function formatZakladBorderKmLabel(kmRaw, opisFallback) {
    let s = String(kmRaw || '').trim();
    if (!s && opisFallback) {
        const op = String(opisFallback).trim();
        const mPrefix = op.match(/km\.?\s*(\d+(?:[.,]\d{1,3})?)/i);
        const mSuffix = op.match(/(\d+(?:[.,]\d{1,3})?)\s*km\.?/i);
        if (mPrefix) {
            s = mPrefix[1];
        } else if (mSuffix) {
            s = mSuffix[1];
        } else if (/^\d+[.,]\d{1,3}$/.test(op)) {
            s = op;
        }
    }
    if (!s) return '';
    s = s.replace(/^km\.?\s*/i, '').replace(/\s*km\.?$/i, '').trim();
    if (!s) return '';
    const mNum = s.match(/^(\d+)(?:[.,](\d{1,3}))?$/);
    if (mNum) {
        const intPart = mNum[1];
        const decPart = mNum[2] !== undefined ? mNum[2].padEnd(3, '0') : '000';
        return 'km.' + intPart + ',' + decPart;
    }
    return 'km.' + s.replace(/(\d)\.(\d)/g, '$1,$2');
}
let currentMode = 'train';
let currentStationMode = 'search';
let currentTrainMode = 'number';
let currentRecentMode = 'train';
const RECENT_STATIONS_KEY = 'AKB_RECENT_STATIONS';
const RECENT_TRAINS_KEY = 'AKB_RECENT_TRAINS';
const FAVORITE_STATIONS_KEY = 'AKB_FAVORITE_STATIONS';
const FAVORITE_TRAINS_KEY = 'AKB_FAVORITE_TRAINS';
const MAX_RECENT_ITEMS = 5;

window.lastSearchedTrainNum = '';
window.lastSearchedTrainName = '';
window.activeTrackingMode = null;
window._trainDepartureDateMode = 'auto';

// --- ZAPOBIEGANIE WYŁĄCZANIU EKRANU (SCREEN WAKE LOCK API) ---
window._screenWakeLock = null;

window.requestWakeLock = async () => {
    if ('wakeLock' in navigator) {
        try {
            window._screenWakeLock = await navigator.wakeLock.request('screen');
            window._screenWakeLock.addEventListener('release', () => {
                window._screenWakeLock = null;
            });
        } catch (err) {
            console.warn('Błąd aktywacji Wake Lock (blokada wygaszania ekranu):', err);
        }
    }
};

window.releaseWakeLock = () => {
    if (window._screenWakeLock) {
        try { window._screenWakeLock.release(); } catch (e) {}
        window._screenWakeLock = null;
    }
};

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && window.activeTrackingMode === 'gps') {
        window.requestWakeLock();
        if (window._akbAudioCtx && window._akbAudioCtx.state !== 'running') {
            try { window._akbAudioCtx.resume().catch(() => {}); } catch (e) {}
        }
    }
});

// --- OBSŁUGA KANAŁÓW RADIOWYCH PKP (VHF 150 MHz) ---
window.parseRadioChannels = function(kanalyStr, glownyStr) {
    const raw = String(kanalyStr || '').trim();
    let main = glownyStr !== undefined && glownyStr !== null ? String(glownyStr).trim().toUpperCase() : null;
    if (!raw && !main) return null;

    let parts = raw ? raw.split(/[,;/]+/).map(function(p) { return p.trim().toUpperCase(); }).filter(Boolean) : [];
    parts = parts.filter(function(item, pos) { return parts.indexOf(item) === pos; });

    if (main === 'BRAK' || main === 'NONE' || main === 'BRAK_GLOWNEGO' || main === '-' || main === '') {
        main = null;
    } else if (main) {
        if (!parts.includes(main)) {
            parts.unshift(main);
        }
    } else if (parts.length === 1) {
        main = parts[0];
    }

    const secondary = parts.filter(function(p) { return p !== main; });
    const isRownorzedne = (parts.length > 1 && !main);

    return {
        raw: raw || (main || ''),
        main: main,
        channels: parts,
        secondary: secondary,
        hasMultiple: parts.length > 1,
        isRownorzedne: isRownorzedne
    };
};

// --- AKUSTYCZNY GONG I POWIADOMIENIA O ZBLIŻANIU SIĘ DO STACJI ---
window._akbAudioCtx = null;
window._akbChimeAudio = null;
window._akbChimeDataUri = null;
window._akbSilentWavUri = null;
window._akbHtmlAudioUnlocked = false;
window._akbHtmlAudioUnlockInFlight = false;
window._akbHtmlAudioPlayingChime = false;
window._akbAudioSessionTimer = null;

function buildPcmWavDataUri(samplesInt16, sampleRate) {
    const numSamples = samplesInt16.length;
    const dataBytes = numSamples * 2;
    const buffer = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buffer);
    const writeStr = (offset, str) => {
        for (let i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
        }
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataBytes, true);

    for (let i = 0; i < numSamples; i++) {
        view.setInt16(44 + i * 2, samplesInt16[i], true);
    }

    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 8192;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
        binary += String.fromCharCode.apply(null, sub);
    }
    return 'data:audio/wav;base64,' + btoa(binary);
}

function getSilentWavDataUri() {
    if (window._akbSilentWavUri) return window._akbSilentWavUri;
    const sampleRate = 22050;
    const silentSamples = new Int16Array(441); // ~20 ms ciszy (0 amplitudy)
    window._akbSilentWavUri = buildPcmWavDataUri(silentSamples, sampleRate);
    return window._akbSilentWavUri;
}

function getStationChimeWavDataUri() {
    if (window._akbChimeDataUri) return window._akbChimeDataUri;
    const sampleRate = 22050;
    const totalDuration = 2.58;
    const numSamples = Math.ceil(sampleRate * totalDuration);
    const floatBuf = new Float32Array(numSamples);

    // 3 pełne cykle gongu kolejowego PKP (Bim 698.46 Hz -> Bam 880.00 Hz x3)
    const tones = [
        { freq: 698.46, start: 0.00, duration: 0.40, peak: 0.95 },
        { freq: 880.00, start: 0.30, duration: 0.48, peak: 1.00 },
        { freq: 698.46, start: 0.82, duration: 0.40, peak: 0.95 },
        { freq: 880.00, start: 1.12, duration: 0.48, peak: 1.00 },
        { freq: 698.46, start: 1.64, duration: 0.40, peak: 0.95 },
        { freq: 880.00, start: 1.94, duration: 0.58, peak: 1.00 }
    ];

    const twoPi = 2 * Math.PI;
    tones.forEach(t => {
        const startIdx = Math.floor(t.start * sampleRate);
        const endIdx = Math.min(numSamples, Math.ceil((t.start + t.duration + 0.03) * sampleRate));
        const attackSec = 0.04;
        const decayDur = Math.max(0.05, t.duration - attackSec);

        for (let i = startIdx; i < endIdx; i++) {
            const relT = (i - startIdx) / sampleRate;
            let env = 0;
            if (relT <= attackSec) {
                // Gładkie narastanie od 0.0 (brak trzasku początkowego) do peak
                const lin = relT / attackSec;
                env = t.peak * (lin * lin);
            } else if (relT <= t.duration) {
                env = t.peak * Math.pow(0.001 / t.peak, (relT - attackSec) / decayDur);
            } else {
                const tail = 1 - ((relT - t.duration) / 0.03);
                env = tail > 0 ? (0.001 * tail) : 0;
            }
            floatBuf[i] += Math.sin(twoPi * t.freq * relT) * env;
        }
    });

    const pcm16 = new Int16Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
        const clamped = Math.max(-1, Math.min(1, floatBuf[i]));
        pcm16[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }

    window._akbChimeDataUri = buildPcmWavDataUri(pcm16, sampleRate);
    return window._akbChimeDataUri;
}

function restoreDefaultAudioSessionSoon() {
    if (window._akbAudioSessionTimer) {
        clearTimeout(window._akbAudioSessionTimer);
    }
    window._akbAudioSessionTimer = setTimeout(() => {
        window._akbHtmlAudioPlayingChime = false;
        if (typeof navigator !== 'undefined' && navigator.audioSession) {
            try { navigator.audioSession.type = 'auto'; } catch (e) {}
        }
    }, 2750);
}

function ensureStationChimeAudioEl() {
    if (typeof Audio === 'undefined') return null;
    if (!window._akbChimeAudio) {
        const audio = new Audio();
        audio.preload = 'auto';
        audio.playsInline = true;
        try {
            audio.setAttribute('playsinline', '');
            audio.setAttribute('webkit-playsinline', '');
        } catch (e) {}
        audio.addEventListener('ended', () => {
            window._akbHtmlAudioPlayingChime = false;
            if (typeof navigator !== 'undefined' && navigator.audioSession) {
                try { navigator.audioSession.type = 'auto'; } catch (e) {}
            }
        });
        window._akbChimeAudio = audio;
    }
    return window._akbChimeAudio;
}

// Odblokowanie zarówno HTML5 <audio> (kanał multimediów iOS - omija przełącznik wyciszenia!),
// jak i Web Audio API (obsługa stanów 'suspended' oraz iOS 'interrupted') podczas gestu użytkownika
window.unlockStationAlertAudio = () => {
    try {
        const audio = ensureStationChimeAudioEl();
        if (audio && !window._akbHtmlAudioUnlocked && !window._akbHtmlAudioUnlockInFlight && !window._akbHtmlAudioPlayingChime) {
            window._akbHtmlAudioUnlockInFlight = true;
            audio.muted = true;
            audio.src = getSilentWavDataUri();
            const p = audio.play();
            if (p && typeof p.then === 'function') {
                p.then(() => {
                    window._akbHtmlAudioUnlocked = true;
                    window._akbHtmlAudioUnlockInFlight = false;
                    if (window._akbHtmlAudioPlayingChime) return;
                    try {
                        audio.pause();
                        audio.currentTime = 0;
                        audio.muted = false;
                        audio.src = getStationChimeWavDataUri();
                        audio.load();
                    } catch (e2) {}
                }).catch(() => {
                    window._akbHtmlAudioUnlockInFlight = false;
                    audio.muted = false;
                });
            } else {
                window._akbHtmlAudioUnlocked = true;
                window._akbHtmlAudioUnlockInFlight = false;
                audio.muted = false;
                audio.src = getStationChimeWavDataUri();
            }
        }
    } catch (e) {}

    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
            if (!window._akbAudioCtx) {
                window._akbAudioCtx = new AudioCtx();
            }
            const ctx = window._akbAudioCtx;
            if (ctx.state !== 'running') {
                const rp = ctx.resume();
                if (rp && typeof rp.catch === 'function') rp.catch(() => {});
            }
            const silentBuf = ctx.createBuffer(1, 1, 22050);
            const src = ctx.createBufferSource();
            src.buffer = silentBuf;
            src.connect(ctx.destination);
            src.start(0);
        }
    } catch (e) {}
};

if (typeof document !== 'undefined' && !window._akbGlobalAudioUnlockBound) {
    window._akbGlobalAudioUnlockBound = true;
    const onUserGestureUnlock = (ev) => {
        if (ev && ev.target && ev.target.closest && ev.target.closest('#btnToggleStationAlerts')) return;
        const needHtmlUnlock = !window._akbHtmlAudioUnlocked;
        const needCtxUnlock = Boolean(window._akbAudioCtx && window._akbAudioCtx.state !== 'running');
        if (needHtmlUnlock || needCtxUnlock) {
            window.unlockStationAlertAudio();
        }
    };
    ['touchend', 'click', 'keydown'].forEach(evtName => {
        document.addEventListener(evtName, onUserGestureUnlock, { passive: true });
    });
}

// Zarządzanie stanem powiadomień stacyjnych, lektora TTS, trybu krytycznego i gotowości uprawnień
window.isStationApproachAlertsEnabled = () => {
    const raw = localStorage.getItem('AKB_STATION_ALERTS_ENABLED');
    if (raw === null) return true; // W Stacja Alert domyślnie WŁĄCZONE
    return raw === 'true';
};

window.toggleStationApproachAlerts = () => {
    const currentState = window.isStationApproachAlertsEnabled();
    const newState = !currentState;
    localStorage.setItem('AKB_STATION_ALERTS_ENABLED', newState ? 'true' : 'false');
    window.updateStationAlertsMenuButton();
    if (window.AkbNative && window.AkbNative.isNative && typeof window.AkbNative.setBackgroundAlertsEnabled === 'function') {
        window.AkbNative.setBackgroundAlertsEnabled(newState);
    }
    if (newState) {
        window.playStationChime();
        if (window.AkbNative && window.AkbNative.isNative) {
            window.AkbNative.requestNotificationPermission();
        } else if ('Notification' in window && Notification.permission === 'default') {
            try { Notification.requestPermission(); } catch (e) {}
        }
    } else {
        window.dismissStationApproachToast();
    }
};

window.toggleStationApproachTts = async () => {
    const native = window.StacjaNative || window.AkbNative;
    const cur = (native && typeof native.isTtsEnabled === 'function')
        ? native.isTtsEnabled()
        : (localStorage.getItem('SA_TTS_APPROACH_ENABLED') !== 'false');
    const next = !cur;
    if (native && typeof native.setBackgroundTtsEnabled === 'function') {
        await native.setBackgroundTtsEnabled(next);
    } else {
        try { localStorage.setItem('SA_TTS_APPROACH_ENABLED', next ? 'true' : 'false'); } catch (e) {}
    }
    window.updateStationAlertsMenuButton();
    if (next && native && native.isNative && typeof native.checkTtsStatus === 'function') {
        const st = await native.checkTtsStatus();
        if (st && st.status === 'missing_data') {
            if (window.confirm('Brak pakietu języka polskiego dla syntezatora mowy Android TTS. Otworzyć instalację głosu?')) {
                native.openTtsInstall();
            }
        }
    }
};

window.toggleCriticalAlertMode = async () => {
    const native = window.StacjaNative || window.AkbNative;
    const cur = (native && typeof native.isCriticalModeEnabled === 'function')
        ? native.isCriticalModeEnabled()
        : (localStorage.getItem('SA_CRITICAL_ALERTS_MODE') !== 'false');
    const next = !cur;
    if (native && typeof native.setCriticalModeEnabled === 'function') {
        await native.setCriticalModeEnabled(next);
    } else {
        try { localStorage.setItem('SA_CRITICAL_ALERTS_MODE', next ? 'true' : 'false'); } catch (e) {}
    }
    window.updateStationAlertsMenuButton();
    if (next && native && native.isNative && typeof native.getPermissionsStatus === 'function') {
        const perms = await native.getPermissionsStatus();
        if (perms && perms.dndAccess === false) {
            if (window.confirm('Aby kanał krytyczny przebijał tryb „Nie przeszkadzać” (DND), nadaj aplikacji dostęp DND w ustawieniach Androida. Otworzyć teraz?')) {
                native.requestDndPolicyAccess();
            }
        }
    }
};

window.testStationArrivalChime = async () => {
    const native = window.StacjaNative || window.AkbNative;
    const btn = document.getElementById('btnTestStationArrival');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Wyzwalanie gongu 500 m...';
    }
    try {
        if (native && native.isNative && typeof native.testStationArrivalNotification === 'function') {
            await native.testStationArrivalNotification('WARSZAWA CENTRALNA');
        } else {
            window.playStationChime();
            alert('Gong wjazdu (≤ 500 m) działa z dedykowanym dźwiękiem natywnym w aplikacji Android Stacja Alert.');
        }
    } finally {
        setTimeout(() => {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Enotifications_active\x3C/span\x3E Testuj wjazd na stację (≤ 500 m)';
            }
        }, 900);
    }
};

window.updateStationAlertsMenuButton = () => {
    const native = window.StacjaNative || window.AkbNative;
    const btn = document.getElementById('btnToggleStationAlerts');
    const isEnabled = window.isStationApproachAlertsEnabled();
    if (btn) {
        if (isEnabled) {
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="color:var(--open); font-size:1.15rem;"\x3Enotifications_active\x3C/span\x3E Alarm stacyjny: WŁĄCZONY';
        } else {
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="color:var(--text-muted); font-size:1.15rem;"\x3Enotifications_off\x3C/span\x3E Alarm stacyjny: WYŁĄCZONY';
        }
    }
    const ttsBtn = document.getElementById('btnToggleStationTts');
    const ttsOn = (native && typeof native.isTtsEnabled === 'function')
        ? native.isTtsEnabled()
        : (localStorage.getItem('SA_TTS_APPROACH_ENABLED') !== 'false');
    if (ttsBtn) {
        ttsBtn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="color:' + (ttsOn ? 'var(--open)' : 'var(--text-muted)') + '; font-size:1.15rem;"\x3E' + (ttsOn ? 'record_voice_over' : 'voice_over_off') + '\x3C/span\x3E Lektor zbliżania (TTS): ' + (ttsOn ? 'WŁĄCZONY' : 'WYŁĄCZONY');
    }
    const critBtn = document.getElementById('btnToggleCriticalMode');
    const critOn = (native && typeof native.isCriticalModeEnabled === 'function')
        ? native.isCriticalModeEnabled()
        : (localStorage.getItem('SA_CRITICAL_ALERTS_MODE') !== 'false');
    if (critBtn) {
        critBtn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="color:' + (critOn ? 'var(--open)' : 'var(--text-muted)') + '; font-size:1.15rem;"\x3E' + (critOn ? 'campaign' : 'volume_mute') + '\x3C/span\x3E Kanał krytyczny (DND + wyciszenie): ' + (critOn ? 'WŁ.' : 'WYŁ.');
    }
    if (typeof window.syncSpeedFabVisibility === 'function') {
        window.syncSpeedFabVisibility();
    }
};

window.refreshPermissionsReadinessUi = async (showToastIfDone = false) => {
    const native = window.StacjaNative || window.AkbNative;
    const banner = document.getElementById('permissionsReadinessBanner');
    const dot = document.getElementById('menuMissingPermDot');
    const menuLabel = document.getElementById('menuPermissionsBtnLabel');
    const checklist = document.getElementById('permissionsChecklistContainer');

    if (!native || !native.isNative || typeof native.getPermissionsStatus !== 'function') {
        if (banner) banner.style.display = 'none';
        if (dot) dot.style.display = 'none';
        return null;
    }

    const p = await native.getPermissionsStatus();
    if (!p) return null;

    const items = [
        {
            key: 'location',
            ok: Boolean(p.locationGranted),
            icon: 'my_location',
            title: 'Lokalizacja GPS',
            desc: 'Wymagana do obliczania odległości do kolejnej stacji (5 km i 500 m).',
            actionLabel: 'Zezwól'
        },
        {
            key: 'backgroundLocation',
            ok: Boolean(p.locationBackground),
            icon: 'location_searching',
            title: 'Lokalizacja w tle („Zawsze”)',
            desc: 'Pozwala śledzić pociąg i wyzwalać alerty przy zablokowanym ekranie.',
            actionLabel: 'Ustaw'
        },
        {
            key: 'notifications',
            ok: Boolean(p.notifications),
            icon: 'notifications_active',
            title: 'Powiadomienia',
            desc: 'Wyświetlanie aktywnego paska trasy oraz alertów stacyjnych z gongiem.',
            actionLabel: 'Zezwól'
        },
        {
            key: 'battery',
            ok: Boolean(p.ignoringBatteryOptimizations),
            icon: 'battery_charging_full',
            title: 'Ponad oszczędzaniem baterii',
            desc: 'Chroni usługę GPS przed ubijaniem przez Androida podczas długiej jazdy.',
            actionLabel: 'Wyłącz limit'
        },
        {
            key: 'dnd',
            ok: Boolean(p.dndAccess),
            icon: 'campaign',
            title: 'Kanał krytyczny (przebijanie DND)',
            desc: 'Pozwala gongom i lektorowi przebić tryb „Nie przeszkadzać” (DND).',
            actionLabel: 'Włącz DND'
        }
    ];

    const readyCount = items.filter(it => it.ok).length;
    const totalCount = items.length;
    const missingCount = totalCount - readyCount;

    if (banner) {
        if (missingCount > 0) {
            const titleEl = document.getElementById('permReadinessTitle');
            const subEl = document.getElementById('permReadinessSub');
            if (titleEl) titleEl.textContent = 'Gotowość alertów: ' + readyCount + '/' + totalCount + ' (brakuje ' + missingCount + ')';
            const missingNames = items.filter(it => !it.ok).map(it => it.title).slice(0, 2).join(', ');
            if (subEl) subEl.textContent = 'Ustaw: ' + missingNames + (missingCount > 2 ? ' i inne...' : '');
            banner.style.display = 'flex';
        } else {
            banner.style.display = 'none';
        }
    }
    if (dot) dot.style.display = missingCount > 0 ? 'block' : 'none';
    if (menuLabel) {
        menuLabel.textContent = missingCount > 0
            ? ('Uprawnienia (' + readyCount + '/' + totalCount + ') — uzupełnij')
            : ('Uprawnienia krytyczne: GOTOWE (' + totalCount + '/' + totalCount + ')');
    }

    if (checklist) {
        let html = '';
        items.forEach(it => {
            const rowCls = it.ok ? 'perm-row is-ok' : 'perm-row is-missing';
            const iconColor = it.ok ? '#10b981' : '#f59e0b';
            const btnHtml = it.ok
                ? '\x3Cspan class="perm-row-btn is-done"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Echeck\x3C/span\x3E OK\x3C/span\x3E'
                : '\x3Cbutton type="button" class="perm-row-btn is-action" data-perm-key="' + escapeHTML(it.key) + '" onclick="window.requestPermissionItem(this.dataset.permKey)"\x3E' + escapeHTML(it.actionLabel) + '\x3C/button\x3E';
            html += '\x3Cdiv class="' + rowCls + '"\x3E' +
                '\x3Cdiv class="perm-row-info"\x3E' +
                    '\x3Cspan class="material-symbols-outlined" style="color:' + iconColor + '; font-size:1.4rem; flex-shrink:0;"\x3E' + escapeHTML(it.icon) + '\x3C/span\x3E' +
                    '\x3Cdiv\x3E' +
                        '\x3Cdiv class="perm-row-title"\x3E' + escapeHTML(it.title) + '\x3C/div\x3E' +
                        '\x3Cdiv class="perm-row-desc"\x3E' + escapeHTML(it.desc) + '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                btnHtml +
            '\x3C/div\x3E';
        });
        checklist.innerHTML = html;
    }

    if (showToastIfDone && missingCount === 0 && native.showToast) {
        native.showToast('Wszystkie uprawnienia krytyczne (5/5) są aktywne!', 2600);
    }
    return p;
};

window.openPermissionsModal = async () => {
    const menuEl = document.getElementById('menuOverlay');
    if (menuEl) menuEl.classList.remove('active');
    const modal = document.getElementById('permissionsModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
    await window.refreshPermissionsReadinessUi(false);
};

window.closePermissionsModal = () => {
    const modal = document.getElementById('permissionsModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
};

window.requestPermissionItem = async (permKey) => {
    const native = window.StacjaNative || window.AkbNative;
    if (!native || !native.isNative) return;
    try {
        if (permKey === 'location') {
            await native.ensureLocationPermission();
        } else if (permKey === 'backgroundLocation') {
            await native.requestBackgroundLocation();
        } else if (permKey === 'notifications') {
            await native.requestNotificationPermission();
        } else if (permKey === 'battery') {
            await native.requestIgnoreBatteryOptimizations();
        } else if (permKey === 'dnd') {
            await native.requestDndPolicyAccess();
        }
    } catch (e) {}
    setTimeout(() => { window.refreshPermissionsReadinessUi(false); }, 650);
};

// ==========================================
// PŁYWAJĄCY PRĘDKOŚCIOMIERZ GPS (PRZY AKTYWNYM ALARMIE STACYJNYM)
// ==========================================
window._trainGpsSpeedState = {
    currentKmh: null,
    smoothedKmh: null,
    maxKmh: 0,
    accuracyM: null,
    source: null, // 'gnss' | 'calc'
    lastFixMs: 0,
    prevSample: null,
    staleTimer: null
};

window.syncSpeedFabVisibility = () => {
    const speedBtn = document.getElementById('fabSpeedBtn');
    const speedPop = document.getElementById('speedStatusPopover');
    if (!speedBtn) return;
    const alarmEnabled = window.isStationApproachAlertsEnabled();
    speedBtn.style.display = 'flex';
    speedBtn.classList.toggle('alarm-on', alarmEnabled);
    if (speedPop && speedPop.style.display !== 'none') {
        speedPop.innerHTML = window.renderSpeedStatusPopoverContent();
    }
};

function _renderSpeedFabVisuals(kmhVal) {
    const speedBtn = document.getElementById('fabSpeedBtn');
    const valEl = document.getElementById('fabSpeedVal');
    if (!speedBtn || !valEl) return;

    speedBtn.classList.remove('speed-idle', 'speed-stopped', 'speed-moving', 'speed-fast');
    if (kmhVal === null || kmhVal === undefined || isNaN(kmhVal)) {
        valEl.textContent = '--';
        speedBtn.classList.add('speed-idle');
        speedBtn.title = window.activeTrackingMode === 'gps'
            ? 'Prędkość GPS: oczekiwanie na dokładny sygnał satelitarny — kliknij, aby zarządzać alarmem stacyjnym'
            : 'Prędkość GPS i alarm stacyjny — kliknij, aby otworzyć';
        return;
    }
    const rounded = Math.max(0, Math.round(kmhVal));
    valEl.textContent = String(rounded);
    if (rounded === 0) {
        speedBtn.classList.add('speed-stopped');
    } else if (rounded >= 160) {
        speedBtn.classList.add('speed-fast');
    } else {
        speedBtn.classList.add('speed-moving');
    }
    speedBtn.title = 'Prędkość aktualna: ' + rounded + ' km/h (kliknij po szczegóły GPS)';
}

window.resetSpeedFabDisplay = (resetMax = true) => {
    const st = window._trainGpsSpeedState;
    if (st.staleTimer) {
        clearTimeout(st.staleTimer);
        st.staleTimer = null;
    }
    st.currentKmh = null;
    st.smoothedKmh = null;
    st.accuracyM = null;
    st.source = null;
    st.lastFixMs = 0;
    st.prevSample = null;
    if (resetMax) st.maxKmh = 0;
    _renderSpeedFabVisuals(null);
    const speedPop = document.getElementById('speedStatusPopover');
    if (speedPop && speedPop.style.display !== 'none') {
        speedPop.innerHTML = window.renderSpeedStatusPopoverContent();
    }
};

window.renderSpeedStatusPopoverContent = () => {
    const st = window._trainGpsSpeedState;
    const isGpsActive = window.activeTrackingMode === 'gps';
    const curLabel = (st.currentKmh !== null && !isNaN(st.currentKmh))
        ? (Math.round(st.currentKmh) + ' km/h')
        : (isGpsActive ? 'Oczekiwanie na sygnał GPS...' : 'GPS nieaktywny');
    const srcLabel = st.source === 'gnss'
        ? 'Czujnik GNSS (Doppler)'
        : (st.source === 'calc' ? 'Obliczona z pozycji GPS' : '—');
    const accLabel = (st.accuracyM !== null && !isNaN(st.accuracyM))
        ? ('±' + st.accuracyM + ' m')
        : '—';
    const vmaxLabel = st.maxKmh > 0 ? (Math.round(st.maxKmh) + ' km/h') : '—';

    const alarmEnabled = window.isStationApproachAlertsEnabled();
    const alarmStateClass = alarmEnabled ? ' is-on' : '';
    const alarmIcon = alarmEnabled ? 'notifications_active' : 'notifications_off';
    const alarmLabel = alarmEnabled ? 'WŁĄCZONY' : 'WYŁĄCZONY';

    const gpsStartBtnHtml = isGpsActive ? '' : (
        '\x3Cbutton type="button" class="speed-gps-start-btn" onclick="window.toggleSpeedStatusPopover(false); if (typeof window.locateTrainByGPS === \'function\') window.locateTrainByGPS(false);"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Emy_location\x3C/span\x3E' +
            '\x3Cspan\x3EWłącz śledzenie GPS\x3C/span\x3E' +
        '\x3C/button\x3E'
    );

    return '\x3Cdiv style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding-bottom:6px; border-bottom:1px solid var(--glass-border);"\x3E' +
            '\x3Cdiv style="display:flex; align-items:center; gap:6px; font-weight:800; font-size:0.83rem; color:var(--primary);"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3Espeed\x3C/span\x3E Prędkościomierz GPS' +
            '\x3C/div\x3E' +
            '\x3Cbutton type="button" onclick="window.toggleSpeedStatusPopover(false)" aria-label="Zamknij" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; min-width:44px; min-height:44px; margin:-10px -10px -10px 0; padding:2px; display:inline-flex; align-items:center; justify-content:center;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
            '\x3C/button\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:8px; font-size:0.76rem;"\x3E' +
            '\x3Cdiv style="background:var(--input-bg); border:1px solid var(--glass-border); border-radius:8px; padding:6px 8px;"\x3E' +
                '\x3Cdiv style="color:var(--text-muted); font-size:0.68rem;"\x3EAktualna\x3C/div\x3E' +
                '\x3Cdiv style="font-weight:800; font-size:0.95rem; font-variant-numeric:tabular-nums;"\x3E' + escapeHTML(curLabel) + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv style="background:var(--input-bg); border:1px solid var(--glass-border); border-radius:8px; padding:6px 8px;"\x3E' +
                '\x3Cdiv style="color:var(--text-muted); font-size:0.68rem;"\x3EMaks. (sesja)\x3C/div\x3E' +
                '\x3Cdiv style="font-weight:800; font-size:0.95rem; font-variant-numeric:tabular-nums;"\x3E' + escapeHTML(vmaxLabel) + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv style="font-size:0.73rem; color:var(--text-muted); margin-top:7px; display:flex; flex-direction:column; gap:2px;"\x3E' +
            '\x3Cdiv\x3EŹródło: \x3Cstrong style="color:var(--text);"\x3E' + escapeHTML(srcLabel) + '\x3C/strong\x3E\x3C/div\x3E' +
            '\x3Cdiv\x3EDokładność GPS: \x3Cstrong style="color:var(--text);"\x3E' + escapeHTML(accLabel) + '\x3C/strong\x3E\x3C/div\x3E' +
        '\x3C/div\x3E' +
        '\x3Cbutton type="button" class="speed-alarm-toggle' + alarmStateClass + '" role="switch" aria-checked="' + (alarmEnabled ? 'true' : 'false') + '" onclick="window.toggleStationApproachAlerts()"\x3E' +
            '\x3Cspan class="speed-alarm-toggle-info"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm speed-alarm-icon"\x3E' + alarmIcon + '\x3C/span\x3E' +
                '\x3Cspan class="speed-alarm-text"\x3E' +
                    '\x3Cspan class="speed-alarm-title"\x3EAlarm stacyjny\x3C/span\x3E' +
                    '\x3Cspan class="speed-alarm-state"\x3E' + alarmLabel + '\x3C/span\x3E' +
                '\x3C/span\x3E' +
            '\x3C/span\x3E' +
            '\x3Cspan class="speed-alarm-switch" aria-hidden="true"\x3E\x3Cspan class="speed-alarm-switch-thumb"\x3E\x3C/span\x3E\x3C/span\x3E' +
        '\x3C/button\x3E' +
        gpsStartBtnHtml;
};

window.toggleSpeedStatusPopover = (forceState) => {
    const popover = document.getElementById('speedStatusPopover');
    if (!popover) return;
    const isVisible = popover.style.display !== 'none';
    const nextState = (typeof forceState === 'boolean') ? forceState : !isVisible;
    if (nextState) {
        const delayPop = document.getElementById('delayStatusPopover');
        if (delayPop) delayPop.style.display = 'none';
        popover.innerHTML = window.renderSpeedStatusPopoverContent();
        popover.style.display = 'block';
    } else {
        popover.style.display = 'none';
    }
};

window.handleSpeedFabClick = () => {
    window.toggleSpeedStatusPopover();
};

window.updateSpeedFromGpsPosition = (position, isAccurate) => {
    if (!position || !position.coords) return;
    const coords = position.coords;
    const st = window._trainGpsSpeedState;
    const nowWallMs = Date.now();
    const sampleTs = (typeof position.timestamp === 'number' && !isNaN(position.timestamp) && position.timestamp > 0)
        ? position.timestamp
        : nowWallMs;
    const accM = (typeof coords.accuracy === 'number' && !isNaN(coords.accuracy))
        ? Math.round(coords.accuracy)
        : null;
    st.accuracyM = accM;

    let rawKmh = null;
    let source = null;

    // 1. Priorytet: sprzętowy odczyt prędkości z odbiornika GNSS (m/s -> km/h)
    if (typeof coords.speed === 'number' && !isNaN(coords.speed) && coords.speed >= 0 && (isAccurate || (accM !== null && accM <= 85))) {
        rawKmh = coords.speed * 3.6;
        source = 'gnss';
    } else if (st.prevSample && (isAccurate || (accM !== null && accM <= 65)) && (st.prevSample.accuracy === null || st.prevSample.accuracy <= 65)) {
        // 2. Fallback: obliczenie prędkości z różnicy kolejnych dokładnych punktów GPS
        const dtSec = (sampleTs - st.prevSample.timeMs) / 1000;
        if (dtSec >= 2 && dtSec <= 25) {
            const distKm = getDistance(st.prevSample.lat, st.prevSample.lng, coords.latitude, coords.longitude);
            const distM = distKm * 1000;
            const noiseFloorM = Math.max(12, (accM || 15) * 0.6);
            if (distM < noiseFloorM) {
                rawKmh = 0;
                source = 'calc';
            } else {
                const calcKmh = (distKm / dtSec) * 3600;
                if (calcKmh <= 260) {
                    rawKmh = calcKmh;
                    source = 'calc';
                }
            }
        }
    }

    if ((accM === null || accM <= 85) && (!st.prevSample || (sampleTs - st.prevSample.timeMs) >= 1500)) {
        st.prevSample = {
            lat: coords.latitude,
            lng: coords.longitude,
            timeMs: sampleTs,
            accuracy: accM
        };
    }

    if (rawKmh !== null && !isNaN(rawKmh) && rawKmh <= 260) {
        const clampedKmh = rawKmh < 3 ? 0 : rawKmh;
        if (st.smoothedKmh === null || clampedKmh === 0) {
            st.smoothedKmh = clampedKmh;
        } else {
            st.smoothedKmh = (st.smoothedKmh * 0.35) + (clampedKmh * 0.65);
        }
        const displayKmh = Math.round(st.smoothedKmh);
        st.currentKmh = displayKmh;
        st.source = source;
        st.lastFixMs = nowWallMs;
        if (displayKmh > st.maxKmh) {
            st.maxKmh = displayKmh;
        }

        _renderSpeedFabVisuals(displayKmh);

        if (st.staleTimer) clearTimeout(st.staleTimer);
        st.staleTimer = setTimeout(() => {
            if (window.activeTrackingMode === 'gps' && (Date.now() - st.lastFixMs) >= 24000) {
                st.currentKmh = null;
                st.smoothedKmh = null;
                _renderSpeedFabVisuals(null);
                const pop = document.getElementById('speedStatusPopover');
                if (pop && pop.style.display !== 'none') {
                    pop.innerHTML = window.renderSpeedStatusPopoverContent();
                }
            }
        }, 25000);
    }

    const speedPop = document.getElementById('speedStatusPopover');
    if (speedPop && speedPop.style.display !== 'none') {
        speedPop.innerHTML = window.renderSpeedStatusPopoverContent();
    }
};

function playStationChimeWebAudioFallback() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!window._akbAudioCtx) {
            window._akbAudioCtx = new AudioCtx();
        }
        const ctx = window._akbAudioCtx;

        const scheduleTones = () => {
            const now = ctx.currentTime + 0.02;
            const playTone = (freq, startOffset, duration, peakGain) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, now + startOffset);
                gain.gain.setValueAtTime(0.001, now + startOffset);
                gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.04);
                gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + startOffset);
                osc.stop(now + startOffset + duration + 0.05);
            };

            // Cykl 1: Bim (698.46 Hz) -> Bam (880.00 Hz)
            playTone(698.46, 0.00, 0.40, 0.95);
            playTone(880.00, 0.30, 0.48, 1.00);

            // Cykl 2: Bim (698.46 Hz) -> Bam (880.00 Hz)
            playTone(698.46, 0.82, 0.40, 0.95);
            playTone(880.00, 1.12, 0.48, 1.00);

            // Cykl 3: Bim (698.46 Hz) -> Bam (880.00 Hz)
            playTone(698.46, 1.64, 0.40, 0.95);
            playTone(880.00, 1.94, 0.58, 1.00);
        };

        // Obsługa zarówno 'suspended', jak i specyficznego dla iOS WebKit stanu 'interrupted' z oczekiwaniem na Promise
        if (ctx.state !== 'running') {
            Promise.resolve(ctx.resume()).then(scheduleTones).catch((err) => {
                console.warn('Nie udało się wznowić AudioContext dla gongu:', err);
            });
        } else {
            scheduleTones();
        }
    } catch (e) {
        console.warn('Błąd odtwarzania sygnału Web Audio:', e);
    }
}

// Autentyczny dwukrotny gong kolejowy PKP (Bim-Bam... Bim-Bam)
// Hybrydowy tor: HTML5 <audio> WAV (kanał Playback na iOS — działa nawet przy przełączniku wyciszenia!) + fallback Web Audio API
window.playStationChime = () => {
    window._akbHtmlAudioPlayingChime = true;
    if (typeof navigator !== 'undefined' && navigator.audioSession) {
        try { navigator.audioSession.type = 'playback'; } catch (e) {}
    }
    restoreDefaultAudioSessionSoon();

    try {
        const audio = ensureStationChimeAudioEl();
        if (audio) {
            const chimeUri = getStationChimeWavDataUri();
            audio.muted = false;
            audio.volume = 1.0;
            if (audio.src !== chimeUri) {
                audio.src = chimeUri;
            } else {
                try { audio.currentTime = 0; } catch (e) {}
            }
            const playPromise = audio.play();
            if (playPromise && typeof playPromise.then === 'function') {
                playPromise.then(() => {
                    window._akbHtmlAudioUnlocked = true;
                    window._akbHtmlAudioUnlockInFlight = false;
                }).catch(() => {
                    playStationChimeWebAudioFallback();
                });
                return;
            }
            window._akbHtmlAudioUnlocked = true;
            return;
        }
    } catch (e) {}

    playStationChimeWebAudioFallback();
};

window.dismissStationApproachToast = () => {
    const toast = document.getElementById('stationApproachToast');
    if (toast) {
        toast.style.transition = 'opacity 0.35s ease, transform 0.35s ease';
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(-20px)';
        setTimeout(() => { if (toast && toast.parentNode) toast.remove(); }, 350);
    }
};

window.updateStationApproachToast = (stationName, distanceKm) => {
    const toast = document.getElementById('stationApproachToast');
    if (!toast) return;
    const nameEl = document.getElementById('stationApproachToastName');
    if (nameEl) nameEl.textContent = stationName;
    const distEl = document.getElementById('stationApproachToastDist');
    if (distEl) {
        distEl.innerHTML = 'Pozostało ok. \x3Cstrong style="color:#38bdf8; font-size:1.05rem;"\x3E' + distanceKm.toFixed(1) + ' km\x3C/strong\x3E. Wygłoś komunikat pożegnalny.';
    }
};

window.showStationApproachToast = (stationName, distanceKm, isTest = false) => {
    const safeDist = (typeof distanceKm === 'number' && !isNaN(distanceKm)) ? distanceKm : 4.0;
    let toast = document.getElementById('stationApproachToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'stationApproachToast';
        toast.className = 'glass-panel';
        toast.style.cssText = 'position:fixed; left:50%; transform:translateX(-50%); z-index:99999; max-width:92%; width:440px; padding:12px 16px; border-radius:12px; background:rgba(15, 23, 42, 0.96); border:1.5px solid var(--primary); box-shadow:0 10px 25px -5px rgba(0,0,0,0.6), 0 0 20px rgba(2, 132, 199, 0.45); display:flex; align-items:center; gap:12px; animation: slideDownToast 0.35s ease-out;';
        document.body.appendChild(toast);
    }
    const headerLabel = isTest ? 'Test alarmu stacyjnego' : 'Zbliżasz się do stacji';
    const subTextHtml = isTest
        ? ('Symulacja zbliżania (\x3Cstrong style="color:#38bdf8; font-size:1.05rem;"\x3E' + safeDist.toFixed(1) + ' km\x3C/strong\x3E) — test dźwięku i powiadomienia.')
        : ('Pozostało ok. \x3Cstrong style="color:#38bdf8; font-size:1.05rem;"\x3E' + safeDist.toFixed(1) + ' km\x3C/strong\x3E. Wygłoś komunikat pożegnalny.');

    toast.style.opacity = '1';
    toast.style.transform = 'translateX(-50%)';
    toast.innerHTML =
        '\x3Cdiv style="width:40px; height:40px; border-radius:50%; background:rgba(2, 132, 199, 0.25); display:flex; align-items:center; justify-content:center; flex-shrink:0; border:1px solid var(--primary);"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="color:var(--primary); font-size:1.6rem; animation:train-pulse 1.5s infinite;"\x3Enotification_important\x3C/span\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv style="flex:1; min-width:0;"\x3E' +
            '\x3Cdiv style="font-size:0.75rem; text-transform:uppercase; letter-spacing:0.5px; color:var(--primary); font-weight:800; display:flex; align-items:center; gap:6px;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm" style="font-size:0.9rem;"\x3Etrip_origin\x3C/span\x3E ' + headerLabel +
            '\x3C/div\x3E' +
            '\x3Cdiv id="stationApproachToastName" style="font-size:1.1rem; font-weight:800; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;"\x3E' + escapeHTML(stationName) + '\x3C/div\x3E' +
            '\x3Cdiv id="stationApproachToastDist" style="font-size:0.82rem; color:#94a3b8; margin-top:2px;"\x3E' +
                subTextHtml +
            '\x3C/div\x3E' +
        '\x3C/div\x3E' +
        '\x3Cbutton onclick="window.dismissStationApproachToast()" aria-label="Zamknij powiadomienie" style="background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.15); border-radius:8px; color:#cbd5e1; cursor:pointer; min-width:44px; min-height:44px; padding:6px; display:flex; align-items:center; justify-content:center; transition:background 0.2s;" onmouseover="this.style.background=\'rgba(255,255,255,0.18)\'" onmouseout="this.style.background=\'rgba(255,255,255,0.08)\'"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
        '\x3C/button\x3E';
};

function presentStationApproachAlertEffects(stationName, distanceKm, alertKey, isTest = false) {
    const isNative = Boolean(window.AkbNative && window.AkbNative.isNative);

    // 1. W przeglądarce odtwarzamy gong z JS + wibrację; w natywnej APK dźwięk 3x ding-dong i wibrację
    //    realizuje natywne powiadomienie Androida (z automatycznym fallbackiem do JS przy braku zgody na powiadomienia)
    if (!isNative) {
        window.playStationChime();
        if ('vibrate' in navigator) {
            try { navigator.vibrate([200, 100, 200, 350, 200, 100, 200, 350, 200, 100, 200]); } catch (e) {}
        }
    }

    // 2. Pływający baner wizualny (odlicza na bieżąco kilometry)
    window.showStationApproachToast(stationName, distanceKm, isTest);

    // 4. Powiadomienie systemowe (natywne Android w APK lub PWA Notification API)
    const notifTitle = isTest
        ? ('Test alarmu: ' + stationName)
        : ('Zbliżasz się do stacji: ' + stationName);
    const notifBody = isTest
        ? ('Symulacja zbliżania (' + distanceKm.toFixed(1) + ' km) — dźwięk i powiadomienie działają prawidłowo.')
        : ('Pozostało ok. ' + distanceKm.toFixed(1) + ' km. Wygłoś komunikat pożegnalny.');

    if (isNative) {
        Promise.resolve(window.AkbNative.showStationNotification(notifTitle, notifBody)).then((posted) => {
            if (!posted) {
                window.playStationChime();
                if ('vibrate' in navigator) {
                    try { navigator.vibrate([200, 100, 200, 350, 200, 100, 200, 350, 200, 100, 200]); } catch (e) {}
                }
            }
            if (typeof window.AkbNative.isTtsEnabled === 'function' && window.AkbNative.isTtsEnabled() && typeof window.AkbNative.speakApproachTest === 'function') {
                window.AkbNative.speakApproachTest(stationName, 2700);
            }
        }).catch(() => {
            window.playStationChime();
        });
    } else if ('Notification' in window && Notification.permission === 'granted') {
        const notifOptions = {
            body: notifBody,
            icon: '/favicon.svg',
            badge: '/favicon.svg',
            tag: 'station-approach-' + alertKey,
            silent: false,
            renotify: true
        };

        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.ready.then((reg) => {
                if (reg && typeof reg.showNotification === 'function') {
                    return reg.showNotification(notifTitle, notifOptions);
                }
                throw new Error('Fallback to new Notification');
            }).catch(() => {
                try { new Notification(notifTitle, notifOptions); } catch (e) {}
            });
        } else {
            try { new Notification(notifTitle, notifOptions); } catch (e) {}
        }
    }
}

window.testStationApproachAlert = () => {
    // 1. Uzbrojenie audio podczas gestu kliknięcia (identycznie jak przy kliknięciu przycisku GPS)
    if (typeof window.unlockStationAlertAudio === 'function') {
        window.unlockStationAlertAudio();
    }
    if (window.AkbNative && window.AkbNative.isNative) {
        window.AkbNative.requestNotificationPermission();
    } else if ('Notification' in window && Notification.permission === 'default') {
        try { Notification.requestPermission(); } catch (e) {}
    }

    const btn = document.getElementById('btnTestStationAlert');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Wyzwalanie testu (1 s)...';
    }

    // 2. Asynchroniczne wyzwolenie po 1 s (poza stosem gestu dotyku — wierna symulacja callbacku GPS na iOS/Androidzie!)
    setTimeout(() => {
        presentStationApproachAlertEffects('STACJA TESTOWA', 4.8, 'test-' + Date.now(), true);
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Evolume_up\x3C/span\x3E Testuj alarm stacyjny (dźwięk + baner)';
        }
    }, 1000);
};

window._stationApproachAlertsFired = new Set();
window.triggerStationApproachAlert = (stationName, distanceKm) => {
    if (!window.isStationApproachAlertsEnabled()) return;

    const trainNum = String(window._currentActiveTrainNumber || window.lastSearchedTrainNum || 'TRAIN').trim();
    const activeDuty = (typeof window.getActiveDuty === 'function') ? window.getActiveDuty() : null;
    const keyPrefix = (activeDuty && String(activeDuty.trainNum || '').trim() === trainNum && activeDuty.trainKey)
        ? String(activeDuty.trainKey).trim()
        : trainNum;
    const cleanStation = String(stationName || '').toUpperCase().trim();
    const alertKey = keyPrefix + '_' + cleanStation;
    const legacyKey = trainNum + '_' + cleanStation;
    
    // Jeśli alert już wystrzelił dla tej stacji (w JS lub w natywnym StationTrackingService), aktualizujemy wyłącznie kilometry na banerze
    if (window._stationApproachAlertsFired.has(alertKey) || window._stationApproachAlertsFired.has(legacyKey)) {
        window.updateStationApproachToast(stationName, distanceKm);
        return;
    }

    // Gdy działa natywna usługa Android w tle, to ona jest jedynym źródłem powiadomienia + gongu + TTS
    // (zapobiega podwójnemu gongowi i podwójnemu lektorowi TTS przy włączonym ekranie)
    const isNativeServiceActive = Boolean(
        window.AkbNative &&
        window.AkbNative.isNative &&
        (function() { try { return sessionStorage.getItem('AKB_NATIVE_GPS_ACTIVE') === '1'; } catch (e) { return false; } })()
    );
    if (isNativeServiceActive) {
        window.updateStationApproachToast(stationName, distanceKm);
        return;
    }

    window._stationApproachAlertsFired.add(alertKey);
    if (window.AkbNative && window.AkbNative.isNative && typeof window.AkbNative.markNativeStationAlerted === 'function') {
        window.AkbNative.markNativeStationAlerted(alertKey);
    }

    presentStationApproachAlertEffects(stationName, distanceKm, alertKey, false);
};

window.stopTrainTracking = () => {
    window.activeTrackingMode = null;
    try { sessionStorage.removeItem('AKB_NATIVE_GPS_ACTIVE'); } catch (e) {}
    window.releaseWakeLock();
    if (window.AkbNative && window.AkbNative.isNative && typeof window.AkbNative.stopBackgroundTracking === 'function') {
        window.AkbNative.stopBackgroundTracking();
    }
    if (window._trainGpsWatchId !== null && window._trainGpsWatchId !== undefined) {
        try { navigator.geolocation.clearWatch(window._trainGpsWatchId); } catch (e) {}
        window._trainGpsWatchId = null;
    }
    if (window._trainGpsPollInterval) {
        clearInterval(window._trainGpsPollInterval);
        window._trainGpsPollInterval = null;
    }
    const gpsBtn = document.getElementById('fabGpsBtn');
    if (gpsBtn) {
        gpsBtn.classList.remove('fab-active');
        gpsBtn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
    }
    const timeBtn = document.getElementById('fabTimeBtn');
    if (timeBtn) {
        timeBtn.classList.remove('fab-active');
        timeBtn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Eschedule\x3C/span\x3E';
    }
    const delayPopover = document.getElementById('delayStatusPopover');
    if (delayPopover) {
        delayPopover.style.display = 'none';
    }
    const speedPopover = document.getElementById('speedStatusPopover');
    if (speedPopover) {
        speedPopover.style.display = 'none';
    }
    if (typeof window.resetSpeedFabDisplay === 'function') window.resetSpeedFabDisplay(true);
    if (typeof window.syncSpeedFabVisibility === 'function') window.syncSpeedFabVisibility();
    document.querySelectorAll('.gps-distance-indicator').forEach(el => el.remove());
    if (typeof window.dismissStationApproachToast === 'function') window.dismissStationApproachToast();
}; 

// GENERATOR ID KLIENTA
window.getClientId = () => {
    let cid = localStorage.getItem('AKB_CLIENT_ID');
    if (!cid) {
        cid = Math.random().toString(36).substring(2, 15) + '-' + Date.now().toString(36);
        localStorage.setItem('AKB_CLIENT_ID', cid);
    }
    return cid;
};

const DK_SECTIONS = [
    "DK Białystok", "DK Bydgoszcz", "DK Gdynia", "DK Katowice", "DK Kołobrzeg", "DK Kraków",
    "DK Kutno", "DK Lublin", "DK Łódź", "DK Olsztyn", "DK Poznań",
    "DK Przemyśl", "DK Rzeszów", "DK Skarżysko", "DK Słupsk", "DK Szczecin", "DK Terespol",
    "DK Warszawa", "DK Wrocław", "Centrala"
];

function hasValidUserSection() {
    const current = localStorage.getItem('AKB_USER_SECTION');
    return Boolean(current && DK_SECTIONS.includes(current));
}

// =============================================================================
// WŁASNA TELEMETRIA TECHNICZNA STACJA ALERT (projekt Firebase: stacja-alert)
// Całkowicie niezależna od AKB — zapisuje wyłącznie do stacjaDb -> system/telemetry/clients/{clientId}
// =============================================================================
window._isTelemetrySending = false;
window._telemetryRetryTimer = null;
window._pendingTelemetryAcceptedTrigger = false;
window._appBooted = false;

try {
    // Wyczyść stare klucze po telemetrii AKB
    localStorage.removeItem('AKB_TELEMETRY_QUEUE');
    localStorage.removeItem('AKB_TELEMETRY_CONSENT');
    localStorage.removeItem('AKB_CLIENT_ID');
} catch (e) {}

window.getStacjaClientId = function() {
    let cid = '';
    try { cid = localStorage.getItem('SA_CLIENT_ID') || ''; } catch (e) {}
    if (!/^sa_[a-zA-Z0-9_-]{8,56}$/.test(cid)) {
        const rand = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
        const ts = Date.now().toString(36);
        cid = ('sa_' + rand + '_' + ts).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
        try { localStorage.setItem('SA_CLIENT_ID', cid); } catch (e) {}
    }
    return cid;
};

window.isStacjaTelemetryEnabled = function() {
    try {
        if (localStorage.getItem('SA_TELEMETRY_DISABLED') === 'true') return false;
        if (localStorage.getItem('SA_CFG_TELEMETRY_DISABLED') === 'true') return false;
    } catch (e) {}
    return true;
};

window.flushTelemetryQueue = async function() {
    if (!window.isStacjaTelemetryEnabled()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    let pending = [];
    try { pending = JSON.parse(localStorage.getItem('SA_TELEMETRY_PENDING') || '[]'); } catch (e) {}
    if (Array.isArray(pending) && pending.length > 0) {
        return window.sendTelemetry('queue_retry_flush');
    }
};

window._lastTelemetrySuccessMs = 0;

function safeTelemetryStr(val, fallback, maxLen) {
    const s = String(val === undefined || val === null ? '' : val).trim();
    const out = s.length > 0 ? s : String(fallback || 'Brak');
    return out.slice(0, maxLen || 64);
}

function sanitizeTelemetryHistory(rawList, fallbackVer, fallbackBuild) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    for (let i = 0; i < rawList.length; i++) {
        const it = rawList[i];
        if (!it || typeof it !== 'object') continue;
        const bInt = Math.max(1, Math.min(100000, parseInt(it.build || fallbackBuild || '1', 10) || 1));
        out.push({
            id: safeTelemetryStr(it.id, Date.now() + '_' + i, 64),
            time: safeTelemetryStr(it.time, new Date().toLocaleString('pl-PL'), 64),
            trigger: safeTelemetryStr(it.trigger, 'app_open', 64),
            version: safeTelemetryStr(it.version, fallbackVer || 'v1.0.7-BETA', 32),
            build: bInt,
            network: safeTelemetryStr(it.network, 'Nieznana', 64),
            stationsSync: safeTelemetryStr(it.stationsSync, 'Brak', 64),
            trainsSync: safeTelemetryStr(it.trainsSync, 'Brak', 64)
        });
    }
    return out.slice(-25);
}

window.sendTelemetry = async function(triggerSource) {
    if (!window.isStacjaTelemetryEnabled()) return;
    const clientId = window.getStacjaClientId();
    const native = window.StacjaNative || window.AkbNative;
    const platform = (native && native.isNative) ? 'android' : 'web';

    let network = 'Nieznana';
    if (navigator.connection) {
        const type = navigator.connection.type;
        const effType = navigator.connection.effectiveType;
        if (type === 'wifi') {
            network = 'WiFi';
        } else if (type === 'cellular' || effType) {
            network = 'Komórkowa (' + (effType ? String(effType).toUpperCase() : 'Brak danych') + ')';
        }
    }

    const lastStationsSync = localStorage.getItem('STATIONS_SYNC_TIMESTAMP');
    const lastTrainsSync = localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
    const userSection = safeTelemetryStr(localStorage.getItem('AKB_USER_SECTION'), 'Nie wybrano', 80);
    const nowStr = safeTelemetryStr(new Date().toLocaleString('pl-PL'), 'Brak', 64);
    const parsedStTs = lastStationsSync ? parseInt(lastStationsSync, 10) : NaN;
    const parsedTrTs = lastTrainsSync ? parseInt(lastTrainsSync, 10) : NaN;
    const stationsStr = safeTelemetryStr(!isNaN(parsedStTs) && parsedStTs > 0 ? new Date(parsedStTs).toLocaleString('pl-PL') : 'Brak', 'Brak', 64);
    const trainsStr = safeTelemetryStr(!isNaN(parsedTrTs) && parsedTrTs > 0 ? new Date(parsedTrTs).toLocaleString('pl-PL') : 'Brak', 'Brak', 64);
    const trigStr = safeTelemetryStr(triggerSource, 'app_open', 64);
    const appVerStr = safeTelemetryStr(window.APP_VERSION, 'v1.0.7-BETA', 32);
    const appBuildInt = Math.max(1, Math.min(100000, parseInt(window.APP_BUILD || '1', 10) || 1));
    const nativeCodeInt = Math.max(1, Math.min(100000, parseInt(window.NATIVE_VERSION_CODE || '1', 10) || 1));
    const themeVal = (document.documentElement.getAttribute('data-theme') === 'light') ? 'light' : 'dark';
    const uaStr = safeTelemetryStr(navigator.userAgent, 'unknown', 350);
    const scrStr = safeTelemetryStr((window.screen ? (window.screen.width + 'x' + window.screen.height) : 'unknown'), 'unknown', 32);
    const netStr = safeTelemetryStr(network, 'Nieznana', 64);

    const historyEntry = {
        id: safeTelemetryStr(Date.now() + '_' + Math.random().toString(36).slice(2, 7), 'ev_' + Date.now(), 64),
        time: nowStr,
        trigger: trigStr,
        version: appVerStr,
        build: appBuildInt,
        network: netStr,
        stationsSync: stationsStr,
        trainsSync: trainsStr
    };

    let recentHistory = [];
    try { recentHistory = JSON.parse(localStorage.getItem('SA_TELEMETRY_HISTORY') || '[]'); } catch (e) {}
    recentHistory = sanitizeTelemetryHistory(recentHistory, appVerStr, appBuildInt);
    if (trigStr !== 'queue_retry_flush' || recentHistory.length === 0) {
        recentHistory.push(historyEntry);
        if (recentHistory.length > 25) recentHistory = recentHistory.slice(-25);
        try { localStorage.setItem('SA_TELEMETRY_HISTORY', JSON.stringify(recentHistory)); } catch (e) {}
        try { localStorage.setItem('SA_TELEMETRY_PENDING', JSON.stringify([historyEntry])); } catch (e) {}
    }

    if (window._isTelemetrySending || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        return;
    }

    // Szanuj serwerowy limit anty-flood (>= 1 s między kolejnymi aktualizacjami tego samego clientId)
    const sinceLastOk = Date.now() - (window._lastTelemetrySuccessMs || 0);
    if (window._lastTelemetrySuccessMs > 0 && sinceLastOk < 2000) {
        if (!window._telemetryRetryTimer) {
            window._telemetryRetryTimer = setTimeout(() => {
                window._telemetryRetryTimer = null;
                window.flushTelemetryQueue();
            }, 2500);
        }
        return;
    }

    window._isTelemetrySending = true;
    try {
        const payloadToSend = {
            clientId: clientId,
            appName: 'Stacja Alert',
            appVersion: appVerStr,
            appBuild: appBuildInt,
            nativeVersionCode: nativeCodeInt,
            platform: platform,
            userSection: userSection,
            userAgent: uaStr,
            screenSize: scrStr,
            networkType: netStr,
            theme: themeVal,
            lastSyncStations: stationsStr,
            lastSyncTrains: trainsStr,
            lastUpdateTrigger: trigStr,
            lastSeen: nowStr,
            lastSeenAt: serverTimestamp(),
            history: recentHistory.slice(-25)
        };
        await setDoc(doc(stacjaDb, 'system', 'telemetry', 'clients', clientId), payloadToSend);
        window._lastTelemetrySuccessMs = Date.now();
        try { localStorage.removeItem('SA_TELEMETRY_PENDING'); } catch (e) {}
        if (window._telemetryRetryTimer) {
            clearTimeout(window._telemetryRetryTimer);
            window._telemetryRetryTimer = null;
        }
    } catch (e) {
        console.warn('[StacjaAlert Telemetry] Błąd wysyłki (ponowię przy kolejnym zdarzeniu):', e);
        if (window.StacjaBetaLog && typeof window.StacjaBetaLog.log === 'function') {
            window.StacjaBetaLog.log('error', 'app', 'telemetry_send_error', {
                code: String((e && e.code) || 'unknown').slice(0, 64),
                msg: String((e && e.message) || e || '').slice(0, 220),
                trigger: trigStr,
                histLen: recentHistory.length
            });
        }
        if (!window._telemetryRetryTimer) {
            window._telemetryRetryTimer = setTimeout(() => {
                window._telemetryRetryTimer = null;
                window.flushTelemetryQueue();
            }, 30000);
        }
    } finally {
        window._isTelemetrySending = false;
    }
};

// Gwarantowany ping telemetrii po starcie oraz przy powrocie aplikacji z tła (niezależnie od pobierzDane/sectionModal)
setTimeout(() => {
    if (!window._lastTelemetrySuccessMs) {
        window.sendTelemetry('app_boot_ping');
    }
}, 3500);

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            const age = Date.now() - (window._lastTelemetrySuccessMs || 0);
            if (!window._lastTelemetrySuccessMs || age >= 120000) {
                window.sendTelemetry('app_resume');
            }
        }
    });
}

window.addEventListener('online', () => {
    const netMsg = document.getElementById('networkStatus');
    if (netMsg && netMsg.className === "msg-offline") {
        netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ecloud_done\x3C/span\x3E Połączenie przywrócone';
        netMsg.className = "msg-online";
    }
    window.flushTelemetryQueue();
    if (typeof window.handlePwaWakeUp === 'function') {
        window.handlePwaWakeUp('online');
    }
});

window.addEventListener('offline', () => {
    const netMsg = document.getElementById('networkStatus');
    if (netMsg) {
        netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ewifi_off\x3C/span\x3E Tryb Offline';
        netMsg.className = "msg-offline";
    }
});

window.acceptTelemetry = () => {
    localStorage.setItem('AKB_TELEMETRY_CONSENT', 'true');
    const modal = document.getElementById('telemetryModal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
    const rejScreen = document.getElementById('telemetryRejectedScreen');
    if (rejScreen) rejScreen.style.display = 'none';
    
    if (typeof window.updateTelemetryMenuButton === 'function') {
        window.updateTelemetryMenuButton();
    }
    if (hasValidUserSection()) {
        window.sendTelemetry('telemetry_accepted');
    } else {
        window._pendingTelemetryAcceptedTrigger = true;
    }
    bootApplication();
};

window.rejectTelemetry = () => {
    localStorage.setItem('AKB_TELEMETRY_CONSENT', 'false');
    localStorage.removeItem('AKB_TELEMETRY_QUEUE');
    if (window._telemetryRetryTimer) {
        clearTimeout(window._telemetryRetryTimer);
        window._telemetryRetryTimer = null;
    }
    const modal = document.getElementById('telemetryModal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
    }
    const rejScreen = document.getElementById('telemetryRejectedScreen');
    if (rejScreen) rejScreen.style.display = 'none';

    if (typeof window.updateTelemetryMenuButton === 'function') {
        window.updateTelemetryMenuButton();
    }
    bootApplication();
};

window.toggleTelemetryConsent = () => {
    const current = localStorage.getItem('AKB_TELEMETRY_CONSENT');
    if (current === 'true') {
        localStorage.setItem('AKB_TELEMETRY_CONSENT', 'false');
        localStorage.removeItem('AKB_TELEMETRY_QUEUE');
        if (window._telemetryRetryTimer) {
            clearTimeout(window._telemetryRetryTimer);
            window._telemetryRetryTimer = null;
        }
        if (typeof window.updateTelemetryMenuButton === 'function') {
            window.updateTelemetryMenuButton();
        }
        alert("Telemetria diagnostyczna została wyłączona.\nŻadne dane techniczne ani błędy nie będą wysyłane do serwera.");
    } else {
        localStorage.setItem('AKB_TELEMETRY_CONSENT', 'true');
        if (typeof window.updateTelemetryMenuButton === 'function') {
            window.updateTelemetryMenuButton();
        }
        window.sendTelemetry('telemetry_accepted_menu');
        alert("Telemetria diagnostyczna została włączona.\nDziękujemy za pomoc w ulepszaniu aplikacji!");
    }
};

window.updateTelemetryMenuButton = () => {
    const btn = document.getElementById('btnToggleTelemetry');
    if (!btn) return;
    const consent = localStorage.getItem('AKB_TELEMETRY_CONSENT') === 'true';
    if (consent) {
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="color:var(--open); font-size:1.15rem;"\x3Echeck_circle\x3C/span\x3E Telemetria: Włączona (Aktywna)';
        btn.title = "Telemetria diagnostyczna jest aktywna. Kliknij, aby wyłączyć.";
    } else {
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="color:var(--closed); font-size:1.15rem;"\x3Ecancel\x3C/span\x3E Telemetria: Wyłączona';
        btn.title = "Telemetria diagnostyczna jest wyłączona. Kliknij, aby włączyć i pomóc w usuwaniu błędów.";
    }
};

window.resetTelemetryDecision = () => {
    const rejScreen = document.getElementById('telemetryRejectedScreen');
    if (rejScreen) rejScreen.style.display = 'none';
    const modal = document.getElementById('telemetryModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
};

window.finalRejectTelemetry = () => {
    window.rejectTelemetry();
};

const BAZA_LINKOW = {
    "PKP INTERCITY": "https://www.intercity.pl/pl/site/dla-pasazera/kup-bilet/wyszukiwarka-kas-i-biletomatow.html",
    "POLREGIO": "https://polregio.pl/pl/dla-podroznych/gdzie-kupic-bilet/kasy-biletowe/",
    "ARRIVA RP": "https://arriva.pl/1032/kasy-biletowe",
    "KOLEJE ŚLĄSKIE": "https://www.kolejeslaskie.com/kup_bilet/na-dworcu/",
    "KŚ": "https://www.kolejeslaskie.com/kup_bilet/na-dworcu/",
    "KOLEJE MAZOWIECKIE": "https://www.mazowieckie.com.pl/pl/strefa-podroznych/wyszukiwarka-kas-biletomatow",
    "KM": "https://www.mazowieckie.com.pl/pl/strefa-podroznych/wyszukiwarka-kas-biletomatow",
    "ŁÓDZKA KOLEJ AGLOMERACYJNA": "https://lka.lodzkie.pl/kasy-biletowe/",
    "ŁKA": "https://lka.lodzkie.pl/kasy-biletowe/",
    "KOLEJE WIELKOPOLSKIE": "https://koleje-wielkopolskie.com.pl/dla-pasazera/kasy-biletowe/",
    "KW": "https://koleje-wielkopolskie.com.pl/dla-pasazera/kasy-biletowe/",
    "KOLEJE DOLNOŚLĄSKIE": "https://kolejedolnoslaskie.pl/informacje-o-kanalach-sprzedazy/kasy-biletowe/",
    "KD": "https://kolejedolnoslaskie.pl/informacje-o-kanalach-sprzedazy/kasy-biletowe/",
    "KOLEJE MAŁOPOLSKIE": "https://www.kolejemalopolskie.com.pl/pl/dla-pasazera/gdzie-kupic-bilet-kolejowy",
    "SZYBKA KOLEJ MIEJSKA W TRÓJMIEŚCIE": "https://www.skm.pkp.pl/dla-pasazera/taryfy-i-przepisy/wykaz-kas-i-automatow",
    "PKP SKM": "https://www.skm.pkp.pl/dla-pasazera/taryfy-i-przepisy/wykaz-kas-i-automatow"
};

window.openSectionModal = () => {
    const modal = document.getElementById('sectionModal');
    const sel = document.getElementById('userSectionSelect');
    if (!modal || !sel) return;

    const menuEl = document.getElementById('menuOverlay');
    if (menuEl) menuEl.classList.remove('active');

    const hintBox = document.getElementById('sectionBrowserHintBox');
    if (hintBox) {
        const isStandalone = Boolean(
            (window.AkbNative && window.AkbNative.isNative) ||
            (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
            window.navigator.standalone === true
        );
        hintBox.style.display = isStandalone ? 'none' : 'block';
    }
    
    modal.style.display = 'flex';
    sel.innerHTML = '\x3Coption value="" disabled selected\x3E-- Wybierz z listy --\x3C/option\x3E';
    const current = localStorage.getItem('AKB_USER_SECTION');

    DK_SECTIONS.forEach(sec => {
        const opt = document.createElement('option');
        opt.value = sec;
        opt.textContent = sec;
        if (current === sec) {
            opt.selected = true;
        }
        sel.appendChild(opt);
    });

    setTimeout(() => {
        modal.classList.add('active');
    }, 10);
};

window.saveUserSection = () => {
    const val = document.getElementById('userSectionSelect').value;
    if (!val || !DK_SECTIONS.includes(val)) return alert("Wybierz sekcję z listy przed kontynuowaniem.");
    
    localStorage.setItem('AKB_USER_SECTION', val);
    if (typeof window.updateStats === 'function') window.updateStats();
    const modal = document.getElementById('sectionModal');
    if (modal) {
        modal.classList.remove('active');
        setTimeout(() => {
            if (!modal.classList.contains('active')) modal.style.display = 'none';
        }, 200);
    }

    if (!window._appBooted) {
        const trigger = window._pendingTelemetryAcceptedTrigger ? 'telemetry_accepted' : 'user_section_update';
        window._pendingTelemetryAcceptedTrigger = false;
        if (typeof window.sendTelemetry === 'function') window.sendTelemetry(trigger);
        bootApplication();
    } else {
        window.checkDbVersion(); 
        if (typeof window.sendTelemetry === 'function') window.sendTelemetry('user_section_update');
    }
};

function parseVersion(versionStr) {
    if (!versionStr) return 0;
    const parts = versionStr.replace('v', '').split('.');
    let score = 0;
    if (parts[0]) score += parseInt(parts[0], 10) * 1000000;
    if (parts[1]) score += parseInt(parts[1], 10) * 1000;
    if (parts[2]) score += parseInt(parts[2], 10);
    return score;
}

window.renderSystemAndBirthdayAnnouncements = function(data) {
    data = data || {};
    const container = document.getElementById('systemAnnouncementsContainer');
    if (!container) return;
    container.innerHTML = '';
    if (window._partyTimerInterval) {
        clearInterval(window._partyTimerInterval);
        window._partyTimerInterval = null;
    }

    // Komunikaty systemowe wyłącznie z własnego projektu Stacja Alert (stacja-alert/system/config)
    if (data.disableTrainsIc === true) {
        const alertDiv = document.createElement('div');
        alertDiv.style.cssText = 'padding: 15px; border-radius: 12px; display: flex; align-items: center; gap: 12px; background: rgba(245, 158, 11, 0.15); border: 1px solid var(--warning); color: var(--warning); box-shadow: var(--shadow); line-height: 1.4; font-size: 0.95rem; margin-bottom: 10px;';
        alertDiv.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size: 2rem; flex-shrink: 0;"\x3Eengineering\x3C/span\x3E \x3Cdiv\x3ETrwają prace serwisowe bazy rozkładów pociągów. Aplikacja pracuje na pamięci podręcznej.\x3C/div\x3E';
        container.appendChild(alertDiv);
    }

    const saAnns = Array.isArray(data.saAnnouncements) ? data.saAnnouncements : [];
    const nowSaMs = Date.now();
    saAnns.forEach(a => {
        if (!a || a.active === false) return;
        const startMs = a.startTime ? Number(a.startTime) : 0;
        const endMs = a.expiryTime ? Number(a.expiryTime) : 0;
        if (startMs && nowSaMs < startMs) return;
        if (endMs && nowSaMs > endMs) return;
        const title = String(a.title || 'Komunikat Stacja Alert').trim();
        const body = String(a.message || a.body || '').trim();
        if (!body) return;
        const level = String(a.type || 'info').toLowerCase();
        const accent = level === 'danger' ? 'var(--closed)' : (level === 'warning' ? 'var(--warning)' : 'var(--primary)');
        const iconName = level === 'danger' ? 'error' : (level === 'warning' ? 'warning' : 'campaign');
        const box = document.createElement('div');
        box.style.cssText = 'padding: 14px 16px; border-radius: 12px; background: var(--glass-bg); border: 1px solid var(--glass-border); border-left: 4px solid ' + accent + '; box-shadow: var(--shadow); text-align: left;';
        box.innerHTML =
            '\x3Cdiv style="display:flex; align-items:center; gap:8px; font-weight:800; color:' + accent + '; margin-bottom:4px; font-size:0.92rem;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + iconName + '\x3C/span\x3E' +
                '\x3Cspan\x3E' + escapeHTML(title) + '\x3C/span\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv style="font-size:0.86rem; color:var(--text); line-height:1.45; white-space:pre-line;"\x3E' + escapeHTML(body) + '\x3C/div\x3E';
        container.appendChild(box);
    });
    return;

    const now = Date.now();
    const currentYear = new Date().getFullYear();
    const rawAnns = Array.isArray(data.announcements) ? [...data.announcements] : [];

    const mappedAnns = rawAnns.map(a => {
        let s = a.startTime, e = a.expiryTime, t = a.targetTime;
        if (a.recurring === 'yearly') {
            let curStart = new Date(s).setFullYear(currentYear);
            let curEnd = new Date(e).setFullYear(currentYear);
            if (curStart > curEnd) {
                if (now < curEnd) curStart = new Date(s).setFullYear(currentYear - 1);
                else curEnd = new Date(e).setFullYear(currentYear + 1);
            }
            s = curStart; e = curEnd;
            
            if (t) {
                let curTarget = new Date(t).setFullYear(currentYear);
                if (curStart > curTarget) curTarget = new Date(t).setFullYear(currentYear + 1);
                t = curTarget;
            }
        }
        return { ...a, _activeStart: s, _activeEnd: e, _activeTarget: t };
    });
    const userSection = localStorage.getItem('AKB_USER_SECTION') || 'inne';
    
    let activeAnns = mappedAnns.filter(a => {
        const isTimeValid = now >= a._activeStart && now < a._activeEnd;
        const isSectionValid = !a.targetSections || a.targetSections.length === 0 || a.targetSections.includes(userSection);
        return isTimeValid && isSectionValid;
    });

    // WERYFIKACJA STANU ŻAŁOBY / KATASTROFY (ALTERNATYWNY MOTYW CZARNO-BIAŁY)
    const isMourningActive = activeAnns.some(a => a.type === 'mourning');
    const wasMourningActive = (document.documentElement.getAttribute('data-mourning') === 'true');

    if (isMourningActive) {
        document.documentElement.setAttribute('data-mourning', 'true');
        // W trybie żałoby tryb jasny jest bezwzględnie dezaktywowany (wymuszony Aksamitny Onyx)
        document.documentElement.setAttribute('data-theme', 'dark');
        try { localStorage.setItem('AKB_MOURNING_ACTIVE', 'true'); } catch(e) {}
        if (typeof syncThemeUI === 'function') {
            syncThemeUI('dark');
        }
    } else {
        document.documentElement.removeAttribute('data-mourning');
        try { localStorage.removeItem('AKB_MOURNING_ACTIVE'); } catch(e) {}
        
        // Jeśli żałoba właśnie się zakończyła: przywracamy oryginalny motyw użytkownika sprzed żałoby!
        if (wasMourningActive) {
            let savedPref = localStorage.getItem('AKB_THEME_PREFERENCE');
            let restoredTheme = 'dark';
            if (savedPref === 'dark' || savedPref === 'light') {
                restoredTheme = savedPref;
            } else if (typeof getSystemTheme === 'function') {
                restoredTheme = getSystemTheme();
            }
            if (typeof syncThemeUI === 'function') {
                syncThemeUI(restoredTheme);
            }
        } else {
            const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
            const metaThemeColor = document.querySelector('meta[name="theme-color"]');
            if (metaThemeColor) {
                metaThemeColor.setAttribute('content', currentTheme === 'dark' ? '#0f172a' : '#2563eb');
            }
        }
    }

    const yearsOld = Math.max(1, currentYear - 2025);
    const bdayStartMs = new Date(currentYear, 10, 8, 0, 0, 0).getTime();   // Od 8 listopada 00:00 (odliczanie)
    const bdayTargetMs = new Date(currentYear, 10, 11, 12, 23, 0).getTime(); // 11 listopada 12:23 (moment pierwszej publikacji)
    const bdayEndMs = new Date(currentYear, 10, 11, 23, 59, 59).getTime();  // Do końca 11 listopada

    if (isMourningActive) {
        // W stanie żałoby natychmiast ukrywamy wszystkie pozytywne odliczania i wydarzenia typu 'party'
        activeAnns = activeAnns.filter(a => a.type !== 'party');
    } else {
        // Wbudowany coroczny Easter Egg urodzinowy Asystenta Kas Biletowych (tylko w normalnym trybie)
        if (now >= bdayStartMs && now <= bdayEndMs) {
            const isToday11Nov = (new Date().getMonth() === 10 && new Date().getDate() === 11);
            const bdayTitle = isToday11Nov
                ? ('🎂 Dziś ' + yearsOld + '. Urodziny Asystenta Kas Biletowych!')
                : ('🎂 Zbliżają się ' + yearsOld + '. Urodziny Asystenta Kas Biletowych!');
            const bdayText = 'Dokładnie **11.11.2025 o godz. 12:23** miała miejsce pierwsza publikacja Asystenta Kas Biletowych. Dziękujemy wszystkim drużynom konduktorskim i edytorom, że jesteście z nami na szlaku! 🚂';

            activeAnns.unshift({
                id: 'akb_builtin_bday_' + currentYear,
                type: 'party',
                title: bdayTitle,
                text: bdayText,
                startTime: bdayStartMs,
                expiryTime: bdayEndMs,
                targetTime: bdayTargetMs,
                emoji: '🎂',
                _isBuiltInBday: true
            });
        }
    }

    if (activeAnns.length > 0) {
        activeAnns.forEach(ann => {
            // W trybie żałoby temat i treść są opcjonalne. Jeśli oba pola są puste, komunikat działa wyłącznie jako cichy przełącznik motywu
            if (ann.type === 'mourning' && !ann.title && !ann.text) {
                return;
            }

            const annDiv = document.createElement('div');
            annDiv.style.padding = '15px';
            annDiv.style.borderRadius = '12px';
            annDiv.style.display = 'flex';
            annDiv.style.alignItems = 'flex-start';
            annDiv.style.gap = '12px';
            annDiv.style.lineHeight = '1.4';
            annDiv.style.boxShadow = 'var(--shadow)';
            annDiv.style.background = 'var(--glass-bg)';
            let borderColor = 'var(--primary-bg-subtle)'; let accentColor = 'var(--primary)'; let icon = 'info';
            
            if (ann.type === 'warning') { borderColor = 'var(--break-bg-subtle)'; accentColor = 'var(--break)'; icon = 'warning'; } 
            else if (ann.type === 'alert') { borderColor = 'var(--closed-bg-subtle)'; accentColor = 'var(--closed)'; icon = 'campaign'; } 
            else if (ann.type === 'success') { borderColor = 'var(--open-bg-subtle)'; accentColor = 'var(--open)'; icon = 'stars'; } 
            else if (ann.type === 'party') { borderColor = 'rgba(139, 92, 246, 0.15)'; accentColor = 'var(--holiday)'; icon = 'celebration'; }
            else if (ann.type === 'mourning') {
                borderColor = 'rgba(148, 163, 184, 0.4)';
                accentColor = (document.documentElement.getAttribute('data-theme') === 'dark') ? '#f8fafc' : '#0f172a';
                icon = 'candle';
                annDiv.className = 'ann-mourning-box';
            }
            
            annDiv.style.border = "1px solid " + borderColor;
            annDiv.style.borderLeft = "5px solid " + accentColor;
            
            let innerContent = '\x3Cspan class="material-symbols-outlined" style="font-size: 2rem; color: ' + accentColor + '; flex-shrink: 0; margin-top: 2px;"\x3E' + icon + '\x3C/span\x3E \x3Cdiv style="display:flex; flex-direction:column; gap:6px; width: 100%; min-width: 0;"\x3E';
            
            if (ann.title) {
                innerContent += '\x3Cspan style="font-size: 1.05rem; font-weight: 800; text-transform: uppercase; color: ' + accentColor + ';"\x3E' + escapeHTML(ann.title) + '\x3C/span\x3E';
            }
            
            if (ann.text) {
                innerContent += '\x3Cdiv style="font-weight: 500; color: var(--text); font-size: 0.95rem; width: 100%;"\x3E' + parseFormatting(ann.text) + '\x3C/div\x3E';
            }
            
            if (ann.type === 'party' && ann._activeTarget) {
                innerContent += '\x3Cdiv id="party-timer-' + ann.id + '" style="margin-top: 8px; font-size: 1.1rem; font-weight: 900; color: ' + accentColor + '; text-align: center; background: var(--input-bg); padding: 8px; border-radius: 8px; border: 1px dashed ' + accentColor + ';"\x3EŁadowanie zegara...\x3C/div\x3E';
            }
            
            if (ann.url && (ann.url.startsWith('http://') || ann.url.startsWith('https://'))) {
                innerContent += '\x3Ca href="' + escapeHTML(ann.url) + '" target="_blank" rel="noopener noreferrer" style="display:inline-flex; align-items:center; gap:6px; padding:8px 14px; background:var(--input-bg); border:1px solid ' + borderColor + '; color:' + accentColor + '; text-decoration:none; border-radius:8px; font-weight:bold; font-size:0.9rem; width:fit-content; margin-top:4px;"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eopen_in_new\x3C/span\x3E Zobacz szczegóły\x3C/a\x3E';
            }
            
            innerContent += '\x3C/div\x3E';
            annDiv.innerHTML = innerContent;
            container.appendChild(annDiv);
        });
        
        if (window._partyTimerInterval) clearInterval(window._partyTimerInterval);
        const hasParty = activeAnns.some(a => a.type === 'party' && a._activeTarget);
        if (hasParty && !isMourningActive) {
            const updatePartyTimers = () => {
                const timeNow = Date.now();
                activeAnns.forEach(ann => {
                    if (ann.type === 'party' && ann._activeTarget) {
                        const timerEl = document.getElementById('party-timer-' + ann.id);
                        if (!timerEl) return;
                        
                        const diff = ann._activeTarget - timeNow;
                        
                        if (diff > 0) {
                            const d = Math.floor(diff / (1000 * 60 * 60 * 24));
                            const h = Math.floor((diff / (1000 * 60 * 60)) % 24).toString().padStart(2, '0');
                            const m = Math.floor((diff / 1000 / 60) % 60).toString().padStart(2, '0');
                            const s = Math.floor((diff / 1000) % 60).toString().padStart(2, '0');
                            
                            timerEl.innerText = (ann._isBuiltInBday ? "⏳ Do rocznicy publikacji (11.11 godz. 12:23): " : "⏳ Pozostało: ") + d + " dni " + h + ":" + m + ":" + s;
                        } else {
                            timerEl.innerText = ann._isBuiltInBday
                                ? ("🎉 Świętujemy " + yearsOld + ". rocznicę na szlaku! (11.11.2025, 12:23) 🎂")
                                : "🎉 Odliczanie zakończone! 🎉";
                            if (!window['partyTriggered_' + ann.id] && typeof confetti === 'function') {
                                window['partyTriggered_' + ann.id] = true;
                                
                                let duration = 6 * 1000;
                                let animationEnd = Date.now() + duration;
                                let defaults = { startVelocity: 30, spread: 360, ticks: 60, zIndex: 9999 };
                                
                                if (ann.emoji) {
                                    try {
                                        defaults.shapes = [confetti.shapeFromText({ text: ann.emoji, scalar: 3 })];
                                        defaults.scalar = 3;
                                    } catch (err) { console.warn("Emoji confetti fallback", err); }
                                }
                                
                                let interval = setInterval(function() {
                                    let timeLeft = animationEnd - Date.now();
                                    if (timeLeft <= 0) return clearInterval(interval);
                                    let particleCount = 50 * (timeLeft / duration);
                                    confetti(Object.assign({}, defaults, { particleCount, origin: { x: Math.random(), y: Math.random() - 0.2 } }));
                                }, 250);
                            }
                        }
                    }
                });
            };
            updatePartyTimers();
            window._partyTimerInterval = setInterval(updatePartyTimers, 1000);
        }
    }
};

function hasNonEmptyStationsDict(val) {
    if (!val || typeof val !== 'object') return false;
    return Array.isArray(val) ? val.length > 0 : Object.keys(val).length > 0;
}

function hasNonEmptyArray(val) {
    return Array.isArray(val) && val.length > 0;
}

window.checkDbVersion = async function(forceFresh = false) {
    let updateStatus = { 
        needsOffices: false, 
        needsStations: false,
        needsTrains: false,
        isMissingMeta: false,
        isExpired: false,
        offline: false
    };

    let hasOffices = (typeof bazaDanych !== 'undefined' && Array.isArray(bazaDanych) && bazaDanych.length > 0);
    let hasStations = Boolean(Array.isArray(window._cachedStationList) && window._cachedStationList.length > 0);
    let hasTrains = (typeof bazaPociagow !== 'undefined' && Array.isArray(bazaPociagow) && bazaPociagow.length > 0);

    if (!hasOffices) {
        try {
            let c = await localforage.getItem(STORAGE_KEY);
            if (typeof c === 'string') { try { c = JSON.parse(c); } catch(err) {} }
            if (hasNonEmptyArray(c)) hasOffices = true;
        } catch(e) {}
    }
    if (!hasStations) {
        try {
            let c = await localforage.getItem(STORAGE_KEY + '_STATIONS_DICT');
            if (typeof c === 'string') { try { c = JSON.parse(c); } catch(err) {} }
            if (hasNonEmptyStationsDict(c)) hasStations = true;
        } catch(e) {}
    }
    if (!hasTrains) {
        try {
            let c = await localforage.getItem(TRAINS_KEY);
            if (typeof c === 'string') { try { c = JSON.parse(c); } catch(err) {} }
            if (hasNonEmptyArray(c)) hasTrains = true;
        } catch(e) {}
    }

    const localTimeOffices = parseInt(localStorage.getItem(SYNC_KEY + '_TIMESTAMP') || '0', 10);
    const kasyDateStr = localStorage.getItem(SYNC_KEY);
    const kasyTtl = parseInt(localStorage.getItem(SYNC_KEY + '_TTL') || '0', 10);
    const isOfficesMissingMeta = !localTimeOffices || !kasyDateStr || !kasyTtl;
    const isOfficesExpired = localTimeOffices > 0 && kasyTtl > 0 && (Date.now() - localTimeOffices > kasyTtl);

    const localTimeStations = parseInt(localStorage.getItem('STATIONS_SYNC_TIMESTAMP') || '0', 10);
    const stationsDateStr = localStorage.getItem('STATIONS_SYNC_DATE');
    const stationsTtl = parseInt(localStorage.getItem('STATIONS_SYNC_TTL') || '0', 10);
    const isStationsMissingMeta = !localTimeStations || !stationsDateStr || !stationsTtl;
    const isStationsExpired = localTimeStations > 0 && stationsTtl > 0 && (Date.now() - localTimeStations > stationsTtl);

    const localTimeTrains = parseInt(localStorage.getItem('TRAINS_SYNC_TIMESTAMP') || '0', 10);
    const trainsTtl = parseInt(localStorage.getItem('TRAINS_SYNC_TTL') || '0', 10);
    const isTrainsMissingMeta = !localTimeTrains || !trainsTtl;
    const isTrainsExpired = localTimeTrains > 0 && trainsTtl > 0 && (Date.now() - localTimeTrains > trainsTtl);

    let isServerNewerOffices = false;
    let isServerNewerStations = false;
    let isServerNewerTrains = false;
    let forceSyncOfficesAt = 0;
    let forceSyncStationsAt = 0;
    let forceSyncTrainsAt = 0;
    let forceSyncReservationsAt = 0;
    const localTimeReservations = parseInt(localStorage.getItem('RESERVATIONS_SYNC_TIMESTAMP') || '0', 10);
    const ackForceOfficesAt = parseInt(localStorage.getItem('AKB_ACK_FORCE_SYNC_OFFICES') || '0', 10);
    const ackForceStationsAt = parseInt(localStorage.getItem('AKB_ACK_FORCE_SYNC_STATIONS') || '0', 10);
    const ackForceTrainsAt = parseInt(localStorage.getItem('AKB_ACK_FORCE_SYNC_TRAINS') || '0', 10);
    const ackForceReservationsAt = parseInt(localStorage.getItem('AKB_ACK_FORCE_SYNC_RESERVATIONS') || '0', 10);

    let saCfg = null;
    try {
        const cachedFresh = (!forceFresh && window._freshDbStatusCache && (Date.now() - window._freshDbStatusCache.ts < 15000))
            ? window._freshDbStatusCache.data
            : null;
        const [akbRes, saRes] = await Promise.allSettled([
            cachedFresh ? Promise.resolve({ _fromCache: true, data: cachedFresh }) : getDoc(doc(db, 'system', 'db_status')),
            getDoc(doc(stacjaDb, 'system', 'config'))
        ]);

        if (saRes.status === 'fulfilled' && saRes.value && saRes.value.exists()) {
            saCfg = saRes.value.data() || {};
            localStorage.setItem('SA_CFG_TELEMETRY_DISABLED', saCfg.disableTelemetry === true ? 'true' : 'false');
            localStorage.setItem('SA_CFG_MIN_APP_BUILD', String(Math.max(0, parseInt(saCfg.minAppBuild || '0', 10) || 0)));
            localStorage.setItem('SA_CFG_MIN_APP_VERSION', String(saCfg.minAppVersion || ''));
            localStorage.setItem('SA_CFG_MIN_APP_MESSAGE', String(saCfg.minAppMessage || ''));
            if (window.StacjaBetaLog && typeof window.StacjaBetaLog.applyConfig === 'function') {
                window.StacjaBetaLog.applyConfig(saCfg);
            }
            if (Array.isArray(saCfg.announcements)) {
                localStorage.setItem('SA_ANNOUNCEMENTS_CACHE', JSON.stringify(saCfg.announcements));
            }
        } else {
            try {
                const cachedSaAnns = JSON.parse(localStorage.getItem('SA_ANNOUNCEMENTS_CACHE') || '[]');
                saCfg = {
                    announcements: Array.isArray(cachedSaAnns) ? cachedSaAnns : [],
                    minAppBuild: parseInt(localStorage.getItem('SA_CFG_MIN_APP_BUILD') || '0', 10) || 0,
                    minAppVersion: localStorage.getItem('SA_CFG_MIN_APP_VERSION') || '',
                    minAppMessage: localStorage.getItem('SA_CFG_MIN_APP_MESSAGE') || ''
                };
            } catch (e) {}
        }

        if (saCfg && saCfg.maintenanceMode === true) {
            document.body.innerHTML = '\x3Cdiv style="display:flex; flex-direction:column; justify-content:center; align-items:center; height:100vh; text-align:center; padding: 30px; background: var(--bg-gradient); color: var(--text);"\x3E' +
                '\x3Cspan class="material-symbols-outlined" style="font-size: 5rem; color: var(--danger); margin-bottom: 20px;"\x3Eengineering\x3C/span\x3E' +
                '\x3Ch1 style="color: var(--text-main); margin-bottom: 10px;"\x3EPrzerwa Serwisowa\x3C/h1\x3E' +
                '\x3Cp style="color: var(--text-muted); font-size: 1.1rem; line-height: 1.6; max-width: 500px;"\x3E' +
                    escapeHTML(saCfg.maintenanceMessage || 'Trwają prace konserwacyjne Stacja Alert. Spróbuj ponownie za chwilę.') +
                '\x3C/p\x3E' +
                '\x3Cbutton class="btn-sync" onclick="window.location.reload(true)" style="max-width: 300px; margin-top: 30px;"\x3ESpróbuj ponownie\x3C/button\x3E' +
            '\x3C/div\x3E';
            return null;
        }

        // Zdalna blokada przestarzałych wersji aplikacji (minAppBuild z stacja-alert/system/config)
        // Dla bezpieczeństwa kolejowego: jeśli trwa aktywna obsługa pociągu, nie przerywamy alarmów w trasie —
        // blokada uaktywni się natychmiast po zakończeniu obsługi (a w trasie widać baner aktualizacji).
        const reqMinBuild = saCfg ? (parseInt(saCfg.minAppBuild || '0', 10) || 0) : 0;
        const curAppBuild = parseInt(window.APP_BUILD || '1', 10) || 1;
        if (reqMinBuild > 0 && curAppBuild < reqMinBuild) {
            const hasRunningDuty = Boolean(typeof window.getActiveDuty === 'function' && window.getActiveDuty());
            const minVerLbl = saCfg.minAppVersion ? (' (' + escapeHTML(saCfg.minAppVersion) + ')') : (' (build ' + reqMinBuild + '+)');
            const minMsgText = escapeHTML(saCfg.minAppMessage || 'Ta wersja aplikacji Stacja Alert jest nieaktualna i została wyłączona. Pobierz najnowszą wersję, aby korzystać z alarmów stacyjnych.');
            if (window.StacjaBetaLog && typeof window.StacjaBetaLog.log === 'function') {
                window.StacjaBetaLog.log('warn', 'app', 'app_version_blocked', { curBuild: curAppBuild, minBuild: reqMinBuild, inDuty: hasRunningDuty });
            }
            if (!hasRunningDuty) {
                document.body.innerHTML = '\x3Cdiv style="display:flex; flex-direction:column; justify-content:center; align-items:center; min-height:100vh; text-align:center; padding: 28px; background: var(--bg-gradient); color: var(--text); box-sizing:border-box;"\x3E' +
                    '\x3Cspan class="material-symbols-outlined" style="font-size: 4.5rem; color: #f59e0b; margin-bottom: 16px;"\x3Esystem_update\x3C/span\x3E' +
                    '\x3Ch1 style="color: var(--text-main); margin:0 0 10px 0; font-size:1.5rem;"\x3EWymagana aktualizacja' + minVerLbl + '\x3C/h1\x3E' +
                    '\x3Cp style="color: var(--text-muted); font-size: 1rem; line-height: 1.55; max-width: 460px; margin: 0 0 24px 0;"\x3E' + minMsgText + '\x3C/p\x3E' +
                    '\x3Cbutton type="button" class="btn-sync" style="max-width: 320px; margin-bottom: 12px; background: linear-gradient(135deg, #10b981, #059669);" onclick="if(typeof window.checkAndUpdateApp===\'function\'){window.checkAndUpdateApp({force:true, triggerBtn:this});}else{window.open(\'https://stacja-alert.web.app\',\'_blank\');}"\x3E' +
                        '\x3Cspan class="material-symbols-outlined"\x3Edownload\x3C/span\x3E Pobierz najnowszą wersję\x3C/button\x3E' +
                    '\x3Ca href="https://stacja-alert.web.app" target="_blank" rel="noopener noreferrer" style="color: var(--primary); font-weight: 700; font-size: 0.9rem; margin-top: 6px;"\x3EOtwórz stronę pobierania (stacja-alert.web.app)\x3C/a\x3E' +
                '\x3C/div\x3E';
                return null;
            } else {
                const updBanner = document.getElementById('updateBanner');
                const updText = document.getElementById('updateBannerText');
                if (updBanner && updText) {
                    updText.textContent = 'Wymagana aktualizacja' + (saCfg.minAppVersion ? (' ' + saCfg.minAppVersion) : '') + ' po zakończeniu bieżącej obsługi — kliknij, aby pobrać.';
                    updBanner.style.display = 'flex';
                }
            }
        }

        let data = null;
        if (akbRes.status === 'fulfilled' && akbRes.value) {
            if (akbRes.value._fromCache) {
                data = akbRes.value.data;
            } else if (akbRes.value.exists()) {
                data = akbRes.value.data();
                window._freshDbStatusCache = { ts: Date.now(), data: data };
                window._lastDbVersionCheckMs = Date.now();
            }
        } else if (akbRes.status === 'rejected') {
            throw akbRes.reason;
        }

        if (data) {
            data.saAnnouncements = (saCfg && Array.isArray(saCfg.announcements)) ? saCfg.announcements : [];
            // Wersjonowanie Stacja Alert jest niezależne od AKB (v4.x) i odbywa się przez GitHub Releases (update-manifest.json).
            // Pola data.maintenanceMode / data.minAppVersion / data.latestAppVersion z AKB są pomijane — Stacja Alert korzysta z własnego stacja-alert/system/config.

            if (data.kasyTtlMin) localStorage.setItem('AKB_CFG_KASY_MIN', data.kasyTtlMin);
            if (data.kasyTtlMax) localStorage.setItem('AKB_CFG_KASY_MAX', data.kasyTtlMax);
            if (data.trainsTtlMin) localStorage.setItem('AKB_CFG_TRAINS_MIN', data.trainsTtlMin);
            if (data.trainsTtlMax) localStorage.setItem('AKB_CFG_TRAINS_MAX', data.trainsTtlMax);
            if (data.delaysCycleMin) localStorage.setItem('AKB_CFG_DELAYS_CYCLE_MIN', data.delaysCycleMin);
            if (data.delaysMaxAgeMin) localStorage.setItem('AKB_CFG_DELAYS_MAX_AGE_MIN', data.delaysMaxAgeMin);
            if (typeof window.updateDelayFabIndicator === 'function') window.updateDelayFabIndicator();
            if (data.hardLimitDays) localStorage.setItem('AKB_CFG_HARD_LIMIT', data.hardLimitDays);
            
            localStorage.setItem('AKB_CFG_TELEMETRY_DISABLED', data.disableTelemetry === true ? 'true' : 'false');
            localStorage.setItem('AKB_CFG_AKB_DISABLED', data.disableAkbData === true ? 'true' : 'false');
            localStorage.setItem('AKB_CFG_TRAINS_DISABLED', data.disableTrainsIc === true ? 'true' : 'false');
            localStorage.setItem('AKB_CFG_DELAYS_DISABLED', data.disableTrainDelay === true ? 'true' : 'false');
            
            // --- ZAPIS SŁOWNIKA ŚWIĄT DO PAMIĘCI TELEFONU ---
            if (data.holidays) {
                localStorage.setItem('AKB_HOLIDAYS', JSON.stringify(data.holidays));
            } else {
                localStorage.removeItem('AKB_HOLIDAYS');
            }
            // ------------------------------------------------
            
            const serverTimeOffices = data.lastUpdateOffices || 0;
            const serverTimeStations = data.lastUpdateStations || 0;
            const serverTimeTrains = data.lastUpdateTrains || 0;
            const fallbackGlobalTime = data.lastUpdate || 0;

            const effectiveTimeOffices = serverTimeOffices || fallbackGlobalTime;
            const effectiveTimeStations = serverTimeStations || fallbackGlobalTime;
            const effectiveTimeTrains = serverTimeTrains || fallbackGlobalTime;
            
            if (localTimeOffices > 0 && effectiveTimeOffices > localTimeOffices) {
                isServerNewerOffices = true;
                window.pendingServerVersionOffices = effectiveTimeOffices;
            } else {
                window.pendingServerVersionOffices = null;
            }
            if (localTimeStations > 0 && effectiveTimeStations > localTimeStations) {
                isServerNewerStations = true;
                window.pendingServerVersionStations = effectiveTimeStations;
            } else {
                window.pendingServerVersionStations = null;
            }
            if (localTimeTrains > 0 && effectiveTimeTrains > localTimeTrains) {
                isServerNewerTrains = true;
                window.pendingServerVersionTrains = effectiveTimeTrains;
            } else {
                window.pendingServerVersionTrains = null;
            }

            forceSyncOfficesAt = Number(data.forceSyncOfficesAt || 0);
            forceSyncStationsAt = Number(data.forceSyncStationsAt || 0);
            forceSyncTrainsAt = Number(data.forceSyncTrainsAt || 0);
            forceSyncReservationsAt = Number(data.forceSyncReservationsAt || 0);
            window._pendingForceSyncVersions = {
                offices: forceSyncOfficesAt,
                stations: forceSyncStationsAt,
                trains: forceSyncTrainsAt,
                reservations: forceSyncReservationsAt
            };

            const serverTimeReservations = data.lastUpdateReservations || 0;
            if (data.disableTrainsIc !== true && (serverTimeReservations > localTimeReservations || !localTimeReservations)) {
                window.pendingServerVersionReservations = serverTimeReservations || Date.now();
                setTimeout(() => {
                    if (typeof window.syncReservationsDictionary === 'function') {
                        window.syncReservationsDictionary(true);
                    }
                }, 400);
            }
            
            if (data.announcements) {
                try {
                    localStorage.setItem('AKB_ANNOUNCEMENTS_CACHE', JSON.stringify(data.announcements));
                } catch(e) {}
            }
            window.renderSystemAndBirthdayAnnouncements(data);
        } else if (saCfg) {
            window.renderSystemAndBirthdayAnnouncements({ saAnnouncements: Array.isArray(saCfg.announcements) ? saCfg.announcements : [] });
        }
    } catch(e) { 
        console.log("Błąd weryfikacji bazy (Offline).", e); 
        updateStatus.offline = true;
        let cachedAnns = [];
        let cachedSaAnns = (saCfg && Array.isArray(saCfg.announcements)) ? saCfg.announcements : [];
        try {
            cachedAnns = JSON.parse(localStorage.getItem('AKB_ANNOUNCEMENTS_CACHE') || '[]');
        } catch(err) {}
        if (!cachedSaAnns || cachedSaAnns.length === 0) {
            try {
                cachedSaAnns = JSON.parse(localStorage.getItem('SA_ANNOUNCEMENTS_CACHE') || '[]');
            } catch(err2) {}
        }
        window.renderSystemAndBirthdayAnnouncements({
            announcements: cachedAnns,
            saAnnouncements: Array.isArray(cachedSaAnns) ? cachedSaAnns : []
        });
    }
    
    const isAkbDisabledNow = localStorage.getItem('AKB_CFG_AKB_DISABLED') === 'true';
    const isTrainsDisabledNow = localStorage.getItem('AKB_CFG_TRAINS_DISABLED') === 'true';

    // Obowiązkowa zdalna aktualizacja wymuszona z Dashboardu (automatyczna, bez klikania banera)
    if (!updateStatus.offline && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        const needsForceStations = !isAkbDisabledNow && forceSyncStationsAt > 0 && localTimeStations < forceSyncStationsAt && ackForceStationsAt < forceSyncStationsAt;
        const needsForceOffices = !isAkbDisabledNow && forceSyncOfficesAt > 0 && localTimeOffices < forceSyncOfficesAt && ackForceOfficesAt < forceSyncOfficesAt;
        const needsForceTrains = !isTrainsDisabledNow && forceSyncTrainsAt > 0 && localTimeTrains < forceSyncTrainsAt && ackForceTrainsAt < forceSyncTrainsAt;
        const needsForceReservations = !isTrainsDisabledNow && forceSyncReservationsAt > 0 && localTimeReservations < forceSyncReservationsAt && ackForceReservationsAt < forceSyncReservationsAt;

        if (needsForceReservations && typeof window.syncReservationsDictionary === 'function') {
            window.pendingForceSyncReservationsAt = forceSyncReservationsAt;
            window.syncReservationsDictionary(true);
        }

        const forcedTargets = [];
        if (needsForceStations) forcedTargets.push('stacje');
        if (needsForceTrains) forcedTargets.push('pociagi');

        if (forcedTargets.length > 0) {
            const attemptSig = forcedTargets.join(',') + ':' + forceSyncStationsAt + ':' + forceSyncOfficesAt + ':' + forceSyncTrainsAt;
            const nowAttemptMs = Date.now();
            const canAutoTrigger = !window._lastRemoteForceAttempt ||
                window._lastRemoteForceAttempt.sig !== attemptSig ||
                (nowAttemptMs - window._lastRemoteForceAttempt.ts > 60000);
            if (canAutoTrigger) {
                window._lastRemoteForceAttempt = { sig: attemptSig, ts: nowAttemptMs };
                const dbBannerForceEl = document.getElementById('dbUpdateBanner');
                if (dbBannerForceEl) {
                    dbBannerForceEl.style.display = 'none';
                    dbBannerForceEl.onclick = null;
                }
                updateStatus.needsStations = needsForceStations;
                updateStatus.needsOffices = needsForceOffices;
                updateStatus.needsTrains = needsForceTrains;
                window.pobierzDane(forcedTargets, true, false, { mandatoryRemote: true });
                return updateStatus;
            }
        }
    }

    const needsOffices = false;
    const needsStations = !isAkbDisabledNow && (!hasStations || isStationsMissingMeta || isStationsExpired || isServerNewerStations);
    const needsTrains = !isTrainsDisabledNow && (!hasTrains || isTrainsMissingMeta || isTrainsExpired || isServerNewerTrains);

    const isMissingMeta = (!isAkbDisabledNow && isStationsMissingMeta) || (!isTrainsDisabledNow && isTrainsMissingMeta);
    const isExpired = (!isAkbDisabledNow && isStationsExpired) || (!isTrainsDisabledNow && isTrainsExpired);

    updateStatus.needsOffices = needsOffices;
    updateStatus.needsStations = needsStations;
    updateStatus.needsTrains = needsTrains;
    updateStatus.isMissingMeta = isMissingMeta;
    updateStatus.isExpired = isExpired;

    const banner = document.getElementById('dbUpdateBanner');
    if (needsOffices || needsStations || needsTrains) {
        let updateType = 'all';
        if (needsOffices && !needsStations && !needsTrains) updateType = 'kasy';
        else if (!needsOffices && needsStations && !needsTrains) updateType = 'stacje';
        else if (!needsOffices && !needsStations && needsTrains) updateType = 'pociagi';
        else if (needsOffices && needsStations && !needsTrains) updateType = 'kasy_stacje';
        else updateType = 'all';

        let bannerText = "Dostępna nowa baza danych! Kliknij, aby pobrać.";
        let bannerIcon = "sync";

        if (isMissingMeta) {
            bannerText = "Wykryto brak daty synchronizacji lub czasu życia danych. Kliknij, aby zaktualizować bazy.";
            bannerIcon = "warning";
        } else if (isExpired) {
            bannerText = "Wygasł czas ważności bazy danych. Kliknij, aby zaktualizować.";
            bannerIcon = "history";
        } else {
            const countNeeds = (needsOffices ? 1 : 0) + (needsStations ? 1 : 0) + (needsTrains ? 1 : 0);
            if (countNeeds === 1) {
                if (needsOffices) {
                    bannerText = "Dostępna nowa baza kas biletowych! Kliknij, aby pobrać.";
                    bannerIcon = "storefront";
                } else if (needsStations) {
                    bannerText = "Dostępny nowy słownik stacji GPS! Kliknij, aby pobrać.";
                    bannerIcon = "map";
                } else if (needsTrains) {
                    bannerText = "Dostępny nowy rozkład pociągów! Kliknij, aby pobrać.";
                    bannerIcon = "train";
                }
            } else if (needsOffices && needsStations && !needsTrains) {
                bannerText = "Dostępna nowa baza stacji i kas! Kliknij, aby pobrać.";
                bannerIcon = "storefront";
            } else {
                bannerText = "Dostępne aktualizacje baz danych! Kliknij, aby pobrać.";
                bannerIcon = "sync";
            }
        }

        if (banner) {
            banner.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + bannerIcon + '\x3C/span\x3E ' + bannerText;
            banner.onclick = () => {
                banner.style.display = 'none';
                window.pobierzDane(updateType, true);
            };

            const appUpdateBanner = document.getElementById('updateBanner');
            if (!appUpdateBanner || appUpdateBanner.style.display !== 'flex') {
                banner.style.display = 'flex';
            }
        }
    } else if (banner) {
        banner.style.display = 'none';
        banner.onclick = null;
    }

    return updateStatus;
};


function getCountryFlag(countryName) {
    if (!countryName) return "";
    const flags = {
        "Polska": "🇵🇱", "Niemcy": "🇩🇪", "Czechy": "🇨🇿", "Słowacja": "🇸🇰",
        "Austria": "🇦🇹", "Węgry": "🇭🇺", "Litwa": "🇱🇹", "Ukraina": "🇺🇦",
        "Białoruś": "🇧🇾", "Chorwacja": "🇭🇷", "Słowenia": "🇸🇮",
        "Bośnia i Hercegowina": "🇧🇦", "Rumunia": "🇷🇴", "Bułgaria": "🇧🇬",
        "Francja": "🇫🇷", "Włochy": "🇮🇹"
    };
    return flags[countryName] || "🏳️";
}

const AKB_FONT_SIZE_MIN = 12;
const AKB_FONT_SIZE_MAX = 24;
const AKB_FONT_SIZE_DEFAULT = 16;

function _getSavedFontSize() {
    try {
        const parsed = parseInt(localStorage.getItem('fontSize') || '', 10);
        if (!isNaN(parsed) && parsed >= AKB_FONT_SIZE_MIN && parsed <= AKB_FONT_SIZE_MAX) {
            return parsed;
        }
    } catch (e) {}
    return AKB_FONT_SIZE_DEFAULT;
}

window.applySavedFontSize = () => {
    const size = _getSavedFontSize();
    document.documentElement.style.fontSize = size + 'px';
    const decBtn = document.getElementById('btnFontDecrease');
    const incBtn = document.getElementById('btnFontIncrease');
    if (decBtn) {
        const atMin = size <= AKB_FONT_SIZE_MIN;
        decBtn.disabled = atMin;
        decBtn.style.opacity = atMin ? '0.45' : '';
        decBtn.title = 'Zmniejsz tekst (obecnie ' + size + ' px)';
    }
    if (incBtn) {
        const atMax = size >= AKB_FONT_SIZE_MAX;
        incBtn.disabled = atMax;
        incBtn.style.opacity = atMax ? '0.45' : '';
        incBtn.title = 'Powiększ tekst (obecnie ' + size + ' px)';
    }
    return size;
};

window.changeFontSize = (step) => {
    const currentSize = _getSavedFontSize();
    const newSize = Math.max(AKB_FONT_SIZE_MIN, Math.min(AKB_FONT_SIZE_MAX, currentSize + step));
    document.documentElement.style.fontSize = newSize + 'px';
    try {
        localStorage.setItem('fontSize', String(newSize));
    } catch (e) {}
    window.applySavedFontSize();
    if (typeof window.updateStickyTrainHeaderHeight === 'function') {
        window.updateStickyTrainHeaderHeight();
    }
};

window.applySavedFontSize();

function formatPlDate(input) {
    if (!input) return '';
    if (input instanceof Date) {
        if (isNaN(input.getTime())) return '';
        return String(input.getDate()).padStart(2, '0') + '.' +
               String(input.getMonth() + 1).padStart(2, '0') + '.' +
               input.getFullYear();
    }
    if (typeof input === 'number' && input > 0) {
        return formatPlDate(new Date(input));
    }
    const s = String(input).trim();
    if (!s || s === 'Brak danych' || s === 'Brak') return s;
    const mIso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (mIso) {
        return mIso[3].padStart(2, '0') + '.' + mIso[2].padStart(2, '0') + '.' + mIso[1];
    }
    const mPl = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
    if (mPl) {
        return mPl[1].padStart(2, '0') + '.' + mPl[2].padStart(2, '0') + '.' + mPl[3];
    }
    return s;
}

function formatPlDateTime(input) {
    if (!input) return '';
    if (input instanceof Date) {
        if (isNaN(input.getTime())) return '';
        return String(input.getDate()).padStart(2, '0') + '.' +
               String(input.getMonth() + 1).padStart(2, '0') + '.' +
               input.getFullYear() + ' ' +
               String(input.getHours()).padStart(2, '0') + ':' +
               String(input.getMinutes()).padStart(2, '0') + ':' +
               String(input.getSeconds()).padStart(2, '0');
    }
    if (typeof input === 'number' && input > 0) {
        return formatPlDateTime(new Date(input));
    }
    const s = String(input).trim();
    if (!s || s === 'Brak' || s === 'Brak danych') return s;
    const mPlTime = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (mPlTime) {
        return mPlTime[1].padStart(2, '0') + '.' + mPlTime[2].padStart(2, '0') + '.' + mPlTime[3] + ' ' +
               mPlTime[4].padStart(2, '0') + ':' + mPlTime[5].padStart(2, '0') + ':' + (mPlTime[6] || '00').padStart(2, '0');
    }
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) {
        return formatPlDateTime(parsed);
    }
    return s;
}

window.updateStats = () => {
    if (typeof window.updateTelemetryMenuButton === 'function') {
        window.updateTelemetryMenuButton();
    }
    if (typeof window.updateStationAlertsMenuButton === 'function') {
        window.updateStationAlertsMenuButton();
    }
    if (typeof window.refreshPermissionsReadinessUi === 'function') {
        window.refreshPermissionsReadinessUi(false);
    }
    if (typeof window.syncDutyQueueFromNative === 'function') {
        window.syncDutyQueueFromNative();
    }
    const lastSyncStr = localStorage.getItem(SYNC_KEY + '_TIMESTAMP');
    let ttlStr = localStorage.getItem(SYNC_KEY + '_TTL');
    
    if (lastSyncStr && !ttlStr) {
        const minD = parseInt(localStorage.getItem('AKB_CFG_KASY_MIN') || '5', 10);
        const maxD = parseInt(localStorage.getItem('AKB_CFG_KASY_MAX') || '10', 10);
        const randomDays = Math.floor(Math.random() * (maxD - minD + 1)) + minD;
        const randomTTL = randomDays * 24 * 60 * 60 * 1000;
        localStorage.setItem(SYNC_KEY + '_TTL', randomTTL.toString());
        ttlStr = randomTTL.toString();
    }
    
    const lastStationsTs = parseInt(localStorage.getItem('STATIONS_SYNC_TIMESTAMP') || '0', 10);
    const lastStationsDateRaw = localStorage.getItem('STATIONS_SYNC_DATE');
    const lastStationsDate = lastStationsTs > 0 ? formatPlDateTime(lastStationsTs) : (lastStationsDateRaw ? formatPlDateTime(lastStationsDateRaw) : '');
    const elStationsSync = document.getElementById('stat_stations_sync');
    if (elStationsSync) {
        elStationsSync.innerText = lastStationsDate || 'Brak';
        elStationsSync.style.color = lastStationsDate ? '' : 'var(--danger)';
    }

    const elKasySync = document.getElementById('stat_sync');
    const elKasyExpires = document.getElementById('stat_expires');
    if (lastSyncStr && ttlStr) {
        const kasyTs = parseInt(lastSyncStr, 10);
        const expiresMs = kasyTs + parseInt(ttlStr, 10);
        const diffDays = Math.ceil((expiresMs - Date.now()) / (1000 * 60 * 60 * 24));
        const kasyDate = kasyTs > 0 ? formatPlDateTime(kasyTs) : (formatPlDateTime(localStorage.getItem(SYNC_KEY)) || 'Brak');
        if (elKasySync) {
            elKasySync.innerText = kasyDate;
            elKasySync.style.color = (kasyDate === 'Brak') ? 'var(--danger)' : '';
        }
        if (elKasyExpires) {
            if (diffDays > 0) {
                elKasyExpires.innerText = 'za ok. ' + diffDays + ' dni';
                elKasyExpires.style.color = '';
            } else {
                elKasyExpires.innerText = 'Wygasła';
                elKasyExpires.style.color = 'var(--danger)';
            }
        }
    } else {
        if (elKasySync) {
            elKasySync.innerText = 'Brak';
            elKasySync.style.color = 'var(--danger)';
        }
        if (elKasyExpires) {
            elKasyExpires.innerText = 'Brak';
            elKasyExpires.style.color = 'var(--danger)';
        }
    }

    const lastTrainsSyncStr = localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
    let trainsTtlStr = localStorage.getItem('TRAINS_SYNC_TTL');
    
    if (lastTrainsSyncStr && !trainsTtlStr) {
        const minH = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MIN') || '24', 10);
        const maxH = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MAX') || '48', 10);
        const randomTTL = (Math.floor(Math.random() * (maxH - minH + 1)) + minH) * 60 * 60 * 1000;
        localStorage.setItem('TRAINS_SYNC_TTL', randomTTL.toString());
        trainsTtlStr = randomTTL.toString();
    }

    const elTrainsSync = document.getElementById('stat_trains_sync');
    const elTrainsExpires = document.getElementById('stat_trains_expires');
    if (lastTrainsSyncStr && trainsTtlStr) {
        const expiresTrainsMs = parseInt(lastTrainsSyncStr, 10) + parseInt(trainsTtlStr, 10);
        const diffHours = Math.ceil((expiresTrainsMs - Date.now()) / (1000 * 60 * 60));
        const syncDateTrains = formatPlDateTime(parseInt(lastTrainsSyncStr, 10));
        if (elTrainsSync) {
            elTrainsSync.innerText = syncDateTrains;
            elTrainsSync.style.color = '';
        }
        if (elTrainsExpires) {
            if (diffHours > 0) {
                elTrainsExpires.innerText = 'za ok. ' + diffHours + ' godz.';
                elTrainsExpires.style.color = '';
            } else {
                elTrainsExpires.innerText = 'Wygasła';
                elTrainsExpires.style.color = 'var(--danger)';
            }
        }
    } else {
        if (elTrainsSync) {
            elTrainsSync.innerText = 'Brak';
            elTrainsSync.style.color = 'var(--danger)';
        }
        if (elTrainsExpires) {
            elTrainsExpires.innerText = 'Brak';
            elTrainsExpires.style.color = 'var(--danger)';
        }
    }
    
    const stacjeCount = Array.isArray(window._cachedStationList) ? window._cachedStationList.length : 0;
    if(document.getElementById('stat_stations')) document.getElementById('stat_stations').innerText = stacjeCount;
    if(document.getElementById('stat_trains')) document.getElementById('stat_trains').innerText = (typeof bazaPociagow !== 'undefined' ? bazaPociagow.length : 0);
    
    let totalBytes = 0;
    for (let key in localStorage) {
        if (Object.prototype.hasOwnProperty.call(localStorage, key)) {
            totalBytes += ((localStorage[key].length + key.length) * 2);
        }
    }
    if (!window._storageSizeMemo) {
        window._storageSizeMemo = { stRef: null, stLen: -1, stBytes: 0, trRef: null, trLen: -1, trBytes: 0 };
    }
    const memo = window._storageSizeMemo;
    if (Array.isArray(window._cachedStationList)) {
        if (memo.stRef !== window._cachedStationList || memo.stLen !== window._cachedStationList.length) {
            memo.stRef = window._cachedStationList;
            memo.stLen = window._cachedStationList.length;
            try { memo.stBytes = JSON.stringify(window._cachedStationList).length * 2; } catch (e) { memo.stBytes = 0; }
        }
        totalBytes += memo.stBytes;
    }
    if (typeof bazaPociagow !== 'undefined' && Array.isArray(bazaPociagow)) {
        if (memo.trRef !== bazaPociagow || memo.trLen !== bazaPociagow.length) {
            memo.trRef = bazaPociagow;
            memo.trLen = bazaPociagow.length;
            try { memo.trBytes = JSON.stringify(bazaPociagow).length * 2; } catch (e) { memo.trBytes = 0; }
        }
        totalBytes += memo.trBytes;
    }
    
    let cacheKB = totalBytes / 1024;
    const storageEl = document.getElementById('stat_storage');
    if (storageEl) {
        if (cacheKB > 1024) storageEl.innerText = (cacheKB / 1024).toFixed(2) + ' MB';
        else storageEl.innerText = cacheKB.toFixed(2) + ' KB';
    }

    const statUserSectionEl = document.getElementById('stat_user_section');
    if (statUserSectionEl) statUserSectionEl.innerText = localStorage.getItem('AKB_USER_SECTION') || 'Nie wybrano';
};

// ==========================================
// NOWY SYSTEM DODAWANIA WYJĄTKÓW (ZGODNY Z EDYTOREM)
// ==========================================
function dbDateToInputDate(dbDate) {
    if (!dbDate) return '';
    if (dbDate.includes('.')) {
        const p = dbDate.split('.');
        if (p.length === 3) return `${p[2]}-${p[1].padStart(2, '0')}-${p[0].padStart(2, '0')}`;
    }
    return dbDate;
}

window.renderExcDateSingle = function(val) {
    return '\x3Cdiv class="exc-date-row single-date-row" style="display:flex; gap:10px; align-items:center; margin-bottom:8px;"\x3E' +
        '\x3Cspan class="material-symbols-outlined icon-sm" style="color:var(--text-muted)"\x3Eevent\x3C/span\x3E' +
        '\x3Cinput type="date" class="form-input rep-exc-d-single" value="' + escapeHTML(val || '') + '" style="margin:0; flex:1;"\x3E' +
        '\x3Cbutton type="button" class="mini-btn" style="background:var(--closed-bg-subtle); color:var(--closed); border-color:transparent; padding:8px;" onclick="this.parentElement.remove();" title="Usuń datę"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E\x3C/button\x3E' +
    '\x3C/div\x3E';
};

window.renderExcDateRange = function(val1, val2) {
    return '\x3Cdiv class="exc-date-row range-date-row" style="display:flex; gap:10px; align-items:center; margin-bottom:8px; background: rgba(0,0,0,0.1); padding: 8px; border-radius: 8px; border: 1px solid var(--border);"\x3E' +
        '\x3Cspan class="material-symbols-outlined icon-sm" style="color:var(--warning)"\x3Edate_range\x3C/span\x3E' +
        '\x3Cinput type="date" class="form-input rep-exc-d-from" value="' + escapeHTML(val1 || '') + '" style="margin:0; flex:1;"\x3E' +
        '\x3Cspan style="font-weight:bold; color:var(--text-muted)"\x3Edo\x3C/span\x3E' +
        '\x3Cinput type="date" class="form-input rep-exc-d-to" value="' + escapeHTML(val2 || '') + '" style="margin:0; flex:1;"\x3E' +
        '\x3Cbutton type="button" class="mini-btn" style="background:var(--closed-bg-subtle); color:var(--closed); border-color:transparent; padding:8px;" onclick="this.parentElement.remove();" title="Usuń przedział"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E\x3C/button\x3E' +
    '\x3C/div\x3E';
};

window.addRepExceptionBlock = function(daty = '', godziny = '', przerwy = '') {
    const id = Date.now() + Math.random().toString(36).substr(2, 5);
    const container = document.getElementById('rep_exceptions_container');
    
    const block = document.createElement('div');
    block.className = 'rep-exception-block';
    block.style.cssText = 'background: var(--input-bg); border: 1px solid var(--glass-border); padding: 15px; border-radius: 8px; position: relative; margin-bottom: 10px; box-shadow: var(--shadow);';
    
    let datesHtml = '';
    if (daty) {
        let parts = daty.split(',');
        parts.forEach(p => {
            p = p.trim();
            if (p.includes('do')) {
                let rp = p.split('do');
                datesHtml += window.renderExcDateRange(dbDateToInputDate(rp[0].trim()), dbDateToInputDate(rp[1].trim()));
            } else if (p) {
                datesHtml += window.renderExcDateSingle(dbDateToInputDate(p));
            }
        });
    }
    
    if (!datesHtml) datesHtml = window.renderExcDateSingle('');

    let html = '\x3Cbutton type="button" onclick="this.parentElement.remove();" style="position: absolute; top: 10px; right: 10px; background: none; border: none; color: var(--danger); cursor: pointer;" title="Usuń CAŁY wyjątek"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Edelete\x3C/span\x3E\x3C/button\x3E';

    html += '\x3Cdiv style="margin-bottom: 15px; padding-right: 40px;"\x3E' +
        '\x3Clabel class="form-label" style="color: var(--warning); font-size: 0.85rem; font-weight:bold;"\x3EPrzypisane dni do tego wyjątku:\x3C/label\x3E' +
        '\x3Cdiv class="exc-dates-container" style="margin-bottom: 10px; margin-top: 5px;"\x3E' + datesHtml + '\x3C/div\x3E' +
        '\x3Cdiv style="display:flex; gap: 10px; flex-wrap: wrap;"\x3E' +
            '\x3Cbutton type="button" class="mini-btn" onclick="this.parentElement.previousElementSibling.insertAdjacentHTML(\'beforeend\', window.renderExcDateSingle(\'\'))"\x3E+ Pojedynczy Dzień\x3C/button\x3E' +
            '\x3Cbutton type="button" class="mini-btn" onclick="this.parentElement.previousElementSibling.insertAdjacentHTML(\'beforeend\', window.renderExcDateRange(\'\',\'\'))"\x3E+ Przedział (Od-Do)\x3C/button\x3E' +
        '\x3C/div\x3E' +
    '\x3C/div\x3E';

    html += '\x3Cdiv style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;"\x3E' +
        '\x3Cdiv class="form-group"\x3E' +
            '\x3Clabel class="form-label" style="font-size:0.8rem;"\x3ETymczasowe godziny\x3C/label\x3E' +
            '\x3Cdiv id="rep_exc_h_' + id + '" class="time-editor-wrapper rep-exc-h" data-id="rep_exc_h_' + id + '"\x3E\x3C/div\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv class="form-group"\x3E' +
            '\x3Clabel class="form-label" style="font-size:0.8rem;"\x3ETymczasowe przerwy\x3C/label\x3E' +
            '\x3Cdiv id="rep_exc_p_' + id + '" class="time-editor-wrapper rep-exc-p" data-id="rep_exc_p_' + id + '"\x3E\x3C/div\x3E' +
        '\x3C/div\x3E' +
    '\x3C/div\x3E';

    block.innerHTML = html;
    container.appendChild(block);

    window.renderTimeEditor('rep_exc_h_' + id, godziny);
    window.renderTimeEditor('rep_exc_p_' + id, przerwy);
};
// ==========================================


window.updateContactLink = () => {
    const btn = document.getElementById('contactEmailBtn');
    if (!btn) return;
    const isNativeApk = Boolean(window.AkbNative && window.AkbNative.isNative);
    const isStandalone = isNativeApk || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    const env = isNativeApk ? 'APK Android' : (isStandalone ? 'PWA (Zainstalowana)' : 'Przeglądarka Web');
    const clientId = (typeof window.getStacjaClientId === 'function' ? window.getStacjaClientId() : localStorage.getItem('SA_CLIENT_ID')) || 'Brak';
    const section = localStorage.getItem('AKB_USER_SECTION') || 'Nie wybrano';
    
    let network = 'Nieznana';
    if (navigator.connection) {
        const type = navigator.connection.type; 
        const effType = navigator.connection.effectiveType;             
        if (type === 'wifi') network = 'WiFi';
        else if (type === 'cellular' || effType) network = 'Komórkowa (' + (effType ? effType.toUpperCase() : '?') + ')';
    }

    const lastStations = localStorage.getItem('STATIONS_SYNC_TIMESTAMP');
    const dateStations = lastStations ? formatPlDateTime(parseInt(lastStations, 10)) : 'Brak';
    const lastTrains = localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
    const dateTrains = lastTrains ? formatPlDateTime(parseInt(lastTrains, 10)) : 'Brak';

    const ua = navigator.userAgent;
    let os = 'Inny/Nieznany';
    if(ua.includes('Android')) os = 'Android';
    else if(ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
    else if(ua.includes('Windows')) os = 'Windows';
    else if(ua.includes('Mac OS')) os = 'Mac OS';

    let browser = 'Inna';
    if(ua.includes('OPR') || ua.includes('Opera')) browser = 'Opera';
    else if(ua.includes('Edg')) browser = 'Edge';
    else if(ua.includes('Chrome')) browser = 'Chrome';
    else if(ua.includes('Firefox')) browser = 'Firefox';
    else if(ua.includes('Safari') && !ua.includes('Chrome')) browser = 'Safari';

    const screenInfo = window.screen.width + 'x' + window.screen.height;
    const theme = document.documentElement.getAttribute('data-theme') || 'dark';

    const bodyText = '*** DANE SERWISOWE STACJA ALERT ***\n' +
        'Wersja App: ' + (window.APP_VERSION || 'Nieznana') + ' (Build: ' + (window.APP_BUILD || 'Brak') + ', Natywna: ' + (window.NATIVE_VERSION_CODE || '1') + ')\n' +
        'Środowisko: ' + env + '\n' +
        'Urządzenie: ' + os + ' | ' + browser + '\n' +
        'Ekran: ' + screenInfo + ' | Motyw: ' + theme + '\n' +
        'Sieć: ' + network + '\n' +
        'Sekcja (DK): ' + section + '\n' +
        'Sync Stacji GPS: ' + dateStations + '\n' +
        'Sync Pociągów: ' + dateTrains + '\n' +
        'ID Urządzenia: ' + clientId + '\n' +
        'Surowy UA: ' + ua + '\n' +
        '******\n\nCześć!\n\nPiszę w sprawie:\n\n';
    const subject = encodeURIComponent("Stacja Alert - kontakt z aplikacji");
    btn.href = 'mailto:kontakt.asystentkasbiletowych@gmail.com?subject=' + subject + '&body=' + encodeURIComponent(bodyText);
};

// =============================================================================
// SILNIK KONFIGURACJI OBSŁUGI POCIĄGU (STACJA OD -> STACJA DO) I HYBRYDOWEGO KOŃCA
// =============================================================================
const ACTIVE_DUTY_STORAGE_KEY = 'SA_ACTIVE_DUTY_V1';
window._dutyConfigDraft = null;
window._dutyShowFullRoute = false;

window.getActiveDuty = () => {
    try {
        const raw = localStorage.getItem(ACTIVE_DUTY_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.trainNum || !parsed.fromStation || !parsed.toStation) return null;
        return parsed;
    } catch (e) {
        return null;
    }
};

window.saveActiveDuty = (dutyObj) => {
    try {
        if (!dutyObj) {
            localStorage.removeItem(ACTIVE_DUTY_STORAGE_KEY);
            return;
        }
        localStorage.setItem(ACTIVE_DUTY_STORAGE_KEY, JSON.stringify(dutyObj));
    } catch (e) {}
};

window.clearActiveDuty = () => {
    try { localStorage.removeItem(ACTIVE_DUTY_STORAGE_KEY); } catch (e) {}
    window._dutyShowFullRoute = false;
    window._fgDutyEndArrDetectedAt = null;
    const banner = document.getElementById('activeDutyBanner');
    if (banner) banner.style.display = 'none';
};

window.showDutySetupPanel = (keepRange = false) => {
    const setup = document.getElementById('dutySetupPanel');
    const banner = document.getElementById('activeDutyBanner');
    if (setup) setup.style.display = 'block';
    if (banner) banner.style.display = 'none';
    if (!keepRange) {
        const rangeBox = document.getElementById('dutyStationRangeBox');
        if (rangeBox) rangeBox.style.display = 'none';
        window._dutyConfigDraft = null;
    }
};

window.hideDutySetupPanel = () => {
    const setup = document.getElementById('dutySetupPanel');
    if (setup) setup.style.display = 'none';
};

window.renderActiveDutyBanner = (duty) => {
    const banner = document.getElementById('activeDutyBanner');
    if (!banner) return;
    if (!duty) {
        banner.style.display = 'none';
        return;
    }
    const segEl = document.getElementById('activeDutySegmentText');
    const subEl = document.getElementById('activeDutySubInfo');
    const badgeEl = document.getElementById('activeDutyHybridBadge');
    const toggleLbl = document.getElementById('btnToggleFullRouteLabel');
    if (segEl) {
        segEl.textContent = duty.fromStation + ' \u2192 ' + duty.toStation;
    }
    if (subEl) {
        const stopCount = Math.max(1, (duty.toIdx - duty.fromIdx) + 1);
        const arrHint = duty.toStationPlannedArrStr ? (' \u2022 plan. przyj. ' + duty.toStationPlannedArrStr) : '';
        subEl.textContent = 'Odcinek obsługi: ' + stopCount + ' przystanków' + arrHint + ' \u2022 Auto-zakończenie po GPS + wykonaniu PLK';
    }
    if (badgeEl) {
        badgeEl.textContent = (window.activeTrackingMode === 'gps') ? 'GPS + PLK AKTYWNE' : 'GPS + PLK';
    }
    if (toggleLbl) {
        toggleLbl.textContent = window._dutyShowFullRoute ? 'Tylko mój odcinek' : 'Pokaż pełną trasę';
    }
    banner.style.display = 'flex';
};

window.toggleDutyFullRoute = () => {
    window._dutyShowFullRoute = !window._dutyShowFullRoute;
    const table = document.querySelector('.train-route-table');
    if (table) {
        table.setAttribute('data-show-full-route', window._dutyShowFullRoute ? 'true' : 'false');
    }
    const toggleLbl = document.getElementById('btnToggleFullRouteLabel');
    if (toggleLbl) {
        toggleLbl.textContent = window._dutyShowFullRoute ? 'Tylko mój odcinek' : 'Pokaż pełną trasę';
    }
};

window.populateDutyStationSelectors = (pociag, bestMatch) => {
    const rangeBox = document.getElementById('dutyStationRangeBox');
    const fromSel = document.getElementById('dutyFromStation');
    const toSel = document.getElementById('dutyToStation');
    const sumEl = document.getElementById('dutySelectedTrainSummary');
    if (!rangeBox || !fromSel || !toSel || !pociag) return;

    const stacjeArray = Array.isArray(pociag.stacje) ? pociag.stacje : Object.values(pociag.stacje || {});
    if (stacjeArray.length < 2) {
        rangeBox.style.display = 'none';
        return;
    }
    const absTimes = computeTrainAbsSchedule(stacjeArray);
    const baseOriginDate = (bestMatch && bestMatch.originDateObj instanceof Date) ? bestMatch.originDateObj : new Date();
    const operatingDate = getLocalYYYYMMDD(baseOriginDate);

    window._dutyConfigDraft = {
        pociag: pociag,
        bestMatch: bestMatch,
        stacjeArray: stacjeArray,
        absTimes: absTimes,
        baseOriginDate: baseOriginDate,
        operatingDate: operatingDate,
        dayOffset: 0,
        chainedFromPrev: false
    };

    if (sumEl) {
        const catBadge = (pociag.kategoria && typeof window.getTrainCategoryBadgeHTML === 'function')
            ? window.getTrainCategoryBadgeHTML(pociag.kategoria, 'is-compact')
            : '';
        const namePart = pociag.nazwa ? (' ' + escapeHTML(pociag.nazwa)) : '';
        sumEl.innerHTML =
            '\x3Cspan style="display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap;"\x3E' +
                (catBadge ? (catBadge + ' ') : '') +
                '\x3Cspan\x3EPociąg ' + escapeHTML(String(pociag.numer || '')) + namePart + '\x3C/span\x3E' +
            '\x3C/span\x3E' +
            '\x3Cspan style="font-size:0.78rem; color:var(--text-muted); font-weight:700;"\x3E' + stacjeArray.length + ' stacji\x3C/span\x3E';
    }

    fromSel.innerHTML = '';
    for (let i = 0; i < stacjeArray.length - 1; i++) {
        const st = stacjeArray[i];
        const name = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim();
        const dep = (st && typeof st === 'object' && st.odjazd) ? st.odjazd : ((st && st.przyjazd) ? st.przyjazd : '');
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = name + (dep ? (' (odj. ' + dep + ')') : '');
        fromSel.appendChild(opt);
    }

    // Inteligentny łańcuch DO(poprzedni) -> OD(następny) + sugestia stacji bazowej zmiany jako DO!
    const normSt = function(raw) {
        if (typeof window.normalizeCanonicalStationName === 'function') return window.normalizeCanonicalStationName(raw);
        return String(raw || '').trim().toUpperCase();
    };
    const existingQueue = (typeof window.getDutyQueue === 'function') ? window.getDutyQueue() : [];
    const curActiveDuty = (typeof window.getActiveDuty === 'function') ? window.getActiveDuty() : null;
    const prevDutyRef = existingQueue.length > 0 ? existingQueue[existingQueue.length - 1] : curActiveDuty;
    const firstDutyRef = curActiveDuty || (existingQueue.length > 0 ? existingQueue[0] : null);

    let suggestedFromIdx = 0;
    let suggestedToIdx = stacjeArray.length - 1;
    let chainedFromPrev = false;

    if (prevDutyRef && prevDutyRef.toStation) {
        const targetPrevTo = normSt(prevDutyRef.toStation);
        for (let i = 0; i < stacjeArray.length - 1; i++) {
            const st = stacjeArray[i];
            const nm = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim();
            if (normSt(nm) === targetPrevTo) {
                suggestedFromIdx = i;
                chainedFromPrev = true;
                break;
            }
        }
    }
    if (chainedFromPrev && firstDutyRef && firstDutyRef.fromStation) {
        const targetHome = normSt(firstDutyRef.fromStation);
        for (let j = suggestedFromIdx + 1; j < stacjeArray.length; j++) {
            const st = stacjeArray[j];
            const nm = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim();
            if (normSt(nm) === targetHome) {
                suggestedToIdx = j;
                break;
            }
        }
    }

    window._dutyConfigDraft.chainedFromPrev = chainedFromPrev;
    fromSel.value = String(suggestedFromIdx);
    window.onDutyFromStationChanged(suggestedToIdx);

    // Ustaw przełącznik Dziś / Jutro (domyślnie Jutro jeśli godzina odjazdu z OD już minęła > 15 min temu)
    const nowDt = new Date();
    const todayMid = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate(), 0, 0, 0, 0);
    const tomMid = new Date(todayMid.getTime() + 24 * 60 * 60 * 1000);
    const fmtDDMM = function(d) {
        return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0');
    };
    const cfgTodayBtn = document.getElementById('dutyConfigDayTodayBtn');
    const cfgTomBtn = document.getElementById('dutyConfigDayTomorrowBtn');
    if (cfgTodayBtn) cfgTodayBtn.textContent = 'Dziś (' + fmtDDMM(todayMid) + ')';
    if (cfgTomBtn) cfgTomBtn.textContent = 'Jutro (' + fmtDDMM(tomMid) + ')';

    let autoDayOff = 0;
    const selFromAbs = absTimes && absTimes[suggestedFromIdx];
    const selFromMin = selFromAbs ? (selFromAbs.dep !== null ? selFromAbs.dep : selFromAbs.arr) : null;
    if (selFromMin !== null) {
        const todayDepMs = todayMid.getTime() + (selFromMin * 60 * 1000);
        if (todayDepMs < (Date.now() - 15 * 60 * 1000)) {
            autoDayOff = 1;
        } else if (prevDutyRef && prevDutyRef.plannedDepartureMs && prevDutyRef.plannedDepartureMs >= tomMid.getTime()) {
            autoDayOff = 1;
        }
    }
    if (typeof window.setDutyConfigDay === 'function') {
        window.setDutyConfigDay(autoDayOff);
    }

    rangeBox.style.display = 'flex';

    // Nieblokujące podpowiedzenie najbliższej stacji OD z GPS — TYLKO dla 1. pociągu (gdy nie dobrano łańcuchem z poprzedniego!)
    const native = window.StacjaNative || window.AkbNative;
    if (!chainedFromPrev && existingQueue.length === 0 && !curActiveDuty && native && native.isNative && typeof native.getNativeCurrentPosition === 'function' && Array.isArray(window._cachedStationList) && window._cachedStationList.length > 0) {
        const draftRef = window._dutyConfigDraft;
        native.getNativeCurrentPosition({ enableHighAccuracy: false, timeoutMs: 2800, maximumAgeMs: 120000 }).then((pos) => {
            if (!pos || !pos.coords || window._dutyConfigDraft !== draftRef) return;
            if (window.getActiveDuty()) return;
            let bestIdx = -1;
            let bestDist = 15.0;
            for (let i = 0; i < stacjeArray.length - 1; i++) {
                const st = stacjeArray[i];
                const nm = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim().toUpperCase();
                const dict = window.findStationInDictFast(nm, st && st.epa);
                if (!dict) continue;
                let sLat = dict.lokalizacja_gps ? dict.lokalizacja_gps.latitude : dict.lat;
                let sLng = dict.lokalizacja_gps ? dict.lokalizacja_gps.longitude : dict.lng;
                if (typeof sLat === 'number' && typeof sLng === 'number') {
                    const dKm = getDistance(pos.coords.latitude, pos.coords.longitude, sLat, sLng);
                    if (dKm < bestDist) {
                        bestDist = dKm;
                        bestIdx = i;
                    }
                }
            }
            if (bestIdx > 0 && fromSel && fromSel.value === '0') {
                fromSel.value = String(bestIdx);
                window.onDutyFromStationChanged();
            }
        }).catch(() => {});
    }
};

window.setDutyConfigDay = (offset) => {
    const off = (parseInt(String(offset || '0'), 10) === 1) ? 1 : 0;
    if (window._dutyConfigDraft) {
        window._dutyConfigDraft.dayOffset = off;
    }
    const ctrl = document.getElementById('dutyConfigDayControl');
    if (ctrl) {
        const btns = ctrl.querySelectorAll('.menu-seg-btn');
        for (let i = 0; i < btns.length; i++) {
            const b = btns[i];
            const isAct = parseInt(b.dataset.dayOffset || '0', 10) === off;
            b.classList.toggle('active', isAct);
            b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        }
    }
    if (typeof window.onDutyToStationChanged === 'function') {
        window.onDutyToStationChanged();
    }
};

window.onDutyFromStationChanged = (preferredToIdx = null) => {
    const draft = window._dutyConfigDraft;
    const fromSel = document.getElementById('dutyFromStation');
    const toSel = document.getElementById('dutyToStation');
    if (!draft || !fromSel || !toSel) return;

    const fromIdx = Math.max(0, parseInt(fromSel.value || '0', 10) || 0);
    const prevToIdx = (preferredToIdx !== null && preferredToIdx !== undefined)
        ? preferredToIdx
        : (parseInt(toSel.value || '-1', 10));
    const stacjeArray = draft.stacjeArray;

    toSel.innerHTML = '';
    for (let i = fromIdx + 1; i < stacjeArray.length; i++) {
        const st = stacjeArray[i];
        const name = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim();
        const arr = (st && typeof st === 'object' && st.przyjazd) ? st.przyjazd : ((st && st.odjazd) ? st.odjazd : '');
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = name + (arr ? (' (przyj. ' + arr + ')') : '');
        toSel.appendChild(opt);
    }

    const defaultTo = (prevToIdx > fromIdx && prevToIdx < stacjeArray.length)
        ? prevToIdx
        : (stacjeArray.length - 1);
    toSel.value = String(defaultTo);
    window.onDutyToStationChanged();
};

window.onDutyToStationChanged = () => {
    const draft = window._dutyConfigDraft;
    const fromSel = document.getElementById('dutyFromStation');
    const toSel = document.getElementById('dutyToStation');
    const hintEl = document.getElementById('dutyRangeMetaHint');
    if (!draft || !fromSel || !toSel || !hintEl) return;

    const fromIdx = Math.max(0, parseInt(fromSel.value || '0', 10) || 0);
    const toIdx = Math.max(fromIdx + 1, parseInt(toSel.value || String(draft.stacjeArray.length - 1), 10));
    const count = (toIdx - fromIdx) + 1;
    const toObj = draft.stacjeArray[toIdx];
    const toArr = (toObj && typeof toObj === 'object' && (toObj.przyjazd || toObj.odjazd)) ? (toObj.przyjazd || toObj.odjazd) : '';
    const isTerminal = (toIdx === draft.stacjeArray.length - 1);

    hintEl.innerHTML =
        '\x3Cspan class="material-symbols-outlined icon-sm" style="color:var(--primary);"\x3Einfo\x3C/span\x3E' +
        '\x3Cspan\x3EOdcinek: \x3Cstrong\x3E' + count + ' przystanków\x3C/strong\x3E' +
        (toArr ? (' \u2022 plan. przyjazd: \x3Cstrong\x3E' + escapeHTML(toArr) + '\x3C/strong\x3E') : '') +
        (isTerminal ? ' (stacja końcowa biegu)' : ' (przekazanie obsługi w trasie)') +
        '\x3C/span\x3E';
};

window.startDutyFromConfig = () => {
    const draft = window._dutyConfigDraft;
    const fromSel = document.getElementById('dutyFromStation');
    const toSel = document.getElementById('dutyToStation');
    if (!draft || !fromSel || !toSel) {
        alert('Najpierw wybierz pociąg z listy.');
        return;
    }
    const fromIdx = Math.max(0, parseInt(fromSel.value || '0', 10) || 0);
    const toIdx = parseInt(toSel.value || String(draft.stacjeArray.length - 1), 10);
    if (isNaN(toIdx) || toIdx <= fromIdx || toIdx >= draft.stacjeArray.length) {
        alert('Stacja końcowa (DO) musi znajdować się po stacji początkowej (OD).');
        return;
    }

    const fromObj = draft.stacjeArray[fromIdx];
    const toObj = draft.stacjeArray[toIdx];
    const fromName = String(typeof fromObj === 'string' ? fromObj : (fromObj && fromObj.nazwa ? fromObj.nazwa : '')).trim().toUpperCase();
    const toName = String(typeof toObj === 'string' ? toObj : (toObj && toObj.nazwa ? toObj.nazwa : '')).trim().toUpperCase();
    const toArrStr = (toObj && typeof toObj === 'object' && (toObj.przyjazd || toObj.odjazd)) ? String(toObj.przyjazd || toObj.odjazd).trim() : '';

    // Oblicz dokładny timestamp planowanego przyjazdu do stacji DO
    let plannedArrivalMs = 0;
    const toAbs = draft.absTimes && draft.absTimes[toIdx];
    const toAbsMin = toAbs ? (toAbs.arr !== null ? toAbs.arr : toAbs.dep) : null;
    if (toAbsMin !== null && draft.baseOriginDate instanceof Date && !isNaN(draft.baseOriginDate.getTime())) {
        const midnight = new Date(draft.baseOriginDate.getFullYear(), draft.baseOriginDate.getMonth(), draft.baseOriginDate.getDate(), 0, 0, 0, 0);
        plannedArrivalMs = midnight.getTime() + (toAbsMin * 60 * 1000);
    }

    const pociag = draft.pociag;
    const trainNum = String(pociag.numer || '').trim();
    const trainName = String(pociag.nazwa || '').trim();
    const dutyObj = {
        trainNum: trainNum,
        trainName: trainName,
        trainKey: trainNum + '_' + fromIdx + '_' + toIdx,
        trainLabel: trainName ? (trainName + ' ' + trainNum) : ('Pociąg ' + trainNum),
        operatingDate: draft.operatingDate,
        fromStation: fromName,
        toStation: toName,
        fromIdx: fromIdx,
        toIdx: toIdx,
        toStationIsTerminal: (toIdx === draft.stacjeArray.length - 1),
        toStationPlannedArrivalMs: plannedArrivalMs,
        toStationPlannedArrStr: toArrStr,
        startedAt: Date.now()
    };

    window.saveActiveDuty(dutyObj);
    window._dutyShowFullRoute = false;
    window.hideDutySetupPanel();
    window.renderActiveDutyBanner(dutyObj);

    const trainInput = document.getElementById('trainInput');
    if (trainInput) trainInput.value = trainNum;
    window.lastSearchedTrainNum = trainNum;
    window.forceExactTrainMatch = true;
    localStorage.setItem('AKB_LAST_TRAIN_NUM', trainNum);

    // Zbuduj widok trasy z aktywną obsługą i uruchom GPS + Alarmy!
    const listContainer = document.getElementById('detailsList');
    const mainBox = document.getElementById('mainStatusBox');
    const dNow = new Date();
    generujWidokTrasy(pociag, sprawdzSwieto(dNow), dNow.getDay(), listContainer, mainBox, draft.bestMatch);

    if (typeof window.locateTrainByGPS === 'function') {
        window.locateTrainByGPS(false);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.endActiveDutyManually = () => {
    const duty = window.getActiveDuty();
    if (duty && !window.confirm('Zakończyć bieżącą obsługę (' + duty.fromStation + ' \u2192 ' + duty.toStation + ') i wrócić do konfiguracji?')) {
        return;
    }
    if (typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
    window.clearActiveDuty();
    const native = window.StacjaNative || window.AkbNative;
    if (native && typeof native.clearCompletedDutyFlag === 'function') {
        native.clearCompletedDutyFlag();
    }
    window.showDutySetupPanel(false);
    document.getElementById('mainStatusBox').style.display = 'none';
    document.getElementById('detailsList').style.display = 'none';
    document.getElementById('detailsList').innerHTML = '';
    const fab = document.getElementById('trainFabContainer');
    if (fab) fab.style.display = 'none';
    if (typeof window.hideStickyTrainHeader === 'function') window.hideStickyTrainHeader();
    if (typeof window.scheduleQueueStandbyAfterEnd === 'function') {
        window.scheduleQueueStandbyAfterEnd();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.handleDutyAutoCompleted = (reason, stationName) => {
    const duty = window.getActiveDuty();
    const dedupKey = (duty ? duty.trainKey : '') + '|' + String(stationName || '');
    const nowTs = Date.now();
    if (window._lastDutyCompletedUiKey === dedupKey && (nowTs - (window._lastDutyCompletedUiTs || 0)) < 15000) {
        return;
    }
    window._lastDutyCompletedUiKey = dedupKey;
    window._lastDutyCompletedUiTs = nowTs;
    const labelSt = stationName || (duty ? duty.toStation : 'stacji końcowej');
    if (typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
    window.clearActiveDuty();
    try { sessionStorage.removeItem('AKB_NATIVE_GPS_ACTIVE'); } catch (e) {}
    const native = window.StacjaNative || window.AkbNative;
    if (native && typeof native.clearCompletedDutyFlag === 'function') {
        native.clearCompletedDutyFlag();
    }
    window.showDutySetupPanel(false);
    document.getElementById('mainStatusBox').style.display = 'none';
    document.getElementById('detailsList').style.display = 'none';
    document.getElementById('detailsList').innerHTML = '';
    const fab = document.getElementById('trainFabContainer');
    if (fab) fab.style.display = 'none';
    if (typeof window.hideStickyTrainHeader === 'function') window.hideStickyTrainHeader();

    let reasonLabel = '';
    if (reason === 'gps_and_plk' || reason === 'hybrid_gps_plk') {
        reasonLabel = ' (potwierdzono GPS + wykonanie PLK)';
    } else if (
        reason === 'plk_departure' ||
        reason === 'plk_departed_end' ||
        reason === 'plk_completed' ||
        reason === 'plk_arrival' ||
        reason === 'plk_arrived_grace'
    ) {
        reasonLabel = ' (potwierdzono w wykonaniu PLK)';
    } else if (reason === 'gps_dwell' || reason === 'gps_offline_dwell') {
        reasonLabel = ' (postój GPS w stacji końcowej)';
    } else if (reason === 'manual_notification') {
        reasonLabel = ' (z powiadomienia)';
    }

    const msg = 'Zakończono obsługę na stacji ' + labelSt + reasonLabel + '.';
    if (native && typeof native.showToast === 'function') {
        native.showToast(msg, 4800);
    } else {
        alert(msg);
    }
    if (typeof window.syncDutyQueueFromNative === 'function') {
        window.syncDutyQueueFromNative();
    } else if (typeof window.renderDutyQueuePanel === 'function') {
        window.renderDutyQueuePanel();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

// =============================================================================
// PLAN ZMIANY — KOLEJKA POCIĄGÓW Z AUTO-UŚPIENIEM I AUTO-WYBUDZENIEM
// =============================================================================
const DUTY_QUEUE_STORAGE_KEY = 'SA_DUTY_QUEUE_V1';
const QUEUE_WAKE_LEAD_STORAGE_KEY = 'SA_QUEUE_WAKE_LEAD_MIN';
const QUEUE_SMART_DELAY_STORAGE_KEY = 'SA_QUEUE_SMART_DELAY_SLEEP';
window._dutyQueueNextWakeAtMs = 0;

window.getDutyQueue = () => {
    try {
        const raw = localStorage.getItem(DUTY_QUEUE_STORAGE_KEY);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr : [];
    } catch (e) {
        return [];
    }
};

window.saveDutyQueueLocal = (arr) => {
    try {
        const clean = Array.isArray(arr) ? arr.slice(0, 12) : [];
        localStorage.setItem(DUTY_QUEUE_STORAGE_KEY, JSON.stringify(clean));
    } catch (e) {}
};

window.getQueueWakeLeadMin = () => {
    try {
        const v = parseInt(localStorage.getItem(QUEUE_WAKE_LEAD_STORAGE_KEY) || '5', 10);
        return (v === 10 || v === 15) ? v : 5;
    } catch (e) {
        return 5;
    }
};

window.isQueueSmartDelayEnabled = () => {
    try {
        const raw = localStorage.getItem(QUEUE_SMART_DELAY_STORAGE_KEY);
        if (raw === null) return true;
        return raw !== 'false' && raw !== '0';
    } catch (e) {
        return true;
    }
};

window.syncQueuePrefsUi = () => {
    const leadMin = window.getQueueWakeLeadMin();
    const smartOn = window.isQueueSmartDelayEnabled();
    const leadWrap = document.getElementById('menuQueueLeadControl');
    if (leadWrap) {
        const btns = leadWrap.querySelectorAll('.menu-seg-btn');
        for (let i = 0; i < btns.length; i++) {
            const b = btns[i];
            const isAct = parseInt(b.dataset.leadMin || '5', 10) === leadMin;
            b.classList.toggle('active', isAct);
            b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        }
    }
    const smartWrap = document.getElementById('menuQueueSmartDelayControl');
    if (smartWrap) {
        const btns = smartWrap.querySelectorAll('.menu-seg-btn');
        for (let i = 0; i < btns.length; i++) {
            const b = btns[i];
            const isAct = (b.dataset.smartDelay === '1') === smartOn;
            b.classList.toggle('active', isAct);
            b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        }
    }
};

window.setQueueWakeLeadMin = async (val) => {
    const num = parseInt(String(val || '5'), 10);
    const safe = (num === 10 || num === 15) ? num : 5;
    try { localStorage.setItem(QUEUE_WAKE_LEAD_STORAGE_KEY, String(safe)); } catch (e) {}
    window.syncQueuePrefsUi();
    const native = window.StacjaNative || window.AkbNative;
    if (native && native.isNative && typeof native.setQueuePrefs === 'function') {
        const res = await native.setQueuePrefs({ wakeLeadMin: safe });
        if (res && typeof res.nextWakeAtMs === 'number') {
            window._dutyQueueNextWakeAtMs = res.nextWakeAtMs;
        }
    }
    window.renderDutyQueuePanel();
};

window.setQueueSmartDelaySleep = async (val) => {
    const enabled = (val === true || val === 1 || val === '1' || val === 'true');
    try { localStorage.setItem(QUEUE_SMART_DELAY_STORAGE_KEY, enabled ? 'true' : 'false'); } catch (e) {}
    window.syncQueuePrefsUi();
    const native = window.StacjaNative || window.AkbNative;
    if (native && native.isNative && typeof native.setQueuePrefs === 'function') {
        await native.setQueuePrefs({ smartDelaySleep: enabled });
    }
};

window.buildQueuedDutyFromDraft = () => {
    const draft = window._dutyConfigDraft;
    const fromSel = document.getElementById('dutyFromStation');
    const toSel = document.getElementById('dutyToStation');
    if (!draft || !fromSel || !toSel) return null;

    const fromIdx = Math.max(0, parseInt(fromSel.value || '0', 10) || 0);
    const toIdx = parseInt(toSel.value || String(draft.stacjeArray.length - 1), 10);
    if (isNaN(toIdx) || toIdx <= fromIdx || toIdx >= draft.stacjeArray.length) return null;

    const fromObj = draft.stacjeArray[fromIdx];
    const toObj = draft.stacjeArray[toIdx];
    const fromName = String(typeof fromObj === 'string' ? fromObj : (fromObj && fromObj.nazwa ? fromObj.nazwa : '')).trim().toUpperCase();
    const toName = String(typeof toObj === 'string' ? toObj : (toObj && toObj.nazwa ? toObj.nazwa : '')).trim().toUpperCase();
    const fromDepStr = (fromObj && typeof fromObj === 'object' && (fromObj.odjazd || fromObj.przyjazd)) ? String(fromObj.odjazd || fromObj.przyjazd).trim() : '';
    const toArrStr = (toObj && typeof toObj === 'object' && (toObj.przyjazd || toObj.odjazd)) ? String(toObj.przyjazd || toObj.odjazd).trim() : '';

    let plannedDepartureMs = 0;
    let plannedArrivalAtFromMs = 0;
    let plannedArrivalMs = 0;
    const nowDt = new Date();
    const dayOff = (draft && draft.dayOffset === 1) ? 1 : 0;
    const baseMidnight = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() + dayOff, 0, 0, 0, 0);
    let resolvedOpDate = getLocalYYYYMMDD(baseMidnight);

    const fromAbs = draft.absTimes && draft.absTimes[fromIdx];
    const fromDepMin = fromAbs ? (fromAbs.dep !== null ? fromAbs.dep : fromAbs.arr) : null;
    const fromArrMin = fromAbs ? (fromAbs.arr !== null ? fromAbs.arr : fromAbs.dep) : null;
    if (fromDepMin !== null) {
        plannedDepartureMs = baseMidnight.getTime() + (fromDepMin * 60 * 1000);
    }
    if (fromArrMin !== null) {
        plannedArrivalAtFromMs = baseMidnight.getTime() + (fromArrMin * 60 * 1000);
    }
    const toAbs = draft.absTimes && draft.absTimes[toIdx];
    const toAbsMin = toAbs ? (toAbs.arr !== null ? toAbs.arr : toAbs.dep) : null;
    if (toAbsMin !== null) {
        plannedArrivalMs = baseMidnight.getTime() + (toAbsMin * 60 * 1000);
    }
    // Dodatkowa ochrona: jeśli użytkownik zostawił Dziś dla pociągu wyraźnie z przeszłości (> 15 min), przesuń na jutro
    const nowMs = Date.now();
    if (dayOff === 0 && plannedDepartureMs > 0 && plannedDepartureMs < (nowMs - 15 * 60 * 1000)) {
        const DAY_MS = 24 * 60 * 60 * 1000;
        plannedDepartureMs += DAY_MS;
        if (plannedArrivalAtFromMs > 0) plannedArrivalAtFromMs += DAY_MS;
        if (plannedArrivalMs > 0) plannedArrivalMs += DAY_MS;
        resolvedOpDate = getLocalYYYYMMDD(new Date(plannedDepartureMs));
    }

    const stopsPayload = [];
    for (let i = fromIdx; i <= toIdx; i++) {
        const st = draft.stacjeArray[i];
        const stName = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim().toUpperCase();
        if (!stName) continue;
        const stDict = window.findStationInDictFast(stName, st && st.epa);
        if (!stDict) continue;
        let sLat = null;
        let sLng = null;
        if (stDict.lokalizacja_gps) {
            sLat = stDict.lokalizacja_gps.latitude !== undefined ? stDict.lokalizacja_gps.latitude : stDict.lokalizacja_gps._lat;
            sLng = stDict.lokalizacja_gps.longitude !== undefined ? stDict.lokalizacja_gps.longitude : stDict.lokalizacja_gps._long;
        } else if (stDict.lat !== undefined && stDict.lng !== undefined) {
            sLat = stDict.lat;
            sLng = stDict.lng;
        }
        if (typeof sLat !== 'number' || typeof sLng !== 'number' || isNaN(sLat) || isNaN(sLng)) continue;

        let platStr = '';
        if (typeof st === 'object' && st !== null && typeof window.resolveStationPlatformForDate === 'function') {
            const pInfo = window.resolveStationPlatformForDate(st, draft.operatingDate);
            if (pInfo && (pInfo.peron || pInfo.tor)) {
                const rom = pInfo.peron ? window.formatPlatformRoman(pInfo.peron) : '';
                if (rom && pInfo.tor) platStr = rom + '/' + pInfo.tor;
                else if (rom) platStr = /^BUS$/i.test(rom) ? rom : ('Peron ' + rom);
                else platStr = 'tor ' + pInfo.tor;
            }
        }
        const radioRaw = String(stDict.kanal_glowny || stDict.kanaly_radiowe || stDict.radio || '').split(',')[0].trim();
        const hasGsmR = Boolean(stDict.gsm_r === 1 || stDict.gsm_r === '1' || stDict.gsm_r === true);
        const planTimeStr = (st && typeof st === 'object') ? String(st.przyjazd || st.odjazd || '').trim() : '';

        stopsPayload.push({
            name: stName,
            lat: sLat,
            lng: sLng,
            platform: platStr,
            radio: radioRaw,
            gsmR: hasGsmR,
            planTime: planTimeStr,
            delay: ''
        });
    }

    const pociag = draft.pociag;
    const trainNum = String(pociag.numer || '').trim();
    const trainName = String(pociag.nazwa || '').trim();
    const native = window.StacjaNative || window.AkbNative;

    return {
        id: 'dq_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        trainNumber: trainNum,
        trainNum: trainNum,
        trainName: trainName,
        trainKey: trainNum + '_' + fromIdx + '_' + toIdx,
        trainLabel: trainName ? (trainName + ' ' + trainNum) : ('Pociąg ' + trainNum),
        operatingDate: resolvedOpDate,
        fromStation: fromName,
        toStation: toName,
        fromIdx: fromIdx,
        toIdx: toIdx,
        toStationIsTerminal: (toIdx === draft.stacjeArray.length - 1),
        plannedDepartureMs: plannedDepartureMs,
        plannedArrivalAtFromMs: plannedArrivalAtFromMs,
        plannedDepStr: fromDepStr,
        toStationPlannedArrivalMs: plannedArrivalMs,
        toStationPlannedArrStr: toArrStr,
        stops: stopsPayload,
        alertsEnabled: typeof window.isStationApproachAlertsEnabled === 'function' ? window.isStationApproachAlertsEnabled() : true,
        ttsEnabled: (native && typeof native.isTtsEnabled === 'function') ? native.isTtsEnabled() : true,
        criticalMode: (native && typeof native.isCriticalModeEnabled === 'function') ? native.isCriticalModeEnabled() : true
    };
};

window.addDraftToDutyQueue = async () => {
    const item = window.buildQueuedDutyFromDraft();
    if (!item) {
        alert('Najpierw wybierz pociąg oraz stacje OD i DO.');
        return;
    }
    const queue = window.getDutyQueue();
    if (queue.length >= 12) {
        alert('Plan zmiany może zawierać maksymalnie 12 pociągów.');
        return;
    }
    const dupIdx = queue.findIndex(function(q) { return q && q.trainKey === item.trainKey && q.operatingDate === item.operatingDate; });
    if (dupIdx >= 0) {
        queue[dupIdx] = item;
    } else {
        queue.push(item);
    }
    queue.sort(function(a, b) {
        const ta = Number(a && a.plannedDepartureMs) || 0;
        const tb = Number(b && b.plannedDepartureMs) || 0;
        if (ta > 0 && tb > 0) return ta - tb;
        return 0;
    });
    window.saveDutyQueueLocal(queue);

    const hasActive = Boolean(window.getActiveDuty());
    const native = window.StacjaNative || window.AkbNative;
    if (native && native.isNative && typeof native.setDutyQueue === 'function') {
        const res = await native.setDutyQueue(queue, !hasActive);
        if (res && typeof res.nextWakeAtMs === 'number') {
            window._dutyQueueNextWakeAtMs = res.nextWakeAtMs;
        }
    }
    window.renderDutyQueuePanel();
    if (window.StacjaBetaLog && typeof window.StacjaBetaLog.log === 'function') {
        window.StacjaBetaLog.log('info', 'duty', 'queue_add', {
            train: item.trainNumber,
            from: item.fromStation,
            to: item.toStation,
            fromIdx: item.fromIdx,
            qLen: queue.length
        });
    }
    // Wyczyść pole wyszukiwania po dodaniu do koszyka, aby błyskawicznie wpisać kolejny pociąg
    const trIn = document.getElementById('trainInput');
    const trNmIn = document.getElementById('trainNameInput');
    if (trIn) {
        trIn.value = '';
        trIn.placeholder = 'Kolejny pociąg z: ' + item.toStation + '...';
    }
    if (trNmIn) trNmIn.value = '';
    const rangeBoxEl = document.getElementById('dutyStationRangeBox');
    if (rangeBoxEl) rangeBoxEl.style.display = 'none';
    if (hasActive) {
        const setupPanel = document.getElementById('dutySetupPanel');
        if (setupPanel) setupPanel.style.display = 'none';
    }
    const toastMsg = 'Dodano do planu zmiany: ' + item.trainLabel + ' (' + item.fromStation + ' \u2192 ' + item.toStation + ')';
    if (native && typeof native.showToast === 'function') {
        native.showToast(toastMsg, 3200);
    }
};

window.toggleMidShiftSetupPanel = () => {
    const setupPanel = document.getElementById('dutySetupPanel');
    if (!setupPanel) return;
    const isHidden = setupPanel.style.display === 'none';
    setupPanel.style.display = isHidden ? 'block' : 'none';
    if (isHidden) {
        const trIn = document.getElementById('trainInput');
        if (trIn) {
            trIn.value = '';
            try { trIn.focus(); } catch (e) {}
        }
        setupPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
};

window.removeDutyFromQueue = async (queueId) => {
    if (!queueId) return;
    const nextQueue = window.getDutyQueue().filter(function(q) { return q && q.id !== queueId; });
    window.saveDutyQueueLocal(nextQueue);
    const hasActive = Boolean(window.getActiveDuty());
    const native = window.StacjaNative || window.AkbNative;
    if (native && native.isNative && typeof native.setDutyQueue === 'function') {
        const res = await native.setDutyQueue(nextQueue, !hasActive && nextQueue.length > 0);
        window._dutyQueueNextWakeAtMs = (res && typeof res.nextWakeAtMs === 'number') ? res.nextWakeAtMs : 0;
    } else {
        window._dutyQueueNextWakeAtMs = 0;
    }
    window.renderDutyQueuePanel();
};

window.clearDutyQueueUi = async () => {
    const queue = window.getDutyQueue();
    if (queue.length === 0) return;
    if (!window.confirm('Wyczyścić cały Plan zmiany (' + queue.length + ' pociągów) i anulować auto-wybudzanie?')) return;
    window.saveDutyQueueLocal([]);
    window._dutyQueueNextWakeAtMs = 0;
    const native = window.StacjaNative || window.AkbNative;
    if (native && native.isNative && typeof native.clearDutyQueueNative === 'function') {
        await native.clearDutyQueueNative();
    }
    window.renderDutyQueuePanel();
};

window.scheduleQueueStandbyAfterEnd = async () => {
    const queue = window.getDutyQueue();
    if (queue.length === 0) {
        window.renderDutyQueuePanel();
        return;
    }
    const native = window.StacjaNative || window.AkbNative;
    if (native && native.isNative && typeof native.setDutyQueue === 'function') {
        const res = await native.setDutyQueue(queue, true);
        if (res && typeof res.nextWakeAtMs === 'number') {
            window._dutyQueueNextWakeAtMs = res.nextWakeAtMs;
        }
    }
    window.renderDutyQueuePanel();
};

window.activateDutyFromQueueItem = async (item, removeFromQueue) => {
    if (!item || !item.trainNumber) return;
    if (removeFromQueue) {
        const rest = window.getDutyQueue().filter(function(q) { return q && q.id !== item.id; });
        window.saveDutyQueueLocal(rest);
        const native = window.StacjaNative || window.AkbNative;
        if (native && native.isNative && typeof native.setDutyQueue === 'function') {
            await native.setDutyQueue(rest, false);
        }
    }
    window._dutyQueueNextWakeAtMs = 0;

    const dutyObj = {
        trainNum: String(item.trainNumber || item.trainNum || '').trim(),
        trainName: String(item.trainName || '').trim(),
        trainKey: String(item.trainKey || '').trim(),
        trainLabel: String(item.trainLabel || ('Pociąg ' + item.trainNumber)).trim(),
        operatingDate: String(item.operatingDate || '').trim(),
        fromStation: String(item.fromStation || '').trim(),
        toStation: String(item.toStation || '').trim(),
        fromIdx: typeof item.fromIdx === 'number' ? item.fromIdx : 0,
        toIdx: typeof item.toIdx === 'number' ? item.toIdx : 1,
        toStationIsTerminal: item.toStationIsTerminal !== false,
        toStationPlannedArrivalMs: Number(item.toStationPlannedArrivalMs) || 0,
        toStationPlannedArrStr: String(item.toStationPlannedArrStr || '').trim(),
        startedAt: Date.now()
    };

    window.saveActiveDuty(dutyObj);
    window._dutyShowFullRoute = false;
    window.hideDutySetupPanel();
    window.renderActiveDutyBanner(dutyObj);
    window.renderDutyQueuePanel();

    const trainInput = document.getElementById('trainInput');
    if (trainInput) trainInput.value = dutyObj.trainNum;
    window.lastSearchedTrainNum = dutyObj.trainNum;
    window.forceExactTrainMatch = true;
    localStorage.setItem('AKB_LAST_TRAIN_NUM', dutyObj.trainNum);
    currentMode = 'train';
    currentTrainMode = 'number';
    wyswietlWidok();

    setTimeout(function() {
        if (typeof window.locateTrainByGPS === 'function') {
            window.locateTrainByGPS(false);
        }
    }, 350);
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.startDutyQueueNow = async () => {
    const queue = window.getDutyQueue();
    if (queue.length === 0) return;
    await window.activateDutyFromQueueItem(queue[0], true);
};

window.startQueuedDutyById = async (queueId) => {
    if (!queueId) return;
    const queue = window.getDutyQueue();
    const item = queue.find(function(q) { return q && q.id === queueId; });
    if (!item) return;
    await window.activateDutyFromQueueItem(item, true);
};

window.renderDutyQueuePanel = () => {
    const panel = document.getElementById('dutyQueuePanel');
    const listEl = document.getElementById('dutyQueueList');
    const countEl = document.getElementById('dutyQueueCount');
    const badgeEl = document.getElementById('dutyQueueStandbyBadge');
    const startBtn = document.getElementById('btnStartQueueShift');
    const startLbl = document.getElementById('btnStartQueueShiftLabel');
    if (!panel || !listEl) return;

    const queue = window.getDutyQueue();
    if (queue.length === 0) {
        panel.style.display = 'none';
        listEl.innerHTML = '';
        return;
    }

    panel.style.display = 'flex';
    if (countEl) countEl.textContent = String(queue.length);

    const hasActive = Boolean(window.getActiveDuty());
    const wakeAtMs = Number(window._dutyQueueNextWakeAtMs) || 0;
    const leadMin = window.getQueueWakeLeadMin();

    if (badgeEl) {
        if (!hasActive && wakeAtMs > Date.now()) {
            const dWake = new Date(wakeAtMs);
            const hh = String(dWake.getHours()).padStart(2, '0');
            const mm = String(dWake.getMinutes()).padStart(2, '0');
            badgeEl.textContent = 'Uśpienie \u2022 wybudzenie ' + hh + ':' + mm;
            badgeEl.style.display = 'inline-flex';
        } else if (hasActive) {
            badgeEl.textContent = 'Kolejka po zakończeniu (' + leadMin + ' min przed)';
            badgeEl.style.display = 'inline-flex';
        } else {
            badgeEl.style.display = 'none';
        }
    }

    if (startBtn) {
        startBtn.style.display = hasActive ? 'none' : 'inline-flex';
    }
    const addMidBtn = document.getElementById('btnToggleAddQueuedTrain');
    if (addMidBtn) {
        addMidBtn.style.display = hasActive ? 'inline-flex' : 'none';
    }
    if (startLbl) {
        startLbl.textContent = (wakeAtMs > Date.now()) ? 'Wybudź 1. pociąg teraz' : 'Rozpocznij 1. pociąg';
    }

    let html = '';
    for (let i = 0; i < queue.length; i++) {
        const q = queue[i];
        if (!q) continue;
        let dateBadge = '';
        let wakeHint = '';
        if (q.plannedDepartureMs && q.plannedDepartureMs > 0) {
            const dDep = new Date(q.plannedDepartureMs);
            dateBadge = String(dDep.getDate()).padStart(2, '0') + '.' + String(dDep.getMonth() + 1).padStart(2, '0') + ' ';
            const dW = new Date(q.plannedDepartureMs - leadMin * 60000);
            wakeHint = ' \u2022 wybudz. ' + String(dW.getHours()).padStart(2, '0') + ':' + String(dW.getMinutes()).padStart(2, '0');
        }
        const timeRange = (q.plannedDepStr ? (dateBadge + 'odj. ' + q.plannedDepStr) : '') +
            (q.toStationPlannedArrStr ? ((q.plannedDepStr ? ' \u2192 przyj. ' : 'przyj. ') + q.toStationPlannedArrStr) : '');
        html += '\x3Cdiv class="duty-queue-item"\x3E' +
            '\x3Cdiv class="duty-queue-item-info"\x3E' +
                '\x3Cdiv class="duty-queue-item-title"\x3E' + (i + 1) + '. ' + escapeHTML(q.trainLabel || ('Pociąg ' + q.trainNumber)) + '\x3C/div\x3E' +
                '\x3Cdiv class="duty-queue-item-sub"\x3E' + escapeHTML(q.fromStation || '') + ' \u2192 ' + escapeHTML(q.toStation || '') +
                    (timeRange ? (' \u2022 ' + escapeHTML(timeRange)) : '') + escapeHTML(wakeHint) + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="duty-queue-item-actions"\x3E' +
                (!hasActive ? ('\x3Cbutton type="button" class="duty-queue-icon-btn is-play" data-queue-id="' + escapeHTML(q.id) + '" onclick="window.startQueuedDutyById(this.dataset.queueId)" title="Uruchom ten pociąg teraz" aria-label="Uruchom teraz"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eplay_arrow\x3C/span\x3E\x3C/button\x3E') : '') +
                '\x3Cbutton type="button" class="duty-queue-icon-btn is-edit" data-queue-id="' + escapeHTML(q.id) + '" onclick="window.openDutyQueueEditModal(this.dataset.queueId)" title="Edytuj odcinek lub dzień" aria-label="Edytuj"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eedit\x3C/span\x3E\x3C/button\x3E' +
                '\x3Cbutton type="button" class="duty-queue-icon-btn is-del" data-queue-id="' + escapeHTML(q.id) + '" onclick="window.removeDutyFromQueue(this.dataset.queueId)" title="Usuń z planu zmiany" aria-label="Usuń z planu"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E\x3C/button\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';
    }
    listEl.innerHTML = html;
};

// =============================================================================
// EDYCJA POZYCJI W PLANIE ZMIANY (KOSZYK POCIĄGÓW)
// =============================================================================
window._dqEditCtx = null;

function _findTrainObjForQueueEdit(trainNum) {
    const clean = String(trainNum || '').trim();
    if (!clean || !Array.isArray(pociagiData)) return null;
    for (let i = 0; i < pociagiData.length; i++) {
        const p = pociagiData[i];
        if (p && String(p.numer || '').trim() === clean) return p;
    }
    const digits = clean.split('/')[0].trim();
    for (let i = 0; i < pociagiData.length; i++) {
        const p = pociagiData[i];
        if (p && String(p.numer || '').trim().split('/')[0].trim() === digits) return p;
    }
    return null;
}

window.openDutyQueueEditModal = (queueId) => {
    const queue = window.getDutyQueue();
    const item = queue.find(function(q) { return q && q.id === queueId; });
    if (!item) return;

    const modal = document.getElementById('dutyQueueEditModal');
    const titleEl = document.getElementById('dqEditTrainTitle');
    const fromSel = document.getElementById('dqEditFromStation');
    const todayBtn = document.getElementById('dqEditDayTodayBtn');
    const tomBtn = document.getElementById('dqEditDayTomorrowBtn');
    if (!modal || !fromSel) return;

    const trainObj = _findTrainObjForQueueEdit(item.trainNumber || item.trainNum);
    let stacjeArray = (trainObj && Array.isArray(trainObj.stacje) && trainObj.stacje.length >= 2)
        ? trainObj.stacje
        : (Array.isArray(item.stops) ? item.stops.map(function(s) {
            return { nazwa: s.name, przyjazd: s.planTime || '', odjazd: s.planTime || '' };
        }) : []);

    if (stacjeArray.length < 2) {
        alert('Brak pełnej listy stacji dla tego pociągu.');
        return;
    }

    const absTimes = (typeof computeTrainAbsTimes === 'function')
        ? computeTrainAbsTimes(stacjeArray)
        : stacjeArray.map(function(s) {
            const tStr = String((s && (s.odjazd || s.przyjazd)) || '').trim();
            const m = /^(\d{1,2}):(\d{2})$/.exec(tStr);
            const mins = m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : null;
            return { arr: mins, dep: mins };
        });

    const nowDate = new Date();
    const todayMidnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0, 0);
    const tomorrowMidnight = new Date(todayMidnight.getTime() + 24 * 60 * 60 * 1000);
    const fmtDDMM = function(d) {
        return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0');
    };
    if (todayBtn) todayBtn.textContent = 'Dziś (' + fmtDDMM(todayMidnight) + ')';
    if (tomBtn) tomBtn.textContent = 'Jutro (' + fmtDDMM(tomorrowMidnight) + ')';

    let dayOffset = 0;
    if (item.plannedDepartureMs && item.plannedDepartureMs >= tomorrowMidnight.getTime()) {
        dayOffset = 1;
    }

    // Dopasuj obecne indeksy OD i DO po nazwie stacji
    const findIdxByName = function(targetName, fallbackIdx) {
        const canon = String(targetName || '').trim().toUpperCase();
        for (let i = 0; i < stacjeArray.length; i++) {
            const nm = String(typeof stacjeArray[i] === 'string' ? stacjeArray[i] : (stacjeArray[i] && stacjeArray[i].nazwa ? stacjeArray[i].nazwa : '')).trim().toUpperCase();
            if (nm === canon) return i;
        }
        return fallbackIdx;
    };
    const curFromIdx = Math.max(0, Math.min(stacjeArray.length - 2, findIdxByName(item.fromStation, item.fromIdx || 0)));
    const curToIdx = Math.max(curFromIdx + 1, Math.min(stacjeArray.length - 1, findIdxByName(item.toStation, item.toIdx || (stacjeArray.length - 1))));

    window._dqEditCtx = {
        queueId: item.id,
        item: item,
        trainObj: trainObj,
        stacjeArray: stacjeArray,
        absTimes: absTimes,
        dayOffset: dayOffset
    };

    if (titleEl) {
        titleEl.textContent = item.trainLabel || ('Pociąg ' + item.trainNumber);
    }

    fromSel.innerHTML = '';
    for (let i = 0; i < stacjeArray.length - 1; i++) {
        const st = stacjeArray[i];
        const nm = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim();
        const dep = (st && typeof st === 'object' && (st.odjazd || st.przyjazd)) ? (st.odjazd || st.przyjazd) : '';
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = nm + (dep ? (' (odj. ' + dep + ')') : '');
        fromSel.appendChild(opt);
    }
    fromSel.value = String(curFromIdx);

    window.setDutyQueueEditDay(dayOffset);
    window.onDutyQueueEditFromChanged(curToIdx);

    modal.style.display = 'flex';
    setTimeout(function() { modal.classList.add('active'); }, 10);
};

window.closeDutyQueueEditModal = () => {
    const modal = document.getElementById('dutyQueueEditModal');
    if (modal) {
        modal.classList.remove('active');
        setTimeout(function() { modal.style.display = 'none'; }, 180);
    }
    window._dqEditCtx = null;
};

window.setDutyQueueEditDay = (offset) => {
    if (!window._dqEditCtx) return;
    const off = (parseInt(String(offset || '0'), 10) === 1) ? 1 : 0;
    window._dqEditCtx.dayOffset = off;
    const ctrl = document.getElementById('dqEditDayControl');
    if (ctrl) {
        const btns = ctrl.querySelectorAll('.menu-seg-btn');
        for (let i = 0; i < btns.length; i++) {
            const b = btns[i];
            const isAct = parseInt(b.dataset.dayOffset || '0', 10) === off;
            b.classList.toggle('active', isAct);
            b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        }
    }
    window.updateDutyQueueEditPreview();
};

window.onDutyQueueEditFromChanged = (preferredToIdx) => {
    const ctx = window._dqEditCtx;
    const fromSel = document.getElementById('dqEditFromStation');
    const toSel = document.getElementById('dqEditToStation');
    if (!ctx || !fromSel || !toSel) return;

    const fromIdx = Math.max(0, parseInt(fromSel.value || '0', 10) || 0);
    const prevTo = (typeof preferredToIdx === 'number') ? preferredToIdx : parseInt(toSel.value || '-1', 10);
    const stacjeArray = ctx.stacjeArray;

    toSel.innerHTML = '';
    for (let i = fromIdx + 1; i < stacjeArray.length; i++) {
        const st = stacjeArray[i];
        const nm = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim();
        const arr = (st && typeof st === 'object' && (st.przyjazd || st.odjazd)) ? (st.przyjazd || st.odjazd) : '';
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = nm + (arr ? (' (przyj. ' + arr + ')') : '');
        toSel.appendChild(opt);
    }
    const defTo = (prevTo > fromIdx && prevTo < stacjeArray.length) ? prevTo : (stacjeArray.length - 1);
    toSel.value = String(defTo);
    window.updateDutyQueueEditPreview();
};

window.updateDutyQueueEditPreview = () => {
    const ctx = window._dqEditCtx;
    const fromSel = document.getElementById('dqEditFromStation');
    const toSel = document.getElementById('dqEditToStation');
    const hintEl = document.getElementById('dqEditPreviewHint');
    if (!ctx || !fromSel || !toSel || !hintEl) return;

    const fromIdx = Math.max(0, parseInt(fromSel.value || '0', 10) || 0);
    const toIdx = Math.max(fromIdx + 1, parseInt(toSel.value || String(ctx.stacjeArray.length - 1), 10));
    const nowDate = new Date();
    const baseMidnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + ctx.dayOffset, 0, 0, 0, 0);
    const fromAbs = ctx.absTimes[fromIdx];
    const fromMin = fromAbs ? (fromAbs.dep !== null ? fromAbs.dep : fromAbs.arr) : null;
    const leadMin = window.getQueueWakeLeadMin();

    let previewTxt = 'Odcinek: ' + ((toIdx - fromIdx) + 1) + ' przystanków';
    if (fromMin !== null) {
        const depMs = baseMidnight.getTime() + (fromMin * 60 * 1000);
        const wakeMs = depMs - (leadMin * 60 * 1000);
        const dDep = new Date(depMs);
        const dWake = new Date(wakeMs);
        const fmt = function(d) {
            return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + ' ' +
                String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
        };
        previewTxt += ' \u2022 Odjazd: ' + fmt(dDep) + ' \u2022 Wybudzenie: ' + fmt(dWake);
        if (wakeMs <= Date.now()) {
            previewTxt += ' (czas już minął — wybierz Jutro lub uruchom ręcznie)';
        }
    }
    hintEl.textContent = previewTxt;
};

window.saveDutyQueueEdit = async () => {
    const ctx = window._dqEditCtx;
    const fromSel = document.getElementById('dqEditFromStation');
    const toSel = document.getElementById('dqEditToStation');
    if (!ctx || !fromSel || !toSel) return;

    const fromIdx = Math.max(0, parseInt(fromSel.value || '0', 10) || 0);
    const toIdx = parseInt(toSel.value || String(ctx.stacjeArray.length - 1), 10);
    if (isNaN(toIdx) || toIdx <= fromIdx || toIdx >= ctx.stacjeArray.length) {
        alert('Stacja końcowa (DO) musi znajdować się po stacji początkowej (OD).');
        return;
    }

    const fromObj = ctx.stacjeArray[fromIdx];
    const toObj = ctx.stacjeArray[toIdx];
    const fromName = String(typeof fromObj === 'string' ? fromObj : (fromObj && fromObj.nazwa ? fromObj.nazwa : '')).trim().toUpperCase();
    const toName = String(typeof toObj === 'string' ? toObj : (toObj && toObj.nazwa ? toObj.nazwa : '')).trim().toUpperCase();
    const fromDepStr = (fromObj && typeof fromObj === 'object' && (fromObj.odjazd || fromObj.przyjazd)) ? String(fromObj.odjazd || fromObj.przyjazd).trim() : '';
    const toArrStr = (toObj && typeof toObj === 'object' && (toObj.przyjazd || toObj.odjazd)) ? String(toObj.przyjazd || toObj.odjazd).trim() : '';

    const nowDate = new Date();
    const baseMidnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + ctx.dayOffset, 0, 0, 0, 0);
    const opDateStr = getLocalYYYYMMDD(baseMidnight);
    const fromAbs = ctx.absTimes[fromIdx];
    const toAbs = ctx.absTimes[toIdx];
    const fromMin = fromAbs ? (fromAbs.dep !== null ? fromAbs.dep : fromAbs.arr) : null;
    const fromArrMin = fromAbs ? (fromAbs.arr !== null ? fromAbs.arr : fromAbs.dep) : null;
    const toMin = toAbs ? (toAbs.arr !== null ? toAbs.arr : toAbs.dep) : null;
    const plannedDepartureMs = (fromMin !== null) ? (baseMidnight.getTime() + fromMin * 60 * 1000) : 0;
    const plannedArrivalAtFromMs = (fromArrMin !== null) ? (baseMidnight.getTime() + fromArrMin * 60 * 1000) : plannedDepartureMs;
    const plannedArrivalMs = (toMin !== null) ? (baseMidnight.getTime() + toMin * 60 * 1000) : 0;

    const stopsPayload = [];
    for (let i = fromIdx; i <= toIdx; i++) {
        const st = ctx.stacjeArray[i];
        const stName = String(typeof st === 'string' ? st : (st && st.nazwa ? st.nazwa : '')).trim().toUpperCase();
        if (!stName) continue;
        const stDict = window.findStationInDictFast(stName, st && st.epa);
        if (!stDict) continue;
        let sLat = null;
        let sLng = null;
        if (stDict.lokalizacja_gps) {
            sLat = stDict.lokalizacja_gps.latitude !== undefined ? stDict.lokalizacja_gps.latitude : stDict.lokalizacja_gps._lat;
            sLng = stDict.lokalizacja_gps.longitude !== undefined ? stDict.lokalizacja_gps.longitude : stDict.lokalizacja_gps._long;
        } else if (stDict.lat !== undefined && stDict.lng !== undefined) {
            sLat = stDict.lat;
            sLng = stDict.lng;
        }
        if (typeof sLat !== 'number' || typeof sLng !== 'number' || isNaN(sLat) || isNaN(sLng)) continue;

        let platStr = '';
        if (typeof st === 'object' && st !== null && typeof window.resolveStationPlatformForDate === 'function') {
            const pInfo = window.resolveStationPlatformForDate(st, opDateStr);
            if (pInfo && (pInfo.peron || pInfo.tor)) {
                const rom = pInfo.peron ? window.formatPlatformRoman(pInfo.peron) : '';
                if (rom && pInfo.tor) platStr = rom + '/' + pInfo.tor;
                else if (rom) platStr = /^BUS$/i.test(rom) ? rom : ('Peron ' + rom);
                else platStr = 'tor ' + pInfo.tor;
            }
        }
        const radioRaw = String(stDict.kanal_glowny || stDict.kanaly_radiowe || stDict.radio || '').split(',')[0].trim();
        const hasGsmR = Boolean(stDict.gsm_r === 1 || stDict.gsm_r === '1' || stDict.gsm_r === true);
        const planTimeStr = (st && typeof st === 'object') ? String(st.przyjazd || st.odjazd || '').trim() : '';

        stopsPayload.push({
            name: stName,
            lat: sLat,
            lng: sLng,
            platform: platStr,
            radio: radioRaw,
            gsmR: hasGsmR,
            planTime: planTimeStr,
            delay: ''
        });
    }

    const queue = window.getDutyQueue();
    const idx = queue.findIndex(function(q) { return q && q.id === ctx.queueId; });
    if (idx >= 0) {
        const prev = queue[idx];
        const trainNum = String(prev.trainNumber || prev.trainNum || '').trim();
        queue[idx] = Object.assign({}, prev, {
            trainKey: trainNum + '_' + fromIdx + '_' + toIdx,
            operatingDate: opDateStr,
            fromStation: fromName,
            toStation: toName,
            fromIdx: fromIdx,
            toIdx: toIdx,
            toStationIsTerminal: (toIdx === ctx.stacjeArray.length - 1),
            plannedDepartureMs: plannedDepartureMs,
            plannedArrivalAtFromMs: plannedArrivalAtFromMs,
            plannedDepStr: fromDepStr,
            toStationPlannedArrivalMs: plannedArrivalMs,
            toStationPlannedArrStr: toArrStr,
            stops: stopsPayload.length > 0 ? stopsPayload : prev.stops
        });
        queue.sort(function(a, b) {
            const ta = Number(a && a.plannedDepartureMs) || 0;
            const tb = Number(b && b.plannedDepartureMs) || 0;
            if (ta > 0 && tb > 0) return ta - tb;
            return 0;
        });
        window.saveDutyQueueLocal(queue);

        const hasActive = Boolean(window.getActiveDuty());
        const native = window.StacjaNative || window.AkbNative;
        if (native && native.isNative && typeof native.setDutyQueue === 'function') {
            const res = await native.setDutyQueue(queue, !hasActive);
            window._dutyQueueNextWakeAtMs = (res && typeof res.nextWakeAtMs === 'number') ? res.nextWakeAtMs : 0;
        }
        window.renderDutyQueuePanel();
        if (native && typeof native.showToast === 'function') {
            native.showToast('Zapisano zmiany w Planie zmiany.', 2600);
        }
    }
    window.closeDutyQueueEditModal();
};

window.syncDutyQueueFromNative = async () => {
    window.syncQueuePrefsUi();
    const native = window.StacjaNative || window.AkbNative;
    if (!native || !native.isNative || typeof native.getDutyQueue !== 'function') {
        window.renderDutyQueuePanel();
        return;
    }
    try {
        const res = await native.getDutyQueue();
        if (!res) {
            window.renderDutyQueuePanel();
            return;
        }
        if (typeof res.queueJson === 'string') {
            try {
                const parsed = JSON.parse(res.queueJson);
                if (Array.isArray(parsed)) window.saveDutyQueueLocal(parsed);
            } catch (e) {}
        }
        if (typeof res.wakeLeadMin === 'number') {
            try { localStorage.setItem(QUEUE_WAKE_LEAD_STORAGE_KEY, String(res.wakeLeadMin)); } catch (e) {}
        }
        if (typeof res.smartDelaySleep === 'boolean') {
            try { localStorage.setItem(QUEUE_SMART_DELAY_STORAGE_KEY, res.smartDelaySleep ? 'true' : 'false'); } catch (e) {}
        }
        window._dutyQueueNextWakeAtMs = Number(res.nextWakeAtMs) || 0;
        window.syncQueuePrefsUi();

        // Jeśli natywny DutyWakeReceiver automatycznie wybudził i uruchomił kolejny pociąg w tle -> przejmij go cicho w UI!
        if (res.lastAutoStartedJson && typeof res.lastAutoStartedJson === 'string' && res.lastAutoStartedJson.trim()) {
            try {
                const autoDuty = JSON.parse(res.lastAutoStartedJson);
                if (typeof native.clearLastAutoStartedNative === 'function') {
                    await native.clearLastAutoStartedNative();
                }
                if (typeof native.clearCompletedDutyFlag === 'function') {
                    await native.clearCompletedDutyFlag();
                }
                if (autoDuty && autoDuty.trainNumber) {
                    const cur = window.getActiveDuty();
                    if (!cur || cur.trainKey !== autoDuty.trainKey) {
                        await window.activateDutyFromQueueItem(autoDuty, false);
                        return;
                    }
                }
            } catch (e) {}
        }
    } catch (e) {}
    window.renderDutyQueuePanel();
};

window.checkForegroundHybridDutyCompletion = (liveStations, delayData) => {
    const duty = window.getActiveDuty();
    if (!duty || !duty.toStation) return;
    // Zapobiegaj natychmiastowemu wyłączeniu w ciągu pierwszych 20 s od startu
    if (duty.startedAt && (Date.now() - duty.startedAt < 20000)) return;
    if (String(window._currentActiveTrainNumber || '').trim() !== String(duty.trainNum || '').trim()) return;

    // Gdy w aplikacji Android pracuje natywny StationTrackingService, to jego precyzyjna maszyna stanów
    // (bufor 75 s po wjeździe <= 500 m + PLK / 90 s po completed / 6 min po samym przyjeździe PLK) steruje zakończeniem,
    // dzięki czemu odświeżenie widoku nigdy nie utnie gongu 500 m na semaforze wjazdowym przed peronem!
    const native = window.StacjaNative || window.AkbNative;
    let nativeGpsRunning = false;
    try {
        nativeGpsRunning = Boolean(native && native.isNative && sessionStorage.getItem('AKB_NATIVE_GPS_ACTIVE') === '1');
    } catch (e) {}
    if (nativeGpsRunning) return;

    const targetCanon = window.normalizeCanonicalStationName(duty.toStation);

    // VETO GPS: jeśli mamy świeżą pozycję GPS (< 3 min) i pociąg znajduje się > 3.0 km przed stacją DO,
    // NIE kończymy obsługi przedwcześnie na podstawie samego opóźnienia/statusu PLK!
    let gpsDistToEndKm = null;
    if (window._lastTrainGpsFix && (Date.now() - window._lastTrainGpsFix.time) < 3 * 60 * 1000) {
        const endDict = window.findStationInDictFast(duty.toStation, null);
        if (endDict) {
            const eLat = endDict.lokalizacja_gps ? (endDict.lokalizacja_gps.latitude !== undefined ? endDict.lokalizacja_gps.latitude : endDict.lokalizacja_gps._lat) : endDict.lat;
            const eLng = endDict.lokalizacja_gps ? (endDict.lokalizacja_gps.longitude !== undefined ? endDict.lokalizacja_gps.longitude : endDict.lokalizacja_gps._long) : endDict.lng;
            if (typeof eLat === 'number' && typeof eLng === 'number' && !isNaN(eLat) && !isNaN(eLng)) {
                gpsDistToEndKm = getDistance(window._lastTrainGpsFix.lat, window._lastTrainGpsFix.lng, eLat, eLng);
            }
        }
    }
    if (gpsDistToEndKm !== null && gpsDistToEndKm > 3.0) {
        return;
    }

    const stLower = String((delayData && delayData.status) || '').toLowerCase();
    const matched = Array.isArray(liveStations)
        ? liveStations.find(st => {
            if (!st) return false;
            const nm = window.normalizeCanonicalStationName(st.stationName || st.name || st.n || '');
            return Boolean(nm && nm === targetCanon);
        })
        : null;

    // KRYTYCZNE: PLK wypełnia actualArrival (aa) i actualDeparture (ad) również PROGNOZAMI dla przyszłych stacji!
    // Wyłącznie isConfirmed === true (cf == 1) oznacza faktyczne odhaczenie stacji w wykonaniu pociągu.
    const isEndConfirmed = Boolean(matched && matched.isConfirmed === true);
    const nowMs = Date.now();

    if (!matched || !isEndConfirmed) {
        if (duty.toStationIsTerminal && (stLower === 'completed' || stLower === 'finished' || stLower === 'terminated')) {
            if (gpsDistToEndKm !== null && gpsDistToEndKm <= 0.6) {
                if (!window._fgDutyEndArrDetectedAt || window._fgDutyEndArrDetectedAt.key !== duty.trainKey) {
                    window._fgDutyEndArrDetectedAt = { key: duty.trainKey, ts: nowMs };
                } else if (nowMs - window._fgDutyEndArrDetectedAt.ts >= 75000) {
                    window.handleDutyAutoCompleted('plk_completed', duty.toStation);
                }
            }
        }
        return;
    }

    const hasConfirmedDep = Boolean(matched.actualDeparture || matched.ad);
    const depMs = hasConfirmedDep ? Date.parse(matched.actualDeparture || matched.ad) : NaN;
    const depNotInFuture = isNaN(depMs) || depMs <= (nowMs + 5 * 60 * 1000);

    if (!duty.toStationIsTerminal && hasConfirmedDep && depNotInFuture) {
        window.handleDutyAutoCompleted('plk_departure', duty.toStation);
        return;
    }

    const hasConfirmedArr = Boolean(matched.actualArrival || matched.aa);
    const arrMs = hasConfirmedArr ? Date.parse(matched.actualArrival || matched.aa) : NaN;
    const arrNotInFuture = isNaN(arrMs) || arrMs <= (nowMs + 5 * 60 * 1000);
    if (duty.toStationIsTerminal && hasConfirmedArr && arrNotInFuture) {
        if (!window._fgDutyEndArrDetectedAt || window._fgDutyEndArrDetectedAt.key !== duty.trainKey) {
            window._fgDutyEndArrDetectedAt = { key: duty.trainKey, ts: nowMs };
        }
        const requiredGraceMs = (gpsDistToEndKm !== null && gpsDistToEndKm <= 0.6) ? 75000 : 240000;
        const elapsedFromPlkMs = !isNaN(arrMs) ? (nowMs - arrMs) : 0;
        const elapsedFromDetectMs = nowMs - window._fgDutyEndArrDetectedAt.ts;
        if (Math.max(elapsedFromPlkMs, elapsedFromDetectMs) >= requiredGraceMs) {
            window.handleDutyAutoCompleted('plk_arrival', duty.toStation);
        }
    }
};

window.toggleMenu = () => {
    window.updateStats();
    window.updateContactLink();
    if (typeof window.syncRouteDelayDisplayModeUI === 'function') window.syncRouteDelayDisplayModeUI();
    if (typeof window.updateStationAlertsMenuButton === 'function') window.updateStationAlertsMenuButton();
    if (typeof window.refreshPermissionsReadinessUi === 'function') window.refreshPermissionsReadinessUi(false);
    document.getElementById('menuOverlay').classList.toggle('active');
};

window.switchMode = (mode, options = {}) => {
    const skipSearch = Boolean(options && options.skipSearch);
    const resolvedMode = (mode === 'recent') ? 'recent' : 'train';
    currentMode = resolvedMode;
    localStorage.setItem('AKB_LAST_MODE', resolvedMode);

    const tabTrain = document.getElementById('tabTrain');
    const tabRecent = document.getElementById('tabRecent');
    if (tabTrain) tabTrain.classList.remove('active');
    if (tabRecent) tabRecent.classList.remove('active');

    const searchTrainBox = document.getElementById('searchTrainBox');
    const searchRecentBox = document.getElementById('searchRecentBox');
    if (searchTrainBox) searchTrainBox.style.display = 'none';
    if (searchRecentBox) searchRecentBox.style.display = 'none';

    const activeDuty = window.getActiveDuty();
    if (!activeDuty) {
        document.getElementById('detailsList').style.display = 'none';
        document.getElementById('mainStatusBox').style.display = 'none';
        document.getElementById('detailsList').innerHTML = '';
        if (typeof window.hideStickyTrainHeader === 'function') window.hideStickyTrainHeader();
    }
    if (typeof window.hideAllSearchSuggestions === 'function') window.hideAllSearchSuggestions();

    const fabContainer = document.getElementById('trainFabContainer');

    if (resolvedMode === 'train') {
        if (tabTrain) tabTrain.classList.add('active');
        if (searchTrainBox) searchTrainBox.style.display = 'block';
        if (fabContainer) fabContainer.style.display = document.querySelector('.train-route-table') ? 'flex' : 'none';
        if (typeof window.updateTrainSyncBanner === 'function') window.updateTrainSyncBanner();
        if (!skipSearch) window.triggerSearch();
    } else if (resolvedMode === 'recent') {
        if (tabRecent) tabRecent.classList.add('active');
        if (searchRecentBox) searchRecentBox.style.display = 'block';
        if (fabContainer) fabContainer.style.display = 'none';
        window.renderRecentView();
    }
};

window.switchStationMode = (mode, options = {}) => {
    const skipSearch = Boolean(options && options.skipSearch);
    currentStationMode = mode;
    localStorage.setItem('AKB_LAST_STATION_MODE', mode);
    const subList = document.getElementById('subTabList');
    const subSearch = document.getElementById('subTabSearch');
    const subEpa = document.getElementById('subTabEpa');
    const listCont = document.getElementById('stationListContainer');
    const searchCont = document.getElementById('stationSearchContainer');
    const epaCont = document.getElementById('stationEpaContainer');

    if (subList) subList.classList.toggle('active', mode === 'list');
    if (subSearch) subSearch.classList.toggle('active', mode === 'search');
    if (subEpa) subEpa.classList.toggle('active', mode === 'epa');
    
    if (listCont) listCont.style.display = mode === 'list' ? 'block' : 'none';
    if (searchCont) searchCont.style.display = mode === 'search' ? 'block' : 'none';
    if (epaCont) epaCont.style.display = mode === 'epa' ? 'block' : 'none';
    if (typeof window.hideAllSearchSuggestions === 'function') window.hideAllSearchSuggestions();
    if (!skipSearch) window.triggerSearch();
};

window.switchTrainMode = (mode, options = {}) => {
    const skipSearch = Boolean(options && options.skipSearch);
    currentTrainMode = mode;
    localStorage.setItem('AKB_LAST_TRAIN_MODE', mode);
    document.getElementById('subTabTrainNumber').classList.toggle('active', mode === 'number');
    document.getElementById('subTabTrainName').classList.toggle('active', mode === 'name');
    
    document.getElementById('trainNumberContainer').style.display = mode === 'number' ? 'block' : 'none';
    document.getElementById('trainNameContainer').style.display = mode === 'name' ? 'block' : 'none';
    
    if (typeof window.hideAllSearchSuggestions === 'function') window.hideAllSearchSuggestions();
    if (!skipSearch) window.triggerSearch();
};

window.switchRecentMode = (mode) => {
    currentRecentMode = mode;
    localStorage.setItem('AKB_LAST_RECENT_MODE', mode);
    
    const subStation = document.getElementById('subTabRecentStation');
    const subTrain = document.getElementById('subTabRecentTrain');
    const stContainer = document.getElementById('recentStationsContainer');
    const trContainer = document.getElementById('recentTrainsContainer');
    const titleEl = document.getElementById('recentSectionTitle');
    
    if (subStation) {
        subStation.classList.toggle('active', mode === 'station');
        subStation.setAttribute('aria-selected', mode === 'station' ? 'true' : 'false');
    }
    if (subTrain) {
        subTrain.classList.toggle('active', mode === 'train');
        subTrain.setAttribute('aria-selected', mode === 'train' ? 'true' : 'false');
    }
    if (stContainer) stContainer.style.display = mode === 'station' ? 'block' : 'none';
    if (trContainer) trContainer.style.display = mode === 'train' ? 'block' : 'none';
    if (titleEl) titleEl.innerText = mode === 'station' ? 'Ulubione i ostatnie stacje' : 'Ulubione i ostatnie pociągi';
    
    window.renderRecentView();
};

function _readJsonArrayStorage(key) {
    try {
        const parsed = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

window.getFavoriteStations = () => {
    return _readJsonArrayStorage(FAVORITE_STATIONS_KEY)
        .map(item => (typeof item === 'string' ? item : (item && item.nazwa ? item.nazwa : '')).trim())
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'pl', { numeric: true, sensitivity: 'base' }));
};

window.isFavoriteStation = (stationName) => {
    const clean = String(stationName || '').trim().toUpperCase();
    if (!clean) return false;
    return window.getFavoriteStations().some(s => s.toUpperCase() === clean);
};

window.getFavoriteTrains = () => {
    return _readJsonArrayStorage(FAVORITE_TRAINS_KEY)
        .filter(t => t && (t.numer || typeof t === 'string'))
        .map(t => typeof t === 'string'
            ? { numer: String(t).trim(), nazwa: '', relacja: '' }
            : { numer: String(t.numer || '').trim(), nazwa: String(t.nazwa || '').trim(), relacja: String(t.relacja || '').trim() })
        .filter(t => t.numer)
        .sort((a, b) => a.numer.localeCompare(b.numer, 'pl', { numeric: true, sensitivity: 'base' }));
};

window.isFavoriteTrain = (numer) => {
    const clean = String(numer || '').trim();
    if (!clean) return false;
    return window.getFavoriteTrains().some(t => t.numer === clean);
};

window.syncFavoriteButtonsUI = () => {
    document.querySelectorAll('.js-fav-station-btn[data-stacja]').forEach(btn => {
        const st = btn.dataset.stacja || '';
        const isFav = window.isFavoriteStation(st);
        btn.classList.toggle('is-favorite', isFav);
        const iconEl = btn.querySelector('.material-symbols-outlined');
        if (iconEl) iconEl.innerText = isFav ? 'star' : 'star_outline';
        const labelEl = btn.querySelector('.fav-btn-label');
        if (labelEl) labelEl.innerText = isFav ? 'W ulubionych' : 'Ulubiona';
        btn.title = isFav ? 'Usuń stację z ulubionych' : 'Dodaj stację do ulubionych';
    });
    document.querySelectorAll('.js-fav-train-btn[data-numer]').forEach(btn => {
        const nr = btn.dataset.numer || '';
        const isFav = window.isFavoriteTrain(nr);
        btn.classList.toggle('is-favorite', isFav);
        const iconEl = btn.querySelector('.material-symbols-outlined');
        if (iconEl) iconEl.innerText = isFav ? 'star' : 'star_outline';
        const labelEl = btn.querySelector('.fav-btn-label');
        if (labelEl) labelEl.innerText = isFav ? 'W ulubionych' : 'Ulubiony';
        btn.title = isFav ? 'Usuń pociąg z ulubionych' : 'Dodaj pociąg do ulubionych';
    });
};

window.toggleFavoriteStation = (stationName) => {
    const cleanName = String(stationName || '').trim();
    if (!cleanName) return;
    const list = window.getFavoriteStations();
    const upper = cleanName.toUpperCase();
    const exists = list.some(s => s.toUpperCase() === upper);
    const updated = exists ? list.filter(s => s.toUpperCase() !== upper) : [cleanName, ...list];
    try {
        localStorage.setItem(FAVORITE_STATIONS_KEY, JSON.stringify(updated));
    } catch (e) {
        console.warn('Błąd zapisu ulubionej stacji:', e);
    }
    window.syncFavoriteButtonsUI();
    if (currentMode === 'recent') window.renderRecentView();
    else if (currentMode === 'station' && !window._currentStationKasy) wyswietlWidok();
};

window.removeFavoriteStation = (stationName) => {
    const cleanName = String(stationName || '').trim();
    if (!cleanName) return;
    const upper = cleanName.toUpperCase();
    const updated = window.getFavoriteStations().filter(s => s.toUpperCase() !== upper);
    try {
        localStorage.setItem(FAVORITE_STATIONS_KEY, JSON.stringify(updated));
    } catch (e) {}
    window.syncFavoriteButtonsUI();
    window.renderRecentView();
    if (currentMode === 'station' && !window._currentStationKasy) wyswietlWidok();
};

window.toggleFavoriteTrain = (numer, nazwa = '', relacja = '') => {
    const cleanNum = String(numer || '').trim();
    if (!cleanNum) return;
    const list = window.getFavoriteTrains();
    const exists = list.some(t => t.numer === cleanNum);
    const updated = exists
        ? list.filter(t => t.numer !== cleanNum)
        : [{ numer: cleanNum, nazwa: String(nazwa || '').trim(), relacja: String(relacja || '').trim() }, ...list];
    try {
        localStorage.setItem(FAVORITE_TRAINS_KEY, JSON.stringify(updated));
    } catch (e) {
        console.warn('Błąd zapisu ulubionego pociągu:', e);
    }
    window.syncFavoriteButtonsUI();
    if (currentMode === 'recent') window.renderRecentView();
};

window.removeFavoriteTrain = (numer) => {
    const cleanNum = String(numer || '').trim();
    if (!cleanNum) return;
    const updated = window.getFavoriteTrains().filter(t => t.numer !== cleanNum);
    try {
        localStorage.setItem(FAVORITE_TRAINS_KEY, JSON.stringify(updated));
    } catch (e) {}
    window.syncFavoriteButtonsUI();
    window.renderRecentView();
};

window.addRecentStation = (stationName) => {
    if (!stationName || typeof stationName !== 'string') return;
    const cleanName = stationName.trim();
    if (cleanName.length < 2) return;
    try {
        let list = _readJsonArrayStorage(RECENT_STATIONS_KEY);
        list = list.filter(item => {
            const n = typeof item === 'string' ? item : (item && item.nazwa ? item.nazwa : '');
            return n && n.toUpperCase() !== cleanName.toUpperCase();
        });
        list.unshift(cleanName);
        if (list.length > MAX_RECENT_ITEMS) list = list.slice(0, MAX_RECENT_ITEMS);
        localStorage.setItem(RECENT_STATIONS_KEY, JSON.stringify(list));
    } catch(e) {
        console.warn('Błąd zapisu ostatniej stacji:', e);
    }
};

function _clearSavedStationSearchFields(matchStationName = null) {
    const sel = document.getElementById('stationSelect');
    const inp = document.getElementById('stationInput');
    const epa = document.getElementById('stationEpaInput');
    const targetUpper = matchStationName ? String(matchStationName).trim().toUpperCase() : null;

    if (!targetUpper) {
        if (sel) sel.value = '';
        if (inp) inp.value = '';
        if (epa) epa.value = '';
        localStorage.removeItem('AKB_LAST_STATION_LIST');
        localStorage.removeItem('AKB_LAST_STATION_SEARCH');
        localStorage.removeItem('AKB_LAST_STATION_EPA');
        localStorage.removeItem(LAST_STATION_ACTIVE_KEY);
        window._currentStationKasy = null;
        return;
    }

    if (sel && String(sel.value || '').trim().toUpperCase() === targetUpper) {
        sel.value = '';
        localStorage.removeItem('AKB_LAST_STATION_LIST');
    }
    if (inp && String(inp.value || '').trim().toUpperCase() === targetUpper) {
        inp.value = '';
        localStorage.removeItem('AKB_LAST_STATION_SEARCH');
    }
    if (epa && epa.value) {
        const epaVal = String(epa.value).trim();
        const matchesEpa = (bazaDanych || []).some(k =>
            k && k.stacja && String(k.stacja).trim().toUpperCase() === targetUpper &&
            k.epa !== undefined && k.epa !== null && String(k.epa).trim() === epaVal
        );
        if (matchesEpa) {
            epa.value = '';
            localStorage.removeItem('AKB_LAST_STATION_EPA');
        }
    }
}

function _clearSavedTrainSearchFields(matchTrainNum = null) {
    const trNumInp = document.getElementById('trainInput');
    const trNameInp = document.getElementById('trainNameInput');
    const targetNum = matchTrainNum ? String(matchTrainNum).trim() : null;

    if (!targetNum) {
        if (trNumInp) trNumInp.value = '';
        if (trNameInp) trNameInp.value = '';
        localStorage.removeItem('AKB_LAST_TRAIN_NUM');
        localStorage.removeItem('AKB_LAST_TRAIN_NAME');
        localStorage.removeItem(LAST_TRAIN_ACTIVE_KEY);
        window.lastSearchedTrainNum = '';
        window.lastSearchedTrainName = '';
        window.forceExactTrainMatch = false;
        window._trainDepartureDateMode = 'auto';
        window._currentActiveTrainNumber = null;
        window._currentTrainLiveDelay = null;
        window._currentTrainBestMatch = null;
        return;
    }

    if (trNumInp && trNumInp.value) {
        const raw = String(trNumInp.value).trim();
        const parsedNum = raw.includes(' | ') ? raw.split(' | ')[0].trim() : raw;
        if (parsedNum === targetNum) {
            trNumInp.value = '';
            localStorage.removeItem('AKB_LAST_TRAIN_NUM');
            window.lastSearchedTrainNum = '';
            window.forceExactTrainMatch = false;
            window._trainDepartureDateMode = 'auto';
        }
    }
    if (trNameInp && trNameInp.value) {
        const nameUpper = String(trNameInp.value).trim().toUpperCase();
        const matchesName = (bazaPociagow || []).some(p =>
            p && String(p.numer).trim() === targetNum && p.nazwa && String(p.nazwa).trim().toUpperCase() === nameUpper
        );
        if (matchesName) {
            trNameInp.value = '';
            localStorage.removeItem('AKB_LAST_TRAIN_NAME');
            window.lastSearchedTrainName = '';
            window._trainDepartureDateMode = 'auto';
        }
    }
}

window.removeRecentStation = (stationName) => {
    const cleanName = String(stationName || '').trim().toUpperCase();
    if (!cleanName) return;
    try {
        const list = _readJsonArrayStorage(RECENT_STATIONS_KEY).filter(item => {
            const n = typeof item === 'string' ? item : (item && item.nazwa ? item.nazwa : '');
            return n && n.trim().toUpperCase() !== cleanName;
        });
        localStorage.setItem(RECENT_STATIONS_KEY, JSON.stringify(list));
    } catch (e) {}
    _clearSavedStationSearchFields(stationName);
    window.renderRecentView();
    if (currentMode === 'station' && !window._currentStationKasy) wyswietlWidok();
};

window.addRecentTrain = (trainObj) => {
    if (!trainObj || !trainObj.numer) return;
    const cleanNum = String(trainObj.numer).trim();
    if (!cleanNum) return;
    try {
        let list = _readJsonArrayStorage(RECENT_TRAINS_KEY);
        list = list.filter(item => {
            const num = typeof item === 'object' && item ? item.numer : item;
            return String(num).trim() !== cleanNum;
        });
        list.unshift({
            numer: cleanNum,
            nazwa: String(trainObj.nazwa || '').trim(),
            relacja: String(trainObj.relacja || '').trim()
        });
        if (list.length > MAX_RECENT_ITEMS) list = list.slice(0, MAX_RECENT_ITEMS);
        localStorage.setItem(RECENT_TRAINS_KEY, JSON.stringify(list));
    } catch(e) {
        console.warn('Błąd zapisu ostatniego pociągu:', e);
    }
};

window.removeRecentTrain = (numer) => {
    const cleanNum = String(numer || '').trim();
    if (!cleanNum) return;
    try {
        const list = _readJsonArrayStorage(RECENT_TRAINS_KEY).filter(item => {
            const num = typeof item === 'object' && item ? item.numer : item;
            return String(num || '').trim() !== cleanNum;
        });
        localStorage.setItem(RECENT_TRAINS_KEY, JSON.stringify(list));
    } catch (e) {}
    _clearSavedTrainSearchFields(cleanNum);
    window.renderRecentView();
};

window.clearRecentHistory = () => {
    const isStation = currentRecentMode === 'station';
    const msg = isStation 
        ? 'Czy na pewno chcesz wyczyścić historię ostatnich stacji i zapamiętane pola wyszukiwania stacji? (Ulubione pozostaną zachowane)' 
        : 'Czy na pewno chcesz wyczyścić historię ostatnich pociągów i zapamiętane pola wyszukiwania pociągów? (Ulubione pozostaną zachowane)';
    if (confirm(msg)) {
        if (isStation) {
            localStorage.removeItem(RECENT_STATIONS_KEY);
            _clearSavedStationSearchFields();
        } else {
            localStorage.removeItem(RECENT_TRAINS_KEY);
            _clearSavedTrainSearchFields();
        }
        window.renderRecentView();
    }
};

function buildRecentStationsCardsHtml() {
    const favStations = window.getFavoriteStations();
    const favStationSet = new Set(favStations.map(s => s.toUpperCase()));
    const recentStationsRaw = _readJsonArrayStorage(RECENT_STATIONS_KEY)
        .map(item => (typeof item === 'string' ? item : (item && item.nazwa ? item.nazwa : '')).trim())
        .filter(name => name && !favStationSet.has(name.toUpperCase()));

    if (favStations.length === 0 && recentStationsRaw.length === 0) {
        return { hasItems: false, html: '' };
    }

    let stHtml = '\x3Cdiv style="display:flex; flex-direction:column; gap:8px;"\x3E';
    if (favStations.length > 0) {
        stHtml += '\x3Cdiv class="recent-subsection-title is-favorite"\x3E\x3Cspan class="material-symbols-outlined"\x3Estar\x3C/span\x3E Ulubione stacje\x3C/div\x3E';
        favStations.forEach(name => {
            const escName = escapeHTML(name);
            stHtml +=
                '\x3Cdiv class="card glass-panel recent-item-card favorite-item-card" data-stacja="' + escName + '" onclick="window.jumpToStation(this.dataset.stacja)"\x3E' +
                    '\x3Cdiv style="display:flex; align-items:center; gap:12px; min-width:0; flex:1;"\x3E' +
                        '\x3Cdiv class="recent-icon-wrapper favorite-icon"\x3E' +
                            '\x3Cspan class="material-symbols-outlined"\x3Estar\x3C/span\x3E' +
                        '\x3C/div\x3E' +
                        '\x3Cdiv class="recent-item-body"\x3E' +
                            '\x3Cdiv class="recent-item-title"\x3E' + escName + '\x3C/div\x3E' +
                        '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="recent-actions-group"\x3E' +
                        '\x3Cbutton type="button" class="recent-action-btn delete-btn" data-stacja="' + escName + '" onclick="event.stopPropagation(); window.removeFavoriteStation(this.dataset.stacja)" title="Usuń z ulubionych" aria-label="Usuń stację z ulubionych"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
                        '\x3C/button\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E';
        });
    }
    if (recentStationsRaw.length > 0) {
        stHtml += '\x3Cdiv class="recent-subsection-title"' + (favStations.length > 0 ? ' style="margin-top:6px;"' : '') + '\x3E\x3Cspan class="material-symbols-outlined"\x3Ehistory\x3C/span\x3E Ostatnio używane\x3C/div\x3E';
        recentStationsRaw.forEach(name => {
            const escName = escapeHTML(name);
            stHtml +=
                '\x3Cdiv class="card glass-panel recent-item-card" data-stacja="' + escName + '" onclick="window.jumpToStation(this.dataset.stacja)"\x3E' +
                    '\x3Cdiv style="display:flex; align-items:center; gap:12px; min-width:0; flex:1;"\x3E' +
                        '\x3Cdiv class="recent-icon-wrapper"\x3E' +
                            '\x3Cspan class="material-symbols-outlined"\x3Estorefront\x3C/span\x3E' +
                        '\x3C/div\x3E' +
                        '\x3Cdiv class="recent-item-body"\x3E' +
                            '\x3Cdiv class="recent-item-title"\x3E' + escName + '\x3C/div\x3E' +
                        '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="recent-actions-group"\x3E' +
                        '\x3Cbutton type="button" class="recent-action-btn delete-btn" data-stacja="' + escName + '" onclick="event.stopPropagation(); window.removeRecentStation(this.dataset.stacja)" title="Usuń z ostatnich" aria-label="Usuń stację z ostatnich"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
                        '\x3C/button\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E';
        });
    }
    stHtml += '\x3C/div\x3E';
    return { hasItems: true, html: stHtml };
}

window.renderRecentView = () => {
    const trContainer = document.getElementById('recentTrainsContainer');
    if (!trContainer) return;

    const favTrains = window.getFavoriteTrains();
    const favTrainSet = new Set(favTrains.map(t => t.numer));
    const recentTrainsRaw = _readJsonArrayStorage(RECENT_TRAINS_KEY)
        .filter(t => t && t.numer && !favTrainSet.has(String(t.numer).trim()));
    
    if (favTrains.length === 0 && recentTrainsRaw.length === 0) {
        trContainer.innerHTML = 
            '\x3Cdiv class="recent-empty-state"\x3E' +
                '\x3Cspan class="material-symbols-outlined" style="font-size:2.8rem; color:var(--text-muted); opacity:0.6; margin-bottom:8px;"\x3Edirections_transit\x3C/span\x3E' +
                '\x3Cdiv style="font-weight:700; color:var(--text); font-size:1rem; margin-bottom:4px;"\x3EBrak ulubionych i ostatnich pociągów\x3C/div\x3E' +
                '\x3Cdiv style="font-size:0.85rem; color:var(--text-muted); max-width:280px; margin:0 auto; line-height:1.4;"\x3EWyszukaj pociąg w zakładce Wybierz pociąg lub dodaj go gwiazdką do ulubionych.\x3C/div\x3E' +
            '\x3C/div\x3E';
    } else {
        let trHtml = '\x3Cdiv style="display:flex; flex-direction:column; gap:8px;"\x3E';
        const buildTrainCardHtml = (t, isFav) => {
            const num = t && t.numer ? String(t.numer).trim() : '';
            if (!num) return '';
            const escNum = escapeHTML(num);
            const nazwa = t && t.nazwa ? escapeHTML(t.nazwa) : '';
            const relacja = t && t.relacja ? escapeHTML(t.relacja) : '';
            const resBadge = window.getTrainReservationBadgeHTML(num, new Date());
            const catCode = (t && t.kategoria) ? String(t.kategoria).trim() : (typeof window.getTrainCategoryForNumber === 'function' ? window.getTrainCategoryForNumber(num) : '');
            const catBadge = (catCode && typeof window.getTrainCategoryBadgeHTML === 'function') ? window.getTrainCategoryBadgeHTML(catCode, 'is-compact') : '';
            const titleText = (catBadge ? (catBadge + ' ') : '') + (nazwa
                ? (escNum + ' \u2022 ' + nazwa + (resBadge ? (' ' + resBadge) : ''))
                : (escNum + (resBadge ? (' ' + resBadge) : '')));
            const cardCls = isFav ? 'card glass-panel recent-item-card favorite-item-card' : 'card glass-panel recent-item-card';
            const iconCls = isFav ? 'recent-icon-wrapper favorite-icon' : 'recent-icon-wrapper';
            const iconName = isFav ? 'star' : 'directions_transit';
            const removeFn = isFav ? 'window.removeFavoriteTrain(this.dataset.numer)' : 'window.removeRecentTrain(this.dataset.numer)';
            const removeTitle = isFav ? 'Usuń z ulubionych' : 'Usuń z ostatnich';

            return '\x3Cdiv class="' + cardCls + '" data-numer="' + escNum + '" onclick="window.selectTrainByNumber(this.dataset.numer)"\x3E' +
                '\x3Cdiv style="display:flex; align-items:center; gap:12px; min-width:0; flex:1;"\x3E' +
                    '\x3Cdiv class="' + iconCls + '"\x3E' +
                        '\x3Cspan class="material-symbols-outlined"\x3E' + iconName + '\x3C/span\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="recent-item-body"\x3E' +
                        '\x3Cdiv class="recent-item-title"\x3E' + titleText + '\x3C/div\x3E' +
                        (relacja ? ('\x3Cdiv class="recent-item-subtitle"\x3E' + relacja + '\x3C/div\x3E') : '') +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="recent-actions-group"\x3E' +
                    '\x3Cbutton type="button" class="recent-action-btn delete-btn" data-numer="' + escNum + '" onclick="event.stopPropagation(); ' + removeFn + '" title="' + removeTitle + '" aria-label="' + removeTitle + '"\x3E' +
                        '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
                    '\x3C/button\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E';
        };

        if (favTrains.length > 0) {
            trHtml += '\x3Cdiv class="recent-subsection-title is-favorite"\x3E\x3Cspan class="material-symbols-outlined"\x3Estar\x3C/span\x3E Ulubione pociągi\x3C/div\x3E';
            favTrains.forEach(t => { trHtml += buildTrainCardHtml(t, true); });
        }
        if (recentTrainsRaw.length > 0) {
            if (favTrains.length > 0) {
                trHtml += '\x3Cdiv class="recent-subsection-title" style="margin-top:6px;"\x3E\x3Cspan class="material-symbols-outlined"\x3Ehistory\x3C/span\x3E Ostatnio używane\x3C/div\x3E';
            }
            recentTrainsRaw.forEach(t => { trHtml += buildTrainCardHtml(t, false); });
        }
        trHtml += '\x3C/div\x3E';
        trContainer.innerHTML = trHtml;
    }

    const clearBtn = document.getElementById('btnClearRecentHistory');
    if (clearBtn) {
        const hasAnyRecent = _readJsonArrayStorage(RECENT_TRAINS_KEY).length > 0 || Boolean(
            (document.getElementById('trainInput') && document.getElementById('trainInput').value) ||
            (document.getElementById('trainNameInput') && document.getElementById('trainNameInput').value)
        );
        clearBtn.style.visibility = hasAnyRecent ? 'visible' : 'hidden';
    }
};

window.selectTrainByNumber = (numerPociagu) => {
    const cleanNum = String(numerPociagu || '').trim();
    if (!cleanNum) return;
    if (typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
    window._trainDepartureDateMode = 'auto';
    window._autoSwitchedActiveRunKey = null;

    const trainInput = document.getElementById('trainInput');
    if (trainInput) trainInput.value = cleanNum;
    window.lastSearchedTrainNum = cleanNum;
    const trainNameInput = document.getElementById('trainNameInput');
    window.lastSearchedTrainName = trainNameInput ? trainNameInput.value : '';
    window.forceExactTrainMatch = true;

    window.switchTrainMode('number', { skipSearch: true });
    window.touchSearchActivity('train');
    window.switchMode('train', { skipExpire: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.jumpToStation = (stationName) => {
    const cleanName = String(stationName || '').trim();
    if (!cleanName) return;
    // W Stacja Alert brak widoku kas biletowych — kliknięcie stacji otwiera zgłoszenie kanałów radiowych, jeśli użytkownik zechce je zaktualizować
    const dictHit = window.findStationInDictFast(cleanName, null);
    if (dictHit && typeof window.openRadioReportModal === 'function') {
        window.openRadioReportModal(cleanName, dictHit.epa || '');
    }
};

// ZARZĄDZANIE STANEM WYSZUKIWANIA
window.clearSearch = (inputId) => {
    const el = document.getElementById(inputId);
    if (el) el.value = ''; 
    
    if (typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
    if (typeof window.hideAllSearchSuggestions === 'function') window.hideAllSearchSuggestions();
    window.forceExactTrainMatch = false; 
    window._trainDepartureDateMode = 'auto';
    window._autoSwitchedActiveRunKey = null;
    
    document.getElementById('detailsList').innerHTML = '';
    document.getElementById('detailsList').style.display = 'none';
    document.getElementById('mainStatusBox').style.display = 'none';
    if (typeof window.hideStickyTrainHeader === 'function') window.hideStickyTrainHeader();
    
    const fabContainer = document.getElementById('trainFabContainer');
    if(fabContainer) fabContainer.style.display = 'none';
    
    window.triggerSearch(); 
};

const SEARCH_ABANDON_TTL_KEY = 'AKB_SEARCH_ABANDON_TTL_MIN';
const SEARCH_ABANDON_TTL_DEFAULT_MIN = 60;
const SEARCH_ABANDON_TTL_ALLOWED_MINS = [0, 30, 60, 90];
const LAST_STATION_ACTIVE_KEY = 'AKB_LAST_STATION_ACTIVE_AT';
const LAST_TRAIN_ACTIVE_KEY = 'AKB_LAST_TRAIN_ACTIVE_AT';
let _isRestoringLastState = false;
let _lastPassiveActivityTouchMs = 0;

window.getSearchAbandonTtlMinutes = () => {
    try {
        const raw = localStorage.getItem(SEARCH_ABANDON_TTL_KEY);
        if (raw !== null && raw !== '') {
            const parsed = parseInt(raw, 10);
            if (!isNaN(parsed) && SEARCH_ABANDON_TTL_ALLOWED_MINS.includes(parsed)) {
                return parsed;
            }
        }
    } catch (e) {}
    return SEARCH_ABANDON_TTL_DEFAULT_MIN;
};

function _getSearchAbandonTtlMs() {
    const mins = window.getSearchAbandonTtlMinutes();
    return mins > 0 ? (mins * 60 * 1000) : null;
}

window.syncSearchAbandonTtlUI = () => {
    const mins = window.getSearchAbandonTtlMinutes();
    const ctrl = document.getElementById('menuAbandonTtlControl');
    if (ctrl) {
        ctrl.querySelectorAll('.menu-seg-btn[data-ttl-min]').forEach((btn) => {
            const val = parseInt(btn.dataset.ttlMin || '', 10);
            const isActive = (val === mins);
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    }
    const hint = document.getElementById('menuAbandonTtlHint');
    if (hint) {
        hint.textContent = mins === 0
            ? 'Wybrana stacja lub pociąg pozostają ustawione bez automatycznego czyszczenia.'
            : ('Czyści wybraną stację lub pociąg po ' + mins + ' min bezczynności (aktywny GPS wstrzymuje odliczanie).');
    }
};

window.setSearchAbandonTtlMinutes = (rawMinutes, options = {}) => {
    const parsed = parseInt(String(rawMinutes !== undefined ? rawMinutes : ''), 10);
    const mins = (!isNaN(parsed) && SEARCH_ABANDON_TTL_ALLOWED_MINS.includes(parsed))
        ? parsed
        : SEARCH_ABANDON_TTL_DEFAULT_MIN;
    try {
        localStorage.setItem(SEARCH_ABANDON_TTL_KEY, String(mins));
    } catch (e) {}
    if (!(options && options.skipActivityTouch)) {
        window.touchSearchActivity('station');
        window.touchSearchActivity('train');
    }
    window.syncSearchAbandonTtlUI();
};

function _hasAnyStationSearchValue() {
    const sel = document.getElementById('stationSelect');
    const inp = document.getElementById('stationInput');
    const epa = document.getElementById('stationEpaInput');
    const domHas = Boolean(
        (sel && String(sel.value || '').trim()) ||
        (inp && String(inp.value || '').trim()) ||
        (epa && String(epa.value || '').trim())
    );
    if (domHas) return true;
    try {
        return Boolean(
            String(localStorage.getItem('AKB_LAST_STATION_LIST') || '').trim() ||
            String(localStorage.getItem('AKB_LAST_STATION_SEARCH') || '').trim() ||
            String(localStorage.getItem('AKB_LAST_STATION_EPA') || '').trim()
        );
    } catch (e) {
        return false;
    }
}

function _hasAnyTrainSearchValue() {
    const numInp = document.getElementById('trainInput');
    const nameInp = document.getElementById('trainNameInput');
    const domHas = Boolean(
        (numInp && String(numInp.value || '').trim()) ||
        (nameInp && String(nameInp.value || '').trim())
    );
    if (domHas) return true;
    try {
        return Boolean(
            String(localStorage.getItem('AKB_LAST_TRAIN_NUM') || '').trim() ||
            String(localStorage.getItem('AKB_LAST_TRAIN_NAME') || '').trim()
        );
    } catch (e) {
        return false;
    }
}

window.touchSearchActivity = (targetMode = null) => {
    const mode = targetMode || currentMode;
    const nowStr = String(Date.now());
    try {
        if (mode === 'station') {
            if (_hasAnyStationSearchValue()) {
                localStorage.setItem(LAST_STATION_ACTIVE_KEY, nowStr);
            } else {
                localStorage.removeItem(LAST_STATION_ACTIVE_KEY);
            }
        } else if (mode === 'train') {
            if (_hasAnyTrainSearchValue()) {
                localStorage.setItem(LAST_TRAIN_ACTIVE_KEY, nowStr);
            } else {
                localStorage.removeItem(LAST_TRAIN_ACTIVE_KEY);
            }
        }
    } catch (e) {}
};

window.expireAbandonedSearches = (options = {}) => {
    const ttlMs = _getSearchAbandonTtlMs();
    if (ttlMs === null) {
        return { clearedStation: false, clearedTrain: false };
    }
    const target = options && options.target ? options.target : 'all';
    const skipDomReset = Boolean(options && options.skipDomReset);
    const nowMs = Date.now();
    let clearedStation = false;
    let clearedTrain = false;

    const resetVisibleView = () => {
        const detailsEl = document.getElementById('detailsList');
        const mainBoxEl = document.getElementById('mainStatusBox');
        const fabContEl = document.getElementById('trainFabContainer');
        if (detailsEl) {
            detailsEl.innerHTML = '';
            detailsEl.style.display = 'none';
        }
        if (mainBoxEl) {
            mainBoxEl.style.display = 'none';
        }
        if (fabContEl) {
            fabContEl.style.display = 'none';
        }
        if (typeof window.hideStickyTrainHeader === 'function') {
            window.hideStickyTrainHeader();
        }
        if (typeof window.hideAllSearchSuggestions === 'function') {
            window.hideAllSearchSuggestions();
        }
    };

    if (target === 'all' || target === 'station') {
        if (_hasAnyStationSearchValue()) {
            const rawTs = parseInt(localStorage.getItem(LAST_STATION_ACTIVE_KEY) || '', 10);
            const isExpired = isNaN(rawTs) || rawTs <= 0 || (nowMs - rawTs >= ttlMs);
            if (isExpired) {
                _clearSavedStationSearchFields();
                clearedStation = true;
                if (!skipDomReset && currentMode === 'station') {
                    resetVisibleView();
                }
            }
        } else {
            try { localStorage.removeItem(LAST_STATION_ACTIVE_KEY); } catch (e) {}
        }
    }

    if (target === 'all' || target === 'train') {
        let nativeGpsPersisted = false;
        try { nativeGpsPersisted = sessionStorage.getItem('AKB_NATIVE_GPS_ACTIVE') === '1'; } catch (e) {}
        const isLiveDutyTracking = (window.activeTrackingMode === 'gps' || window.activeTrackingMode === 'time' || nativeGpsPersisted);
        if (isLiveDutyTracking) {
            // Aktywne śledzenie pociągu podczas służby podtrzymuje sesję — zegar bezczynności rusza dopiero po zatrzymaniu
            window.touchSearchActivity('train');
        } else if (_hasAnyTrainSearchValue()) {
            const rawTs = parseInt(localStorage.getItem(LAST_TRAIN_ACTIVE_KEY) || '', 10);
            const isExpired = isNaN(rawTs) || rawTs <= 0 || (nowMs - rawTs >= ttlMs);
            if (isExpired) {
                if (typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
                _clearSavedTrainSearchFields();
                clearedTrain = true;
                if (!skipDomReset && currentMode === 'train') {
                    resetVisibleView();
                }
            }
        } else {
            try { localStorage.removeItem(LAST_TRAIN_ACTIVE_KEY); } catch (e) {}
        }
    }

    return { clearedStation: clearedStation, clearedTrain: clearedTrain };
};

window.syncSearchAbandonTtlUI();

if (typeof document !== 'undefined' && !window._akbSearchActivityBound) {
    window._akbSearchActivityBound = true;
    const onActiveViewInteraction = () => {
        if (document.hidden) return;
        const nowMs = Date.now();
        if (nowMs - _lastPassiveActivityTouchMs < 60000) return;
        const mainBox = document.getElementById('mainStatusBox');
        if (!mainBox || mainBox.style.display !== 'block') return;
        if (currentMode === 'station' || currentMode === 'train') {
            _lastPassiveActivityTouchMs = nowMs;
            window.touchSearchActivity(currentMode);
        }
    };
    ['pointerdown', 'scroll'].forEach(evtName => {
        window.addEventListener(evtName, onActiveViewInteraction, { passive: true });
    });
}

let searchTimeout = null;
window.triggerSearch = (activeSuggestionInputId = null) => {
    if (typeof window.updateSearchSuggestions === 'function') {
        const focusedId = activeSuggestionInputId || (document.activeElement ? document.activeElement.id : null);
        window.updateSearchSuggestions(focusedId);
    }
    const trainInEl = document.getElementById('trainInput');
    const trainNameEl = document.getElementById('trainNameInput');
    const currentTrainInput = trainInEl ? trainInEl.value : '';
    const currentTrainName = trainNameEl ? trainNameEl.value : '';
    if (window.lastSearchedTrainNum !== currentTrainInput || window.lastSearchedTrainName !== currentTrainName) {
        window.forceExactTrainMatch = false;
        window._trainDepartureDateMode = 'auto';
        window._autoSwitchedActiveRunKey = null;
        window.lastSearchedTrainNum = currentTrainInput;
        window.lastSearchedTrainName = currentTrainName;
        if (!window.getActiveDuty() && typeof window.stopTrainTracking === 'function') {
            window.stopTrainTracking();
        }
    }

    localStorage.setItem('AKB_LAST_TRAIN_NUM', currentTrainInput);
    localStorage.setItem('AKB_LAST_TRAIN_NAME', currentTrainName);

    if (!_isRestoringLastState) {
        window.touchSearchActivity('train');
    }

    if (searchTimeout) clearTimeout(searchTimeout);
    const mainBox = document.getElementById('mainStatusBox');
    const detailsEl = document.getElementById('detailsList');
    if (mainBox) mainBox.style.display = 'none';
    if (detailsEl) detailsEl.style.display = 'none';
    if (typeof window.hideStickyTrainHeader === 'function') window.hideStickyTrainHeader();

    const activeTrVal = currentTrainMode === 'number' ? currentTrainInput : currentTrainName;
    const isActiveInputEmpty = !String(activeTrVal || '').trim();

    if (isActiveInputEmpty) {
        const rangeBox = document.getElementById('dutyStationRangeBox');
        if (rangeBox) rangeBox.style.display = 'none';
        window._dutyConfigDraft = null;
        if (document.getElementById('skeletonLoader')) document.getElementById('skeletonLoader').style.display = 'none';
        try {
            wyswietlWidok();
        } catch (e) {
            console.error("Błąd podczas renderowania widoku: ", e);
        }
        return;
    }

    if (document.getElementById('skeletonLoader')) document.getElementById('skeletonLoader').style.display = 'block';

    searchTimeout = setTimeout(() => {
        if (document.getElementById('skeletonLoader')) document.getElementById('skeletonLoader').style.display = 'none';
        try {
            wyswietlWidok();
        } catch (e) {
            console.error("Błąd podczas renderowania widoku: ", e);
            if (detailsEl) {
                detailsEl.innerHTML = '\x3Cdiv style="color:var(--danger); padding:20px; text-align:center;"\x3EBłąd wyświetlania: ' + escapeHTML(e.message) + '\x3C/div\x3E';
                detailsEl.style.display = 'block';
            }
        }
    }, 280);
};

window.restoreLastState = async () => {
    const native = window.StacjaNative || window.AkbNative;
    if (typeof window.syncDutyQueueFromNative === 'function') {
        await window.syncDutyQueueFromNative();
    }
    let savedDuty = window.getActiveDuty();

    // 1. Sprawdź czy w tle usługa Androida automatycznie zakończyła obsługę na stacji DO (tylko gdy nie jedzie już kolejny pociąg!)
    if (savedDuty && native && native.isNative && typeof native.getTrackingState === 'function') {
        try {
            const st = await native.getTrackingState();
            if (st && !st.running && st.lastCompletedDutyKey && st.lastCompletedDutyKey === savedDuty.trainKey) {
                window.handleDutyAutoCompleted(
                    st.lastCompletedDutyReason || 'hybrid_gps_plk',
                    st.lastCompletedDutyToStation || st.lastCompletedDutyStation || savedDuty.toStation
                );
                return;
            }
        } catch (e) {}
    }

    const trainInEl = document.getElementById('trainInput');
    const trainNameEl = document.getElementById('trainNameInput');

    // 2. Jeśli istnieje aktywna obsługa -> otwórz bezpośrednio trasę i wznów śledzenie GPS!
    if (savedDuty && savedDuty.trainNum) {
        window.hideDutySetupPanel();
        window.renderActiveDutyBanner(savedDuty);
        if (trainInEl) trainInEl.value = savedDuty.trainNum;
        window.lastSearchedTrainNum = savedDuty.trainNum;
        window.forceExactTrainMatch = true;
        currentMode = 'train';
        currentTrainMode = 'number';
        _isRestoringLastState = true;
        try {
            wyswietlWidok();
            setTimeout(() => {
                if (typeof window.resumeNativeTrackingIfActive === 'function') {
                    window.resumeNativeTrackingIfActive();
                }
            }, 350);
        } finally {
            _isRestoringLastState = false;
        }
        return;
    }

    // 3. Brak aktywnej obsługi -> pokaż ekran Konfiguracja obsługi
    window.showDutySetupPanel(false);
    if (trainInEl) trainInEl.value = '';
    if (trainNameEl) trainNameEl.value = '';
    const lastTrMode = localStorage.getItem('AKB_LAST_TRAIN_MODE') || 'number';
    _isRestoringLastState = true;
    try {
        window.switchTrainMode(lastTrMode, { skipSearch: true });
        window.switchMode('train', { skipSearch: true });
    } finally {
        _isRestoringLastState = false;
    }
};

window.hardReinstall = async () => {
    if(confirm("Czy na pewno chcesz usunąć zapisane dane i przeładować aplikację?")) {
        if (typeof window.stopTrainTracking === 'function') {
            try { window.stopTrainTracking(); } catch (e) {}
        }
        const saClientId = localStorage.getItem('SA_CLIENT_ID');
        const saTeleDisabled = localStorage.getItem('SA_TELEMETRY_DISABLED');
        const saTtsEnabled = localStorage.getItem('SA_TTS_APPROACH_ENABLED');
        const saCritMode = localStorage.getItem('SA_CRITICAL_ALERTS_MODE');
        const userSection = localStorage.getItem('AKB_USER_SECTION');
        const userTheme = localStorage.getItem('theme');
        const userThemePref = localStorage.getItem('AKB_THEME_PREFERENCE');
        const userFontSize = localStorage.getItem('fontSize');
        const recentStations = localStorage.getItem(RECENT_STATIONS_KEY);
        const recentTrains = localStorage.getItem(RECENT_TRAINS_KEY);
        const favoriteStations = localStorage.getItem(FAVORITE_STATIONS_KEY);
        const favoriteTrains = localStorage.getItem(FAVORITE_TRAINS_KEY);
        const lastRecentMode = localStorage.getItem('AKB_LAST_RECENT_MODE');
        const abandonTtlMin = localStorage.getItem(SEARCH_ABANDON_TTL_KEY);
        const routeDelayDisplayMode = localStorage.getItem('AKB_ROUTE_DELAY_DISPLAY_MODE');
        const stationAlertsEnabled = localStorage.getItem('AKB_STATION_ALERTS_ENABLED');
        
        localStorage.clear();
        await localforage.clear(); 
        
        if (saClientId) localStorage.setItem('SA_CLIENT_ID', saClientId);
        if (saTeleDisabled !== null) localStorage.setItem('SA_TELEMETRY_DISABLED', saTeleDisabled);
        if (saTtsEnabled !== null) localStorage.setItem('SA_TTS_APPROACH_ENABLED', saTtsEnabled);
        if (saCritMode !== null) localStorage.setItem('SA_CRITICAL_ALERTS_MODE', saCritMode);
        if (userSection) localStorage.setItem('AKB_USER_SECTION', userSection);
        if (userTheme) localStorage.setItem('theme', userTheme);
        if (userThemePref) localStorage.setItem('AKB_THEME_PREFERENCE', userThemePref);
        if (userFontSize) localStorage.setItem('fontSize', userFontSize);
        if (recentStations) localStorage.setItem(RECENT_STATIONS_KEY, recentStations);
        if (recentTrains) localStorage.setItem(RECENT_TRAINS_KEY, recentTrains);
        if (favoriteStations) localStorage.setItem(FAVORITE_STATIONS_KEY, favoriteStations);
        if (favoriteTrains) localStorage.setItem(FAVORITE_TRAINS_KEY, favoriteTrains);
        if (lastRecentMode) localStorage.setItem('AKB_LAST_RECENT_MODE', lastRecentMode);
        if (abandonTtlMin !== null) localStorage.setItem(SEARCH_ABANDON_TTL_KEY, abandonTtlMin);
        if (routeDelayDisplayMode) localStorage.setItem('AKB_ROUTE_DELAY_DISPLAY_MODE', routeDelayDisplayMode);
        if (stationAlertsEnabled !== null) localStorage.setItem('AKB_STATION_ALERTS_ENABLED', stationAlertsEnabled);
        
        if ('serviceWorker' in navigator) {
            try {
                const regs = await navigator.serviceWorker.getRegistrations();
                await Promise.all(regs.map(r => r.unregister()));
            } catch (e) { console.warn('Błąd wyrejestrowania Service Workera:', e); }
        }
        if ('caches' in window) {
            try {
                const cacheKeys = await caches.keys();
                await Promise.all(cacheKeys.map(k => caches.delete(k)));
            } catch (e) { console.warn('Błąd czyszczenia Cache Storage:', e); }
        }
        window.location.reload();
    }
};

window.isBreakField = (id) => String(id).includes('przerwy') || String(id).includes('exc_p') || String(id).includes('rep_sg_p_');

window.normalizeTimeForInput = (t) => {
    if(!t) return ''; 
    t = String(t).trim().replace('.', ':'); 
    const p = t.split(':');
    return p.length === 2 ? `${p[0].padStart(2,'0')}:${p[1].padStart(2,'0')}` : '';
}

window.renderTimeEditor = (containerId, valueString) => {
    const container = document.getElementById(containerId); 
    container.innerHTML = '';
    
    const isBreak = window.isBreakField(containerId);
    let cleanVal = String(valueString || '').trim().replace(/ /g, '-').replace(/\s*;\s*/g, ';'); 
    let mode = 'custom'; 
    const valLower = cleanVal.toLowerCase();
    
    if (valLower.includes('zamknięte') || valLower.includes('nieczynne') || valLower.includes('brak')) mode = 'closed';
    else if (valLower.includes('całodobowo')) mode = '24h';
    else if (cleanVal === '' && isBreak) mode = 'closed';

    const btnGroup = document.createElement('div'); 
    btnGroup.className = 'mode-buttons';
    
    const createBtn = (label, mName) => {
        const btn = document.createElement('div'); 
        btn.className = `mode-btn ${mode === mName ? 'active' : ''}`; 
        btn.innerText = label; 
        btn.dataset.mode = mName;
        btn.onclick = () => {
            btnGroup.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active')); 
            btn.classList.add('active');
            
            const rc = container.querySelector('.time-rows-container'); 
            const ab = container.querySelector('.add-row-btn');
            
            if (mName === 'custom') { 
                rc.classList.remove('hidden'); 
                if(ab) ab.classList.remove('hidden');
                if(rc.children.length === 0) window.addTimeRow(rc, isBreak); 
            } else { 
                rc.classList.add('hidden'); 
                if(ab) ab.classList.add('hidden');
            }
        }; 
        return btn;
    };
    
    btnGroup.appendChild(createBtn(isBreak ? 'Brak' : 'Zamknięte', 'closed'));
    if(!isBreak) btnGroup.appendChild(createBtn('Całodobowo', '24h'));
    btnGroup.appendChild(createBtn(isBreak ? 'Przerwa' : 'Godziny', 'custom'));
    container.appendChild(btnGroup);

    const rowsContainer = document.createElement('div'); 
    rowsContainer.className = `time-rows-container ${mode !== 'custom' ? 'hidden' : ''}`; 
    container.appendChild(rowsContainer);
    
    if (mode === 'custom') { 
        const parts = cleanVal.split(';');
        
        if (!isBreak) {
            if (parts.length > 0 && parts[0]) {
                const t = parts[0].split('-'); 
                if(t.length === 2) { 
                    const t1 = window.normalizeTimeForInput(t[0]); 
                    const t2 = window.normalizeTimeForInput(t[1]); 
                    if(t1 && t2) window.addTimeRow(rowsContainer, isBreak, t1, t2); 
                } 
            }
        } else {
            parts.forEach(p => {
                const t = p.split('-');
                if(t.length === 2) {
                    const t1 = window.normalizeTimeForInput(t[0]);
                    const t2 = window.normalizeTimeForInput(t[1]);
                    if(t1 && t2) window.addTimeRow(rowsContainer, isBreak, t1, t2);
                }
            });
        }
        
        if (rowsContainer.children.length === 0) window.addTimeRow(rowsContainer, isBreak); 
    }
    
    if (isBreak) {
        const addBtn = document.createElement('button'); 
        addBtn.className = 'add-row-btn' + (mode !== 'custom' ? ' hidden' : ''); 
        addBtn.type="button"; 
        addBtn.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eadd\x3C/span\x3E Dodaj przedział'; 
        addBtn.onclick = () => window.addTimeRow(rowsContainer, isBreak); 
        container.appendChild(addBtn);
    }
}

window.addTimeRow = (container, isBreak, s = '', e = '') => {
    const row = document.createElement('div'); 
    row.className = 'time-row';
    
    const i1 = document.createElement('input'); 
    i1.type = 'time'; 
    i1.className = 'time-input'; 
    i1.value = s;
    
    const sp = document.createElement('span'); 
    sp.className = 'time-separator'; 
    sp.innerText = '-';
    
    const i2 = document.createElement('input'); 
    i2.type = 'time'; 
    i2.className = 'time-input'; 
    i2.value = e;
    
    row.append(i1, sp, i2); 
    
    if (isBreak) {
        const db = document.createElement('div'); 
        db.className = 'remove-row-btn'; 
        db.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Edelete\x3C/span\x3E'; 
        db.onclick = () => { row.remove(); };
        row.append(db);
    }
    
    container.appendChild(row);
}

window.getTimeEditorValue = (cid) => {
    const c = document.getElementById(cid); 
    const mode = c.querySelector('.mode-btn.active')?.dataset.mode || 'closed'; 
    const isBreak = window.isBreakField(cid);
    
    if (mode === 'closed') return isBreak ? 'Brak' : 'Zamknięte'; 
    if (mode === '24h') return 'Całodobowo';
    
    const rows = c.querySelectorAll('.time-row'); 
    let p = []; 
    rows.forEach(r => { 
        const i = r.querySelectorAll('input'); 
        if(i[0].value && i[1].value) p.push(`${i[0].value}-${i[1].value}`); 
    });
    return p.length === 0 ? (isBreak ? 'Brak' : 'Zamknięte') : p.join('; ');
}

window.copyTime = (sid, tid) => { 
    window.renderTimeEditor(tid, window.getTimeEditorValue(sid)); 
}

// --- OBSŁUGA CZĘŚCIOWEJ SYNCHRONIZACJI I OSTRZEŻEŃ O BŁĘDACH POBIERANIA ---
window.partialSyncTrainsFailed = false;

window.renderPartialSyncWarning = function() {
    const banner = document.getElementById('partialSyncWarningBanner');
    if (!banner) return;
    if (window.partialSyncTrainsFailed) {
        const hasTrains = bazaPociagow && bazaPociagow.length > 0;
        const lastSync = localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
        const syncDateStr = lastSync ? formatPlDate(parseInt(lastSync, 10)) : null;
        
        let desc = hasTrains 
            ? (syncDateStr ? 'Kasy i stacje są aktualne, ale baza pociągów nie mogła zostać zaktualizowana. Korzystasz z rozkładu offline z dnia ' + syncDateStr + '.' : 'Kasy i stacje są aktualne, ale baza pociągów pracuje w trybie offline.')
            : 'Kasy i stacje są aktualne, ale baza pociągów nie mogła zostać pobrana (brak rozkładów w pamięci).';
        
        banner.className = "outdated-warning-box";
        banner.style.display = "flex";
        banner.style.alignItems = "center";
        banner.style.justifyContent = "space-between";
        banner.style.gap = "10px";
        banner.style.padding = "10px 14px";
        banner.style.borderRadius = "8px";
        banner.innerHTML = '\x3Cdiv style="display:flex; align-items:center; gap:8px;"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="color:var(--break); flex-shrink:0;"\x3Ecloud_off\x3C/span\x3E' +
            '\x3Cspan style="font-size:0.88rem;"\x3E\x3Cstrong\x3EUwaga:\x3C/strong\x3E ' + desc + '\x3C/span\x3E' +
            '\x3C/div\x3E' +
            '\x3Cbutton class="menu-btn menu-btn-secondary" style="width:auto; min-height:36px; padding:4px 12px; margin:0; font-size:0.85rem; flex-shrink:0;" onclick="window.pobierzDane(\'pociagi\', true)"\x3EPonów próbę\x3C/button\x3E';
    } else {
        banner.style.display = "none";
        banner.innerHTML = "";
    }
};

window.updateTrainSyncBanner = function() {
    const box = document.getElementById('trainSyncStatusBanner');
    if (!box) return;
    
    const hasTrains = bazaPociagow && bazaPociagow.length > 0;
    const lastSync = localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
    const syncDateStr = lastSync ? formatPlDate(parseInt(lastSync, 10)) : null;
    
    if (!hasTrains) {
        box.className = "outdated-warning-box";
        box.style.display = "flex";
        box.style.alignItems = "center";
        box.style.justifyContent = "space-between";
        box.style.gap = "10px";
        box.style.padding = "10px 14px";
        box.style.borderRadius = "8px";
        box.innerHTML = '\x3Cdiv style="display:flex; align-items:center; gap:8px;"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="color:var(--danger); flex-shrink:0;"\x3Eerror\x3C/span\x3E' +
            '\x3Cspan style="font-size:0.88rem;"\x3E\x3Cstrong\x3EBrak bazy pociągów:\x3C/strong\x3E Rozkłady nie zostały jeszcze pobrane do pamięci telefonu.\x3C/span\x3E' +
            '\x3C/div\x3E' +
            '\x3Cbutton class="menu-btn menu-btn-secondary" style="width:auto; min-height:36px; padding:4px 12px; margin:0; font-size:0.85rem; flex-shrink:0;" onclick="window.pobierzDane(\'pociagi\', true)"\x3EPobierz\x3C/button\x3E';
    } else if (window.partialSyncTrainsFailed) {
        box.className = "outdated-warning-box";
        box.style.display = "flex";
        box.style.alignItems = "center";
        box.style.justifyContent = "space-between";
        box.style.gap = "10px";
        box.style.padding = "10px 14px";
        box.style.borderRadius = "8px";
        box.innerHTML = '\x3Cdiv style="display:flex; align-items:center; gap:8px;"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="color:var(--break); flex-shrink:0;"\x3Ewarning\x3C/span\x3E' +
            '\x3Cspan style="font-size:0.88rem;"\x3E\x3Cstrong\x3ETryb offline:\x3C/strong\x3E Rozkład z dnia ' + (syncDateStr || 'poprzedniej synchronizacji') + '. Ostatnia próba aktualizacji nie powiodła się.\x3C/span\x3E' +
            '\x3C/div\x3E' +
            '\x3Cbutton class="menu-btn menu-btn-secondary" style="width:auto; min-height:36px; padding:4px 12px; margin:0; font-size:0.85rem; flex-shrink:0;" onclick="window.pobierzDane(\'pociagi\', true)"\x3EPonów\x3C/button\x3E';
    } else {
        box.style.display = "none";
        box.innerHTML = "";
    }
};

// ==========================================
// POBIERANIE DANYCH GŁÓWNYCH (INTELIGENTNE LOADERY I PRACA W TLE)
// ==========================================
window._isSyncMinimized = false;
window._bgSyncBannerHideTimer = null;

window.updateBgSyncBannerStage = function(stageText) {
    const titleEl = document.getElementById('bgSyncBannerTitle');
    if (titleEl && stageText) {
        titleEl.innerText = stageText;
    }
};

window.minimizeSyncToBackground = function() {
    window._isSyncMinimized = true;
    const loader = document.getElementById('trainLoaderOverlay');
    if (loader) {
        loader.style.transition = 'opacity 0.25s ease';
        loader.style.opacity = '0';
        setTimeout(() => {
            if (window._isSyncMinimized && loader) {
                loader.style.display = 'none';
                loader.style.opacity = '1';
            }
        }, 250);
    }

    const menuEl = document.getElementById('menuOverlay');
    if (menuEl) menuEl.classList.remove('active');

    if (window._bgSyncBannerHideTimer) {
        clearTimeout(window._bgSyncBannerHideTimer);
        window._bgSyncBannerHideTimer = null;
    }

    const bgBanner = document.getElementById('bgSyncBanner');
    const bgHeader = document.getElementById('bgSyncBannerHeader');
    const bgIcon = document.getElementById('bgSyncBannerIcon');
    const bgTitle = document.getElementById('bgSyncBannerTitle');
    const bgPct = document.getElementById('bgSyncBannerPct');
    const bgDesc = document.getElementById('bgSyncBannerDesc');
    const bgBar = document.getElementById('bgSyncBannerBar');

    if (bgBanner) {
        bgBanner.style.background = 'var(--break-bg-subtle)';
        bgBanner.style.borderColor = 'var(--break)';
        bgBanner.style.display = 'flex';
    }
    if (bgHeader) bgHeader.style.color = 'var(--break)';
    if (bgIcon) {
        bgIcon.className = 'material-symbols-outlined spin icon-sm';
        bgIcon.innerText = 'sync';
    }
    if (bgTitle && !bgTitle.innerText) {
        bgTitle.innerText = 'Aktualizacja baz w tle...';
    }
    if (bgPct) bgPct.style.color = 'var(--break)';
    if (bgDesc) {
        bgDesc.innerHTML = 'Prezentowane godziny i rozkłady pochodzą z pamięci podręcznej i \x3Cstrong\x3Emogą być nieaktualne\x3C/strong\x3E do czasu zakończenia pobierania.';
    }
    if (bgBar) bgBar.style.background = 'var(--break)';

    const syncProgressContainer = document.getElementById('syncProgressContainer');
    if (syncProgressContainer) syncProgressContainer.style.display = 'none';

    zbudujSelect();
    zbudujListePociagow();
    if (!window.stateRestored) {
        window.restoreLastState();
        window.stateRestored = true;
    }
};

window._isSyncingData = false;
window._activeSyncPromise = null;
window._queuedForceSyncType = null;
window._queuedForceSyncMandatory = false;

function _parseSyncTargetFlags(typeInput) {
    if (Array.isArray(typeInput)) {
        const set = new Set(typeInput.map(t => String(t || '').trim().toLowerCase()));
        if (set.has('all')) return { stations: true, offices: false, trains: true };
        return {
            stations: set.has('stacje') || set.has('kasy_stacje'),
            offices: false,
            trains: set.has('pociagi')
        };
    }
    const raw = String(typeInput || 'all').trim().toLowerCase();
    if (raw === 'all' || raw === '') return { stations: true, offices: false, trains: true };
    if (raw.indexOf(',') !== -1) {
        return _parseSyncTargetFlags(raw.split(','));
    }
    return {
        stations: raw === 'stacje' || raw === 'kasy_stacje',
        offices: false,
        trains: raw === 'pociagi'
    };
}

function _mergeSyncTargetTypes(typeA, typeB) {
    const a = _parseSyncTargetFlags(typeA);
    const b = _parseSyncTargetFlags(typeB);
    const stations = a.stations || b.stations;
    const trains = a.trains || b.trains;
    if (stations && trains) return 'all';
    const out = [];
    if (stations) out.push('stacje');
    if (trains) out.push('pociagi');
    return out.length > 0 ? out : 'all';
}

window.pobierzDane = function(type = 'all', force = false, skipPostCheck = false, options = null) {
    const isMandatoryRemote = Boolean(options && options.mandatoryRemote === true);
    if (window._isSyncingData) {
        if (force) {
            if (!window._queuedForceSyncType) {
                window._queuedForceSyncType = type;
            } else {
                window._queuedForceSyncType = _mergeSyncTargetTypes(window._queuedForceSyncType, type);
            }
            if (isMandatoryRemote) window._queuedForceSyncMandatory = true;
        }
        return window._activeSyncPromise || Promise.resolve();
    }

    window._isSyncingData = true;
    const runPromise = (async () => {
        window._isSyncMinimized = false;
        if (window._bgSyncBannerHideTimer) {
            clearTimeout(window._bgSyncBannerHideTimer);
            window._bgSyncBannerHideTimer = null;
        }
        const bgBannerInit = document.getElementById('bgSyncBanner');
        if (bgBannerInit) bgBannerInit.style.display = 'none';

        const btnRefreshAll = document.getElementById('btnRefreshAll');
        const btnRefreshStacje = document.getElementById('btnRefreshStacje');
        const btnRefreshKasy = document.getElementById('btnRefreshKasy');
        const btnRefreshPociagi = document.getElementById('btnRefreshPociagi');

        const resetMenuRefreshButtons = () => {
            if (btnRefreshAll) { btnRefreshAll.disabled = false; btnRefreshAll.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Ecloud_sync\x3C/span\x3E Synchronizuj wszystko'; }
            if (btnRefreshStacje) { btnRefreshStacje.disabled = false; btnRefreshStacje.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emap\x3C/span\x3E Odśwież słownik stacji'; }
            if (btnRefreshKasy) { btnRefreshKasy.disabled = false; btnRefreshKasy.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Esync\x3C/span\x3E Odśwież kasy biletowe'; }
            if (btnRefreshPociagi) { btnRefreshPociagi.disabled = false; btnRefreshPociagi.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Etrain\x3C/span\x3E Odśwież rozkłady pociągów'; }
        };

        let progressIntervalId = null;
        let loaderActive = false;
        const loader = document.getElementById('trainLoaderOverlay');
        const progressContainer = document.getElementById('syncProgressContainer');

        const stopProgressTicker = (finalPct) => {
            if (progressIntervalId) {
                clearInterval(progressIntervalId);
                progressIntervalId = null;
            }
            if (typeof finalPct === 'number') {
                const clamped = Math.max(0, Math.min(100, Math.round(finalPct)));
                const pb = document.getElementById('syncProgressBar');
                const pt = document.getElementById('trainProgressText');
                const bb = document.getElementById('bgSyncBannerBar');
                const bp = document.getElementById('bgSyncBannerPct');
                if (pb) pb.style.width = clamped + '%';
                if (pt) pt.innerText = clamped + '%';
                if (bb) bb.style.width = clamped + '%';
                if (bp) bp.innerText = clamped + '%';
            }
        };

        let performedCloudSync = false;

        try {
            // 1. Sprawdzanie dynamicznego Hard Limit (oparte o ostatnią synchronizację stacji/pociągów)
            const lastSyncStrCheck = localStorage.getItem('STATIONS_SYNC_TIMESTAMP') || localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
            const limitDaysConfig = parseInt(localStorage.getItem('AKB_CFG_HARD_LIMIT') || '30', 10);
            const LIMIT_OFFLINE_MS = limitDaysConfig * 24 * 60 * 60 * 1000;
            const isHardLimitExceeded = Boolean(lastSyncStrCheck && (Date.now() - parseInt(lastSyncStrCheck, 10) > LIMIT_OFFLINE_MS));

            if (isHardLimitExceeded) {
                if (!force) {
                    alert("Baza rozkładów nie była aktualizowana od ponad " + limitDaysConfig + " dni. Nastąpi odświeżenie bazy.");
                }
                force = true;
                type = 'all';
            }

            const parsedTargets = _parseSyncTargetFlags(type);
            const wantsStations = parsedTargets.stations;
            const wantsOffices = false;
            const wantsTrains = parsedTargets.trains;

            // 2. Blokada przycisków i czyszczenie wyłącznie po przekroczeniu Hard Limit
            // (W normalnym trybie force zachowujemy dotychczasowy cache aż do atomowego nadpisania po pobraniu paczki!)
            if (force) {
                if (btnRefreshAll) { btnRefreshAll.disabled = true; btnRefreshAll.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Synchronizowanie...'; }
                if (wantsStations) {
                    if (btnRefreshStacje) { btnRefreshStacje.disabled = true; btnRefreshStacje.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Odświeżanie...'; }
                }
                if (wantsOffices) {
                    if (btnRefreshKasy) { btnRefreshKasy.disabled = true; btnRefreshKasy.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Odświeżanie...'; }
                }
                if (wantsTrains) {
                    if (btnRefreshPociagi) { btnRefreshPociagi.disabled = true; btnRefreshPociagi.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Odświeżanie...'; }
                }
            }

            if (isHardLimitExceeded) {
                await localforage.removeItem(STORAGE_KEY + '_STATIONS_DICT');
                await localforage.removeItem(STORAGE_KEY + '_COUNTRIES');
                await localforage.removeItem(STORAGE_KEY + '_ZAKLAD_BORDERS');
                await localforage.removeItem(STORAGE_KEY + '_ZAKLAD_BORDER_OVERRIDES');
                await localforage.removeItem(STORAGE_KEY);
                await localforage.removeItem(TRAINS_KEY);
                await localforage.removeItem(RESERVATIONS_KEY);
                localStorage.removeItem('STATIONS_SYNC_TIMESTAMP');
                localStorage.removeItem('STATIONS_SYNC_TTL');
                localStorage.removeItem('STATIONS_SYNC_DATE');
                localStorage.removeItem(SYNC_KEY + '_TIMESTAMP');
                localStorage.removeItem(SYNC_KEY + '_TTL');
                localStorage.removeItem(SYNC_KEY);
                localStorage.removeItem('TRAINS_SYNC_TIMESTAMP');
                localStorage.removeItem('TRAINS_SYNC_TTL');
                localStorage.removeItem('RESERVATIONS_SYNC_TIMESTAMP');
                localStorage.removeItem('AKB_ACK_FORCE_SYNC_STATIONS');
                localStorage.removeItem('AKB_ACK_FORCE_SYNC_OFFICES');
                localStorage.removeItem('AKB_ACK_FORCE_SYNC_TRAINS');
                localStorage.removeItem('AKB_ACK_FORCE_SYNC_RESERVATIONS');
                bazaDanych = [];
                bazaPociagow = [];
                bazaRezerwacjiZRJ = [];
                window._cachedStationList = [];
                window.zakladBorderPoints = [];
                window.zakladBorderOverrides = [];
            }

            // 3. Ocena ważności Cache (TTL) oraz wczytanie obecnych danych do pamięci roboczej
            // STACJE
            let cachedStationsDict = await localforage.getItem(STORAGE_KEY + '_STATIONS_DICT');
            if (typeof cachedStationsDict === 'string') {
                try { cachedStationsDict = JSON.parse(cachedStationsDict); } catch(e) {}
            }
            const hasValidStationsCache = hasNonEmptyStationsDict(cachedStationsDict);
            if (hasValidStationsCache) {
                window._cachedStationList = Array.isArray(cachedStationsDict) ? cachedStationsDict : Object.values(cachedStationsDict);
                const rebuiltCountries = {};
                const rebuiltZaklady = {};
                for (let si = 0; si < window._cachedStationList.length; si++) {
                    const sd = window._cachedStationList[si];
                    if (sd && sd.stacja) {
                        const upSt = String(sd.stacja).toUpperCase().trim();
                        rebuiltCountries[upSt] = sd.poland === 'NO' ? (sd.country || 'Zagranica') : 'Polska';
                        if (sd.poland !== 'NO' && sd.zakladIc) {
                            rebuiltZaklady[upSt] = String(sd.zakladIc).trim();
                        }
                    }
                }
                window.stationCountries = rebuiltCountries;
                window.stationZaklady = rebuiltZaklady;
            }
            let cachedZakladBorders = await localforage.getItem(STORAGE_KEY + '_ZAKLAD_BORDERS');
            if (typeof cachedZakladBorders === 'string') {
                try { cachedZakladBorders = JSON.parse(cachedZakladBorders); } catch(e) {}
            }
            if (Array.isArray(cachedZakladBorders)) {
                window.zakladBorderPoints = cachedZakladBorders;
            }
            let cachedZakladBorderOverrides = await localforage.getItem(STORAGE_KEY + '_ZAKLAD_BORDER_OVERRIDES');
            if (typeof cachedZakladBorderOverrides === 'string') {
                try { cachedZakladBorderOverrides = JSON.parse(cachedZakladBorderOverrides); } catch(e) {}
            }
            if (Array.isArray(cachedZakladBorderOverrides)) {
                window.zakladBorderOverrides = cachedZakladBorderOverrides;
            }
            let needStationsUpdate = true;
            const lastSyncStations = localStorage.getItem('STATIONS_SYNC_TIMESTAMP');
            const stationsDateMeta = localStorage.getItem('STATIONS_SYNC_DATE');
            let stationsTtlStr = localStorage.getItem('STATIONS_SYNC_TTL');
            if (!stationsTtlStr) {
                const minD = parseInt(localStorage.getItem('AKB_CFG_KASY_MIN') || '5', 10);
                const maxD = parseInt(localStorage.getItem('AKB_CFG_KASY_MAX') || '10', 10);
                const randomTTL = (Math.floor(Math.random() * (maxD - minD + 1)) + minD) * 24 * 60 * 60 * 1000;
                localStorage.setItem('STATIONS_SYNC_TTL', randomTTL.toString());
                stationsTtlStr = randomTTL.toString();
            }
            if (!force && hasValidStationsCache && lastSyncStations && stationsDateMeta) {
                if (Date.now() - parseInt(lastSyncStations, 10) < parseInt(stationsTtlStr, 10)) {
                    needStationsUpdate = false;
                }
            }

            // Stacja Alert nie korzysta z bazy kas biletowych (zero odczytów STORAGE_KEY z IndexedDB)
            const hasValidOfficesCache = false;
            let needOfficesUpdate = false;
            const lastSyncKasy = null;
            const kasyDateMeta = null;

            if (!hasValidStationsCache) {
                let cachedCountries = await localforage.getItem(STORAGE_KEY + '_COUNTRIES');
                if (typeof cachedCountries === 'string') {
                    try { cachedCountries = JSON.parse(cachedCountries); } catch(e) {}
                }
                if (cachedCountries) window.stationCountries = cachedCountries;
            }

            // POCIĄGI
            let cachedTrains = await localforage.getItem(TRAINS_KEY);
            if (typeof cachedTrains === 'string') {
                try { cachedTrains = JSON.parse(cachedTrains); } catch(e) {}
            }
            const hasValidTrainsCache = hasNonEmptyArray(cachedTrains);
            let needTrainsUpdate = true;
            const lastTrainsSyncStr = localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
            let trainsTtlStr = localStorage.getItem('TRAINS_SYNC_TTL');
            
            if (!trainsTtlStr) {
                const minH = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MIN') || '24', 10);
                const maxH = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MAX') || '48', 10);
                const randomTTL = (Math.floor(Math.random() * (maxH - minH + 1)) + minH) * 60 * 60 * 1000;
                localStorage.setItem('TRAINS_SYNC_TTL', randomTTL.toString());
                trainsTtlStr = randomTTL.toString();
            }
            
            if (!force && hasValidTrainsCache && lastTrainsSyncStr && trainsTtlStr) {
                if (Date.now() - parseInt(lastTrainsSyncStr, 10) < parseInt(trainsTtlStr, 10)) {
                    bazaPociagow = cachedTrains;
                    needTrainsUpdate = false;
                }
            }
            if ((!bazaPociagow || bazaPociagow.length === 0) && hasValidTrainsCache) {
                bazaPociagow = cachedTrains;
            }

            // SŁOWNIK REZERWACJI ZRJ
            let cachedReservations = await localforage.getItem(RESERVATIONS_KEY);
            if (typeof cachedReservations === 'string') {
                try { cachedReservations = JSON.parse(cachedReservations); } catch (e) {}
            }
            if (cachedReservations) {
                applyCachedReservationsPayload(cachedReservations);
            }

            // 4. Określenie zadań + Inteligentna weryfikacja TTL (Smart TTL)
            let willDownloadStations = (wantsStations && (force || needStationsUpdate || !hasValidStationsCache)) || (wantsOffices && !hasValidStationsCache);
            let willDownloadOffices = wantsOffices && (force || needOfficesUpdate || !hasValidOfficesCache);
            let willDownloadTrains = wantsTrains && (force || needTrainsUpdate || !hasValidTrainsCache);

            let prefetchedSysData = null;
            let prefetchedTrainsSysData = null;

            const isDeviceOffline = (typeof navigator !== 'undefined' && navigator.onLine === false);
            if (!force && !isHardLimitExceeded && isDeviceOffline) {
                if (willDownloadStations && hasValidStationsCache) willDownloadStations = false;
                if (willDownloadOffices && hasValidOfficesCache) willDownloadOffices = false;
                if (willDownloadTrains && hasValidTrainsCache) willDownloadTrains = false;
            }

            const canSmartCheckStations = !force && !isHardLimitExceeded && !isDeviceOffline && willDownloadStations && hasValidStationsCache && Boolean(lastSyncStations) && Boolean(stationsDateMeta);
            const canSmartCheckOffices = !force && !isHardLimitExceeded && !isDeviceOffline && willDownloadOffices && hasValidOfficesCache && Boolean(lastSyncKasy) && Boolean(kasyDateMeta);
            const canSmartCheckTrains = !force && !isHardLimitExceeded && !isDeviceOffline && willDownloadTrains && hasValidTrainsCache && Boolean(lastTrainsSyncStr);

            if (canSmartCheckStations || canSmartCheckOffices || canSmartCheckTrains) {
                try {
                    const [smartSysRes, smartTrainsSysRes] = await Promise.allSettled([
                        getDoc(doc(db, 'system', 'db_status')),
                        canSmartCheckTrains ? getDoc(doc(trainsDb, 'system', 'db_status')) : Promise.resolve(null)
                    ]);

                    if (smartSysRes.status === 'fulfilled' && smartSysRes.value && smartSysRes.value.exists()) {
                        prefetchedSysData = smartSysRes.value.data();
                        window._freshDbStatusCache = { ts: Date.now(), data: prefetchedSysData };
                        if (prefetchedSysData.kasyTtlMin) localStorage.setItem('AKB_CFG_KASY_MIN', prefetchedSysData.kasyTtlMin);
                        if (prefetchedSysData.kasyTtlMax) localStorage.setItem('AKB_CFG_KASY_MAX', prefetchedSysData.kasyTtlMax);
                        if (prefetchedSysData.trainsTtlMin) localStorage.setItem('AKB_CFG_TRAINS_MIN', prefetchedSysData.trainsTtlMin);
                        if (prefetchedSysData.trainsTtlMax) localStorage.setItem('AKB_CFG_TRAINS_MAX', prefetchedSysData.trainsTtlMax);
                        if (prefetchedSysData.hardLimitDays) localStorage.setItem('AKB_CFG_HARD_LIMIT', prefetchedSysData.hardLimitDays);
                        localStorage.setItem('AKB_CFG_AKB_DISABLED', prefetchedSysData.disableAkbData === true ? 'true' : 'false');
                        localStorage.setItem('AKB_CFG_TRAINS_DISABLED', prefetchedSysData.disableTrainsIc === true ? 'true' : 'false');
                    }
                    if (smartTrainsSysRes.status === 'fulfilled' && smartTrainsSysRes.value && smartTrainsSysRes.value.exists()) {
                        prefetchedTrainsSysData = smartTrainsSysRes.value.data();
                    }

                    const nowSmartMs = Date.now();

                    if (canSmartCheckStations && prefetchedSysData) {
                        if (prefetchedSysData.disableAkbData === true) {
                            willDownloadStations = false;
                        } else {
                            const srvStLoud = Number(prefetchedSysData.lastUpdateStations || 0) || Number(prefetchedSysData.lastUpdate || 0);
                            const srvStSilent = Number(prefetchedSysData.lastSilentUpdateStations || 0);
                            const srvStForce = Number(prefetchedSysData.forceSyncStationsAt || 0);
                            const srvStLatest = Math.max(srvStLoud, srvStSilent, srvStForce);
                            const localStTs = parseInt(lastSyncStations, 10) || 0;
                            const ackStForce = parseInt(localStorage.getItem('AKB_ACK_FORCE_SYNC_STATIONS') || '0', 10);
                            const hasPendingStForce = srvStForce > 0 && localStTs < srvStForce && ackStForce < srvStForce;
                            const localStCount = Array.isArray(window._cachedStationList) ? window._cachedStationList.length : 0;
                            const srvStChecksum = Number(prefetchedSysData.checksumStations || 0);
                            const stChecksumOk = (srvStChecksum === 0 || localStCount >= srvStChecksum * 0.9);
                            if (!hasPendingStForce && srvStLatest > 0 && localStTs >= srvStLatest && stChecksumOk) {
                                const nextStTs = Math.max(nowSmartMs, localStTs, srvStLatest);
                                const minDStS = parseInt(localStorage.getItem('AKB_CFG_KASY_MIN') || '5', 10);
                                const maxDStS = parseInt(localStorage.getItem('AKB_CFG_KASY_MAX') || '10', 10);
                                const freshStTtl = (Math.floor(Math.random() * (maxDStS - minDStS + 1)) + minDStS) * 24 * 60 * 60 * 1000;
                                localStorage.setItem('STATIONS_SYNC_TIMESTAMP', nextStTs.toString());
                                localStorage.setItem('STATIONS_SYNC_DATE', formatPlDateTime(nextStTs));
                                localStorage.setItem('STATIONS_SYNC_TTL', freshStTtl.toString());
                                willDownloadStations = false;
                                needStationsUpdate = false;
                            }
                        }
                    } else if (canSmartCheckStations && smartSysRes.status === 'rejected') {
                        willDownloadStations = false;
                    }

                    if (canSmartCheckOffices && prefetchedSysData) {
                        if (prefetchedSysData.disableAkbData === true) {
                            willDownloadOffices = false;
                        } else {
                            const srvOffLoud = Number(prefetchedSysData.lastUpdateOffices || 0) || Number(prefetchedSysData.lastUpdate || 0);
                            const srvOffSilent = Number(prefetchedSysData.lastSilentUpdateOffices || 0);
                            const srvOffForce = Number(prefetchedSysData.forceSyncOfficesAt || 0);
                            const srvOffLatest = Math.max(srvOffLoud, srvOffSilent, srvOffForce);
                            const localOffTs = parseInt(lastSyncKasy, 10) || 0;
                            const ackOffForce = parseInt(localStorage.getItem('AKB_ACK_FORCE_SYNC_OFFICES') || '0', 10);
                            const hasPendingOffForce = srvOffForce > 0 && localOffTs < srvOffForce && ackOffForce < srvOffForce;
                            const localOffCount = Array.isArray(bazaDanych) ? bazaDanych.length : 0;
                            const srvOffChecksum = Number(prefetchedSysData.checksumOffices || 0);
                            const offChecksumOk = (srvOffChecksum === 0 || localOffCount >= srvOffChecksum * 0.95);
                            if (!hasPendingOffForce && srvOffLatest > 0 && localOffTs >= srvOffLatest && offChecksumOk) {
                                const nextOffTs = Math.max(nowSmartMs, localOffTs, srvOffLatest);
                                const minDOffS = parseInt(localStorage.getItem('AKB_CFG_KASY_MIN') || '5', 10);
                                const maxDOffS = parseInt(localStorage.getItem('AKB_CFG_KASY_MAX') || '10', 10);
                                const freshOffTtl = (Math.floor(Math.random() * (maxDOffS - minDOffS + 1)) + minDOffS) * 24 * 60 * 60 * 1000;
                                localStorage.setItem(SYNC_KEY + '_TIMESTAMP', nextOffTs.toString());
                                localStorage.setItem(SYNC_KEY, formatPlDateTime(nextOffTs));
                                localStorage.setItem(SYNC_KEY + '_TTL', freshOffTtl.toString());
                                willDownloadOffices = false;
                                needOfficesUpdate = false;
                            }
                        }
                    } else if (canSmartCheckOffices && smartSysRes.status === 'rejected') {
                        willDownloadOffices = false;
                    }

                    if (canSmartCheckTrains && (prefetchedTrainsSysData || prefetchedSysData)) {
                        if (prefetchedSysData && prefetchedSysData.disableTrainsIc === true) {
                            willDownloadTrains = false;
                        } else {
                            const srvTrForce = Number((prefetchedSysData && prefetchedSysData.forceSyncTrainsAt) || 0);
                            const srvTrLatest = Math.max(
                                Number((prefetchedTrainsSysData && prefetchedTrainsSysData.lastUpdateTrains) || 0),
                                Number((prefetchedTrainsSysData && prefetchedTrainsSysData.lastUpdate) || 0),
                                Number((prefetchedSysData && prefetchedSysData.lastUpdateTrains) || 0),
                                srvTrForce
                            );
                            const localTrTs = parseInt(lastTrainsSyncStr, 10) || 0;
                            const ackTrForce = parseInt(localStorage.getItem('AKB_ACK_FORCE_SYNC_TRAINS') || '0', 10);
                            const hasPendingTrForce = srvTrForce > 0 && localTrTs < srvTrForce && ackTrForce < srvTrForce;
                            const localTrCount = Array.isArray(bazaPociagow) ? bazaPociagow.length : 0;
                            const srvTrChecksum = Number((prefetchedTrainsSysData && prefetchedTrainsSysData.checksumTrains) || (prefetchedSysData && prefetchedSysData.checksumTrains) || 0);
                            const trChecksumOk = (srvTrChecksum === 0 || localTrCount >= srvTrChecksum * 0.8);
                            if (!hasPendingTrForce && srvTrLatest > 0 && localTrTs >= srvTrLatest && trChecksumOk) {
                                const nextTrTs = Math.max(nowSmartMs, localTrTs, srvTrLatest);
                                const minHTrS = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MIN') || '24', 10);
                                const maxHTrS = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MAX') || '48', 10);
                                const freshTrTtl = (Math.floor(Math.random() * (maxHTrS - minHTrS + 1)) + minHTrS) * 60 * 60 * 1000;
                                localStorage.setItem('TRAINS_SYNC_TIMESTAMP', nextTrTs.toString());
                                localStorage.setItem('TRAINS_SYNC_TTL', freshTrTtl.toString());
                                willDownloadTrains = false;
                                needTrainsUpdate = false;
                            }
                        }
                    } else if (canSmartCheckTrains && smartTrainsSysRes.status === 'rejected' && smartSysRes.status === 'rejected') {
                        willDownloadTrains = false;
                    }
                } catch (smartErr) {
                    console.warn('[Smart TTL] Nie udało się zweryfikować wersji na serwerze (użyto cache):', smartErr);
                    if (canSmartCheckStations) willDownloadStations = false;
                    if (canSmartCheckOffices) willDownloadOffices = false;
                    if (canSmartCheckTrains) willDownloadTrains = false;
                }
            }

            // Czy konduktor może bezpiecznie przejść do pracy w tle na obecnych danych?
            const canContinueInBackground = !isHardLimitExceeded && hasValidStationsCache && hasValidTrainsCache;
            if (canContinueInBackground) {
                zbudujSelect();
                zbudujListePociagow();
                if (!window.stateRestored) {
                    window.restoreLastState();
                    window.stateRestored = true;
                }
            }

            // 5. Aktywacja Loadera i paska postępu wyłącznie przy faktycznym pobieraniu z chmury
            const dynamicComposition = document.getElementById('train-dynamic-composition');
            const btnMinimizeSync = document.getElementById('btnMinimizeSync');

            if (willDownloadStations || willDownloadOffices || willDownloadTrains) {
                window.showGlobalProgress();
                loaderActive = true;
                if (loader) {
                    if (dynamicComposition) dynamicComposition.innerHTML = window.getTrainIndicatorHTML(8);
                    loader.style.display = 'flex';
                    loader.style.opacity = '1';
                    const loaderH2 = loader.querySelector('h2');
                    const loaderP = loader.querySelector('p');
                    if (loaderH2) loaderH2.innerHTML = isMandatoryRemote ? 'Obowiązkowa aktualizacja baz...' : 'Synchronizacja bazy...';
                    if (loaderP) loaderP.innerText = isMandatoryRemote ? 'Pobieranie wymaganej aktualizacji danych. Proszę czekać.' : 'Proszę czekać, pociąg przywozi nowe dane.';
                }
                if (btnMinimizeSync) {
                    btnMinimizeSync.style.display = (canContinueInBackground && !isMandatoryRemote) ? 'inline-flex' : 'none';
                }
            }

            const progressBar = document.getElementById('syncProgressBar');
            const trainProgressText = document.getElementById('trainProgressText');
            const bgSyncBannerBar = document.getElementById('bgSyncBannerBar');
            const bgSyncBannerPct = document.getElementById('bgSyncBannerPct');

            if (progressContainer && loaderActive && !window._isSyncMinimized) progressContainer.style.display = 'block';
            if (progressBar) progressBar.style.width = '0%';
            if (trainProgressText) trainProgressText.innerText = '0%';
            if (bgSyncBannerBar) bgSyncBannerBar.style.width = '0%';
            if (bgSyncBannerPct) bgSyncBannerPct.innerText = '0%';

            const metaWeight = 8;
            const stationsWeight = willDownloadStations ? 14 : 0;
            const officesWeight = willDownloadOffices ? 44 : 0;
            const trainsWeight = willDownloadTrains ? 34 : 0;
            const totalWeight = Math.max(1, metaWeight + stationsWeight + officesWeight + trainsWeight);

            let accumulatedWeight = 0;
            let currentPctFloat = 0;
            let targetPct = 2;
            let ceilingPct = Math.round((metaWeight / totalWeight) * 100);

            const renderPct = (val) => {
                const clamped = Math.max(0, Math.min(100, Math.round(val)));
                if (progressBar) progressBar.style.width = clamped + '%';
                if (trainProgressText) trainProgressText.innerText = clamped + '%';
                if (bgSyncBannerBar) bgSyncBannerBar.style.width = clamped + '%';
                if (bgSyncBannerPct) bgSyncBannerPct.innerText = clamped + '%';
            };

            const setStageBounds = (minPct, maxCeilingPct) => {
                if (minPct > targetPct) targetPct = Math.min(99, minPct);
                if (maxCeilingPct > ceilingPct) ceilingPct = Math.min(99, maxCeilingPct);
                if (currentPctFloat < targetPct) {
                    currentPctFloat = Math.max(currentPctFloat, targetPct - 4);
                    renderPct(currentPctFloat);
                }
            };

            const advanceWeight = (addedWeight, nextStageExtraWeight = 0) => {
                accumulatedWeight += addedWeight;
                const milestone = Math.min(99, Math.round((accumulatedWeight / totalWeight) * 100));
                const nextCeiling = Math.min(96, Math.round(((accumulatedWeight + nextStageExtraWeight) / totalWeight) * 100));
                if (milestone > targetPct) targetPct = milestone;
                if (nextCeiling > ceilingPct) ceilingPct = nextCeiling;
            };

            if (loaderActive) {
                progressIntervalId = setInterval(() => {
                    if (currentPctFloat < targetPct) {
                        const step = Math.max(0.9, (targetPct - currentPctFloat) * 0.32);
                        currentPctFloat = Math.min(targetPct, currentPctFloat + step);
                        renderPct(currentPctFloat);
                    } else if (currentPctFloat < ceilingPct) {
                        const gap = ceilingPct - currentPctFloat;
                        const trickle = Math.max(0.18, gap * 0.045);
                        currentPctFloat = Math.min(ceilingPct, currentPctFloat + trickle);
                        renderPct(currentPctFloat);
                    }
                }, 65);
            }

            const netMsg = document.getElementById('networkStatus');
            const syncMsg = document.getElementById('syncTimestamp');

            // 6. Szybkie wyjście jeśli nie trzeba niczego pobierać
            if (!willDownloadStations && !willDownloadTrains && !force) {
                stopProgressTicker(100);
                const latestSyncVal = localStorage.getItem('TRAINS_SYNC_TIMESTAMP') || localStorage.getItem('STATIONS_SYNC_TIMESTAMP');
                const localDateStr = latestSyncVal ? formatPlDateTime(parseInt(latestSyncVal, 10)) : 'Brak';
                netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Echeck_circle\x3C/span\x3E Baza z pamięci podręcznej';
                netMsg.className = "msg-online";
                syncMsg.innerHTML = "Rozkłady pobrane: " + localDateStr;

                zbudujSelect();
                zbudujListePociagow();
                if (typeof window.renderPartialSyncWarning === 'function') window.renderPartialSyncWarning();
                if (typeof window.updateTrainSyncBanner === 'function') window.updateTrainSyncBanner();

                if (!window.stateRestored) {
                    window.restoreLastState();
                    window.stateRestored = true;
                }
                if (progressContainer) progressContainer.style.display = 'none';
                window.sendTelemetry('app_open_cache');

                if (loader) setTimeout(() => { loader.style.display = 'none'; }, 500);
                window.hideGlobalProgress();
                return;
            }

            // 7. Właściwe pobieranie z Firebase
            performedCloudSync = true;
            const dbBannerEl = document.getElementById('dbUpdateBanner');
            if (dbBannerEl) dbBannerEl.style.display = 'none';

            netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined spin icon-sm"\x3Esync\x3C/span\x3E Inicjalizacja pobierania...';
            netMsg.className = "msg-online";
            window.updateBgSyncBannerStage('Aktualizacja w tle: Sprawdzanie wersji...');

            let errors = [];
            let checksums = { stations: 0, offices: 0, trains: 0 };
            let serverDbStatusData = prefetchedSysData;
            let stationsDownloadFailed = false;
            let officesDownloadFailed = false;
            let trainsDownloadFailed = false;

            const [sysRes, trainsSysRes] = await Promise.allSettled([
                prefetchedSysData ? Promise.resolve(null) : getDoc(doc(db, 'system', 'db_status')),
                (willDownloadTrains && !prefetchedTrainsSysData) ? getDoc(doc(trainsDb, 'system', 'db_status')) : Promise.resolve(null)
            ]);
            if (!serverDbStatusData && sysRes.status === 'fulfilled' && sysRes.value && sysRes.value.exists()) {
                serverDbStatusData = sysRes.value.data();
                window._freshDbStatusCache = { ts: Date.now(), data: serverDbStatusData };
            } else if (!serverDbStatusData && sysRes.status === 'rejected') {
                console.warn("Nie udało się pobrać sum kontrolnych.");
            }
            if (serverDbStatusData) {
                checksums.stations = serverDbStatusData.checksumStations || 0;
                checksums.offices = serverDbStatusData.checksumOffices || 0;
                checksums.trains = serverDbStatusData.checksumTrains || 0;
                if (serverDbStatusData.kasyTtlMin) localStorage.setItem('AKB_CFG_KASY_MIN', serverDbStatusData.kasyTtlMin);
                if (serverDbStatusData.kasyTtlMax) localStorage.setItem('AKB_CFG_KASY_MAX', serverDbStatusData.kasyTtlMax);
                if (serverDbStatusData.trainsTtlMin) localStorage.setItem('AKB_CFG_TRAINS_MIN', serverDbStatusData.trainsTtlMin);
                if (serverDbStatusData.trainsTtlMax) localStorage.setItem('AKB_CFG_TRAINS_MAX', serverDbStatusData.trainsTtlMax);
                if (serverDbStatusData.hardLimitDays) localStorage.setItem('AKB_CFG_HARD_LIMIT', serverDbStatusData.hardLimitDays);
                localStorage.setItem('AKB_CFG_AKB_DISABLED', serverDbStatusData.disableAkbData === true ? 'true' : 'false');
                localStorage.setItem('AKB_CFG_TRAINS_DISABLED', serverDbStatusData.disableTrainsIc === true ? 'true' : 'false');
            }
            const resolvedTrainsStatusData = prefetchedTrainsSysData || ((trainsSysRes.status === 'fulfilled' && trainsSysRes.value && trainsSysRes.value.exists()) ? trainsSysRes.value.data() : null);
            if (resolvedTrainsStatusData && resolvedTrainsStatusData.checksumTrains > 0) {
                checksums.trains = resolvedTrainsStatusData.checksumTrains;
            }
            advanceWeight(metaWeight, willDownloadStations ? stationsWeight : (willDownloadOffices ? officesWeight : trainsWeight));

            let stMap = hasValidStationsCache ? cachedStationsDict : null;

            // -> POBIERANIE STACJI
            if (willDownloadStations) {
                const isAkbDisabled = localStorage.getItem('AKB_CFG_AKB_DISABLED') === 'true';
                if (isAkbDisabled) {
                    errors.push("Baza Stacji: Prace serwisowe (wymuszony tryb offline).");
                    stationsDownloadFailed = true;
                    advanceWeight(stationsWeight, willDownloadOffices ? officesWeight : trainsWeight);
                } else {
                    try {
                        netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined spin icon-sm"\x3Esync\x3C/span\x3E Pobieram słownik stacji...';
                        window.updateBgSyncBannerStage('Aktualizacja w tle: Pobieram słownik stacji...');
                        
                        const stDoc = await getDoc(doc(publicDb, 'public_data', 'stations_dict'));
                        if (!stDoc.exists()) {
                            throw new Error("Brak dokumentu stations_dict w chmurze.");
                        }
                        const stationsArray = stDoc.data().data || [];
                        if (!Array.isArray(stationsArray) || stationsArray.length === 0) {
                            throw new Error("Pusty słownik stacji z chmury.");
                        }
                        if (checksums.stations > 0 && stationsArray.length < (checksums.stations * 0.9)) {
                            throw new Error("BŁĄD SUMY KONTROLNEJ! Oczekiwano ok. " + checksums.stations + " stacji, pobrano " + stationsArray.length + ".");
                        }

                        const freshStMap = {}; 
                        const stCountriesMap = {};
                        const stZakladyMap = {};
                        stationsArray.forEach(data => {
                            freshStMap[data.epa] = data;
                            if(data.stacja) {
                                const upSt = String(data.stacja).toUpperCase().trim();
                                stCountriesMap[upSt] = data.poland === "NO" ? (data.country || "Zagranica") : "Polska";
                                if (data.poland !== "NO" && data.zakladIc) {
                                    stZakladyMap[upSt] = String(data.zakladIc).trim();
                                }
                            }
                        });
                        stMap = freshStMap;
                        window.stationCountries = stCountriesMap;
                        window.stationZaklady = stZakladyMap;
                        window._cachedStationList = Object.values(stMap);
                        const freshZakladBorders = Array.isArray(stDoc.data().zakladBorders) ? stDoc.data().zakladBorders : [];
                        const freshZakladBorderOverrides = Array.isArray(stDoc.data().zakladBorderOverrides) ? stDoc.data().zakladBorderOverrides : [];
                        window.zakladBorderPoints = freshZakladBorders;
                        window.zakladBorderOverrides = freshZakladBorderOverrides;
                        await localforage.setItem(STORAGE_KEY + '_STATIONS_DICT', stMap);
                        await localforage.setItem(STORAGE_KEY + '_COUNTRIES', stCountriesMap);
                        await localforage.setItem(STORAGE_KEY + '_ZAKLAD_BORDERS', freshZakladBorders);
                        await localforage.setItem(STORAGE_KEY + '_ZAKLAD_BORDER_OVERRIDES', freshZakladBorderOverrides);
                        
                        const srvForceSt = Math.max(
                            Number((serverDbStatusData && serverDbStatusData.forceSyncStationsAt) || 0),
                            Number((window._pendingForceSyncVersions && window._pendingForceSyncVersions.stations) || 0)
                        );
                        const srvStTs = Math.max(
                            Number((serverDbStatusData && (serverDbStatusData.lastUpdateStations || serverDbStatusData.lastUpdate)) || 0),
                            Number((serverDbStatusData && serverDbStatusData.lastSilentUpdateStations) || 0),
                            srvForceSt
                        );
                        const exactNowStations = Math.max(Date.now(), window.pendingServerVersionStations || 0, srvStTs);
                        window.pendingServerVersionStations = null;
                        localStorage.setItem('STATIONS_SYNC_TIMESTAMP', exactNowStations.toString());
                        localStorage.setItem('STATIONS_SYNC_DATE', formatPlDateTime(exactNowStations));
                        if (srvForceSt > 0) {
                            localStorage.setItem('AKB_ACK_FORCE_SYNC_STATIONS', String(Math.max(exactNowStations, srvForceSt)));
                        }
                        const minDSt = parseInt(localStorage.getItem('AKB_CFG_KASY_MIN') || '5', 10);
                        const maxDSt = parseInt(localStorage.getItem('AKB_CFG_KASY_MAX') || '10', 10);
                        const newStTtl = (Math.floor(Math.random() * (maxDSt - minDSt + 1)) + minDSt) * 24 * 60 * 60 * 1000;
                        localStorage.setItem('STATIONS_SYNC_TTL', newStTtl.toString());

                        // Jeśli pobrano tylko stacje, a nie pobieramy kas, aktualizujemy stacje w załadowanej pamięci kas
                        if (!willDownloadOffices && bazaDanych && bazaDanych.length > 0) {
                            bazaDanych.forEach(k => {
                                const epaStr = String(k.epa);
                                const sData = stMap[epaStr];
                                if (sData) {
                                    if (sData.stacja) k.stacja = sData.stacja;
                                    if (sData.wojewodztwo !== undefined) k.wojewodztwo = sData.wojewodztwo;
                                    if (sData.zakladIc !== undefined) k.zakladIc = sData.zakladIc;
                                    if (sData.lokalizacja_gps) {
                                        k.lat = sData.lokalizacja_gps.latitude;
                                        k.lng = sData.lokalizacja_gps.longitude;
                                    }
                                    k.odjazdy = sData.odjazdy || sData.departures || null;
                                    k.przyjazdy = sData.przyjazdy || sData.arrivals || null;
                                    k.kanaly_radiowe = sData.kanaly_radiowe || sData.radio || null;
                                    k.kanal_glowny = sData.kanal_glowny || null;
                                    k.gsm_r = (sData.gsm_r === 1 || sData.gsm_r === '1' || sData.gsm_r === true) ? 1 : 0;
                                }
                            });
                            await localforage.setItem(STORAGE_KEY, bazaDanych);
                        }

                        advanceWeight(stationsWeight, willDownloadOffices ? officesWeight : trainsWeight);
                    } catch(e) {
                        console.error("Błąd pobierania słownika stacji:", e);
                        errors.push("Słownik Stacji: " + formatFirebaseError(e));
                        stationsDownloadFailed = true;
                        advanceWeight(stationsWeight, willDownloadOffices ? officesWeight : trainsWeight);
                        if (hasValidStationsCache) {
                            stMap = cachedStationsDict;
                            const cachedCountriesRestore = await localforage.getItem(STORAGE_KEY + '_COUNTRIES');
                            if (cachedCountriesRestore) window.stationCountries = typeof cachedCountriesRestore === 'string' ? JSON.parse(cachedCountriesRestore) : cachedCountriesRestore;
                        }
                    }
                }
            }

            // Stacja Alert nie synchronizuje baz kas biletowych — pobieramy wyłącznie słownik stacji GPS i rozkłady pociągów.

            // --- POBIERANIE POCIĄGÓW ---
            if (willDownloadTrains) {
                const isTrainsDisabled = localStorage.getItem('AKB_CFG_TRAINS_DISABLED') === 'true';
                if (isTrainsDisabled) {
                    errors.push("Baza Pociągów: Prace serwisowe (wymuszony tryb offline).");
                    trainsDownloadFailed = true;
                    advanceWeight(trainsWeight, 0);
                    if (hasValidTrainsCache) bazaPociagow = cachedTrains;
                } else {
                    try {
                        netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined spin icon-sm"\x3Esync\x3C/span\x3E Pobieram paczki tras...';
                        window.updateBgSyncBannerStage('Aktualizacja w tle: Pobieram rozkłady pociągów...');
                        setStageBounds(targetPct, 94);
                        let loadedTrains = [];
                        const trSnap = await getDocs(collection(trainsDb, 'pociagi_ic'));
                        setStageBounds(92, 98);
                        trSnap.forEach(d => {
                            if (d.id.startsWith('bucket_')) {
                                const daneZKoszyka = d.data().dane || [];
                                loadedTrains.push(...daneZKoszyka);
                            }
                        });
                        
                        netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined spin icon-sm"\x3Esync\x3C/span\x3E Weryfikuję integralność tras...';

                        if (loadedTrains.length === 0) {
                            throw new Error("Pusta baza pociągów z chmury (0 tras). Zachowano dotychczasową pamięć podręczną.");
                        }
                        if (checksums.trains > 0 && loadedTrains.length < (checksums.trains * 0.8)) {
                            throw new Error("BŁĄD SUMY KONTROLNEJ! Oczekiwano ok. " + checksums.trains + " pociągów, pobrano " + loadedTrains.length + ".");
                        }

                        bazaPociagow = loadedTrains;
                        setStageBounds(96, 99);
                        await localforage.setItem(TRAINS_KEY, loadedTrains);
                        try {
                            const resSnap = await getDoc(doc(trainsDb, 'system', 'reservations_zrj'));
                            if (resSnap.exists()) {
                                const rawRes = resSnap.data() || {};
                                const resList = Array.isArray(rawRes.zrjList) ? rawRes.zrjList : [];
                                const resPayload = { zrjList: resList, notices: rawRes.notices || null };
                                applyCachedReservationsPayload(resPayload);
                                await localforage.setItem(RESERVATIONS_KEY, resPayload);
                                const srvForceRes = Math.max(
                                    Number((serverDbStatusData && serverDbStatusData.forceSyncReservationsAt) || 0),
                                    Number((window._pendingForceSyncVersions && window._pendingForceSyncVersions.reservations) || 0)
                                );
                                const resTs = Math.max(Date.now(), rawRes.lastUpdateReservations || 0, srvForceRes);
                                localStorage.setItem('RESERVATIONS_SYNC_TIMESTAMP', String(resTs));
                                if (srvForceRes > 0) {
                                    localStorage.setItem('AKB_ACK_FORCE_SYNC_RESERVATIONS', String(Math.max(resTs, srvForceRes)));
                                }
                            }
                        } catch (resErr) {
                            console.warn('[Reservations] Błąd synchronizacji słownika ZRJ podczas pobierania tras:', resErr);
                        }
                        advanceWeight(trainsWeight, 0);
                        
                        const srvForceTr = Math.max(
                            Number((serverDbStatusData && serverDbStatusData.forceSyncTrainsAt) || 0),
                            Number((window._pendingForceSyncVersions && window._pendingForceSyncVersions.trains) || 0)
                        );
                        const srvTrTs = Math.max(
                            Number((resolvedTrainsStatusData && (resolvedTrainsStatusData.lastUpdateTrains || resolvedTrainsStatusData.lastUpdate)) || 0),
                            Number((serverDbStatusData && (serverDbStatusData.lastUpdateTrains || serverDbStatusData.lastUpdate)) || 0),
                            srvForceTr
                        );
                        const exactNowTrains = Math.max(Date.now(), window.pendingServerVersionTrains || 0, srvTrTs);
                        window.pendingServerVersionTrains = null;
                        localStorage.setItem('TRAINS_SYNC_TIMESTAMP', exactNowTrains.toString());
                        if (srvForceTr > 0) {
                            localStorage.setItem('AKB_ACK_FORCE_SYNC_TRAINS', String(Math.max(exactNowTrains, srvForceTr)));
                        }
                        const minHTr = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MIN') || '24', 10);
                        const maxHTr = parseInt(localStorage.getItem('AKB_CFG_TRAINS_MAX') || '48', 10);
                        const newTrainsTtl = (Math.floor(Math.random() * (maxHTr - minHTr + 1)) + minHTr) * 60 * 60 * 1000;
                        localStorage.setItem('TRAINS_SYNC_TTL', newTrainsTtl.toString());
                    } catch (e) {
                        console.error("Błąd pobierania pociągów:", e);
                        errors.push("Baza Pociągów (trasy-ic): " + formatFirebaseError(e));
                        trainsDownloadFailed = true;
                        advanceWeight(trainsWeight, 0);
                        if (hasValidTrainsCache) bazaPociagow = cachedTrains;
                    }
                }
            }

            stopProgressTicker(100);
            if (btnMinimizeSync) btnMinimizeSync.style.display = 'none';

            // 8. FINALIZACJA WIDOKU
            if (willDownloadTrains) {
                window.partialSyncTrainsFailed = trainsDownloadFailed;
            }

            const partialFailure = trainsDownloadFailed && !officesDownloadFailed && !stationsDownloadFailed && (willDownloadOffices || (bazaDanych && bazaDanych.length > 0));

            if (errors.length > 0) {
                if (partialFailure) {
                    netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm" style="color:var(--break);"\x3Ewarning\x3C/span\x3E Poci\u0105gi offline / Kasy OK';
                    netMsg.className = "msg-online";
                } else {
                    netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ewifi_off\x3C/span\x3E Tryb Offline / Ograniczony';
                    netMsg.className = "msg-offline";
                }
                syncMsg.innerHTML = "Baza z cache: " + (formatPlDateTime(parseInt(localStorage.getItem('TRAINS_SYNC_TIMESTAMP') || localStorage.getItem('STATIONS_SYNC_TIMESTAMP') || '0', 10)) || 'Brak daty');
                
                if (force && !isMandatoryRemote && !window._isSyncMinimized) {
                    const menuEl = document.getElementById('menuOverlay');
                    if (menuEl) menuEl.classList.remove('active');
                    alert("Informacja serwisowa / Błędy sieci:\n\n" + errors.join("\n") + "\n\nAplikacja pracuje w oparciu o pamięć podręczną terminala.");
                }
                
                window.sendTelemetry('sync_failed');
            } else {
                window.partialSyncTrainsFailed = false;
                netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ecloud_done\x3C/span\x3E Zsynchronizowano';
                syncMsg.innerHTML = "Rozkłady pobrane: " + (formatPlDateTime(parseInt(localStorage.getItem('TRAINS_SYNC_TIMESTAMP') || localStorage.getItem('STATIONS_SYNC_TIMESTAMP') || '0', 10)) || formatPlDateTime(new Date()));
                window.sendTelemetry(isMandatoryRemote ? 'forced_remote_sync' : (force ? 'forced_manual_sync' : 'scheduled_main_sync'));
            }

            if (loaderActive && !window._isSyncMinimized) {
                const menuEl = document.getElementById('menuOverlay');
                if (menuEl) menuEl.classList.remove('active');
                const loaderH2 = loader ? loader.querySelector('h2') : null;
                const loaderP = loader ? loader.querySelector('p') : null;
                if (errors.length === 0) {
                    if (loaderH2) loaderH2.innerHTML = '\x3Cspan class="material-symbols-outlined" style="vertical-align: middle; color: var(--success); font-size: 2.2rem; margin-right: 8px;"\x3Echeck_circle\x3C/span\x3E Gotowe!';
                    if (loaderP) loaderP.innerText = 'Nowe dane zostały rozładowane i są gotowe do pracy.';
                } else if (partialFailure) {
                    if (loaderH2) loaderH2.innerHTML = '\x3Cspan class="material-symbols-outlined" style="vertical-align: middle; color: var(--break); font-size: 2.2rem; margin-right: 8px;"\x3Ewarning\x3C/span\x3E Pobrano częściowo';
                    if (loaderP) loaderP.innerText = 'Słownik stacji jest aktualny. Baza pociągów nie mogła zostać zaktualizowana i pracuje w trybie offline.';
                } else {
                    if (loaderH2) loaderH2.innerHTML = '\x3Cspan class="material-symbols-outlined" style="vertical-align: middle; color: var(--danger); font-size: 2.2rem; margin-right: 8px;"\x3Ewifi_off\x3C/span\x3E Tryb Offline';
                    if (loaderP) loaderP.innerText = 'Nie udało się połączyć z bazą w chmurze. Aplikacja pracuje na pamięci podręcznej.';
                }
            }

            // Aktualizacja banera pracy w tle po zakończeniu synchronizacji
            if (window._isSyncMinimized) {
                const bgBanner = document.getElementById('bgSyncBanner');
                const bgHeader = document.getElementById('bgSyncBannerHeader');
                const bgIcon = document.getElementById('bgSyncBannerIcon');
                const bgTitle = document.getElementById('bgSyncBannerTitle');
                const bgPct = document.getElementById('bgSyncBannerPct');
                const bgDesc = document.getElementById('bgSyncBannerDesc');
                const bgBar = document.getElementById('bgSyncBannerBar');

                if (bgBanner) {
                    if (errors.length === 0) {
                        bgBanner.style.background = 'var(--open-bg-subtle)';
                        bgBanner.style.borderColor = 'var(--open)';
                        if (bgHeader) bgHeader.style.color = 'var(--open)';
                        if (bgIcon) { bgIcon.className = 'material-symbols-outlined icon-sm'; bgIcon.innerText = 'check_circle'; }
                        if (bgTitle) bgTitle.innerText = 'Aktualizacja w tle zakończona!';
                        if (bgPct) { bgPct.style.color = 'var(--open)'; bgPct.innerText = '100%'; }
                        if (bgDesc) bgDesc.innerHTML = 'Wszystkie bazy danych zostały pomyślnie pobrane. \x3Cstrong\x3EPrezentowane dane są już w pełni aktualne.\x3C/strong\x3E';
                        if (bgBar) bgBar.style.background = 'var(--open)';
                    } else if (partialFailure) {
                        bgBanner.style.background = 'var(--break-bg-subtle)';
                        bgBanner.style.borderColor = 'var(--break)';
                        if (bgHeader) bgHeader.style.color = 'var(--break)';
                        if (bgIcon) { bgIcon.className = 'material-symbols-outlined icon-sm'; bgIcon.innerText = 'warning'; }
                        if (bgTitle) bgTitle.innerText = 'Zaktualizowano częściowo';
                        if (bgPct) { bgPct.style.color = 'var(--break)'; bgPct.innerText = '100%'; }
                        if (bgDesc) bgDesc.innerHTML = 'Słownik stacji jest aktualny, natomiast baza pociągów pozostała w trybie offline.';
                        if (bgBar) bgBar.style.background = 'var(--break)';
                    } else {
                        bgBanner.style.background = 'var(--closed-bg-subtle)';
                        bgBanner.style.borderColor = 'var(--closed)';
                        if (bgHeader) bgHeader.style.color = 'var(--closed)';
                        if (bgIcon) { bgIcon.className = 'material-symbols-outlined icon-sm'; bgIcon.innerText = 'wifi_off'; }
                        if (bgTitle) bgTitle.innerText = 'Nie udało się pobrać aktualizacji';
                        if (bgPct) { bgPct.style.color = 'var(--closed)'; bgPct.innerText = ''; }
                        if (bgDesc) bgDesc.innerHTML = 'Brak połączenia z chmurą. Aplikacja nadal korzysta z danych zapisanych w pamięci podręcznej.';
                        if (bgBar) bgBar.style.background = 'var(--closed)';
                    }

                    window._bgSyncBannerHideTimer = setTimeout(() => {
                        if (bgBanner) bgBanner.style.display = 'none';
                        window._isSyncMinimized = false;
                    }, 3200);
                }
            }
            
            zbudujSelect();
            zbudujListePociagow();
            
            if (typeof window.renderPartialSyncWarning === 'function') window.renderPartialSyncWarning();
            if (typeof window.updateTrainSyncBanner === 'function') window.updateTrainSyncBanner();
            
            if (!window.stateRestored) {
                window.restoreLastState();
                window.stateRestored = true;
            } else if (
                (window._isSyncMinimized && document.getElementById('mainStatusBox')?.style.display === 'block') ||
                (willDownloadTrains && !trainsDownloadFailed && currentMode === 'train') ||
                ((willDownloadOffices || willDownloadStations) && (!officesDownloadFailed || !stationsDownloadFailed) && (currentMode === 'station' || currentMode === 'train') && document.getElementById('mainStatusBox')?.style.display === 'block')
            ) {
                // Bezszwowe przeliczenie aktualnie otwartej stacji lub trasy pociągu na świeżych danych
                try {
                    const savedScrollY = window.scrollY;
                    wyswietlWidok();
                    setTimeout(() => window.scrollTo(0, savedScrollY), 40);
                } catch(e) {}
            }

            if (typeof window.updateStats === 'function') window.updateStats();

            setTimeout(() => { 
                window.hideGlobalProgress();
                if (progressContainer) progressContainer.style.display = 'none'; 
                
                if (loader && loaderActive && !window._isSyncMinimized) {
                    loader.style.transition = 'opacity 0.4s ease';
                    loader.style.opacity = '0';
                    setTimeout(() => {
                        loader.style.display = 'none';
                        loader.style.opacity = '1';
                    }, 400);
                }
                if (typeof window.renderFooter === 'function') window.renderFooter(); 
            }, (loaderActive && !window._isSyncMinimized) ? 1800 : 800);
        } finally {
            stopProgressTicker();
            if (force) resetMenuRefreshButtons();
            window._isSyncingData = false;
            window._activeSyncPromise = null;
        }

        if (performedCloudSync && !skipPostCheck && typeof window.checkDbVersion === 'function') {
            try { await window.checkDbVersion(); } catch (e) {}
        }

        if (window._queuedForceSyncType) {
            const nextType = window._queuedForceSyncType;
            const nextMandatory = window._queuedForceSyncMandatory === true;
            window._queuedForceSyncType = null;
            window._queuedForceSyncMandatory = false;
            return window.pobierzDane(nextType, true, false, nextMandatory ? { mandatoryRemote: true } : null);
        }
    })();

    window._activeSyncPromise = runPromise;
    return runPromise;
};

// ==========================================
// FUNKCJE POMOCNICZE WIDOKU 
// ==========================================
function getField(kasa, category, field) {
    if (!kasa) return null;
    if (kasa[`${category}_${field}`] !== undefined) return kasa[`${category}_${field}`];
    if (kasa[`${category}.${field}`] !== undefined) return kasa[`${category}.${field}`];
    if (kasa[category] && typeof kasa[category] === 'object' && kasa[category] !== null && kasa[category][field] !== undefined) {
        return kasa[category][field];
    }
    return null;
}

const DAY_INDEX_TO_KEY = ['nd', 'pn', 'wt', 'sr', 'czw', 'pt', 'sob'];
const CUSTOM_DAY_ORDER = ['pn', 'wt', 'sr', 'czw', 'pt', 'sob', 'nd'];
const CUSTOM_DAY_SHORTS = { pn: 'Pn', wt: 'Wt', sr: 'Śr', czw: 'Czw', pt: 'Pt', sob: 'Sob', nd: 'Nd' };

function normalizeOfficeSchedule(kasa) {
    if (!kasa) return [];
    if (Array.isArray(kasa.harmonogram) && kasa.harmonogram.length > 0) {
        return kasa.harmonogram;
    }
    if (kasa.tryb_harmonogramu === 'niestandardowy' && Array.isArray(kasa.harmonogram_niestandardowy) && kasa.harmonogram_niestandardowy.length > 0) {
        return kasa.harmonogram_niestandardowy;
    }
    const hPn = getField(kasa, 'godziny', 'pn_pt');
    const pPn = getField(kasa, 'przerwy', 'pn_pt') || 'Brak';
    const hSob = getField(kasa, 'godziny', 'sob');
    const pSob = getField(kasa, 'przerwy', 'sob') || 'Brak';
    const hNd = getField(kasa, 'godziny', 'nd');
    const pNd = getField(kasa, 'przerwy', 'nd') || 'Brak';
    if ((!hPn || String(hPn).trim() === '') && (!hSob || String(hSob).trim() === '') && (!hNd || String(hNd).trim() === '')) {
        return [];
    }
    return [
        { dni: ['pn', 'wt', 'sr', 'czw', 'pt'], godziny: hPn || 'Zamknięte', przerwy: pPn },
        { dni: ['sob'], godziny: hSob || 'Zamknięte', przerwy: pSob },
        { dni: ['nd'], godziny: hNd || 'Zamknięte', przerwy: pNd }
    ];
}

function findCustomGroupForDayKey(groups, dayKey) {
    if (!Array.isArray(groups)) return null;
    for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        if (g && Array.isArray(g.dni) && g.dni.includes(dayKey)) {
            return g;
        }
    }
    return null;
}

function formatCustomDaysLabel(daysArr, appendHolidayToNd = false) {
    if (!Array.isArray(daysArr) || daysArr.length === 0) return '-';
    const indices = Array.from(new Set(daysArr.map(d => CUSTOM_DAY_ORDER.indexOf(d)).filter(i => i >= 0))).sort((a, b) => a - b);
    if (indices.length === 0) return '-';
    if (indices.length === 7) return appendHolidayToNd ? 'Codziennie / Św' : 'Codziennie';

    const ranges = [];
    let start = indices[0];
    let prev = indices[0];
    for (let i = 1; i <= indices.length; i++) {
        const cur = indices[i];
        if (cur === prev + 1) {
            prev = cur;
        } else {
            if (prev - start >= 2) {
                ranges.push(CUSTOM_DAY_SHORTS[CUSTOM_DAY_ORDER[start]] + '–' + CUSTOM_DAY_SHORTS[CUSTOM_DAY_ORDER[prev]]);
            } else if (prev - start === 1) {
                ranges.push(CUSTOM_DAY_SHORTS[CUSTOM_DAY_ORDER[start]] + ', ' + CUSTOM_DAY_SHORTS[CUSTOM_DAY_ORDER[prev]]);
            } else {
                ranges.push(CUSTOM_DAY_SHORTS[CUSTOM_DAY_ORDER[start]]);
            }
            start = cur;
            prev = cur;
        }
    }
    let label = ranges.join(', ');
    if (appendHolidayToNd && daysArr.includes('nd')) {
        label += ' / Św';
    }
    return label;
}

function escapeHTML(str) {
    if (!str) return '';
    return String(str).replace(/[&<>'"]/g, tag => ({
        '&': '&' + 'amp;', 
        '<': '&' + 'lt;', 
        '>': '&' + 'gt;', 
        "'": '&' + '#39;', 
        '"': '&' + 'quot;'
    }[tag] || tag));
}

function parseFormatting(str) {
    if (!str) return '';
    let safeStr = escapeHTML(str)
        .replace(/\*\*(.*?)\*\*/g, '\x3Cstrong\x3E$1\x3C/strong\x3E')
        .replace(/\*(.*?)\*/g, '\x3Cem\x3E$1\x3C/em\x3E')
        .replace(/__(.*?)__/g, '\x3Cu\x3E$1\x3C/u\x3E');

    safeStr = safeStr
        .replace(/\[left\]([\s\S]*?)\[\/left\]/gi, function(_, inner) {
            return '\x3Cdiv class="ann-align-block" style="text-align: left; width: 100%;"\x3E' + inner.replace(/^\n+|\n+$/g, '') + '\x3C/div\x3E';
        })
        .replace(/\[center\]([\s\S]*?)\[\/center\]/gi, function(_, inner) {
            return '\x3Cdiv class="ann-align-block" style="text-align: center; width: 100%;"\x3E' + inner.replace(/^\n+|\n+$/g, '') + '\x3C/div\x3E';
        })
        .replace(/\[right\]([\s\S]*?)\[\/right\]/gi, function(_, inner) {
            return '\x3Cdiv class="ann-align-block" style="text-align: right; width: 100%;"\x3E' + inner.replace(/^\n+|\n+$/g, '') + '\x3C/div\x3E';
        });

    return safeStr
        .replace(/\n(?=\x3Cdiv class="ann-align-block")/g, '')
        .replace(/(\x3C\/div\x3E)\n/g, '$1')
        .replace(/\n/g, '\x3Cbr\x3E');
}

function getCarrierLink(carrierName) {
    if (!carrierName) return null;
    const upperName = String(carrierName).toUpperCase();
    for (let key in BAZA_LINKOW) {
        if (key.toUpperCase() === upperName) return BAZA_LINKOW[key];
    }
    return null;
}

function sprawdzCzyStareDane(dateString) {
    if (!dateString || String(dateString).trim() === 'Brak danych') return false;
    try {
        let justDate = String(dateString).split(',')[0].trim(); 
        
        if (justDate.includes('.')) {
            const parts = justDate.split('.');
            if (parts.length === 3) {
                justDate = parts[2] + '-' + parts[1].padStart(2, '0') + '-' + parts[0].padStart(2, '0'); 
            }
        }
        
        const m = justDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        let parsedDate = m
            ? new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10))
            : new Date(justDate);
        if (isNaN(parsedDate.getTime())) return false; 
        
        const limitDays = parseInt(localStorage.getItem('AKB_CFG_HARD_LIMIT') || '30', 10);
        const now = new Date();
        const limitDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - limitDays);
        return parsedDate < limitDate;
    } catch (e) {
        return false;
    }
}


let _cachedHolidaysJson = null;
let _cachedHolidaysList = null;

function sprawdzSwieto(targetDate) {
    const d = (targetDate instanceof Date) ? targetDate : new Date(); 
    const y = d.getFullYear(); 
    const m = String(d.getMonth() + 1).padStart(2, '0'); 
    const day = String(d.getDate()).padStart(2, '0');
    
    // Formaty do porównania: stałe (np. 11-11) i ruchome (np. 2026-04-05)
    const targetMMDD = m + "-" + day;
    const targetYYYYMMDD = y + "-" + m + "-" + day;
    
    try {
        const holidaysJson = localStorage.getItem('AKB_HOLIDAYS');
        if (holidaysJson) {
            if (holidaysJson !== _cachedHolidaysJson) {
                _cachedHolidaysJson = holidaysJson;
                _cachedHolidaysList = JSON.parse(holidaysJson);
            }
            if (Array.isArray(_cachedHolidaysList)) {
                // Szukamy czy dzisiejsza data pasuje do któregokolwiek wpisu z bazy
                const found = _cachedHolidaysList.find(h => h && (h.date === targetMMDD || h.date === targetYYYYMMDD));
                if (found) {
                    return found.name;
                }
            }
        } else {
            _cachedHolidaysJson = null;
            _cachedHolidaysList = null;
        }
    } catch (e) {
        console.warn("Błąd parsowania słownika świąt z pamięci telefonu.");
    }
    
    return null;
}

// ============================================================================
// WERYFIKATOR DOKŁADNOŚCI ZEGARA URZĄDZENIA (STYL TIME.IS • HTTP RTT / UTC)
// ============================================================================
const CLOCK_SYNC_CACHE_KEY = 'AKB_CLOCK_SYNC_CACHE_V1';
const CLOCK_SYNC_TTL_MS = 30 * 60 * 1000; // 30 minut ważności poprawnego pomiaru zegara między uruchomieniami PWA

window._clockSyncState = {
    status: 'idle', // 'idle' | 'checking' | 'ok' | 'warn' | 'error' | 'offline'
    offsetMs: null, // >0 = zegar urządzenia spieszy się, <0 = spóźnia się
    accuracyMs: null,
    rttMs: null,
    tzMismatch: false,
    deviceTz: '',
    lastCheckedMs: 0,
    sourceLabel: 'Firebase Edge (UTC/NTP)'
};

(function hydrateClockSyncStateFromCache() {
    try {
        const raw = localStorage.getItem(CLOCK_SYNC_CACHE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.status !== 'ok' || !parsed.lastCheckedMs) return;
        const ageMs = Date.now() - Number(parsed.lastCheckedMs);
        if (ageMs < 0 || ageMs >= CLOCK_SYNC_TTL_MS) return;
        let currentTz = '';
        try { currentTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
        if (parsed.deviceTz && currentTz && parsed.deviceTz !== currentTz) return;
        window._clockSyncState.status = parsed.status;
        window._clockSyncState.offsetMs = parsed.offsetMs;
        window._clockSyncState.accuracyMs = parsed.accuracyMs;
        window._clockSyncState.rttMs = parsed.rttMs;
        window._clockSyncState.tzMismatch = Boolean(parsed.tzMismatch);
        window._clockSyncState.deviceTz = parsed.deviceTz || currentTz;
        window._clockSyncState.lastCheckedMs = Number(parsed.lastCheckedMs);
    } catch (e) {}
})();

function _formatClockOffsetText(offsetMs, compact = false) {
    if (offsetMs === null || offsetMs === undefined || isNaN(offsetMs)) return '—';
    const absMs = Math.abs(offsetMs);
    const sign = offsetMs >= 0 ? '+' : '-';
    if (absMs < 1000) {
        return sign + (absMs / 1000).toFixed(1).replace('.', ',') + ' s';
    }
    const totalSec = Math.round(absMs / 1000);
    if (totalSec < 60) {
        return sign + totalSec + ' s';
    }
    const totalMin = Math.floor(totalSec / 60);
    const remSec = totalSec % 60;
    if (totalMin < 60) {
        return compact
            ? (sign + totalMin + 'm ' + (remSec > 0 ? (remSec + 's') : ''))
            : (sign + totalMin + ' min' + (remSec > 0 ? (' ' + remSec + ' s') : ''));
    }
    const hours = Math.floor(totalMin / 60);
    const remMin = totalMin % 60;
    return compact
        ? (sign + hours + 'h ' + remMin + 'm')
        : (sign + hours + ' godz.' + (remMin > 0 ? (' ' + remMin + ' min') : ''));
}

function _checkPolishTimezoneMatch(refDate) {
    let deviceTz = '';
    try {
        deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (e) {}
    try {
        const d = refDate instanceof Date ? refDate : new Date();
        const localHM = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
        const warsawParts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/Warsaw',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).format(d);
        const mismatch = Boolean(warsawParts && localHM !== warsawParts);
        return { deviceTz: deviceTz || 'Nieznana', mismatch: mismatch };
    } catch (e) {
        return { deviceTz: deviceTz || 'Nieznana', mismatch: false };
    }
}

window.renderClockSyncPanel = function() {
    const panel = document.getElementById('clockSyncPanel');
    if (!panel || panel.hidden) return;
    const st = window._clockSyncState || {};
    const now = new Date();
    const devTimeStr = now.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const hasOffset = (typeof st.offsetMs === 'number' && !isNaN(st.offsetMs));
    const refDate = hasOffset ? new Date(now.getTime() - st.offsetMs) : null;
    const refTimeStr = refDate
        ? refDate.toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '—';

    let headline = 'Sprawdzanie dokładności zegara...';
    let subline = 'Pomiar opóźnienia sieci (RTT) względem czasu wzorcowego UTC.';
    let toneCls = 'is-checking';
    let iconName = 'sync';

    if (st.status === 'ok') {
        headline = 'Twój zegar jest dokładny';
        const accSec = st.accuracyMs ? (' (±' + (st.accuracyMs / 1000).toFixed(1).replace('.', ',') + ' s)') : '';
        subline = 'Różnica mieści się w normie: ' + _formatClockOffsetText(st.offsetMs, false) + accSec + '.';
        toneCls = 'is-ok';
        iconName = 'verified';
    } else if (st.status === 'warn' || st.status === 'error') {
        if (st.tzMismatch && (!hasOffset || Math.abs(st.offsetMs) < 2500)) {
            headline = 'Inna strefa czasowa niż polska';
            subline = 'Urządzenie używa strefy ' + (st.deviceTz || 'innej') + ' zamiast Europe/Warsaw. Może to wpływać na statusy kas i pozycję pociągu.';
        } else {
            const dirTxt = st.offsetMs > 0 ? 'spieszy się' : 'spóźnia się';
            headline = 'Zegar urządzenia ' + dirTxt + ' o ' + _formatClockOffsetText(Math.abs(st.offsetMs), false).replace(/^\+/, '');
            subline = (st.status === 'error'
                ? 'Rozjazd przekracza 15 s i może przekłamywać statusy kas oraz pozycję pociągu. Włącz automatyczną datę i godzinę w ustawieniach telefonu.'
                : 'Niewielkie odchylenie zegara urządzenia względem czasu wzorcowego.');
        }
        toneCls = st.status === 'error' ? 'is-error' : 'is-warn';
        iconName = st.status === 'error' ? 'error' : 'warning';
    } else if (st.status === 'offline') {
        headline = 'Brak połączenia z siecią';
        subline = 'Weryfikacja czasu wzorcowego wymaga dostępu do internetu.';
        toneCls = 'is-offline';
        iconName = 'wifi_off';
    }

    const lastCheckStr = st.lastCheckedMs
        ? new Date(st.lastCheckedMs).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '—';

    panel.innerHTML =
        '\x3Cdiv class="clock-sync-card ' + toneCls + '"\x3E' +
            '\x3Cdiv class="clock-sync-head"\x3E' +
                '\x3Cdiv class="clock-sync-title-wrap"\x3E' +
                    '\x3Cspan class="material-symbols-outlined' + (st.status === 'checking' ? ' spin' : '') + '"\x3E' + iconName + '\x3C/span\x3E' +
                    '\x3Cdiv\x3E' +
                        '\x3Cdiv class="clock-sync-headline"\x3E' + escapeHTML(headline) + '\x3C/div\x3E' +
                        '\x3Cdiv class="clock-sync-subline"\x3E' + escapeHTML(subline) + '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
                '\x3Cbutton type="button" class="clock-sync-close-btn" onclick="window.toggleClockSyncPanel(false)" aria-label="Zamknij"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
                '\x3C/button\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="clock-sync-times-grid"\x3E' +
                '\x3Cdiv class="clock-sync-time-box"\x3E' +
                    '\x3Cspan class="clock-sync-time-lbl"\x3ECzas wzorcowy (PL)\x3C/span\x3E' +
                    '\x3Cspan class="clock-sync-time-val" id="clockSyncRefTime"\x3E' + escapeHTML(refTimeStr) + '\x3C/span\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="clock-sync-time-box"\x3E' +
                    '\x3Cspan class="clock-sync-time-lbl"\x3ECzas urządzenia\x3C/span\x3E' +
                    '\x3Cspan class="clock-sync-time-val" id="clockSyncDevTime"\x3E' + escapeHTML(devTimeStr) + '\x3C/span\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="clock-sync-meta-row"\x3E' +
                '\x3Cspan\x3EStrefa: \x3Cstrong\x3E' + escapeHTML(st.deviceTz || 'Europe/Warsaw') + '\x3C/strong\x3E\x3C/span\x3E' +
                (st.rttMs !== null && st.rttMs !== undefined ? ('\x3Cspan\x3ERTT: \x3Cstrong\x3E' + Math.round(st.rttMs) + ' ms\x3C/strong\x3E\x3C/span\x3E') : '') +
                '\x3Cspan\x3EPomiar: \x3Cstrong\x3E' + escapeHTML(lastCheckStr) + '\x3C/strong\x3E\x3C/span\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="clock-sync-actions"\x3E' +
                '\x3Cbutton type="button" class="clock-sync-recheck-btn" onclick="window.sprawdzDokladnoscZegara(true)"' + (st.status === 'checking' ? ' disabled' : '') + '\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm' + (st.status === 'checking' ? ' spin' : '') + '"\x3Esync\x3C/span\x3E Sprawdź ponownie' +
                '\x3C/button\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';
};

window.toggleClockSyncPanel = function(forceState) {
    const panel = document.getElementById('clockSyncPanel');
    if (!panel) return;
    const willOpen = (typeof forceState === 'boolean') ? forceState : panel.hidden;
    panel.hidden = !willOpen;
    if (willOpen) {
        if (window._clockSyncState.status === 'idle' || (Date.now() - (window._clockSyncState.lastCheckedMs || 0) > 5 * 60 * 1000)) {
            window.sprawdzDokladnoscZegara(false);
        }
        window.renderClockSyncPanel();
    }
};

window.sprawdzDokladnoscZegara = async function(force = false) {
    const st = window._clockSyncState;
    if (st.status === 'checking') return;
    const nowMs = Date.now();
    const minCooldown = (st.status === 'ok') ? CLOCK_SYNC_TTL_MS : 60000;
    if (!force && st.lastCheckedMs && (nowMs - st.lastCheckedMs >= 0) && (nowMs - st.lastCheckedMs < minCooldown) && st.status !== 'idle' && st.status !== 'offline') {
        return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        st.status = 'offline';
        window.renderClockSyncPanel();
        return;
    }

    st.status = 'checking';
    window.renderClockSyncPanel();

    const samples = [];
    const hostName = (window.location && window.location.hostname) ? String(window.location.hostname).toLowerCase() : '';
    const isLocalOrigin = !hostName || hostName === 'localhost' || hostName === '127.0.0.1' || hostName.endsWith('.local') || (window.location && window.location.protocol === 'file:');
    const probeUrls = isLocalOrigin
        ? ['https://cdn.jsdelivr.net/npm/localforage@1.10.0/dist/localforage.min.js']
        : [
            window.location.origin + '/env.js',
            'https://cdn.jsdelivr.net/npm/localforage@1.10.0/dist/localforage.min.js'
        ];

    for (let uIdx = 0; uIdx < probeUrls.length && samples.length === 0; uIdx++) {
        const probeUrlBase = probeUrls[uIdx];
        for (let i = 0; i < 3; i++) {
            if (i > 0) {
                await new Promise(function(res) { setTimeout(res, 180); });
            }
            const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            const timerId = controller ? setTimeout(function() { controller.abort(); }, 3500) : null;
            try {
                const t0 = Date.now();
                const resp = await fetch(probeUrlBase + '?_t=' + t0 + '_' + i, {
                    method: 'HEAD',
                    cache: 'no-store',
                    signal: controller ? controller.signal : undefined
                });
                const t1 = Date.now();
                const dateHdr = resp.headers ? resp.headers.get('date') : null;
                if (dateHdr) {
                    const serverSecMs = Date.parse(dateHdr);
                    if (!isNaN(serverSecMs) && serverSecMs > 0) {
                        const rtt = Math.max(0, t1 - t0);
                        samples.push({
                            t0: t0,
                            t1: t1,
                            rtt: rtt,
                            localMid: t0 + rtt / 2,
                            serverSecMs: serverSecMs
                        });
                    }
                }
            } catch (e) {
                // Pojedyncza nieudana próba — kontynuuj kolejną
            } finally {
                if (timerId) clearTimeout(timerId);
            }
        }
    }

    if (samples.length === 0) {
        st.status = 'offline';
        st.lastCheckedMs = Date.now();
        window.renderClockSyncPanel();
        return;
    }

    // Wykrycie krawędzi zmiany sekundy między kolejnymi próbkami (dokładność ~±0,2s jak time.is)
    let bestOffsetMs = null;
    let bestAccuracyMs = 500;
    let bestRttMs = samples[0].rtt;

    for (let i = 1; i < samples.length; i++) {
        const prev = samples[i - 1];
        const curr = samples[i];
        const dt = curr.localMid - prev.localMid;
        if (curr.serverSecMs === prev.serverSecMs + 1000 && dt > 0 && dt < 350) {
            const boundaryLocalMs = (prev.localMid + curr.localMid) / 2;
            bestOffsetMs = Math.round(boundaryLocalMs - curr.serverSecMs);
            bestAccuracyMs = Math.round(dt / 2 + Math.max(prev.rtt, curr.rtt) / 2);
            bestRttMs = Math.min(prev.rtt, curr.rtt);
            break;
        }
    }

    if (bestOffsetMs === null) {
        samples.sort(function(a, b) { return a.rtt - b.rtt; });
        const best = samples[0];
        bestOffsetMs = Math.round(best.localMid - (best.serverSecMs + 500));
        bestAccuracyMs = Math.round(500 + best.rtt / 2);
        bestRttMs = best.rtt;
    }

    const tzInfo = _checkPolishTimezoneMatch(new Date());
    const absOff = Math.abs(bestOffsetMs);
    st.offsetMs = bestOffsetMs;
    st.accuracyMs = bestAccuracyMs;
    st.rttMs = bestRttMs;
    st.deviceTz = tzInfo.deviceTz;
    st.tzMismatch = tzInfo.mismatch;
    st.lastCheckedMs = Date.now();

    if (absOff >= 15000 || tzInfo.mismatch) {
        st.status = 'error';
    } else if (absOff >= 2500) {
        st.status = 'warn';
    } else {
        st.status = 'ok';
    }

    try {
        if (st.status === 'ok') {
            localStorage.setItem(CLOCK_SYNC_CACHE_KEY, JSON.stringify({
                status: st.status,
                offsetMs: st.offsetMs,
                accuracyMs: st.accuracyMs,
                rttMs: st.rttMs,
                tzMismatch: st.tzMismatch,
                deviceTz: st.deviceTz,
                lastCheckedMs: st.lastCheckedMs
            }));
        } else {
            localStorage.removeItem(CLOCK_SYNC_CACHE_KEY);
        }
    } catch (e) {}

    if (typeof window.initZegar === 'function') {
        window.initZegar();
    }
    window.renderClockSyncPanel();
};

window.initZegar = function() {
    if (typeof document !== 'undefined' && document.hidden) return;
    const d = new Date();
    const currentLocalDay = getLocalYYYYMMDD(d);
    const dayChangedAtMidnight = Boolean(window._lastClockLocalDay && window._lastClockLocalDay !== currentLocalDay);
    window._lastClockLocalDay = currentLocalDay;

    let dateStr = d.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    dateStr = dateStr.charAt(0).toUpperCase() + dateStr.slice(1);
    const timeStr = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const swieto = sprawdzSwieto(d);

    let clockSyncBadgeHtml = '';
    const cs = window._clockSyncState;
    if (cs && cs.status === 'ok') {
        clockSyncBadgeHtml = ' \x3Cspan class="clock-sync-badge is-ok" title="Zegar dokładny (' + escapeHTML(_formatClockOffsetText(cs.offsetMs, false)) + ') • Kliknij szczegóły"\x3E\x3Cspan class="material-symbols-outlined"\x3Echeck_circle\x3C/span\x3E\x3C/span\x3E';
    } else if (cs && cs.status === 'warn') {
        clockSyncBadgeHtml = ' \x3Cspan class="clock-sync-badge is-warn" title="Zegar urządzenia odbiega od czasu wzorcowego • Kliknij szczegóły"\x3E\x3Cspan class="material-symbols-outlined"\x3Ewarning\x3C/span\x3E ' + escapeHTML(_formatClockOffsetText(cs.offsetMs, true)) + '\x3C/span\x3E';
    } else if (cs && cs.status === 'error') {
        const errLbl = (cs.tzMismatch && (!cs.offsetMs || Math.abs(cs.offsetMs) < 2500)) ? 'Strefa' : _formatClockOffsetText(cs.offsetMs, true);
        clockSyncBadgeHtml = ' \x3Cspan class="clock-sync-badge is-error" title="Uwaga! Duży rozjazd zegara urządzenia • Kliknij szczegóły"\x3E\x3Cspan class="material-symbols-outlined"\x3Eerror\x3C/span\x3E ' + escapeHTML(errLbl) + '\x3C/span\x3E';
    }
    
    const bar = document.getElementById('dateBar');
    if (bar) {
        let html = '\x3Cdiv class="date-text"\x3E' + escapeHTML(dateStr) + '\x3C/div\x3E' +
            '\x3Cbutton type="button" class="time-display is-clickable" onclick="window.toggleClockSyncPanel()" title="Sprawdź dokładność zegara urządzenia (czas wzorcowy UTC)"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eschedule\x3C/span\x3E ' + escapeHTML(timeStr) + clockSyncBadgeHtml +
            '\x3C/button\x3E';
        if (swieto) {
            html += '\x3Cdiv class="holiday-tag"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Estar\x3C/span\x3E ' + escapeHTML(swieto) + '\x3C/div\x3E';
            bar.style.borderColor = "var(--holiday)";
        } else {
            bar.style.borderColor = "var(--glass-border)";
        }
        bar.innerHTML = html;
    }

    const syncPanel = document.getElementById('clockSyncPanel');
    if (syncPanel && !syncPanel.hidden) {
        const devEl = document.getElementById('clockSyncDevTime');
        const refEl = document.getElementById('clockSyncRefTime');
        if (devEl) devEl.textContent = timeStr;
        if (refEl && cs && typeof cs.offsetMs === 'number' && !isNaN(cs.offsetMs)) {
            const refNow = new Date(d.getTime() - cs.offsetMs);
            refEl.textContent = refNow.toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit', second: '2-digit' });
        }
    }
    if (dayChangedAtMidnight && document.getElementById('mainStatusBox')?.style.display === 'block') {
        const currentScroll = window.scrollY;
        wyswietlWidok();
        setTimeout(() => window.scrollTo(0, currentScroll), 50);
    }
    const clockMinuteBucket = Math.floor(d.getTime() / 60000);
    if (dayChangedAtMidnight || window._lastRouteOfficeMinuteBucket !== clockMinuteBucket) {
        window._lastRouteOfficeMinuteBucket = clockMinuteBucket;
        if (currentMode === 'train' && document.querySelector('.train-route-table') && typeof window.odswiezStatusyKasNaTrasie === 'function') {
            window.odswiezStatusyKasNaTrasie();
        }
    }
    if (typeof window.updateStationCountdown === 'function') {
        window.updateStationCountdown(dayChangedAtMidnight);
    }
    if (typeof window.updateDelayFabIndicator === 'function') {
        window.updateDelayFabIndicator();
    }
};

window.syncSeasonalBackground = function(nowDate) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    try {
        const d = (nowDate instanceof Date && !isNaN(nowDate.getTime())) ? nowDate : new Date();
        const m = d.getMonth() + 1;
        const season = (m >= 3 && m <= 5) ? 'spring' : (m >= 6 && m <= 8) ? 'summer' : (m >= 9 && m <= 11) ? 'autumn' : 'winter';
        if (document.documentElement.getAttribute('data-season') !== season) {
            document.documentElement.setAttribute('data-season', season);
        }
    } catch (e) {}
};

window.handlePwaWakeUp = function(reason) {
    if (typeof document !== 'undefined' && document.hidden) return;
    const nowMs = Date.now();
    // Krótki debounce dla zdarzeń przychodzących jednocześnie (visibilitychange + focus + pageshow),
    // ale zawsze przepuszczaj zdarzenie 'online'
    if (reason !== 'online' && window._lastWakeUpHandledMs && (nowMs - window._lastWakeUpHandledMs < 300)) {
        return;
    }
    window._lastWakeUpHandledMs = nowMs;
    window._isWakingUpPwa = true;

    try {
        if (typeof window.syncSeasonalBackground === 'function') {
            window.syncSeasonalBackground();
        }
        if (typeof window.initZegar === 'function') {
            window.initZegar();
        }
        if (typeof window.sprawdzDokladnoscZegara === 'function') {
            const lastCk = window._clockSyncState ? (window._clockSyncState.lastCheckedMs || 0) : 0;
            if (!lastCk || (nowMs - lastCk > CLOCK_SYNC_TTL_MS)) {
                window.sprawdzDokladnoscZegara(false);
            }
        }
    } finally {
        window._isWakingUpPwa = false;
    }

    const netMsg = document.getElementById('networkStatus');
    if (netMsg && navigator.onLine && netMsg.className === 'msg-offline') {
        netMsg.innerHTML = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ecloud_done\x3C/span\x3E Połączenie przywrócone';
        netMsg.className = 'msg-online';
    }

    if (typeof window.expireAbandonedSearches === 'function') {
        const expRes = window.expireAbandonedSearches({ target: 'all', skipDomReset: false });
        if ((currentMode === 'station' && expRes.clearedStation) || (currentMode === 'train' && expRes.clearedTrain)) {
            return;
        }
    }

    if (window.activeTrackingMode === 'gps' && document.querySelector('.train-route-table')) {
        if (typeof window.requestWakeLock === 'function') window.requestWakeLock();
        if (typeof window.locateTrainByGPS === 'function') window.locateTrainByGPS(true);
    } else if (document.querySelector('.train-route-table') && typeof window.resumeNativeTrackingIfActive === 'function') {
        window.resumeNativeTrackingIfActive();
    }

    if (currentMode === 'station' && document.getElementById('mainStatusBox')?.style.display === 'block') {
        const currentScroll = window.scrollY;
        wyswietlWidok();
        setTimeout(() => window.scrollTo(0, currentScroll), 50);
    } else if (currentMode === 'train' && document.querySelector('.train-route-table')) {
        if (typeof window.odswiezStatusyKasNaTrasie === 'function') {
            window.odswiezStatusyKasNaTrasie();
        }
        if (window._currentTrainBestMatch && typeof window.computeLiveRelNow === 'function') {
            const updatedRel = window.computeLiveRelNow(window._currentTrainBestMatch, new Date());
            if (updatedRel !== null && updatedRel !== undefined) {
                window._currentTrainBestMatch.relNow = updatedRel;
            }
        }
        if (window.activeTrackingMode === 'time' && typeof window.locateTrainByTime === 'function') {
            window.locateTrainByTime(true);
        } else if (window.activeTrackingMode !== 'gps' && typeof window.przeliczPozycjePociagu === 'function') {
            const liveInfo = window._currentTrainLiveDelay || null;
            window.przeliczPozycjePociagu(
                liveInfo && Array.isArray(liveInfo.liveStations) ? liveInfo.liveStations : [],
                liveInfo ? liveInfo.currentDelayMinutes : 0
            );
        }

        if (!czyOpoznieniaWylaczone() && typeof pobierzStanPakietuOpoznien === 'function') {
            const genAt = (window._currentTrainLiveDelay && window._currentTrainLiveDelay.generatedAt)
                ? window._currentTrainLiveDelay.generatedAt
                : '';
            const pkg = pobierzStanPakietuOpoznien(genAt);
            const shouldWakePoll = (reason === 'online') ||
                pkg.state === 'offline' ||
                pkg.state === 'stale' ||
                !pkg.generatedAtMs ||
                (pkg.state === 'waiting' && pkg.expiredForMs >= 30000);
            if (shouldWakePoll) {
                window._lastAutoDelayPollMs = 0;
                if (window._isAutoDelayPolling && window._autoDelayPollStartedAt && (nowMs - window._autoDelayPollStartedAt > 10000)) {
                    window._isAutoDelayPolling = false;
                }
                if (window._wakeDelayRetryTimer) {
                    clearTimeout(window._wakeDelayRetryTimer);
                    window._wakeDelayRetryTimer = null;
                }
                window._wakeDelayRetryCount = 0;
                if (typeof window.updateDelayFabIndicator === 'function') {
                    window.updateDelayFabIndicator(true);
                }
            }
        }
    }

    if (typeof window.refreshPermissionsReadinessUi === 'function') {
        window.refreshPermissionsReadinessUi(false);
    }
    if (typeof window.syncDutyQueueFromNative === 'function') {
        window.syncDutyQueueFromNative();
    }
    const nativeWake = window.StacjaNative || window.AkbNative;
    const savedDutyWake = (typeof window.getActiveDuty === 'function') ? window.getActiveDuty() : null;
    if (savedDutyWake && nativeWake && nativeWake.isNative && typeof nativeWake.getTrackingState === 'function') {
        nativeWake.getTrackingState().then(function(st) {
            if (st && !st.running && st.lastCompletedDutyKey && st.lastCompletedDutyKey === savedDutyWake.trainKey) {
                if (typeof window.handleDutyAutoCompleted === 'function') {
                    window.handleDutyAutoCompleted(
                        st.lastCompletedDutyReason || 'hybrid_gps_plk',
                        st.lastCompletedDutyToStation || st.lastCompletedDutyStation || savedDutyWake.toStation
                    );
                }
            }
        }).catch(function() {});
    }

    if ((typeof navigator === 'undefined' || navigator.onLine !== false) && !window._isSyncingData && typeof window.checkDbVersion === 'function') {
        const lastDbCk = window._lastDbVersionCheckMs || 0;
        const wakeDbCooldown = (reason === 'online') ? 60 * 1000 : 15 * 60 * 1000;
        if (!lastDbCk || (nowMs - lastDbCk >= wakeDbCooldown)) {
            window._lastDbVersionCheckMs = nowMs;
            window.checkDbVersion(true).catch(function() {});
        }
    }
};

if (typeof document !== 'undefined' && !window._zegarVisibilityBound) {
    window._zegarVisibilityBound = true;
    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'visible' && typeof window.handlePwaWakeUp === 'function') {
            window.handlePwaWakeUp('visibilitychange');
        }
    });
    window.addEventListener('pageshow', function(ev) {
        if ((ev.persisted || !document.hidden) && typeof window.handlePwaWakeUp === 'function') {
            window.handlePwaWakeUp('pageshow');
        }
    });
    window.addEventListener('focus', function() {
        if (!document.hidden && typeof window.handlePwaWakeUp === 'function') {
            window.handlePwaWakeUp('focus');
        }
    });
    window.addEventListener('offline', function() {
        if (typeof window.updateDelayFabIndicator === 'function') {
            window.updateDelayFabIndicator();
        }
    });
}

function getBaseScheduleStateAt(kasa, dateObj) {
    const swieto = sprawdzSwieto(dateObj);
    const day = dateObj.getDay();
    const st = obliczStatus(kasa, swieto, day, dateObj);
    if (!st || st.type === 'brak' || st.type === 'nodata') return st ? st.type : 'nodata';
    const min = dateObj.getHours() * 60 + dateObj.getMinutes();
    return getStatusAtMinute(st.hoursRaw, null, min);
}

window.updateStationCountdown = function(forceRecalc) {
    if (currentMode !== 'station' || !window._currentStationKasy || window._currentStationKasy.length === 0) return;
    const box = document.getElementById('stationCountdownBox');
    if (!box) return;

    const now = new Date();
    const nowMs = now.getTime();
    const minuteBucket = Math.floor(nowMs / 60000);

    // Przeliczaj harmonogram (±60 min) tylko raz na minutę lub przy zmianie stacji (forceRecalc)
    if (forceRecalc || window._countdownCacheBucket !== minuteBucket || !Array.isArray(window._countdownCachedItems)) {
        const swietoNow = sprawdzSwieto(now);
        const dayNow = now.getDay();

        const currentSig = window._currentStationKasy.map(function(k) {
            const st = obliczStatus(k, swietoNow, dayNow, now);
            return (st ? st.type : '') + ':' + (st ? st.text : '') + ':' + (st && st.isException ? '1' : '0');
        }).join('|');

        if (window._lastStationStatusSig && window._lastStationStatusSig !== currentSig && !forceRecalc) {
            window._lastStationStatusSig = currentSig;
            const currentScroll = window.scrollY;
            wyswietlWidok();
            setTimeout(() => window.scrollTo(0, currentScroll), 30);
            return;
        }
        window._lastStationStatusSig = currentSig;
        window._countdownCacheBucket = minuteBucket;

        const validKasy = window._currentStationKasy.filter(function(k) {
            const st = obliczStatus(k, swietoNow, dayNow, now);
            return st.type !== 'brak' && st.type !== 'nodata';
        });

        const showCarrierPrefix = validKasy.length > 1;
        const cachedItems = [];

        validKasy.forEach(function(k) {
            const stNow = obliczStatus(k, swietoNow, dayNow, now);
            if (stNow.type === 'break' || stNow.type === 'brak' || stNow.type === 'nodata') return;

            const baseState = getBaseScheduleStateAt(k, now);
            if (baseState !== 'open' && baseState !== 'closed') return;

            const prefix = showCarrierPrefix ? (escapeHTML(k.przewoznik || '') + ': ') : '';

            // 1. Skanowanie do 60 minut wstecz (z pominięciem przerw)
            let backOffset = null;
            for (let offset = 1; offset <= 60; offset++) {
                const checkDate = new Date(nowMs - offset * 60000);
                const pastState = getBaseScheduleStateAt(k, checkDate);
                if (pastState !== baseState && (pastState === 'open' || pastState === 'closed')) {
                    backOffset = offset;
                    break;
                }
            }

            if (backOffset !== null) {
                cachedItems.push({
                    mode: 'elapsed',
                    baseMin: backOffset - 1,
                    icon: baseState === 'open' ? 'schedule' : 'history',
                    label: prefix + (baseState === 'open' ? 'Kasa otwarta od ' : 'Kasa zamknięta od ')
                });
            }

            // 2. Skanowanie do 60 minut w przód (z pominięciem przerw)
            let fwdOffset = null;
            for (let offset = 1; offset <= 60; offset++) {
                const checkDate = new Date(nowMs + offset * 60000);
                const futureState = getBaseScheduleStateAt(k, checkDate);
                if (futureState !== baseState && (futureState === 'open' || futureState === 'closed')) {
                    fwdOffset = offset;
                    break;
                }
            }

            if (fwdOffset !== null) {
                cachedItems.push({
                    mode: 'remain',
                    baseMin: fwdOffset - 1,
                    icon: 'timer',
                    label: prefix + (baseState === 'closed' ? 'Kasa zostanie otwarta za ' : 'Kasa zamyka się za ')
                });
            }
        });

        window._countdownCachedItems = cachedItems;
    }

    const items = window._countdownCachedItems || [];
    if (items.length === 0) {
        if (box.innerHTML !== '') box.innerHTML = '';
        return;
    }

    const secNow = now.getSeconds();
    let html = '\x3Cdiv style="margin-top: 12px; padding-top: 10px; border-top: 1px solid rgba(255,255,255,0.22); display: flex; flex-direction: column; gap: 6px; align-items: center; font-family: system-ui, sans-serif;"\x3E';
    let renderedCount = 0;

    items.forEach(function(item) {
        const totalSec = item.mode === 'elapsed'
            ? (item.baseMin * 60 + secNow)
            : (item.baseMin * 60 + (60 - secNow));

        if (item.mode === 'elapsed' && (totalSec < 0 || totalSec >= 3600)) return;
        if (item.mode === 'remain' && (totalSec <= 0 || totalSec > 3600)) return;

        const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
        const ss = String(totalSec % 60).padStart(2, '0');
        renderedCount++;

        html += '\x3Cdiv style="display: inline-flex; align-items: center; gap: 6px; font-size: clamp(0.85rem, 3.2vw, 0.98rem); font-weight: 700; color: rgba(255,255,255,0.96); background: rgba(0,0,0,0.18); padding: 6px 14px; border-radius: 999px; letter-spacing: 0.01em; font-variant-numeric: tabular-nums;"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm" style="font-size: 1.1rem;"\x3E' + item.icon + '\x3C/span\x3E ' +
            '\x3Cspan\x3E' + item.label + mm + ':' + ss + '\x3C/span\x3E' +
        '\x3C/div\x3E';
    });

    html += '\x3C/div\x3E';
    box.innerHTML = renderedCount > 0 ? html : '';
};

window.hideAllSearchSuggestions = function() {
    ['stationSuggestions', 'trainNumberSuggestions', 'trainNameSuggestions'].forEach(id => {
        const box = document.getElementById(id);
        if (box) {
            box.style.display = 'none';
            box.innerHTML = '';
        }
    });
};

window.selectSearchSuggestion = function(inputId, value, mode) {
    const input = document.getElementById(inputId);
    if (input) {
        input.value = value;
    }
    window.hideAllSearchSuggestions();
    if (mode === 'trainNumber') {
        window.lastSearchedTrainNum = value;
        window.forceExactTrainMatch = true;
    }
    window.triggerSearch('__none__');
};

function renderSearchSuggestions(inputId, containerId, items, mode, minChars = 2, maxItems = 12) {
    const input = document.getElementById(inputId);
    const box = document.getElementById(containerId);
    if (!input || !box) return;

    const raw = String(input.value || '').trim();
    const query = raw.toUpperCase();
    if (query.length < minChars || !Array.isArray(items) || items.length === 0) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
    }

    const prefixMatches = [];
    const containsMatches = [];
    for (let i = 0; i < items.length; i++) {
        const entry = items[i];
        const val = typeof entry === 'object' && entry ? String(entry.value || '').trim() : String(entry || '').trim();
        const sub = typeof entry === 'object' && entry && entry.sub ? String(entry.sub).trim() : '';
        const searchTarget = typeof entry === 'object' && entry && entry.searchText
            ? String(entry.searchText).toUpperCase()
            : val.toUpperCase();
        if (!val) continue;

        if (val.toUpperCase().startsWith(query) || searchTarget.startsWith(query)) {
            prefixMatches.push({ val, sub });
        } else if (searchTarget.includes(query)) {
            containsMatches.push({ val, sub });
        }
        if (prefixMatches.length >= maxItems) break;
    }

    const matches = prefixMatches.concat(containsMatches).slice(0, maxItems);
    if (matches.length === 0 || (matches.length === 1 && matches[0].val.toUpperCase() === query)) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
    }

    let html = '';
    matches.forEach(item => {
        const escVal = escapeHTML(item.val);
        const escSub = item.sub ? escapeHTML(item.sub) : '';
        const resBadge = (mode === 'trainNumber' && typeof window.getTrainReservationBadgeHTML === 'function')
            ? window.getTrainReservationBadgeHTML(item.val, new Date(), '', item.val, false)
            : '';
        html += '\x3Cbutton type="button" class="search-suggestion-item" data-input-id="' + escapeHTML(inputId) + '" data-value="' + escVal + '" data-mode="' + escapeHTML(mode) + '" onmousedown="event.preventDefault();" onclick="window.selectSearchSuggestion(this.dataset.inputId, this.dataset.value, this.dataset.mode)"\x3E' +
            '\x3Cspan style="display:inline-flex; align-items:center; gap:6px;"\x3E' + escVal + (resBadge ? (' ' + resBadge) : '') + '\x3C/span\x3E' +
            (escSub ? ('\x3Cspan class="search-suggestion-sub"\x3E' + escSub + '\x3C/span\x3E') : '') +
        '\x3C/button\x3E';
    });
    box.innerHTML = html;
    box.style.display = 'block';
}

window.updateSearchSuggestions = function(activeInputId = null) {
    if (activeInputId === '__none__') {
        window.hideAllSearchSuggestions();
        return;
    }
    const focused = activeInputId || (document.activeElement ? document.activeElement.id : '');
    if (focused === 'stationInput') {
        renderSearchSuggestions('stationInput', 'stationSuggestions', window._allStationNames || [], 'station', 2, 12);
    } else if (focused === 'trainInput') {
        renderSearchSuggestions('trainInput', 'trainNumberSuggestions', window._allTrainNumberOptions || [], 'trainNumber', 2, 12);
    } else if (focused === 'trainNameInput') {
        renderSearchSuggestions('trainNameInput', 'trainNameSuggestions', window._allTrainNameOptions || [], 'trainName', 2, 12);
    } else {
        window.hideAllSearchSuggestions();
    }
};

if (typeof document !== 'undefined' && !window._searchSuggestionsClickBound) {
    window._searchSuggestionsClickBound = true;
    document.addEventListener('click', function(ev) {
        if (!ev.target || !ev.target.closest || !ev.target.closest('.search-autocomplete-wrap')) {
            if (typeof window.hideAllSearchSuggestions === 'function') {
                window.hideAllSearchSuggestions();
            }
        }
    });
}

function zbudujSelect() {
    const sel = document.getElementById('stationSelect');
    if (!sel) {
        const list = Array.isArray(window._cachedStationList) ? window._cachedStationList : [];
        window._allStationNames = [...new Set(list.map(x => x && x.stacja))].filter(Boolean).sort((a, b) => String(a).localeCompare(String(b)));
        return;
    }
    const saved = sel.value;
    sel.innerHTML = '\x3Coption value=""\x3E-- Wybierz stację --\x3C/option\x3E';
    const stacje = [...new Set((window._cachedStationList || []).map(x => x && x.stacja))].filter(Boolean).sort((a, b) => String(a).localeCompare(String(b)));
    window._allStationNames = stacje;
    stacje.forEach(s => {
        const opt = document.createElement('option'); opt.value = s; opt.textContent = s; sel.appendChild(opt);
    });
    if (saved && stacje.includes(saved)) { sel.value = saved; }
}

function getParityTrainNum(numStr) {
    const s = String(numStr || '').trim();
    if (!/^\d{3,5}$/.test(s)) return '';
    const lastDigit = parseInt(s.slice(-1), 10);
    if (isNaN(lastDigit)) return '';
    return s.slice(0, -1) + (lastDigit % 2 === 0 ? lastDigit + 1 : lastDigit - 1);
}

function zbudujListePociagow() {
    const wszystkieNumeryWBazie = new Set((bazaPociagow || []).map(p => String(p.numer || '').trim()).filter(Boolean));
    const unikalneNumery = new Set();
    const unikalneNazwy = new Set();
    const trainNumberOpts = [];

    (bazaPociagow || []).forEach(p => {
        const pNum = String(p.numer || '').trim();
        if (pNum && !unikalneNumery.has(pNum)) {
            unikalneNumery.add(pNum);
            const altNum = getParityTrainNum(pNum);
            const hasDual = altNum && !wszystkieNumeryWBazie.has(altNum);
            trainNumberOpts.push({
                value: pNum,
                sub: p.nazwa ? String(p.nazwa).trim() : '',
                searchText: pNum + (p.nazwa ? (' ' + String(p.nazwa).trim()) : '')
            });
            if (hasDual && !unikalneNumery.has(altNum)) {
                unikalneNumery.add(altNum);
                trainNumberOpts.push({
                    value: altNum,
                    sub: p.nazwa ? String(p.nazwa).trim() : '',
                    searchText: altNum + (p.nazwa ? (' ' + String(p.nazwa).trim()) : '')
                });
            }
        }
        if (p.nazwa) unikalneNazwy.add(String(p.nazwa).trim());
    });

    window._allTrainNumberOptions = trainNumberOpts;
    window._allTrainNameOptions = [...unikalneNazwy].sort((a,b) => String(a).localeCompare(String(b)));
}

function getLocalYYYYMMDD(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function parseYYYYMMDDToDate(dateStr, fallbackDate) {
    if (!dateStr || typeof dateStr !== 'string') return new Date(fallbackDate.getTime());
    const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return new Date(fallbackDate.getTime());
    return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
}

function computeTrainAbsSchedule(stacjeArray) {
    let dayOffset = 0;
    let prevRawMin = -1;
    const total = stacjeArray.length;
    const hasExplicitDays = Array.isArray(stacjeArray) && stacjeArray.some(function(st) {
        return st && typeof st === 'object' && (typeof st.dzien_p === 'number' || typeof st.dzien_o === 'number');
    });
    const schedule = stacjeArray.map(function(st, idx) {
        const isFirst = (idx === 0);
        const isLast = (idx === total - 1);
        const isIntermediate = !isFirst && !isLast;

        let arrStr = typeof st === 'object' && st !== null && st.przyjazd ? String(st.przyjazd).trim() : null;
        let depStr = typeof st === 'object' && st !== null && st.odjazd ? String(st.odjazd).trim() : null;
        if (arrStr === '-' || arrStr === '') arrStr = null;
        if (depStr === '-' || depStr === '') depStr = null;

        let arrRaw = arrStr ? timeToMinutes(arrStr) : null;
        let depRaw = depStr ? timeToMinutes(depStr) : null;

        const onlyBoarding = isIntermediate && (arrRaw === null && depRaw !== null);
        const onlyAlighting = isIntermediate && (depRaw === null && arrRaw !== null);

        const rawHasArr = (arrRaw !== null);
        const rawHasDep = (depRaw !== null);
        if (arrRaw === null && depRaw !== null) arrRaw = depRaw;
        if (depRaw === null && arrRaw !== null) depRaw = arrRaw;

        let arr = null;
        let dep = null;

        if (hasExplicitDays && st && typeof st === 'object') {
            let dArr = (typeof st.dzien_p === 'number' && !isNaN(st.dzien_p)) ? st.dzien_p : null;
            let dDep = (typeof st.dzien_o === 'number' && !isNaN(st.dzien_o)) ? st.dzien_o : null;
            if (!rawHasArr && rawHasDep) {
                dArr = (dDep !== null) ? dDep : 0;
            } else if (rawHasArr && !rawHasDep) {
                dDep = (dArr !== null) ? dArr : 0;
            }
            if (dArr === null) dArr = 0;
            if (dDep === null) dDep = dArr;

            if (arrRaw !== null) {
                arr = dArr * 1440 + arrRaw;
            }
            if (depRaw !== null) {
                dep = dDep * 1440 + depRaw;
            }
        } else {
            if (arrRaw !== null) {
                if (prevRawMin !== -1 && arrRaw < prevRawMin && (prevRawMin - arrRaw) > 180) {
                    dayOffset += 1440;
                }
                arr = dayOffset + arrRaw;
                prevRawMin = arrRaw;
            }
            if (depRaw !== null) {
                if (prevRawMin !== -1 && depRaw < prevRawMin && (prevRawMin - depRaw) > 180) {
                    dayOffset += 1440;
                }
                dep = dayOffset + depRaw;
                prevRawMin = depRaw;
            }
        }

        // Postój dla wysiadających (brak godziny odjazdu na stacji pośredniej): przyjmujemy ~1 min postoju
        if (onlyAlighting && arr !== null) {
            dep = arr + 1;
        }

        return {
            arr: arr,
            dep: dep,
            onlyBoarding: onlyBoarding,
            onlyAlighting: onlyAlighting
        };
    });

    for (let i = 0; i < schedule.length; i++) {
        if (schedule[i].onlyAlighting && i < schedule.length - 1 && schedule[i].dep !== null && schedule[i + 1].arr !== null) {
            if (schedule[i].dep > schedule[i + 1].arr) {
                schedule[i].dep = schedule[i + 1].arr;
            }
        }
        if (schedule[i].onlyBoarding && i > 0 && schedule[i].dep !== null) {
            const prevDep = schedule[i - 1].dep !== null ? schedule[i - 1].dep : 0;
            schedule[i].arr = Math.max(prevDep, schedule[i].dep - 1);
        }
    }

    return schedule;
}

function formatOriginRunLabel(originDateStr, daysAgo) {
    const plOrigin = formatPlDate(originDateStr) || originDateStr;
    if (!daysAgo || daysAgo <= 0) return plOrigin;
    if (daysAgo === 1) {
        return plOrigin + ' (w trasie z wczoraj – dzień 2)';
    }
    return plOrigin + ' (w trasie – dzień ' + (daysAgo + 1) + ', start ' + daysAgo + ' dni temu)';
}

function extractTrainRunDates(train) {
    let str = train.data || train.daty_kursowania || train.terminy_kursowania || "";
    let isoMatches = String(str).match(/\d{4}-\d{2}-\d{2}/g) || [];
    let plMatches = (String(str).match(/\d{1,2}\.\d{1,2}\.\d{4}/g) || []).map(dStr => {
        const p = dStr.split('.');
        return p[2] + '-' + p[1].padStart(2, '0') + '-' + p[0].padStart(2, '0');
    });
    return Array.from(new Set([...isoMatches, ...plMatches]));
}

window.computeLiveRelNow = function(bestMatch, nowDate) {
    if (!bestMatch || bestMatch.relNow === null || bestMatch.relNow === undefined) {
        return bestMatch ? bestMatch.relNow : null;
    }
    if (!(bestMatch.originDateObj instanceof Date)) {
        return bestMatch.relNow;
    }
    const now = nowDate instanceof Date ? nowDate : new Date();
    const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const origMid = new Date(bestMatch.originDateObj.getFullYear(), bestMatch.originDateObj.getMonth(), bestMatch.originDateObj.getDate());
    const diffDays = Math.round((todayMid.getTime() - origMid.getTime()) / 86400000);
    const tNow = now.getHours() * 60 + now.getMinutes();
    return tNow + diffDays * 1440;
};

function _findActiveLiveRunForTrainNumber(trainNumber, customMap = null) {
    const nr = String(trainNumber || '').trim();
    if (!nr) return null;
    const altNr = getParityTrainNum(nr);
    const hasSeparateAlt = Boolean(altNr && Array.isArray(bazaPociagow) && bazaPociagow.some(x => x && String(x.numer).trim() === altNr));

    if (customMap && typeof customMap.get === 'function') {
        const entry = customMap.get(nr) || (!hasSeparateAlt && altNr ? customMap.get(altNr) : null) || null;
        if (!entry) return null;
        const entryNr = String(entry.trainNumber || '').trim();
        const entryExplicitAlt = entry.explicitAltTrainNumber ? String(entry.explicitAltTrainNumber).trim() : '';
        const isExactOrExplicit = (entryNr === nr) || (entryExplicitAlt !== '' && entryExplicitAlt === nr);
        if (!isExactOrExplicit && hasSeparateAlt) return null;
        return entry;
    }

    if (typeof pobierzAktywnyKursZCache !== 'function') return null;
    return pobierzAktywnyKursZCache(nr, { allowParityFallback: !hasSeparateAlt });
}

function _doesLiveRouteMatchTrain(routeSummary, stacjeArray) {
    if (!routeSummary || !Array.isArray(stacjeArray) || stacjeArray.length < 2) return false;
    const parts = String(routeSummary).split('->').map(s => s.trim().toUpperCase());
    if (parts.length < 2) return false;
    const firstSt = stacjeArray[0];
    const lastSt = stacjeArray[stacjeArray.length - 1];
    const origName = String(typeof firstSt === 'string' ? firstSt : (firstSt && firstSt.nazwa ? firstSt.nazwa : '')).trim().toUpperCase();
    const destName = String(typeof lastSt === 'string' ? lastSt : (lastSt && lastSt.nazwa ? lastSt.nazwa : '')).trim().toUpperCase();
    return Boolean(origName && destName && origName === parts[0] && destName === parts[parts.length - 1]);
}

function scoreTrainVariant(train, now) {
    let dates = extractTrainRunDates(train);
    const todayStr = getLocalYYYYMMDD(now);
    const todayPlStr = formatPlDate(todayStr);
    const todayDateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tNow = now.getHours() * 60 + now.getMinutes();
    const stacjeArray = Array.isArray(train.stacje) ? train.stacje : Object.values(train.stacje || {});
    
    const absStacje = computeTrainAbsSchedule(stacjeArray);
    const startT = absStacje.length > 0 ? (absStacje[0].dep !== null ? absStacje[0].dep : (absStacje[0].arr || 0)) : 0;
    const endT = absStacje.length > 0 ? (absStacje[absStacje.length - 1].arr !== null ? absStacje[absStacje.length - 1].arr : (absStacje[absStacje.length - 1].dep || startT)) : 0;
    const maxDays = Math.floor(endT / 1440);

    // 0. Najwyższy priorytet: aktywne wykonanie LIVE (InProgress) z delays_summary/current.
    // Zapewnia, że pociąg wyruszywszy wczoraj i opóźniony po północy (nawet jeśli planowo kończył przed 24:00,
    // np. 1100 NAREW 20:15->23:30 opóźniony +85 min o 00:20) nadal otwiera się z wczorajszą datą operacyjną!
    const activeLive = train && train.numer ? _findActiveLiveRunForTrainNumber(train.numer) : null;
    if (activeLive && activeLive.operatingDate && /^\d{4}-\d{2}-\d{2}$/.test(activeLive.operatingDate)) {
        const liveOpDate = activeLive.operatingDate;
        const liveOriginObj = parseYYYYMMDDToDate(liveOpDate, todayDateObj);
        const diffDays = Math.round((todayDateObj.getTime() - liveOriginObj.getTime()) / 86400000);
        const routeBonus = _doesLiveRouteMatchTrain(activeLive.routeSummary, stacjeArray) ? -0.002 : 0;

        if (diffDays >= 1 && diffDays <= 2) {
            const relNow = tNow + diffDays * 1440;
            const label = (diffDays === 1 && relNow > endT)
                ? ((formatPlDate(liveOpDate) || liveOpDate) + ' (w trasie z wczoraj \u2013 nadal w biegu)')
                : formatOriginRunLabel(liveOpDate, diffDays);
            let liveScore = 0.04 + diffDays * 0.001 + routeBonus;
            if (dates.includes(liveOpDate)) {
                liveScore = 0.02 + diffDays * 0.001 + routeBonus;
            } else if (dates.length === 0) {
                liveScore = 0.025 + diffDays * 0.001 + routeBonus;
            } else if (dates.includes(todayStr)) {
                liveScore = 0.03 + diffDays * 0.001 + routeBonus;
            }
            return { score: liveScore, relNow: relNow, date: label, originDateObj: liveOriginObj, daysAgo: diffDays, matchedFromLiveRun: true };
        }
        if (diffDays === 0 && tNow >= Math.max(0, startT - 60) && (dates.length === 0 || dates.includes(todayStr))) {
            return { score: 0.02 + routeBonus, relNow: tNow, date: todayPlStr, originDateObj: todayDateObj, daysAgo: 0, matchedFromLiveRun: true };
        }
    }

    // 1. Sprawdź czy pociąg wyruszył ze stacji początkowej 1..maxDays dni temu i jest TERAZ w trasie
    // (Uwzględnia fakt, że baza pociagi_ic przechowuje w daty_kursowania tylko bieżące okno [dzisiaj, jutro])
    if (maxDays >= 1) {
        for (let d = maxDays; d >= 1; d--) {
            const relNow = tNow + d * 1440;
            if (relNow >= startT && relNow <= endT) {
                const originDateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d);
                const originDateStr = getLocalYYYYMMDD(originDateObj);
                const label = formatOriginRunLabel(originDateStr, d);
                if (dates.length === 0) {
                    return { score: 0.9 + d * 0.01, relNow: relNow, date: label, originDateObj: originDateObj, daysAgo: d };
                }
                if (dates.includes(originDateStr)) {
                    return { score: 0.05 + d * 0.001, relNow: relNow, date: label, originDateObj: originDateObj, daysAgo: d };
                }
                if (dates.includes(todayStr)) {
                    return { score: 0.1 + d * 0.001, relNow: relNow, date: label, originDateObj: originDateObj, daysAgo: d };
                }
            }
        }
    }

    const originStartT = Math.max(0, startT - 10);
    if (dates.length === 0) {
        if (tNow >= originStartT && tNow <= endT) return { score: 1, relNow: tNow, date: todayPlStr, originDateObj: todayDateObj, daysAgo: 0 };
        return { score: 2, relNow: tNow, date: todayPlStr, originDateObj: todayDateObj, daysAgo: 0 };
    }
    if (dates.includes(todayStr)) {
        const relNow = tNow;
        if (relNow >= originStartT && relNow <= endT) return { score: 0.2, relNow: relNow, date: todayPlStr, originDateObj: todayDateObj, daysAgo: 0 };
    }
    if (dates.includes(todayStr) && tNow < originStartT) return { score: 1.0, relNow: tNow, date: todayPlStr, originDateObj: todayDateObj, daysAgo: 0 };
    if (dates.includes(todayStr) && tNow > endT) return { score: 2.0, relNow: tNow, date: todayPlStr, originDateObj: todayDateObj, daysAgo: 0 };

    // Fallback: nawet jeśli dzisiejszej daty nie ma bezpośrednio w dates, ale pociąg z poprzednich dni jest teraz w biegu
    if (maxDays >= 1) {
        for (let d = maxDays; d >= 1; d--) {
            const relNow = tNow + d * 1440;
            if (relNow >= startT && relNow <= endT) {
                const originDateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d);
                const originDateStr = getLocalYYYYMMDD(originDateObj);
                return { score: 3.0 + d * 0.01, relNow: relNow, date: formatOriginRunLabel(originDateStr, d), originDateObj: originDateObj, daysAgo: d };
            }
        }
    }

    let closestFuture = Infinity; let bestFutureDate = null;
    dates.forEach(d => {
        if (d > todayStr) {
           let diff = parseYYYYMMDDToDate(d, todayDateObj).getTime() - todayDateObj.getTime();
           if (diff < closestFuture) { closestFuture = diff; bestFutureDate = d; }
        }
    });
    if (bestFutureDate) {
        return { score: 10 + closestFuture/(1000*3600*24), relNow: null, date: formatPlDate(bestFutureDate), originDateObj: parseYYYYMMDDToDate(bestFutureDate, todayDateObj), daysAgo: 0 };
    }
    let closestPast = Infinity; let bestPastDate = null;
    dates.forEach(d => {
        if (d < todayStr) {
           let diff = todayDateObj.getTime() - parseYYYYMMDDToDate(d, todayDateObj).getTime();
           if (diff < closestPast) { closestPast = diff; bestPastDate = d; }
        }
    });
    if (bestPastDate) {
        return { score: 10000 + closestPast/(1000*3600*24), relNow: null, date: formatPlDate(bestPastDate), originDateObj: parseYYYYMMDDToDate(bestPastDate, todayDateObj), daysAgo: 0 };
    }
    return { score: 99999, relNow: tNow, date: null, originDateObj: todayDateObj, daysAgo: 0 };
}

function resolveTrainMatchForMode(variants, now, overrideMode = 'auto') {
    const list = Array.isArray(variants) ? variants : [];
    if (list.length === 0) return null;

    const scoredTrains = list.map(p => ({ pociag: p, ...scoreTrainVariant(p, now) }));
    scoredTrains.sort((a, b) => a.score - b.score);
    const autoBest = scoredTrains[0];

    if (!overrideMode || overrideMode === 'auto') {
        return { ...autoBest, isManualOverride: false, manualMode: 'auto' };
    }

    const offsetDays = overrideMode === 'yesterday' ? -1 : (overrideMode === 'tomorrow' ? 1 : 0);
    const daysAgo = -offsetDays;
    const originDateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
    const targetDateStr = getLocalYYYYMMDD(originDateObj);
    const targetPlStr = formatPlDate(targetDateStr) || targetDateStr;
    const tNow = now.getHours() * 60 + now.getMinutes();
    const relNow = tNow + daysAgo * 1440;

    let chosen = list.find(p => extractTrainRunDates(p).includes(targetDateStr));
    let outsideRunDates = false;
    if (!chosen) {
        chosen = list.find(p => extractTrainRunDates(p).length === 0);
    }
    if (!chosen) {
        chosen = autoBest.pociag;
        if (extractTrainRunDates(chosen).length > 0) {
            outsideRunDates = true;
        }
    }

    return {
        pociag: chosen,
        score: 0,
        relNow: relNow,
        date: targetPlStr + (outsideRunDates ? ' (poza wykazem dat)' : ''),
        originDateObj: originDateObj,
        daysAgo: daysAgo,
        isManualOverride: true,
        manualMode: overrideMode
    };
}

window.setTrainDepartureDateMode = function(mode) {
    const allowed = ['auto', 'yesterday', 'today', 'tomorrow'];
    const nextMode = allowed.includes(mode) ? mode : 'auto';
    if (window._trainDepartureDateMode === nextMode) return;
    window._trainDepartureDateMode = nextMode;
    window._autoSwitchedActiveRunKey = null;
    if (typeof window.stopTrainTracking === 'function') {
        window.stopTrainTracking();
    }
    const scrollBefore = window.scrollY;
    wyswietlWidok();
    setTimeout(() => window.scrollTo(0, scrollBefore), 40);
};

function timeToMinutes(tStr) {
    if(!tStr) return null;
    const p = String(tStr).split(':');
    if(p.length !== 2) return null;
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
}

function getStatusAtMinute(hStr, bStr, min) {
    if(hStr === undefined || hStr === null || String(hStr).trim() === '') return 'nodata';
    
    const strLower = String(hStr).toLowerCase().trim();
    if(strLower === 'brak' || strLower.includes('brak kasy')) return 'brak';
    if(strLower === '-' || strLower.includes('nieczynne') || strLower.includes('zamknięte') || strLower.includes('zamkniete')) return 'closed';
    let isOpen = false;
    if(strLower.includes('całodobowo') || strLower.includes('calodobowo') || strLower.includes('00:00-23:59') || strLower.includes('00:00-24:00')) {
        isOpen = true;
    } else {
        const regex = /(\d{1,2})[:.](\d{2})\s*(?:-|do)\s*(\d{1,2})[:.](\d{2})/g;
        let match;
        while ((match = regex.exec(hStr)) !== null) {
            const openMin = parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
            let closeMin = parseInt(match[3], 10) * 60 + parseInt(match[4], 10);
            if(closeMin === 0) closeMin = 1440; 
            if (openMin <= closeMin) { if (min >= openMin && min < closeMin) isOpen = true; } 
            else { if (min >= openMin || min < closeMin) isOpen = true; }
        }
    }
    if(!isOpen) return 'closed';
    if(bStr && String(bStr).length > 2) {
        const bStrLower = String(bStr).toLowerCase().trim();
        if (!bStrLower.includes('brak') && bStrLower !== '-') {
            const regex = /(\d{1,2})[:.](\d{2})\s*(?:-|do)\s*(\d{1,2})[:.](\d{2})/g;
            let match;
            while ((match = regex.exec(bStr)) !== null) {
                const bStart = parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
                let bEnd = parseInt(match[3], 10) * 60 + parseInt(match[4], 10);
                if (bEnd === 0) bEnd = 1440;
                if (bStart <= bEnd) { if (min >= bStart && min < bEnd) return 'break'; } 
                else { if (min >= bStart || min < bEnd) return 'break'; }
            }
        }
    }
    return 'open';
}

window.isDateInException = function(dateString, targetDateObj) {
    if (!dateString) return false;
    const y = targetDateObj.getFullYear();
    const m = String(targetDateObj.getMonth() + 1).padStart(2, '0');
    const d = String(targetDateObj.getDate()).padStart(2, '0');
    const targetStr = y + '-' + m + '-' + d;

    const normalizeDate = (dStr) => {
        let s = dStr.trim();
        if (s.includes('.')) {
            const p = s.split('.');
            if (p.length === 3) {
                const year = p[2].length === 2 ? ('20' + p[2]) : p[2];
                return year + '-' + p[1].padStart(2, '0') + '-' + p[0].padStart(2, '0');
            }
        }
        if (s.includes('-')) {
            const p = s.split('-');
            if (p.length === 3 && p[0].trim().length === 4) {
                return p[0].trim() + '-' + p[1].trim().padStart(2, '0') + '-' + p[2].trim().padStart(2, '0');
            }
        }
        return s;
    };

    const parts = dateString.split(/,|;| i /);
    for (let part of parts) {
        part = part.trim();
        if (!part) continue;
        if (part.toLowerCase().includes('do')) {
            const rp = part.split(/\s*do\s*/i);
            if (rp.length >= 2) {
                const start = normalizeDate(rp[0]);
                const end = normalizeDate(rp[rp.length - 1]);
                if (targetStr >= start && targetStr <= end) return true;
            }
        } else if (part.includes(' - ') && !part.startsWith('-')) {
            const rp = part.split(' - ');
            if (rp.length >= 2) {
                const start = normalizeDate(rp[0]);
                const end = normalizeDate(rp[rp.length - 1]);
                if (targetStr >= start && targetStr <= end) return true;
            }
        } else {
            if (targetStr === normalizeDate(part)) return true;
        }
    }
    return false;
};

function obliczStatus(kasa, swieto, dayOfWeek, targetDate) {
    const przewoznik = kasa.przewoznik || kasa['przewoznik'];
    const carrierId = kasa._carrierId || kasa['_carrierId'];
    if (carrierId === 'brak_kasy' || (przewoznik && (String(przewoznik).toUpperCase().trim() === 'BRAK' || String(przewoznik).toUpperCase().trim() === 'BRAK KASY BILETOWEJ' || String(przewoznik).toLowerCase().trim() === 'brak_kasy'))) {
        return { type: 'brak', text: 'BRAK KASY BILETOWEJ', color: 'var(--secondary)', isException: false, hoursRaw: null, breaksRaw: null };
    }

    let hStr = null;
    let bStr = null;
    let isExceptionActive = false;

    if (kasa.wyjatki && Array.isArray(kasa.wyjatki)) {
        const dzisiaj = (targetDate instanceof Date) ? targetDate : new Date();
        for (let w of kasa.wyjatki) {
            if (window.isDateInException(w.daty, dzisiaj)) {
                hStr = w.godziny;
                bStr = w.przerwy;
                isExceptionActive = true;
                break;
            }
        }
    }

    if (!isExceptionActive) {
        const groups = normalizeOfficeSchedule(kasa);
        if (groups.length === 0) {
            return { type: 'nodata', text: 'BRAK DANYCH', color: 'var(--nodata)', isException: false, exceptionHours: hStr, exceptionBreaks: bStr, hoursRaw: hStr, breaksRaw: bStr };
        }
        const regula = kasa.regula_swieta || 'nd';
        const dayKey = DAY_INDEX_TO_KEY[dayOfWeek] || 'pn';
        if (swieto) {
            if (regula === 'inne') {
                hStr = getField(kasa, 'godziny', 'swieta');
                bStr = getField(kasa, 'przerwy', 'swieta');
            } else {
                const targetKey = (regula === 'roboczy') ? dayKey : 'nd';
                const grp = findCustomGroupForDayKey(groups, targetKey);
                hStr = grp ? (grp.godziny || 'Zamknięte') : 'Zamknięte';
                bStr = grp ? (grp.przerwy || 'Brak') : 'Brak';
            }
        } else {
            const grp = findCustomGroupForDayKey(groups, dayKey);
            hStr = grp ? (grp.godziny || 'Zamknięte') : 'Zamknięte';
            bStr = grp ? (grp.przerwy || 'Brak') : 'Brak';
        }
    }

    if(!hStr || String(hStr).trim() === '') return { type: 'nodata', text: 'BRAK DANYCH', color: 'var(--nodata)', isException: isExceptionActive, exceptionHours: hStr, exceptionBreaks: bStr, hoursRaw: hStr, breaksRaw: bStr };

    const strLower = String(hStr).toLowerCase().trim();
    if(strLower === '-' || strLower.includes('nieczynne') || strLower.includes('zamknięte') || strLower.includes('zamkniete')) {
        return { type: 'closed', text: 'NIECZYNNA', color: 'var(--closed)', isException: isExceptionActive, exceptionHours: hStr, exceptionBreaks: bStr, hoursRaw: hStr, breaksRaw: bStr };
    }
    
    const evalDate = (targetDate instanceof Date) ? targetDate : new Date();
    const minNow = evalDate.getHours() * 60 + evalDate.getMinutes();
    const currentStatus = getStatusAtMinute(hStr, bStr, minNow);
    
    if (kasa.brak_ic === true && (currentStatus === 'open' || currentStatus === 'break')) {
        return { 
            type: 'brak_ic', 
            text: 'BRAK IC', 
            color: 'var(--holiday, #8b5cf6)', 
            isException: isExceptionActive, 
            exceptionHours: hStr, 
            exceptionBreaks: bStr, 
            hoursRaw: hStr, 
            breaksRaw: bStr 
        };
    }

    return { 
        type: currentStatus, 
        text: currentStatus === 'open' ? 'CZYNNA' : (currentStatus === 'break' ? 'PRZERWA' : (currentStatus === 'closed' ? 'NIECZYNNA' : (currentStatus === 'brak' ? 'BRAK KASY' : 'BRAK DANYCH'))),
        color: currentStatus === 'open' ? 'var(--open)' : (currentStatus === 'break' ? 'var(--break)' : (currentStatus === 'closed' ? 'var(--closed)' : (currentStatus === 'brak' ? 'var(--secondary)' : 'var(--nodata)'))),
        isException: isExceptionActive,
        exceptionHours: hStr,
        exceptionBreaks: bStr,
        hoursRaw: hStr,
        breaksRaw: bStr
    };
}

function wyswietlWidok() {
    const listContainer = document.getElementById('detailsList');
    const mainBox = document.getElementById('mainStatusBox');
    listContainer.innerHTML = '';
    window._currentStationKasy = null;

    const d = new Date();
    const swieto = sprawdzSwieto();
    const day = d.getDay();

    let pociagi = [];
    const activeDuty = window.getActiveDuty();
    const useNumberMode = Boolean(activeDuty) || currentTrainMode === 'number';

    if (useNumberMode) {
        const trainInputEl = document.getElementById('trainInput');
        const nrPociaguRaw = activeDuty
            ? String(activeDuty.trainNum || '').trim()
            : String(trainInputEl ? trainInputEl.value : '').trim();
        const nrPociagu = nrPociaguRaw.includes(' | ') ? nrPociaguRaw.split(' | ')[0].trim() : nrPociaguRaw;

        if (!nrPociagu || nrPociagu.length < 2) {
            if (!activeDuty && typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
            const fabContainer = document.getElementById('trainFabContainer');
            if (fabContainer) fabContainer.style.display = 'none';
            const rangeBox = document.getElementById('dutyStationRangeBox');
            if (rangeBox) rangeBox.style.display = 'none';
            return;
        }

        if (window.forceExactTrainMatch || activeDuty) {
            pociagi = (bazaPociagow || []).filter(p => String(p.numer) === nrPociagu);
            if (pociagi.length === 0) {
                const altNumer = getParityTrainNum(nrPociagu);
                if (altNumer) {
                    pociagi = (bazaPociagow || []).filter(p => String(p.numer) === altNumer);
                }
            }
        } else {
            const altNumer = getParityTrainNum(nrPociagu) || nrPociagu;
            pociagi = (bazaPociagow || []).filter(p => String(p.numer) === nrPociagu || String(p.numer) === altNumer);
        }

        if (pociagi.length === 0) {
            if (!activeDuty && typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
            const fabContainer = document.getElementById('trainFabContainer');
            if (fabContainer) fabContainer.style.display = 'none';
            const rangeBox = document.getElementById('dutyStationRangeBox');
            if (rangeBox) rangeBox.style.display = 'none';
            listContainer.innerHTML = '\x3Cp style="text-align:center; color:var(--text-muted); padding: 20px;"\x3EBrak pociągu o numerze ' + escapeHTML(nrPociagu) + ' w bazie.\x3C/p\x3E';
            listContainer.style.display = 'block';
            return;
        }

        const uniqueNumbers = [...new Set(pociagi.map(p => String(p.numer)))];
        if (uniqueNumbers.length === 1) {
            const now = new Date();
            const bestMatch = resolveTrainMatchForMode(pociagi, now, window._trainDepartureDateMode || 'auto');
            const setupEl = document.getElementById('dutySetupPanel');
            const isSetupOpen = Boolean(setupEl && setupEl.style.display !== 'none');
            const isMidShiftAdding = Boolean(activeDuty && isSetupOpen);
            if ((!activeDuty || isMidShiftAdding) && typeof window.populateDutyStationSelectors === 'function') {
                window.populateDutyStationSelectors(bestMatch.pociag, bestMatch);
            }
            if (!activeDuty) {
                // Tryb konfiguracji (1. pociąg -> 2. odcinek -> 3. koszyk lub start):
                // nie generujemy jeszcze ciężkiej tabeli trasy ani nie scrollujemy ekranu.
                mainBox.style.display = 'none';
                listContainer.style.display = 'none';
                listContainer.innerHTML = '';
                const fabEl = document.getElementById('trainFabContainer');
                if (fabEl) fabEl.style.display = 'none';
                if (typeof window.hideStickyTrainHeader === 'function') window.hideStickyTrainHeader();
            } else if (!isMidShiftAdding) {
                generujWidokTrasy(bestMatch.pociag, swieto, day, listContainer, mainBox, bestMatch);
            }
        } else {
            if (!activeDuty && typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
            const fabContainer = document.getElementById('trainFabContainer');
            if (!activeDuty && fabContainer) fabContainer.style.display = 'none';
            const rangeBox = document.getElementById('dutyStationRangeBox');
            if (rangeBox) rangeBox.style.display = 'none';
            mainBox.style.display = 'block';
            mainBox.className = 'bg-secondary';
            mainBox.innerText = 'WYBIERZ KIERUNEK (' + uniqueNumbers.length + ')';
            listContainer.innerHTML = buildTrainVariantCardsHtml(pociagi, uniqueNumbers, new Date());
            listContainer.style.display = 'block';
            if (typeof window.wypelnijOpoznieniaWariantow === 'function') {
                window.wypelnijOpoznieniaWariantow();
            }
        }
    } else {
        const trainNameEl = document.getElementById('trainNameInput');
        const nazwaPociagu = String(trainNameEl ? trainNameEl.value : '').trim();
        if (!nazwaPociagu || nazwaPociagu.length < 3) {
            if (typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
            const fabContainer = document.getElementById('trainFabContainer');
            if (fabContainer) fabContainer.style.display = 'none';
            const rangeBox = document.getElementById('dutyStationRangeBox');
            if (rangeBox) rangeBox.style.display = 'none';
            return;
        }

        pociagi = (bazaPociagow || []).filter(p => p.nazwa && String(p.nazwa).toUpperCase() === nazwaPociagu.toUpperCase());

        if (pociagi.length === 0) {
            if (typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
            const fabContainer = document.getElementById('trainFabContainer');
            if (fabContainer) fabContainer.style.display = 'none';
            const rangeBox = document.getElementById('dutyStationRangeBox');
            if (rangeBox) rangeBox.style.display = 'none';
            listContainer.innerHTML = '\x3Cp style="text-align:center; color:var(--text-muted); padding: 20px;"\x3EBrak pociągu o nazwie "' + escapeHTML(nazwaPociagu) + '" w bazie.\x3C/p\x3E';
            listContainer.style.display = 'block';
            return;
        }

        const uniqueNumbers = [...new Set(pociagi.map(p => String(p.numer)))];
        if (uniqueNumbers.length === 1) {
            const now = new Date();
            const bestMatch = resolveTrainMatchForMode(pociagi, now, window._trainDepartureDateMode || 'auto');
            const setupEl = document.getElementById('dutySetupPanel');
            const isSetupOpen = Boolean(setupEl && setupEl.style.display !== 'none');
            const isMidShiftAdding = Boolean(activeDuty && isSetupOpen);
            if ((!activeDuty || isMidShiftAdding) && typeof window.populateDutyStationSelectors === 'function') {
                window.populateDutyStationSelectors(bestMatch.pociag, bestMatch);
            }
            if (!activeDuty) {
                // Tryb konfiguracji (1. pociąg -> 2. odcinek -> 3. koszyk lub start):
                // nie generujemy jeszcze ciężkiej tabeli trasy ani nie scrollujemy ekranu.
                mainBox.style.display = 'none';
                listContainer.style.display = 'none';
                listContainer.innerHTML = '';
                const fabEl = document.getElementById('trainFabContainer');
                if (fabEl) fabEl.style.display = 'none';
                if (typeof window.hideStickyTrainHeader === 'function') window.hideStickyTrainHeader();
            } else if (!isMidShiftAdding) {
                generujWidokTrasy(bestMatch.pociag, swieto, day, listContainer, mainBox, bestMatch);
            }
        } else {
            if (!activeDuty && typeof window.stopTrainTracking === 'function') window.stopTrainTracking();
            const fabContainer = document.getElementById('trainFabContainer');
            if (!activeDuty && fabContainer) fabContainer.style.display = 'none';
            const rangeBox = document.getElementById('dutyStationRangeBox');
            if (rangeBox) rangeBox.style.display = 'none';
            mainBox.style.display = 'block';
            mainBox.className = 'bg-secondary';
            mainBox.innerText = 'WYBIERZ KIERUNEK (' + uniqueNumbers.length + ')';
            listContainer.innerHTML = buildTrainVariantCardsHtml(pociagi, uniqueNumbers, new Date());
            listContainer.style.display = 'block';
            if (typeof window.wypelnijOpoznieniaWariantow === 'function') {
                window.wypelnijOpoznieniaWariantow();
            }
        }
    }
}

function buildTrainVariantCardsHtml(pociagi, uniqueNumbers, now) {
    let wariantyHtml = '\x3Ch3 style="color:var(--primary); margin:10px 0; font-size:1rem; text-align:center;"\x3EWybierz relację (kierunek):\x3C/h3\x3E';
    uniqueNumbers.forEach(num => {
        const variants = pociagi.filter(p => String(p.numer) === num);
        const scored = variants.map(p => ({ pociag: p, ...scoreTrainVariant(p, now) }));
        scored.sort((a, b) => a.score - b.score);
        const bestMatch = scored[0];
        const p = bestMatch.pociag;
        const stacjeArray = Array.isArray(p.stacje) ? p.stacje : Object.values(p.stacje || {});
        const firstSt = stacjeArray.length > 0 ? stacjeArray[0] : null;
        const lastSt = stacjeArray.length > 0 ? stacjeArray[stacjeArray.length-1] : null;
        const pierwszaStacja = firstSt ? (typeof firstSt === 'string' ? firstSt : (firstSt.nazwa || '')) : 'Brak danych';
        const pierwszaOdjazd = firstSt && typeof firstSt === 'object' && firstSt.odjazd ? firstSt.odjazd : '-';
        const ostatniaStacja = lastSt ? (typeof lastSt === 'string' ? lastSt : (lastSt.nazwa || '')) : 'Brak danych';
        const ostatniaPrzyjazd = lastSt && typeof lastSt === 'object' && lastSt.przyjazd ? lastSt.przyjazd : '-';
        const absSt = computeTrainAbsSchedule(stacjeArray);
        const originDepMin = absSt.length > 0 && absSt[0].dep !== null ? absSt[0].dep : (absSt.length > 0 && absSt[0].arr !== null ? absSt[0].arr : '');
        const variantOpDate = (bestMatch && bestMatch.originDateObj instanceof Date) ? getLocalYYYYMMDD(bestMatch.originDateObj) : '';
        const variantRelNow = (bestMatch && bestMatch.relNow !== null && bestMatch.relNow !== undefined) ? bestMatch.relNow : '';
        const relacjaStr = (pierwszaStacja && ostatniaStacja && pierwszaStacja !== 'Brak danych' && ostatniaStacja !== 'Brak danych')
            ? (pierwszaStacja + ' \u2192 ' + ostatniaStacja)
            : '';
        const isFav = window.isFavoriteTrain(p.numer);
        const favIcon = isFav ? 'star' : 'star_outline';
        const favTitle = isFav ? 'Usuń pociąg z ulubionych' : 'Dodaj pociąg do ulubionych';

        const variantResRefDate = (bestMatch && bestMatch.originDateObj instanceof Date) ? bestMatch.originDateObj : now;
        const variantResBadge = typeof window.getTrainReservationBadgeHTML === 'function'
            ? window.getTrainReservationBadgeHTML(p.numer, variantResRefDate, '', p.numer, true, p)
            : '';
        const variantCatBadge = (p.kategoria && typeof window.getTrainCategoryBadgeHTML === 'function')
            ? window.getTrainCategoryBadgeHTML(p.kategoria, 'is-compact')
            : '';

        wariantyHtml += 
        '\x3Cdiv class="card glass-panel" style="border-left-color: var(--primary); cursor:pointer; padding: 15px; margin-bottom: 10px; transition: transform 0.2s;" data-numer="' + escapeHTML(p.numer) + '" onclick="window.selectTrainByNumber(this.dataset.numer)"\x3E' +
            '\x3Cdiv style="display:flex; justify-content:space-between; align-items:center; gap: 8px; margin-bottom: 8px;"\x3E' +
                '\x3Cdiv class="carrier-title" style="font-size:1.1rem; display:flex; align-items:center; gap:6px; min-width:0; flex:1; flex-wrap:wrap;"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Edirections_railway\x3C/span\x3E ' + (variantCatBadge ? (variantCatBadge + ' ') : '') + escapeHTML(p.nazwa || '') + ' (' + escapeHTML(p.numer) + ')' + (variantResBadge ? (' ' + variantResBadge) : '') +
                '\x3C/div\x3E' +
                '\x3Cdiv style="display:flex; align-items:center; gap:6px; flex-shrink:0;"\x3E' +
                    '\x3Cdiv class="train-variant-delay-badge" data-train-nr="' + escapeHTML(p.numer) + '" data-train-date="' + escapeHTML(variantOpDate) + '" data-origin-dep="' + escapeHTML(String(originDepMin)) + '" data-rel-now="' + escapeHTML(String(variantRelNow)) + '"\x3E\x3C/div\x3E' +
                    '\x3Cbutton type="button" class="btn-favorite-card-icon js-fav-train-btn' + (isFav ? ' is-favorite' : '') + '" data-numer="' + escapeHTML(p.numer) + '" data-nazwa="' + escapeHTML(p.nazwa || '') + '" data-relacja="' + escapeHTML(relacjaStr) + '" onclick="event.stopPropagation(); window.toggleFavoriteTrain(this.dataset.numer, this.dataset.nazwa, this.dataset.relacja)" title="' + favTitle + '" aria-label="' + favTitle + '"\x3E' +
                        '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + favIcon + '\x3C/span\x3E' +
                    '\x3C/button\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv style="font-size: 0.9rem; color: var(--text); display:flex; flex-direction:column; gap:6px;"\x3E' +
                '\x3Cdiv style="display:flex; align-items:center; gap:6px;"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #28a745;"\x3Etrip_origin\x3C/span\x3E ' +
                    '\x3Cspan\x3E\x3Cstrong\x3EOd:\x3C/strong\x3E ' + escapeHTML(pierwszaStacja) + ' \x3Cstrong style="color:var(--text-muted); margin-left: 4px;"\x3E(Odj: ' + escapeHTML(pierwszaOdjazd) + ')\x3C/strong\x3E\x3C/span\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv style="display:flex; align-items:center; gap:6px;"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #dc3545;"\x3Elocation_on\x3C/span\x3E ' +
                    '\x3Cspan\x3E\x3Cstrong\x3EDo:\x3C/strong\x3E ' + escapeHTML(ostatniaStacja) + ' \x3Cstrong style="color:var(--text-muted); margin-left: 4px;"\x3E(Przyj: ' + escapeHTML(ostatniaPrzyjazd) + ')\x3C/strong\x3E\x3C/span\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';
    });
    return wariantyHtml;
}

function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; 
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon/2) * Math.sin(dLon/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c;
}

window.szukajPoGPS = async function() {
    if (window.AkbNative && window.AkbNative.isNative) {
        const permitted = await window.AkbNative.ensureLocationPermission();
        if (!permitted) {
            alert('Brak zgody na dostęp do lokalizacji GPS. Zezwól aplikacji w ustawieniach Androida i spróbuj ponownie.');
            return;
        }
    }
    if (!navigator.geolocation) {
        alert("Twoja przeglądarka nie wspiera geolokalizacji.");
        return;
    }
    const btn = document.getElementById('btnGps');
    const oldText = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Łączenie z satelitami (GPS)...';
    }

    const handlePosition = async (position, isAccurate) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const uniqueStations = [];
        const added = new Set();

        // 1. OFFLINE-FIRST: Pobierz stacje ze słownika stacji (localforage)
        try {
            let stationsDict = await localforage.getItem(STORAGE_KEY + '_STATIONS_DICT');
            if (typeof stationsDict === 'string') {
                try { stationsDict = JSON.parse(stationsDict); } catch (err) {}
            }
            if (stationsDict && typeof stationsDict === 'object') {
                const list = Array.isArray(stationsDict) ? stationsDict : Object.values(stationsDict);
                list.forEach(st => {
                    if (st && st.stacja && !added.has(st.stacja)) {
                        let stLat = null;
                        let stLng = null;
                        if (st.lokalizacja_gps) {
                            stLat = st.lokalizacja_gps.latitude !== undefined ? st.lokalizacja_gps.latitude : st.lokalizacja_gps._lat;
                            stLng = st.lokalizacja_gps.longitude !== undefined ? st.lokalizacja_gps.longitude : st.lokalizacja_gps._long;
                        } else if (typeof st.lat === 'number' && typeof st.lng === 'number') {
                            stLat = st.lat;
                            stLng = st.lng;
                        }
                        if (typeof stLat === 'number' && typeof stLng === 'number' && !isNaN(stLat) && !isNaN(stLng)) {
                            added.add(st.stacja);
                            const dist = getDistance(lat, lng, stLat, stLng);
                            uniqueStations.push({ stacja: st.stacja, dist: dist });
                        }
                    }
                });
            }
        } catch (e) {
            console.warn("Błąd odczytu słownika stacji w szukajPoGPS:", e);
        }

        // 2. Uzupełnij o stacje z pamięci podręcznej kas (bazaDanych)
        (bazaDanych || []).forEach(k => {
            if (k && k.stacja && !added.has(k.stacja)) {
                let stLat = typeof k.lat === 'number' ? k.lat : null;
                let stLng = typeof k.lng === 'number' ? k.lng : null;
                if (stLat !== null && stLng !== null && !isNaN(stLat) && !isNaN(stLng)) {
                    added.add(k.stacja);
                    const dist = getDistance(lat, lng, stLat, stLng);
                    uniqueStations.push({ stacja: k.stacja, dist: dist });
                }
            }
        });

        uniqueStations.sort((a, b) => a.dist - b.dist);
        const top5 = uniqueStations.slice(0, 5);

        if (btn) {
            btn.disabled = false;
            btn.innerHTML = oldText;
        }

        if (top5.length === 0) {
            alert("W pamięci aplikacji brakuje przypisanych współrzędnych GPS stacji.");
            return;
        }

        const listContainer = document.getElementById('detailsList');
        const mainBox = document.getElementById('mainStatusBox');

        let html = '\x3Ch3 style="color:var(--primary); margin:10px 0; display:flex; align-items:center; gap:6px; flex-wrap:wrap;"\x3E' +
            '\x3Cspan class="material-symbols-outlined"\x3Elocation_on\x3C/span\x3E 5 najbliższych stacji w Twojej okolicy:' +
            (isAccurate
                ? ' \x3Cspan style="font-size:0.75rem; font-weight:normal; color:var(--open); display:inline-flex; align-items:center; gap:3px;"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Emy_location\x3C/span\x3E(GPS Satelity)\x3C/span\x3E'
                : ' \x3Cspan style="font-size:0.75rem; font-weight:normal; color:var(--warning); display:inline-flex; align-items:center; gap:3px;"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Ecell_tower\x3C/span\x3E(Lokalizacja przybliżona)\x3C/span\x3E') +
            '\x3C/h3\x3E';

        top5.forEach(item => {
            const isFavSt = window.isFavoriteStation(item.stacja);
            const favIcon = isFavSt ? 'star' : 'star_outline';
            const favTitle = isFavSt ? 'Usuń stację z ulubionych' : 'Dodaj stację do ulubionych';
            html += '\x3Cdiv class="card glass-panel" style="border-left-color: var(--primary, #17a2b8); cursor:pointer; padding: 15px; margin-bottom: 10px;" data-stacja="' + escapeHTML(item.stacja) + '" onclick="window.jumpToStation(this.dataset.stacja)"\x3E' +
                '\x3Cdiv style="display:flex; justify-content:space-between; align-items:center; gap:8px;"\x3E' +
                    '\x3Cdiv class="carrier-title" style="font-size:1.15rem; display:flex; align-items:center; gap:6px; min-width:0; flex:1;"\x3E' +
                        '\x3Cspan class="material-symbols-outlined"\x3Edomain\x3C/span\x3E ' + escapeHTML(item.stacja) +
                    '\x3C/div\x3E' +
                    '\x3Cdiv style="display:flex; align-items:center; gap:6px; flex-shrink:0;"\x3E' +
                        '\x3Cdiv class="status-pill" data-status="gps" style="background-color: var(--primary, #17a2b8); color: white; white-space:nowrap;"\x3E~' + item.dist.toFixed(1) + ' km\x3C/div\x3E' +
                        '\x3Cbutton type="button" class="btn-favorite-card-icon js-fav-station-btn' + (isFavSt ? ' is-favorite' : '') + '" data-stacja="' + escapeHTML(item.stacja) + '" onclick="event.stopPropagation(); window.toggleFavoriteStation(this.dataset.stacja)" title="' + favTitle + '" aria-label="' + favTitle + '"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + favIcon + '\x3C/span\x3E' +
                        '\x3C/button\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E';
        });

        window._currentStationKasy = null;
        mainBox.style.display = 'none';
        listContainer.innerHTML = html;
        listContainer.style.display = 'block';
        listContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    // Strategia dwupoziomowa: w APK natywny LocationManager (odporny na utratę zgody WebView po history.html),
    // w przeglądarce navigator.geolocation
    if (window.AkbNative && window.AkbNative.isNative && typeof window.AkbNative.getNativeCurrentPosition === 'function') {
        try {
            const nativeHigh = await window.AkbNative.getNativeCurrentPosition({
                enableHighAccuracy: true,
                timeoutMs: 10000,
                maximumAgeMs: 25000
            });
            if (nativeHigh) {
                await handlePosition(nativeHigh, nativeHigh.isAccurate);
                return;
            }
            if (btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Lokalizacja przybliżona (sieć)...';
            const nativeLow = await window.AkbNative.getNativeCurrentPosition({
                enableHighAccuracy: false,
                timeoutMs: 10000,
                maximumAgeMs: 120000
            });
            if (nativeLow) {
                await handlePosition(nativeLow, false);
                return;
            }
            alert("Nie udało się pobrać Twojej lokalizacji. Sprawdź, czy GPS w telefonie jest włączony (Lokalizacja) i spróbuj podejść bliżej okna.");
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = oldText;
            }
            return;
        } catch (nativeGpsErr) {
            console.warn("Błąd natywnego GPS w szukajPoGPS, fallback do WebView:", nativeGpsErr);
        }
    }

    // Strategia dwupoziomowa: 1. Dokładny satelitarny GPS, 2. Fallback na lokalizację przybliżoną (GSM/Wi-Fi)
    navigator.geolocation.getCurrentPosition(
        (pos) => handlePosition(pos, true),
        (err1) => {
            console.warn("Dokładny GPS niedostępny dla szukajPoGPS (kod: " + err1.code + "), przełączam na lokalizację przybliżoną (sieciową)...");
            if (btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Lokalizacja przybliżona (sieć)...';
            
            navigator.geolocation.getCurrentPosition(
                (pos) => handlePosition(pos, false),
                (err2) => {
                    let errMsg = "Nie udało się pobrać Twojej lokalizacji. Sprawdź, czy GPS jest włączony i czy udzieliłeś zgody na geolokalizację w przeglądarce.";
                    if (err2.code === 3) errMsg = "Czas oczekiwania na sygnał GPS i sieciowy upłynął (Brak zasięgu). Spróbuj podejść do okna.";
                    alert(errMsg);
                    if (btn) {
                        btn.disabled = false;
                        btn.innerHTML = oldText;
                    }
                },
                { enableHighAccuracy: false, timeout: 12000, maximumAge: 120000 }
            );
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
};

function generujKartyStacji(kasy, swieto, day, dayType, listContainer, mainBox) {
    window._currentStationKasy = kasy;
    if (kasy && kasy.length > 0 && kasy[0].stacja) {
        window.addRecentStation(kasy[0].stacja);
    }
    let anyOpen = false; let anyBreak = false; let anyClosed = false; let anyNodata = false; let anyBrak = false; let anyBrakIc = false;
    
    kasy.forEach(k => {
        const isBrakIc = k.brak_ic === true;
        const st = obliczStatus(k, swieto, day);
        if (isBrakIc && (st.type === 'open' || st.type === 'break' || st.type === 'brak_ic')) {
            st.type = 'brak_ic';
            st.text = 'BRAK IC';
            st.color = 'var(--holiday, #8b5cf6)';
        }
        
        if(st.type === 'open') anyOpen = true;
        else if(st.type === 'brak_ic') anyBrakIc = true; 
        else if(st.type === 'break') anyBreak = true;
        else if(st.type === 'closed') anyClosed = true;
        else if(st.type === 'nodata') anyNodata = true;
        else if(st.type === 'brak') anyBrak = true;
        
        const przewoznik = k.przewoznik || k['przewoznik'] || '';
        const link = getCarrierLink(przewoznik); 
        const uwagiHtml = k.uwagi ? '\x3Cdiv class="notes-section"\x3E\x3Cstrong\x3EUWAGI:\x3C/strong\x3E ' + escapeHTML(k.uwagi) + '\x3C/div\x3E' : '';
        
        const rawMetaData = k['meta_data'] || k['meta.data'] || '';
        const metaData = rawMetaData ? (formatPlDate(rawMetaData) || rawMetaData) : 'Brak danych';
        const metaKto = k['meta_kto'] || k['meta.kto'] || 'Brak danych';
        
        const isBrakKasy = st.type === 'brak' || 
            k._carrierId === 'brak_kasy' ||
            (przewoznik && (String(przewoznik).toUpperCase().trim() === 'BRAK' || String(przewoznik).toUpperCase().trim() === 'BRAK KASY BILETOWEJ' || String(przewoznik).toLowerCase().trim() === 'brak_kasy'));

        if (isBrakKasy) {
            anyBrak = true;
            const html = '\x3Cdiv class="card glass-panel" style="border-left-color: ' + st.color + ';"\x3E' +
                (uwagiHtml ? uwagiHtml : '') +
                '\x3Cdiv style="padding: 15px 15px 5px 15px;"\x3E' +
                    '\x3Cbutton class="btn-sync" style="background:var(--toggle-bg); color:var(--text-muted); border: 1px dashed var(--glass-border); box-shadow: none; margin: 0; width: 100%; font-size: 0.85rem;" data-stacja="' + escapeHTML(k.stacja) + '" data-carrier="' + escapeHTML(k._carrierId || 'brak_kasy') + '" onclick="window.openReportModal(this.dataset.stacja, this.dataset.carrier)"\x3E' +
                        '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ewarning\x3C/span\x3E Widzisz błąd? Zgłoś uwagę lub nową kasę' +
                    '\x3C/button\x3E' +
                '\x3C/div\x3E' +
                '\x3Cdiv class="meta-footer" style="font-size: 0.75rem; color: var(--text-muted); text-align: center; padding: 5px 15px 15px 15px;"\x3E' +
                    'Ostatnia aktualizacja: \x3Cstrong\x3E' + escapeHTML(metaData) + '\x3C/strong\x3E | Zatwierdził(a): \x3Cstrong\x3E' + escapeHTML(metaKto) + '\x3C/strong\x3E' +
                '\x3C/div\x3E' +
            '\x3C/div\x3E';

            listContainer.innerHTML += html;
            return;
        }

        const brakIcHtml = isBrakIc 
              ? '\x3Cdiv style="background: rgba(220, 53, 69, 0.1); color: var(--closed); padding: 10px; margin: 15px; border-radius: 8px; font-weight: 700; border: 1px solid rgba(220, 53, 69, 0.3); display: flex; align-items: center; gap: 8px;"\x3E\x3Cspan class="material-symbols-outlined"\x3Eblock\x3C/span\x3E PRZEWOŹNIK NIE SPRZEDAJE BILETÓW PKP IC\x3C/div\x3E'
              : '';
              
        const czyStareDane = sprawdzCzyStareDane(metaData);
        let outdatedWarningHtml = '';
        if (czyStareDane) {
            outdatedWarningHtml = '\x3Cdiv class="outdated-warning-box"\x3E' +
                '\x3Cdiv style="display: flex; align-items: center; gap: 8px; font-weight: 700; margin-bottom: 5px;"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eupdate\x3C/span\x3E Uwaga, dane mogą być nieaktualne' +
                '\x3C/div\x3E' +
                'Informacje w tej sekcji nie były odświeżane od ponad miesiąca. Zawsze warto potwierdzić godziny otwarcia okienka na oficjalnej stronie przewoźnika.' +
                (link ? '\x3Cbr\x3E\x3Ca href="' + link + '" target="_blank"\x3ESprawdź na stronie przewoźnika ↗\x3C/a\x3E' : '') +
            '\x3C/div\x3E';
        }

        let exceptionWarningHtml = '';
        if (st.isException) {
            let excHoursDisp = st.exceptionHours || 'Brak';
            let excBreaksDisp = st.exceptionBreaks || 'Brak';
            
            let breaksLine = excHoursDisp.toLowerCase().includes('zamknięte') || excHoursDisp.toLowerCase().includes('nieczynne') || excHoursDisp === '-'
                ? ''
                : '\x3Cbr\x3E\x3Cstrong\x3EPrzerwy:\x3C/strong\x3E ' + escapeHTML(excBreaksDisp);

            exceptionWarningHtml = '\x3Cdiv class="exception-warning-box"\x3E' +
                '\x3Cdiv style="display: flex; align-items: center; gap: 8px; font-weight: 700; margin-bottom: 5px;"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eevent_available\x3C/span\x3E Obowiązują zmienione godziny' +
                '\x3C/div\x3E' +
                'Dla dzisiejszej daty kasa pracuje według harmonogramu alternatywnego:\x3Cbr\x3E' +
                '\x3Cstrong\x3EGodziny:\x3C/strong\x3E ' + escapeHTML(excHoursDisp) + ' ' + breaksLine +
            '\x3C/div\x3E';
        }

        // --- ZMODYFIKOWANA LOGIKA ŚWIĄTECZNA I HARMONOGRAMU ---
        const regula = k.regula_swieta || 'nd';
        let scheduleRowsHtml = '';
        let extraHolidayRow = '';

        if (regula === 'roboczy') {
            extraHolidayRow = '\x3Ctr\x3E' +
                '\x3Cth\x3EŚwięta\x3C/th\x3E' +
                '\x3Ctd\x3E\x3Cspan style="color:var(--text-muted); font-weight:600;"\x3EZgodnie z dniem tyg.\x3C/span\x3E\x3C/td\x3E' +
            '\x3C/tr\x3E';
        } else if (regula === 'inne') {
            let swietaHours = escapeHTML(getField(k, 'godziny', 'swieta'));
            let swietaBreaks = escapeHTML(getField(k, 'przerwy', 'swieta') || '-');
            let rowSwietaClass = (swieto && !st.isException) ? 'active-row' : '';

            extraHolidayRow = '\x3Ctr class="' + rowSwietaClass + '"\x3E' +
                '\x3Cth\x3EŚwięta\x3C/th\x3E' +
                '\x3Ctd\x3E' + swietaHours + ' \x3Cbr\x3E \x3Csmall style="color:var(--text-muted)"\x3EPrzerwa: ' + swietaBreaks + '\x3C/small\x3E\x3C/td\x3E' +
            '\x3C/tr\x3E';
        }

        const groups = normalizeOfficeSchedule(k);
        const currentDayKey = DAY_INDEX_TO_KEY[day] || 'pn';
        const activeDayKey = (swieto && regula === 'nd') ? 'nd' : currentDayKey;
        const highlightGroupRows = !st.isException && !(swieto && regula === 'inne');

        groups.forEach(gr => {
            const daysList = Array.isArray(gr.dni) ? gr.dni : [];
            const isRowActive = highlightGroupRows && daysList.includes(activeDayKey);
            const rowLabel = formatCustomDaysLabel(daysList, regula === 'nd');
            scheduleRowsHtml += '\x3Ctr class="' + (isRowActive ? 'active-row' : '') + '"\x3E' +
                '\x3Cth\x3E' + escapeHTML(rowLabel) + '\x3C/th\x3E' +
                '\x3Ctd\x3E' + escapeHTML(gr.godziny || 'Zamknięte') + ' \x3Cbr\x3E \x3Csmall style="color:var(--text-muted)"\x3EPrzerwa: ' + escapeHTML(gr.przerwy || '-') + '\x3C/small\x3E\x3C/td\x3E' +
            '\x3C/tr\x3E';
        });

        let linkBtnHTML = link ? '\x3Ca href="' + link + '" target="_blank" class="btn-link"\x3E\x3Cspan class="material-symbols-outlined"\x3Elaunch\x3C/span\x3E Wykaz kas: ' + escapeHTML(k.przewoznik) + '\x3C/a\x3E' : '';

        // CAŁA KARTA BEZPIECZNIE SKLEJONA ZNAKAMI PLUS
        const html = '\x3Cdiv class="card glass-panel" style="border-left-color: ' + st.color + '"\x3E' +
            '\x3Cdiv class="card-header"\x3E' +
                '\x3Cdiv\x3E\x3Cdiv class="carrier-title"\x3E' + escapeHTML(k.przewoznik) + '\x3C/div\x3E\x3C/div\x3E' +
                '\x3Cdiv class="status-pill" data-status="' + escapeHTML(st.type) + '" style="background-color: ' + st.color + '; color: ' + ((st.type === 'break') ? 'var(--break-text)' : 'white') + '"\x3E' + st.text + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
            brakIcHtml +
            outdatedWarningHtml +
            exceptionWarningHtml +
            uwagiHtml +
            '\x3Ctable\x3E' +
                scheduleRowsHtml +
                extraHolidayRow +
            '\x3C/table\x3E' +
            linkBtnHTML +
            '\x3Cbutton class="btn-sync" style="background:var(--toggle-bg); color:var(--text-muted); border: 1px dashed var(--glass-border); box-shadow: none; margin: 0 15px 10px 15px; width: calc(100% - 30px); font-size: 0.85rem;" data-stacja="' + escapeHTML(k.stacja) + '" data-carrier="' + escapeHTML(k._carrierId) + '" onclick="window.openReportModal(this.dataset.stacja, this.dataset.carrier)"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ewarning\x3C/span\x3E Widzisz błąd? Zgłoś nowe godziny lub uwagę' +
            '\x3C/button\x3E' +
            '\x3Cdiv class="meta-footer" style="font-size: 0.75rem; color: var(--text-muted); text-align: center; padding: 5px 15px 15px 15px;"\x3E' +
                'Ostatnia aktualizacja: \x3Cstrong\x3E' + escapeHTML(metaData) + '\x3C/strong\x3E | Zatwierdził(a): \x3Cstrong\x3E' + escapeHTML(metaKto) + '\x3C/strong\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';

        listContainer.innerHTML += html;
    });

    mainBox.style.display = 'block'; 
    mainBox.className = ''; 
    mainBox.style.backgroundColor = ''; 
    mainBox.style.color = '';
    
    let statusText = "BRAK KASY BILETOWEJ";
    let statusClass = "bg-secondary";
    
    if(anyOpen) { statusText = "KASA CZYNNA"; statusClass = "bg-open"; } 
    else if(anyBrakIc) { statusText = "BRAK IC"; statusClass = "bg-secondary"; mainBox.style.backgroundColor = 'var(--holiday, #8b5cf6)'; mainBox.style.color = 'white'; }
    else if(anyBreak) { statusText = "PRZERWA"; statusClass = "bg-break"; } 
    else if(anyClosed) { statusText = "NIECZYNNE"; statusClass = "bg-closed"; } 
    else if(anyBrak) { statusText = "BRAK KASY BILETOWEJ"; statusClass = "bg-secondary"; }
    else if(anyNodata) { statusText = "BRAK DANYCH"; statusClass = "bg-secondary"; }
    else { statusText = "BRAK KASY BILETOWEJ"; statusClass = "bg-secondary"; }

    mainBox.classList.add(statusClass);
    
    const stacjaEpaObj = kasy.find(function(k) { return k && k.epa; }) || kasy[0] || {};
    const epaVal = stacjaEpaObj.epa ? String(stacjaEpaObj.epa).trim() : '';

    let odj = kasy[0].odjazdy;
    let przyj = kasy[0].przyjazdy;
    let radioVal = '';
    let radioMainVal = '';
    let gsmRVal = 0;

    const stacjaRadioObj = kasy.find(function(k) { return k && (k.kanaly_radiowe || k.radio || k.kanal_glowny || k.gsm_r !== undefined); });
    if (stacjaRadioObj) {
        radioVal = String(stacjaRadioObj.kanaly_radiowe || stacjaRadioObj.radio || '').trim();
        radioMainVal = String(stacjaRadioObj.kanal_glowny || '').trim();
        if (stacjaRadioObj.gsm_r !== undefined) {
            gsmRVal = (stacjaRadioObj.gsm_r === 1 || stacjaRadioObj.gsm_r === '1' || stacjaRadioObj.gsm_r === true) ? 1 : 0;
        }
    }

    if (window._cachedStationList && window._cachedStationList.length > 0) {
        const fromDict = window._cachedStationList.find(function(s) {
            return s && (
                (epaVal && String(s.epa).trim() === epaVal) ||
                (s.stacja && String(s.stacja).trim().toUpperCase() === String(kasy[0].stacja || '').trim().toUpperCase())
            );
        });
        if (fromDict) {
            if (!radioVal && (fromDict.kanaly_radiowe || fromDict.radio)) {
                radioVal = String(fromDict.kanaly_radiowe || fromDict.radio).trim();
            }
            if (!radioMainVal && fromDict.kanal_glowny) {
                radioMainVal = String(fromDict.kanal_glowny).trim();
            }
            if (!gsmRVal && fromDict.gsm_r !== undefined) {
                gsmRVal = (fromDict.gsm_r === 1 || fromDict.gsm_r === '1' || fromDict.gsm_r === true) ? 1 : 0;
            }
            if (!odj) odj = fromDict.odjazdy || fromDict.departures || null;
            if (!przyj) przyj = fromDict.przyjazdy || fromDict.arrivals || null;
        }
    }

    const isBreakBg = (statusClass === 'bg-break');
    const titleColor = isBreakBg ? 'var(--break-text, #1e293b)' : '#ffffff';
    const metaColor = isBreakBg ? 'rgba(30, 41, 59, 0.88)' : 'rgba(255, 255, 255, 0.88)';
    const btnBg = isBreakBg ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.2)';
    const btnHoverBg = isBreakBg ? 'rgba(0, 0, 0, 0.15)' : 'rgba(255, 255, 255, 0.3)';
    const btnTextColor = isBreakBg ? 'var(--break-text, #1e293b)' : 'white';
    const btnBorder = isBreakBg ? '1px solid rgba(0, 0, 0, 0.2)' : '1px solid rgba(255, 255, 255, 0.4)';

    let btnHtml = '';
    if (odj || przyj) {
        btnHtml = '\x3Cdiv style="display: flex; gap: 8px; margin-top: 15px; justify-content: center; flex-wrap: wrap; font-family: system-ui, sans-serif;"\x3E' +
            (odj ? '\x3Ca href="' + escapeHTML(odj) + '" target="_blank" style="background: ' + btnBg + '; color: ' + btnTextColor + '; padding: 10px 14px; min-height: 44px; border-radius: 8px; text-decoration: none; font-size: clamp(0.85rem, 3.2vw, 0.95rem); display: inline-flex; align-items: center; gap: 6px; flex: 1 1 120px; max-width: 180px; justify-content: center; font-weight: bold; border: ' + btnBorder + '; transition: background 0.2s;" onmouseover="this.style.background=\'' + btnHoverBg + '\'" onmouseout="this.style.background=\'' + btnBg + '\'"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Elogout\x3C/span\x3E Odjazdy\x3C/a\x3E' : '') +
            (przyj ? '\x3Ca href="' + escapeHTML(przyj) + '" target="_blank" style="background: ' + btnBg + '; color: ' + btnTextColor + '; padding: 10px 14px; min-height: 44px; border-radius: 8px; text-decoration: none; font-size: clamp(0.85rem, 3.2vw, 0.95rem); display: inline-flex; align-items: center; gap: 6px; flex: 1 1 120px; max-width: 180px; justify-content: center; font-weight: bold; border: ' + btnBorder + '; transition: background 0.2s;" onmouseover="this.style.background=\'' + btnHoverBg + '\'" onmouseout="this.style.background=\'' + btnBg + '\'"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Elogin\x3C/span\x3E Przyjazdy\x3C/a\x3E' : '') +
        '\x3C/div\x3E';
    }

    const mainStatusFontSize = (statusText === 'BRAK KASY BILETOWEJ') ? 'clamp(1.35rem, 5vw, 1.85rem)' : 'clamp(1.5rem, 6.5vw, 2.2rem)';
    
    const radioInfo = window.parseRadioChannels ? window.parseRadioChannels(radioVal, radioMainVal) : null;
    const radioMainBadgeBg = isBreakBg ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.25)';
    const radioMainBadgeColor = isBreakBg ? 'var(--break-text, #1e293b)' : '#ffffff';
    const radioMainBadgeBorder = isBreakBg ? '1px solid rgba(0, 0, 0, 0.22)' : '1px solid rgba(255, 255, 255, 0.45)';

    let radioDisplayHtml = '';
    if (!radioInfo) {
        radioDisplayHtml = '\x3Cspan\x3EKANAŁY RADIOWE: BRAK\x3C/span\x3E';
    } else if (radioInfo.isRownorzedne) {
        radioDisplayHtml = 
            '\x3Cspan style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;"\x3E' +
                '\x3Cspan\x3EKANAŁY RADIOWE:\x3C/span\x3E ' +
                '\x3Cspan style="background: ' + radioMainBadgeBg + '; color: ' + radioMainBadgeColor + '; padding: 2px 8px; border-radius: 6px; font-weight: 800; border: ' + radioMainBadgeBorder + ';"\x3E' + escapeHTML(radioInfo.channels.join(', ')) + '\x3C/span\x3E' +
                '\x3Cspan style="opacity: 0.85; font-weight: 600; font-size: 0.85em;"\x3E(równorzędne)\x3C/span\x3E' +
            '\x3C/span\x3E';
    } else if (!radioInfo.hasMultiple) {
        radioDisplayHtml = '\x3Cspan style="display: inline-flex; align-items: center; gap: 6px;"\x3E\x3Cspan\x3EKANAŁ RADIOWY:\x3C/span\x3E \x3Cspan style="background: ' + radioMainBadgeBg + '; color: ' + radioMainBadgeColor + '; padding: 2px 7px; border-radius: 6px; font-weight: 800; border: ' + radioMainBadgeBorder + ';"\x3E' + escapeHTML(radioInfo.main) + '\x3C/span\x3E\x3C/span\x3E';
    } else {
        radioDisplayHtml = 
            '\x3Cspan style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;"\x3E' +
                '\x3Cspan\x3EKANAŁY RADIOWE:\x3C/span\x3E ' +
                '\x3Cspan style="background: ' + radioMainBadgeBg + '; color: ' + radioMainBadgeColor + '; padding: 2px 8px; border-radius: 6px; font-weight: 800; border: ' + radioMainBadgeBorder + '; display: inline-flex; align-items: center; gap: 4px;" title="Kanał główny (wiodący)"\x3E' +
                    '\x3Cspan class="material-symbols-outlined" style="font-size: 14px;"\x3Estar\x3C/span\x3E ' + escapeHTML(radioInfo.main) +
                '\x3C/span\x3E' +
                '\x3Cspan style="opacity: 0.85; font-weight: 600; font-size: 0.9em;"\x3E(dodatkowo: ' + escapeHTML(radioInfo.secondary.join(', ')) + ')\x3C/span\x3E' +
            '\x3C/span\x3E';
    }

    const gsmRBadgeBg = isBreakBg ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.25)';
    const gsmRBadgeColor = isBreakBg ? 'var(--break-text, #1e293b)' : '#ffffff';
    const gsmRBadgeBorder = isBreakBg ? '1px solid rgba(0, 0, 0, 0.22)' : '1px solid rgba(255, 255, 255, 0.45)';
    const gsmRDisplayHtml = '\x3Cspan style="display: inline-flex; align-items: center; gap: 6px;"\x3E' +
        '\x3Cspan\x3EGSM-R:\x3C/span\x3E ' +
        '\x3Cspan style="background: ' + (gsmRVal ? 'rgba(16, 185, 129, 0.3)' : gsmRBadgeBg) + '; color: ' + (gsmRVal ? '#34d399' : gsmRBadgeColor) + '; padding: 2px 7px; border-radius: 6px; font-weight: 800; border: ' + (gsmRVal ? '1px solid rgba(16, 185, 129, 0.5)' : gsmRBadgeBorder) + ';"\x3E' +
            (gsmRVal ? 'TAK' : 'NIE') +
        '\x3C/span\x3E' +
    '\x3C/span\x3E';

    const radioReportBtnHtml = 
        '\x3Cbutton type="button" class="btn-report-radio-inline" data-stacja="' + escapeHTML(kasy[0].stacja) + '" data-epa="' + escapeHTML(epaVal || '') + '" onclick="window.openRadioReportModal(this.dataset.stacja, this.dataset.epa)" title="Zgłoś poprawkę lub brakujący kanał radiowy / GSM-R"\x3E' +
            '\x3Cspan class="material-symbols-outlined" style="font-size: 14px;"\x3Etune\x3C/span\x3E Zgłoś kanał / GSM-R' +
        '\x3C/button\x3E';

    const stationZakladCode = window.resolveStationZakladIc(kasy[0].stacja, epaVal, kasy[0].wojewodztwo || '');
    const zakladDisplayHtml = stationZakladCode
        ? ('\x3Cspan style="display: inline-flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 4px 6px;"\x3E' +
            '\x3Cspan\x3EZAKŁAD:\x3C/span\x3E ' +
            window.buildZakladPillHtml(stationZakladCode, false, { onStatusBg: true, isBreakBg: isBreakBg, shortWithCode: true }) +
        '\x3C/span\x3E')
        : '';

    const metaSubheaderHtml = 
        '\x3Cdiv style="font-size: clamp(0.82rem, 3.2vw, 0.95rem); color: ' + metaColor + '; font-weight: 700; margin-bottom: 12px; text-transform: uppercase; letter-spacing: 0.6px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;"\x3E' +
            '\x3Cdiv style="display: flex; align-items: center; justify-content: center; gap: 8px 12px; flex-wrap: wrap;"\x3E' +
                radioDisplayHtml +
                gsmRDisplayHtml +
                zakladDisplayHtml +
                radioReportBtnHtml +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';

    const isFavStation = window.isFavoriteStation(kasy[0].stacja);
    const favStationBtnHtml =
        '\x3Cbutton type="button" class="btn-favorite-toggle btn-favorite-station-inline js-fav-station-btn' + (isFavStation ? ' is-favorite' : '') + (isBreakBg ? ' on-break-bg' : '') + '" data-stacja="' + escapeHTML(kasy[0].stacja) + '" onclick="window.toggleFavoriteStation(this.dataset.stacja)" title="' + (isFavStation ? 'Usuń stację z ulubionych' : 'Dodaj stację do ulubionych') + '" aria-label="' + (isFavStation ? 'Usuń stację z ulubionych' : 'Dodaj stację do ulubionych') + '"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + (isFavStation ? 'star' : 'star_outline') + '\x3C/span\x3E' +
            '\x3Cspan class="fav-btn-label"\x3E' + (isFavStation ? 'W ulubionych' : 'Ulubiona') + '\x3C/span\x3E' +
        '\x3C/button\x3E';

    const epaDisplayHtml =
        '\x3Cdiv class="station-title-epa" style="color: ' + metaColor + ';"\x3E' +
            '\x3Cspan\x3EEPA:\x3C/span\x3E' +
            '\x3Cspan style="background: ' + radioMainBadgeBg + '; color: ' + radioMainBadgeColor + '; padding: 2px 7px; border-radius: 6px; font-weight: 800; border: ' + radioMainBadgeBorder + ';"\x3E' + escapeHTML(epaVal || 'Brak') + '\x3C/span\x3E' +
        '\x3C/div\x3E';

    mainBox.innerHTML = 
        '\x3Cdiv class="station-title-row"\x3E' +
            epaDisplayHtml +
            '\x3Cdiv class="station-title-text" style="color: ' + titleColor + ';"\x3E' +
                escapeHTML(kasy[0].stacja) +
                ' \x3Cspan class="mourning-ribbon-badge" style="display:none;" title="Pamięć i szacunek"\x3E🎗️\x3C/span\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="station-title-fav-wrap"\x3E' + favStationBtnHtml + '\x3C/div\x3E' +
        '\x3C/div\x3E' +
        metaSubheaderHtml +
        '\x3Cdiv style="font-size: ' + mainStatusFontSize + '; font-weight: 800; line-height: 1.15; margin-bottom: ' + (btnHtml ? '5px' : '0') + ';"\x3E' + statusText + '\x3C/div\x3E' +
        btnHtml +
        '\x3Cdiv id="stationCountdownBox"\x3E\x3C/div\x3E';
    
    listContainer.style.display = 'block';
    if (typeof window.updateStationCountdown === 'function') {
        window.updateStationCountdown(true);
    }
}

window.centerOnElement = (element, smooth = true) => {
    if (!element) return;
    // Nigdy nie przewijaj automatycznie ekranu, gdy użytkownik konfiguruje pociąg w #dutySetupPanel!
    const setupPanel = document.getElementById('dutySetupPanel');
    if (setupPanel && setupPanel.style.display !== 'none') return;
    requestAnimationFrame(() => {
        setTimeout(() => {
            const rect = element.getBoundingClientRect();
            const elTop = rect.top + window.pageYOffset;
            const viewportH = window.innerHeight || document.documentElement.clientHeight;
            const targetY = Math.max(0, Math.round(elTop - (viewportH / 2) + (rect.height / 2)));
            try {
                window.scrollTo({
                    top: targetY,
                    behavior: smooth ? 'smooth' : 'auto'
                });
            } catch (e) {
                window.scrollTo(0, targetY);
            }
        }, 80);
    });
};

function generujWidokTrasy(pociag, swieto, day, listContainer, mainBox, bestMatch = null) {
    window._currentTrainLiveDelay = null;
    const fabContainer = document.getElementById('trainFabContainer');
    if (fabContainer) {
        fabContainer.style.display = 'flex';
    }
    const delayPopover = document.getElementById('delayStatusPopover');
    if (delayPopover) {
        delayPopover.style.display = 'none';
    }
    const speedPopover = document.getElementById('speedStatusPopover');
    if (speedPopover) {
        speedPopover.style.display = 'none';
    }
    if (typeof window.syncSpeedFabVisibility === 'function') {
        window.syncSpeedFabVisibility();
    }
    let relacjaStr = '';
    if (pociag && pociag.numer) {
        window._currentActiveTrainNumber = String(pociag.numer).trim();
        if (window._stationApproachAlertsFired) window._stationApproachAlertsFired.clear();
        const stacjeArray = Array.isArray(pociag.stacje) ? pociag.stacje : Object.values(pociag.stacje || {});
        const firstSt = stacjeArray.length > 0 ? stacjeArray[0] : null;
        const lastSt = stacjeArray.length > 0 ? stacjeArray[stacjeArray.length - 1] : null;
        const pierwszaStacja = firstSt ? (typeof firstSt === 'string' ? firstSt : (firstSt.nazwa || '')) : '';
        const ostatniaStacja = lastSt ? (typeof lastSt === 'string' ? lastSt : (lastSt.nazwa || '')) : '';
        if (pierwszaStacja && ostatniaStacja) {
            relacjaStr = pierwszaStacja + ' \u2192 ' + ostatniaStacja;
        }
        window.addRecentTrain({
            numer: pociag.numer,
            nazwa: pociag.nazwa || '',
            relacja: relacjaStr
        });
    }
    const matchedDate = bestMatch && bestMatch.date ? escapeHTML(bestMatch.date) : 'Brak przypisanej daty (Domyślna)';
    const activeDepMode = (bestMatch && bestMatch.manualMode) ? bestMatch.manualMode : (window._trainDepartureDateMode || 'auto');
    const isFavTrain = pociag && pociag.numer ? window.isFavoriteTrain(pociag.numer) : false;
    const favTrainBtnHtml = (pociag && pociag.numer)
        ? '\x3Cbutton type="button" class="btn-favorite-toggle js-fav-train-btn' + (isFavTrain ? ' is-favorite' : '') + '" data-numer="' + escapeHTML(pociag.numer) + '" data-nazwa="' + escapeHTML(pociag.nazwa || '') + '" data-relacja="' + escapeHTML(relacjaStr) + '" onclick="window.toggleFavoriteTrain(this.dataset.numer, this.dataset.nazwa, this.dataset.relacja)" title="' + (isFavTrain ? 'Usuń pociąg z ulubionych' : 'Dodaj pociąg do ulubionych') + '"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + (isFavTrain ? 'star' : 'star_outline') + '\x3C/span\x3E ' +
            '\x3Cspan class="fav-btn-label"\x3E' + (isFavTrain ? 'W ulubionych' : 'Ulubiony') + '\x3C/span\x3E' +
          '\x3C/button\x3E'
        : '';

    const depModes = [
        { key: 'auto', label: 'Auto' },
        { key: 'yesterday', label: 'Wczoraj' },
        { key: 'today', label: 'Dziś' },
        { key: 'tomorrow', label: 'Jutro' }
    ];
    let depBtnsHtml = '';
    depModes.forEach(m => {
        const isAct = activeDepMode === m.key;
        depBtnsHtml += '\x3Cbutton type="button" class="train-dep-btn' + (isAct ? ' active' : '') + '" data-dep-mode="' + m.key + '" onclick="window.setTrainDepartureDateMode(this.dataset.depMode)"\x3E' + m.label + '\x3C/button\x3E';
    });
    
    let html = '\x3Cdiv class="card glass-panel train-route-card" style="border-left-color: var(--primary); padding: 0;"\x3E' +
        '\x3Cdiv class="card-header" style="background: var(--primary); color: var(--primary-text);"\x3E' +
            '\x3Cdiv class="carrier-title" style="color: var(--primary-text); font-size: 1.2rem; display:flex; align-items:center; gap:6px;"\x3E' +
                '\x3Cspan class="material-symbols-outlined"\x3Eroute\x3C/span\x3E Trasa pociągu' +
            '\x3C/div\x3E' +
            favTrainBtnHtml +
        '\x3C/div\x3E' +
        '\x3Cdiv class="train-date-bar"\x3E' +
            '\x3Cdiv class="train-date-info"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm" style="color: var(--primary);"\x3Ecalendar_month\x3C/span\x3E ' +
                '\x3Cstrong style="color: var(--primary);"\x3EWybrana data kursowania:\x3C/strong\x3E ' +
                '\x3Cspan style="font-weight: 700; font-size: 0.98rem;"\x3E' + matchedDate + '\x3C/span\x3E' +
            '\x3C/div\x3E' +
            '\x3Cdiv class="train-departure-date-picker" role="group" aria-label="Data wyjazdu pociągu"\x3E' +
                '\x3Cspan class="train-dep-label"\x3EData wyjazdu:\x3C/span\x3E' +
                '\x3Cdiv class="train-dep-btns"\x3E' + depBtnsHtml + '\x3C/div\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv id="trainLiveDelayContainer"\x3E\x3C/div\x3E' +
        '__ZAKLAD_CHAIN_SLOT__' +
        '\x3Cdiv class="table-responsive-wrapper"\x3E' +
        '\x3Ctable class="train-route-table" data-show-full-route="' + (window._dutyShowFullRoute ? 'true' : 'false') + '"\x3E' +
        '\x3Cthead\x3E' +
            '\x3Ctr\x3E' +
                '\x3Cth style="text-align: left;"\x3EStacja\x3C/th\x3E' +
                '\x3Cth\x3EPrzyj.\x3C/th\x3E' +
                '\x3Cth\x3EOdj.\x3C/th\x3E' +
            '\x3C/tr\x3E' +
        '\x3C/thead\x3E' +
        '\x3Ctbody\x3E';

    let globalInfoMessages = [];
    const stacjeArray = Array.isArray(pociag.stacje) ? pociag.stacje : Object.values(pociag.stacje || {});
    const absTimes = computeTrainAbsSchedule(stacjeArray);
    const baseOriginDate = (bestMatch && bestMatch.originDateObj instanceof Date)
        ? bestMatch.originDateObj
        : new Date();
    window._currentTrainBestMatch = bestMatch;

    const pNumStr = String(pociag.numer || '').trim();
    const pAltNum = getParityTrainNum(pNumStr);
    const hasSeparateAlt = pAltNum && (bazaPociagow || []).some(x => String(x.numer) === pAltNum);
    let displayTrainNum = pNumStr;
    if (pAltNum && !hasSeparateAlt && pAltNum !== pNumStr) {
        if (pNumStr.length === pAltNum.length) {
            let diffIdx = 0;
            while (diffIdx < pNumStr.length && pNumStr[diffIdx] === pAltNum[diffIdx]) {
                diffIdx++;
            }
            displayTrainNum = diffIdx > 0 ? (pNumStr + '/' + pAltNum.slice(diffIdx)) : (pNumStr + '/' + pAltNum);
        } else {
            displayTrainNum = pNumStr + '/' + pAltNum;
        }
    }
    const resRefDate = (bestMatch && bestMatch.originDateObj instanceof Date) ? bestMatch.originDateObj : new Date();
    const routeResInfo = (typeof window.getTrainReservationInfo === 'function')
        ? window.getTrainReservationInfo(pNumStr, resRefDate, pociag)
        : { hasReservation: false, isFull: false, isPartial: false, segments: [] };
    const partialStationFlags = stacjeArray.map(() => ({ active: false, isStart: false, isEnd: false, segments: [], isInternational: false, noticeId: '' }));
    if (routeResInfo.isPartial && Array.isArray(routeResInfo.segments) && routeResInfo.segments.length > 0) {
        const normRouteStations = stacjeArray.map(s => String(typeof s === 'string' ? s : (s && s.nazwa ? s.nazwa : '')).toUpperCase().trim());
        routeResInfo.segments.forEach(seg => {
            const normA = String((seg && seg.odStacji) || '').toUpperCase().trim();
            const normB = String((seg && seg.doStacji) || '').toUpperCase().trim();
            const idxA = normRouteStations.indexOf(normA);
            const idxB = normRouteStations.indexOf(normB);
            if (idxA !== -1 && idxB !== -1) {
                const minI = Math.min(idxA, idxB);
                const maxI = Math.max(idxA, idxB);
                const segLabel = seg.odStacji + ' \u2013 ' + seg.doStacji;
                for (let i = minI; i <= maxI; i++) {
                    partialStationFlags[i].active = true;
                    if (i === minI) partialStationFlags[i].isStart = true;
                    if (i === maxI) partialStationFlags[i].isEnd = true;
                    if (seg && seg.isInternational) {
                        partialStationFlags[i].isInternational = true;
                        if (seg.noticeId && !partialStationFlags[i].noticeId) {
                            partialStationFlags[i].noticeId = String(seg.noticeId);
                        }
                    }
                    if (!partialStationFlags[i].segments.includes(segLabel)) {
                        partialStationFlags[i].segments.push(segLabel);
                    }
                }
            }
        });
    }
    
    const relNow = bestMatch ? bestMatch.relNow : null;
    let activeStationIndex = -1;
    let activeBetweenIndex = -1;
    
    if (relNow !== null) {
        for (let i = 0; i < absTimes.length; i++) {
            const { arr, dep } = absTimes[i];
            const effArr = (i === 0 && dep !== null) ? Math.max(0, dep - 10) : arr;
            if (effArr !== null && dep !== null && relNow >= effArr && relNow <= dep) {
                activeStationIndex = i;
                break;
            }
            if (i < absTimes.length - 1) {
                const nextArr = absTimes[i+1].arr;
                if (dep !== null && nextArr !== null && relNow > dep && relNow < nextArr) {
                    activeBetweenIndex = i;
                    break;
                }
            }
        }
    }
    
    let previousCountry = null;
    let previousStationName = '';
    let previousStationEpa = '';
    let previousZaklad = '';
    let hasShownStartZaklad = false;
    const routeZakladChain = [];
    stacjeArray.forEach((stacjaObj, idx) => {
        const stacjaNazwaObj = typeof stacjaObj === 'string' ? stacjaObj : (stacjaObj && stacjaObj.nazwa ? stacjaObj.nazwa : '');
        const stacjaNazwa = String(stacjaNazwaObj).toUpperCase().trim();
        const arrStr = typeof stacjaObj === 'object' && stacjaObj !== null && stacjaObj.przyjazd ? String(stacjaObj.przyjazd) : '-';
        const depStr = typeof stacjaObj === 'object' && stacjaObj !== null && stacjaObj.odjazd ? String(stacjaObj.odjazd) : '-';
        const stacjaEpa = typeof stacjaObj === 'object' && stacjaObj !== null && stacjaObj.epa ? String(stacjaObj.epa).trim() : '';
        
        const stCountry = (window.stationCountries && window.stationCountries[stacjaNazwa]) || "Polska";
        const isForeign = stCountry !== "Polska";
        const stZaklad = isForeign ? '' : window.resolveStationZakladIc(stacjaNazwa, stacjaEpa, '');
        if (stZaklad && (routeZakladChain.length === 0 || routeZakladChain[routeZakladChain.length - 1] !== stZaklad)) {
            routeZakladChain.push(stZaklad);
        }
        if (idx === activeStationIndex && isForeign) {
            activeStationIndex = -1;
        }
        if (idx === activeBetweenIndex) {
            const nextSt = stacjeArray[idx+1] || {};
            const nextNazwaObj = typeof nextSt === 'string' ? nextSt : (nextSt.nazwa || '');
            const nextNazwa = String(nextNazwaObj).toUpperCase().trim();
            const nextCountry = (window.stationCountries && window.stationCountries[nextNazwa]) || "Polska";
            if (isForeign || nextCountry !== "Polska") {
                activeBetweenIndex = -1;
            }
        }
        const crossedStateBorderHere = Boolean(previousCountry && previousCountry !== stCountry);
        if (crossedStateBorderHere) {
            const flag1 = getCountryFlag(previousCountry);
            const flag2 = getCountryFlag(stCountry);
            let borderPointLabel = '';
            if (previousCountry === 'Polska' && previousStationName) {
                borderPointLabel = mapStationToBorderTariffPoint(previousStationName, true);
            } else if (stCountry === 'Polska' && stacjaNazwa) {
                borderPointLabel = mapStationToBorderTariffPoint(stacjaNazwa, true);
            }
            const arrowHtml = borderPointLabel
                ? ('\x3Cspan class="border-crossing-arrow-wrap"\x3E' +
                        '\x3Cspan class="border-crossing-point-lbl"\x3E' + escapeHTML(borderPointLabel) + '\x3C/span\x3E' +
                        '\x3Cspan class="border-crossing-arrow-line" aria-hidden="true"\x3E\x3C/span\x3E' +
                    '\x3C/span\x3E')
                : ' \x3Cspan class="material-symbols-outlined icon-sm"\x3Earrow_forward\x3C/span\x3E ';
            html += '\x3Ctr class="border-crossing-row"\x3E' +
                '\x3Ctd colspan="3" style="background: var(--toggle-bg); text-align: center; padding: 12px; font-weight: bold; border-top: 2px solid var(--primary); border-bottom: 2px solid var(--primary);"\x3E' +
                    '\x3Cspan class="border-crossing-flow"\x3E' +
                        '\x3Cspan class="border-crossing-country"\x3E' + flag1 + ' ' + escapeHTML(previousCountry) + '\x3C/span\x3E' +
                        arrowHtml +
                        '\x3Cspan class="border-crossing-country"\x3E' + flag2 + ' ' + escapeHTML(stCountry) + '\x3C/span\x3E' +
                    '\x3C/span\x3E' +
                '\x3C/td\x3E' +
            '\x3C/tr\x3E';
        }
        if (!isForeign && stZaklad) {
            if (!hasShownStartZaklad && !crossedStateBorderHere) {
                hasShownStartZaklad = true;
                html += '\x3Ctr class="zaklad-start-row"\x3E' +
                    '\x3Ctd colspan="3"\x3E' +
                        '\x3Cdiv class="zaklad-crossing-divider"\x3E' +
                            '\x3Cspan class="zaklad-crossing-chip"\x3E' +
                                '\x3Cspan class="zaklad-crossing-lbl"\x3E\x3Cspan class="material-symbols-outlined"\x3Edomain\x3C/span\x3E Teren zakładu:\x3C/span\x3E' +
                                window.buildZakladPillHtml(stZaklad, true) +
                            '\x3C/span\x3E' +
                        '\x3C/div\x3E' +
                    '\x3C/td\x3E' +
                '\x3C/tr\x3E';
            } else if (previousZaklad && previousZaklad !== stZaklad && !crossedStateBorderHere) {
                const matchedBorderPoints = window.resolveZakladBorderPointsForSegment(
                    pociag && pociag.numer,
                    previousZaklad,
                    stZaklad,
                    previousStationName,
                    previousStationEpa,
                    stacjaNazwa,
                    stacjaEpa,
                    { stacjeArray: stacjeArray, prevIdx: idx - 1, nextIdx: idx }
                );
                let borderPointBadgeHtml = '';
                if (Array.isArray(matchedBorderPoints) && matchedBorderPoints.length > 0) {
                    borderPointBadgeHtml = matchedBorderPoints.map((matchedBorderPoint, bpIdx) => {
                        if (!matchedBorderPoint || !matchedBorderPoint.nazwa) return '';
                        const bpLineLabel = formatZakladBorderLineLabel(matchedBorderPoint.linia);
                        const bpKmLabel = formatZakladBorderKmLabel(matchedBorderPoint.km, matchedBorderPoint.opis);
                        const bpLineHtml = bpLineLabel
                            ? (' \x3Cspan class="zaklad-border-line-tag"\x3E' + escapeHTML(bpLineLabel) + '\x3C/span\x3E')
                            : '';
                        const bpKmHtml = bpKmLabel
                            ? (' \x3Cspan class="zaklad-border-km-tag"\x3E' + escapeHTML(bpKmLabel) + '\x3C/span\x3E')
                            : '';
                        const bpTitleParts = ['Punkt graniczny: ' + matchedBorderPoint.nazwa];
                        if (bpLineLabel) bpTitleParts.push(bpLineLabel);
                        if (bpKmLabel) bpTitleParts.push(bpKmLabel);
                        if (matchedBorderPoint.opis) bpTitleParts.push(matchedBorderPoint.opis);
                        const sepHtml = bpIdx > 0 ? '\x3Cspan class="zaklad-border-multi-arrow" aria-hidden="true"\x3E\u2192\x3C/span\x3E' : '';
                        return sepHtml +
                            '\x3Cspan class="zaklad-border-point-badge" title="' + escapeHTML(bpTitleParts.join(' | ')) + '"\x3E' +
                                '\x3Cspan class="zaklad-border-point-diamond" aria-hidden="true"\x3E\u25C6\x3C/span\x3E' +
                                '\x3Cspan\x3E' + escapeHTML(matchedBorderPoint.nazwa) + '\x3C/span\x3E' +
                                bpLineHtml +
                                bpKmHtml +
                            '\x3C/span\x3E';
                    }).join('');
                }
                html += '\x3Ctr class="zaklad-crossing-row"\x3E' +
                    '\x3Ctd colspan="3"\x3E' +
                        '\x3Cdiv class="zaklad-crossing-divider"\x3E' +
                            '\x3Cspan class="zaklad-crossing-chip"\x3E' +
                                '\x3Cspan class="zaklad-crossing-lbl"\x3E\x3Cspan class="material-symbols-outlined"\x3Eswap_horiz\x3C/span\x3E Granica zakładu:\x3C/span\x3E' +
                                window.buildZakladPillHtml(previousZaklad, false) +
                                '\x3Cspan class="zaklad-chain-step"\x3E\x3Cspan class="zaklad-route-chain-arrow"\x3E→\x3C/span\x3E' +
                                window.buildZakladPillHtml(stZaklad, false) + '\x3C/span\x3E' +
                                borderPointBadgeHtml +
                            '\x3C/span\x3E' +
                        '\x3C/div\x3E' +
                    '\x3C/td\x3E' +
                '\x3C/tr\x3E';
            }
            if (crossedStateBorderHere) hasShownStartZaklad = true;
            previousZaklad = stZaklad;
        }
        previousCountry = stCountry;
        previousStationName = stacjaNazwa;
        previousStationEpa = stacjaEpa;
        const kasyNaStacji = (bazaDanych || []).filter(k => k.stacja && String(k.stacja).toUpperCase() === stacjaNazwa);
        
        let radioChannelStr = '';
        let radioMainStr = '';
        let routeGsmR = 0;
        const stRadioKasa = kasyNaStacji.find(k => k && (k.kanaly_radiowe || k.radio || k.kanal_glowny || k.gsm_r !== undefined));
        if (stRadioKasa) {
            radioChannelStr = String(stRadioKasa.kanaly_radiowe || stRadioKasa.radio || '').trim();
            radioMainStr = String(stRadioKasa.kanal_glowny || '').trim();
            if (stRadioKasa.gsm_r !== undefined) {
                routeGsmR = (stRadioKasa.gsm_r === 1 || stRadioKasa.gsm_r === '1' || stRadioKasa.gsm_r === true) ? 1 : 0;
            }
        }
        const fromDict = window.findStationInDictFast(stacjaNazwa, stacjaEpa);
        if (fromDict) {
            if (!radioChannelStr && (fromDict.kanaly_radiowe || fromDict.radio)) {
                radioChannelStr = String(fromDict.kanaly_radiowe || fromDict.radio).trim();
            }
            if (!radioMainStr && fromDict.kanal_glowny) {
                radioMainStr = String(fromDict.kanal_glowny).trim();
            }
            if (!routeGsmR && fromDict.gsm_r !== undefined) {
                routeGsmR = (fromDict.gsm_r === 1 || fromDict.gsm_r === '1' || fromDict.gsm_r === true) ? 1 : 0;
            }
        }
        const routeRadioInfo = window.parseRadioChannels ? window.parseRadioChannels(radioChannelStr, radioMainStr) : null;
        let radioTagHtml = '';
        if (routeRadioInfo) {
            if (routeRadioInfo.isRownorzedne) {
                radioTagHtml = ' \x3Cspan class="station-radio-tag" style="color: var(--text-muted); font-size: 0.82em; font-weight: 600; white-space: nowrap; margin-left: 4px;" title="Kanały radiowe (równorzędne): ' + escapeHTML(routeRadioInfo.channels.join(', ')) + '"\x3E(' +
                    escapeHTML(routeRadioInfo.channels.join(', ')) +
                ')\x3C/span\x3E';
            } else if (routeRadioInfo.hasMultiple) {
                radioTagHtml = ' \x3Cspan class="station-radio-tag" style="color: var(--text-muted); font-size: 0.82em; font-weight: 600; white-space: nowrap; margin-left: 4px;" title="Kanał główny: ' + escapeHTML(routeRadioInfo.main) + ' | Dodatkowe: ' + escapeHTML(routeRadioInfo.secondary.join(', ')) + '"\x3E(' +
                    '\x3Cspan style="color: var(--text-color); font-weight: 800;" title="Kanał główny"\x3E★ ' + escapeHTML(routeRadioInfo.main) + '\x3C/span\x3E, ' +
                    escapeHTML(routeRadioInfo.secondary.join(', ')) +
                ')\x3C/span\x3E';
            } else {
                radioTagHtml = ' \x3Cspan class="station-radio-tag" style="color: var(--text-muted); font-size: 0.82em; font-weight: 600; white-space: nowrap; margin-left: 4px;" title="Kanał radiowy stacji: ' + escapeHTML(routeRadioInfo.main) + '"\x3E(' + escapeHTML(routeRadioInfo.main) + ')\x3C/span\x3E';
            }
        }

        let gsmRTagHtml = '';
        if (routeGsmR === 1) {
            gsmRTagHtml = ' \x3Cspan class="station-gsmr-tag" style="background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.4); font-size: 0.72em; font-weight: 700; padding: 1px 5px; border-radius: 4px; margin-left: 4px; vertical-align: middle; white-space: nowrap;" title="Stacja posiada aktywny system GSM-R (1)"\x3EGSM-R\x3C/span\x3E';
        }

        // Planowy peron / tor z PLK PDP (z uwzględnieniem wariantu datowego dla dnia postoju)
        let platformTagHtml = '';
        if (typeof stacjaObj === 'object' && stacjaObj !== null && typeof window.resolveStationPlatformForDate === 'function') {
            const evalArrForDate = absTimes[idx] ? (absTimes[idx].arr !== null ? absTimes[idx].arr : absTimes[idx].dep) : null;
            let stopDateForPlat = '';
            if (baseOriginDate instanceof Date && !isNaN(baseOriginDate.getTime())) {
                const platDateObj = new Date(baseOriginDate.getTime());
                if (evalArrForDate !== null) {
                    platDateObj.setDate(platDateObj.getDate() + Math.floor(evalArrForDate / 1440));
                }
                stopDateForPlat = getLocalYYYYMMDD(platDateObj);
            }
            const platInfo = window.resolveStationPlatformForDate(stacjaObj, stopDateForPlat);
            if (platInfo && (platInfo.peron || platInfo.tor)) {
                const romanPeron = platInfo.peron ? window.formatPlatformRoman(platInfo.peron) : '';
                let platText = '';
                if (romanPeron && platInfo.tor) {
                    platText = romanPeron + '/' + platInfo.tor;
                } else if (romanPeron) {
                    platText = /^BUS$/i.test(romanPeron) ? romanPeron : ('Peron ' + romanPeron);
                } else {
                    platText = 'tor ' + platInfo.tor;
                }
                const platTitle = 'Planowy peron / tor: ' +
                    (romanPeron ? (/^BUS$/i.test(romanPeron) ? 'BUS (ZKA)' : ('Peron ' + romanPeron)) : '') +
                    (romanPeron && platInfo.tor ? ', ' : '') +
                    (platInfo.tor ? ('tor ' + platInfo.tor) : '') +
                    (platInfo.isVariant && stopDateForPlat ? (' (wariant na ' + formatPlDate(stopDateForPlat) + ')') : '');
                platformTagHtml = ' \x3Cspan class="station-platform-tag" title="' + escapeHTML(platTitle) + '"\x3E' + escapeHTML(platText) + '\x3C/span\x3E';
            }
        }

        let stStatusNow = 'nodata'; let stTextNow = 'BRAK DANYCH'; let stColorNow = '#868e96';
        let stStatusStop = 'nodata'; let stTextStop = 'BRAK DANYCH'; let stColorStop = '#868e96';
        let showInfo = false;
        let infoMessageAlert = '';
        let stInfoMessages = [];
        if (kasyNaStacji.length > 0) {
            let hasOpenNow = false; let hasBreakNow = false; let hasClosedNow = false; let hasNodataNow = false; let hasBrakNow = false; let hasBrakIcNow = false;
            let hasOpenStop = false; let hasBreakStop = false; let hasClosedStop = false; let hasNodataStop = false; let hasBrakStop = false; let hasBrakIcStop = false;
            
            kasyNaStacji.forEach(k => {
                let sNow = obliczStatus(k, swieto, day);
                let isBrakIc = k.brak_ic === true;
                if(sNow.type === 'open' || sNow.type === 'brak_ic') { if(isBrakIc) hasBrakIcNow = true; else hasOpenNow = true; } 
                else if(sNow.type === 'break') { if(isBrakIc) hasBrakIcNow = true; else hasBreakNow = true; } 
                else if(sNow.type === 'closed') hasClosedNow = true; 
                else if(sNow.type === 'nodata') hasNodataNow = true; 
                else if(sNow.type === 'brak') hasBrakNow = true;
                
                const przewoznik = k.przewoznik || k['przewoznik'];
                if (przewoznik && (String(przewoznik).toUpperCase().trim() === 'BRAK' || String(przewoznik).toUpperCase().trim() === 'BRAK KASY BILETOWEJ')) {
                    hasBrakStop = true;
                } else {
                    const evalArr = absTimes[idx].arr;
                    const evalDep = absTimes[idx].dep;
                    
                    let sStop = sNow;
                    if (evalArr !== null) {
                        const daysOffset = Math.floor(evalArr / 1440);
                        const stopDate = new Date(baseOriginDate.getTime());
                        stopDate.setDate(stopDate.getDate() + daysOffset);
                        const stopDay = stopDate.getDay();
                        const stopSwieto = sprawdzSwieto(stopDate);
                        sStop = obliczStatus(k, stopSwieto, stopDay, stopDate);
                    }

                    const hStr = sStop.hoursRaw;
                    const bStr = sStop.breaksRaw;
                    
                    if (!hStr || String(hStr).trim() === '') {
                        hasNodataStop = true;
                    } else {
                        if (evalArr !== null) {
                            const check10Before = (evalArr - 10 + 1440) % 1440;
                            const check10After = (evalDep + 10) % 1440;
                            
                            const sArrBefore = getStatusAtMinute(hStr, bStr, check10Before);
                            const sDepAfter = getStatusAtMinute(hStr, bStr, check10After);
                            
                            const sArr = getStatusAtMinute(hStr, bStr, evalArr % 1440);
                            const sDep = getStatusAtMinute(hStr, bStr, evalDep % 1440);
                            
                            if (sArr === 'open' || sDep === 'open' || sArr === 'brak_ic' || sDep === 'brak_ic') { if(isBrakIc) hasBrakIcStop = true; else hasOpenStop = true; }
                            else if (sArr === 'break' || sDep === 'break') { if(isBrakIc) hasBrakIcStop = true; else hasBreakStop = true; }
                            else if (sArr === 'closed' || sDep === 'closed') hasClosedStop = true;
                            else if (sArr === 'brak' || sDep === 'brak') hasBrakStop = true;
                            else hasNodataStop = true;
                            
                            const statuses = [sArrBefore, sArr, sDep, sDepAfter];
                            const activeStatuses = statuses.filter(s => s === 'open' || s === 'closed' || s === 'break');
                            const isTransitioning = new Set(activeStatuses).size > 1;
                            
                            if (isTransitioning && !isBrakIc) { 
                                if (activeStatuses.includes('break')) {
                                    let msg = "Na stacji " + stacjaNazwa + " zaplanowana jest przerwa w okolicach postoju pociągu (Przerwy w tym dniu: " + bStr + ").";
                                    if (!stInfoMessages.includes(msg)) stInfoMessages.push(msg);
                                    showInfo = true;
                                } else if (activeStatuses.includes('closed') && activeStatuses.includes('open')) {
                                    let msg = "Na stacji " + stacjaNazwa + " okienko otwiera się lub zamyka w okolicach postoju pociągu (Godziny w tym dniu: " + hStr + ").";
                                    if (!stInfoMessages.includes(msg)) stInfoMessages.push(msg);
                                    showInfo = true;
                                }
                            }
                        } else {
                            hasNodataStop = true; 
                        }
                    }
                }
            });

            if (hasBrakIcStop && !hasOpenStop) {
                let msg = "Na stacji " + stacjaNazwa + " czynna kasa nie prowadzi sprzedaży biletów PKP Intercity.";
                if (!stInfoMessages.includes(msg)) stInfoMessages.push(msg);
                showInfo = true;
            }
            if (stInfoMessages.length > 0) {
                globalInfoMessages.push(...stInfoMessages);
                infoMessageAlert = stInfoMessages.join('\n\n');
            }
            
            if(hasOpenNow) { stStatusNow = 'open'; stTextNow = 'CZYNNA'; stColorNow = 'var(--open)'; } 
            else if(hasBrakIcNow) { stStatusNow = 'brak_ic'; stTextNow = 'BRAK IC'; stColorNow = 'var(--holiday, #8b5cf6)'; }
            else if(hasBreakNow) { stStatusNow = 'break'; stTextNow = 'PRZERWA'; stColorNow = 'var(--break)'; } 
            else if(hasClosedNow) { stStatusNow = 'closed'; stTextNow = 'NIECZYNNA'; stColorNow = 'var(--closed)'; } 
            else if(hasBrakNow) { stStatusNow = 'brak'; stTextNow = 'BRAK KASY'; stColorNow = 'var(--secondary)'; }
            else if(hasNodataNow) { stStatusNow = 'nodata'; stTextNow = 'BRAK DANYCH'; stColorNow = 'var(--nodata)'; }
            
            if(hasOpenStop) { stStatusStop = 'open'; stTextStop = 'CZYNNA'; stColorStop = 'var(--open)'; } 
            else if(hasBrakIcStop) { stStatusStop = 'brak_ic'; stTextStop = 'BRAK IC'; stColorStop = 'var(--holiday, #8b5cf6)'; }
            else if(hasBreakStop) { stStatusStop = 'break'; stTextStop = 'PRZERWA'; stColorStop = 'var(--break)'; } 
            else if(hasClosedStop) { stStatusStop = 'closed'; stTextStop = 'NIECZYNNA'; stColorStop = 'var(--closed)'; } 
            else if(hasBrakStop) { stStatusStop = 'brak'; stTextStop = 'BRAK KASY'; stColorStop = 'var(--secondary)'; }
            else if(hasNodataStop) { stStatusStop = 'nodata'; stTextStop = 'BRAK DANYCH'; stColorStop = 'var(--nodata)'; }
        }

        const infoIconColor = (stStatusStop === 'break') ? 'var(--break-text)' : 'rgba(255, 255, 255, 0.95)';
        const infoIconHtml = (showInfo)
               ? '\x3Cbutton type="button" class="status-info-btn" data-info-msg="' + escapeHTML(infoMessageAlert) + '" onclick="event.stopPropagation(); alert(this.dataset.infoMsg)" aria-label="Pokaż szczegóły uwagi kasy" title="Pokaż szczegóły uwagi"\x3E\x3Cspan class="material-symbols-outlined" style="font-size: 1.15rem; color: ' + infoIconColor + '; opacity: 0.95;"\x3Einfo\x3C/span\x3E\x3C/button\x3E'
               : '';
        
        const stPartialInfo = partialStationFlags[idx] || { active: false, isStart: false, isEnd: false, segments: [], isInternational: false, noticeId: '' };
        let partialResTagHtml = '';
        if (stPartialInfo.active) {
            const stSegText = stPartialInfo.segments.join(', ');
            const stIsIntl = Boolean(stPartialInfo.isInternational);
            const stScope = stIsIntl ? 'international' : 'domestic';
            const stNoticeId = stPartialInfo.noticeId ? String(stPartialInfo.noticeId).trim() : '';
            const stNoticeAttr = stNoticeId ? (' data-res-notice-id="' + escapeHTML(stNoticeId) + '"') : '';
            const stNoticeText = escapeHTML(window.getTrainReservationNoticeText(displayTrainNum, stSegText, stIsIntl, stNoticeId, pNumStr, pociag, resRefDate));
            partialResTagHtml = ' \x3Cbutton type="button" class="train-r-hit is-interactive" data-res-num="' + escapeHTML(displayTrainNum) + '" data-res-raw-num="' + escapeHTML(pNumStr) + '" data-res-scope="' + stScope + '" data-res-resolved-text="' + stNoticeText + '" data-res-segments="' + escapeHTML(stSegText) + '"' + stNoticeAttr + ' title="' + stNoticeText + '" aria-label="' + stNoticeText + '" onclick="event.stopPropagation(); window.showTrainReservationPopover(this, true);" onmouseenter="window.hoverTrainReservationPopover(this, true)" onmouseleave="window.hoverTrainReservationPopover(this, false)"\x3E\x3Cspan class="train-r-badge is-partial is-station-tag' + (stIsIntl ? ' is-intl' : '') + '"\x3ER\x3C/span\x3E\x3C/button\x3E';
        }

        const activeDutyNow = window.getActiveDuty();
        const isDutyMatchedTrain = Boolean(activeDutyNow && String(activeDutyNow.trainNum) === String(pNumStr));
        const isOutsideDuty = isDutyMatchedTrain && (idx < activeDutyNow.fromIdx || idx > activeDutyNow.toIdx);
        let dutyEndpointBadgeHtml = '';
        if (isDutyMatchedTrain && idx === activeDutyNow.fromIdx) {
            dutyEndpointBadgeHtml = '\x3Cspan class="duty-endpoint-badge is-from"\x3EOD\x3C/span\x3E';
        } else if (isDutyMatchedTrain && idx === activeDutyNow.toIdx) {
            dutyEndpointBadgeHtml = '\x3Cspan class="duty-endpoint-badge is-to"\x3EDO\x3C/span\x3E';
        }

        let rowClass = (idx === activeStationIndex) ? 'active-station-row station-with-train' : '';
        if (stPartialInfo.active) {
            rowClass = rowClass ? (rowClass + ' station-partial-res-row') : 'station-partial-res-row';
        }
        if (stZaklad) {
            rowClass = rowClass ? (rowClass + ' zaklad-accent-' + stZaklad) : ('zaklad-accent-' + stZaklad);
        }
        if (isOutsideDuty) {
            rowClass = rowClass ? (rowClass + ' duty-outside-row') : 'duty-outside-row';
        }

        const stAbs = absTimes[idx] || { arr: null, dep: null, onlyBoarding: false, onlyAlighting: false };
        const absArrAttr = (stAbs.arr !== null) ? ' data-abs-arr="' + stAbs.arr + '"' : '';
        const absDepAttr = (stAbs.dep !== null) ? ' data-abs-dep="' + stAbs.dep + '"' : '';

        let arrCellHtml = escapeHTML(arrStr);
        if (stAbs.onlyBoarding) {
            arrCellHtml = '-';
        }
        let depCellHtml = escapeHTML(depStr);
        if (stAbs.onlyAlighting) {
            depCellHtml = '-';
        }
        const onlyAlightingAttr = stAbs.onlyAlighting ? ' data-only-alighting="true"' : '';
        const validPlanArr = (!stAbs.onlyBoarding && /^\d{1,2}:\d{2}$/.test(String(arrStr).trim())) ? String(arrStr).trim() : '';
        const validPlanDep = (!stAbs.onlyAlighting && /^\d{1,2}:\d{2}$/.test(String(depStr).trim())) ? String(depStr).trim() : '';
        const planArrAttr = validPlanArr ? ' data-plan-arr="' + escapeHTML(validPlanArr) + '"' : '';
        const planDepAttr = validPlanDep ? ' data-plan-dep="' + escapeHTML(validPlanDep) + '"' : '';
        const planStopStatusAttr = ' data-plan-stop-status="nodata" data-is-foreign="' + (isForeign ? '1' : '0') + '"';

        html += '\x3Ctr class="' + rowClass + '"' + absArrAttr + absDepAttr + planArrAttr + planDepAttr + planStopStatusAttr + onlyAlightingAttr + ' data-stacja-idx="' + idx + '" data-stacja-nazwa="' + escapeHTML(stacjaNazwa) + '"\x3E' +
            '\x3Ctd class="station-name-td" data-label="Stacja"\x3E' +
                '\x3Cdiv class="station-cell-wrapper"\x3E' +
                    '\x3Cdiv class="station-name-line"\x3E' +
                        dutyEndpointBadgeHtml +
                        '\x3Ca class="station-clickable" data-stacja="' + escapeHTML(stacjaNazwa) + '" onclick="window.jumpToStation(this.dataset.stacja)"\x3E' + escapeHTML(stacjaNazwa) + '\x3C/a\x3E' +
                        platformTagHtml +
                        radioTagHtml +
                        gsmRTagHtml +
                        partialResTagHtml +
                        '\x3Cspan class="st-detour-slot"\x3E\x3C/span\x3E' +
                        '\x3Cspan class="st-reason-slot"\x3E\x3C/span\x3E' +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="st-reason-box-slot"\x3E\x3C/div\x3E' +
                '\x3C/div\x3E' +
            '\x3C/td\x3E' +
            '\x3Ctd data-label="Przyjazd:"\x3E\x3Cdiv class="time-cell-value"\x3E\x3Cspan class="station-time-str"\x3E' + arrCellHtml + '\x3C/span\x3E \x3Cspan class="st-live-delay-arr"\x3E\x3C/span\x3E\x3C/div\x3E\x3C/td\x3E' +
            '\x3Ctd data-label="Odjazd:"\x3E\x3Cdiv class="time-cell-value"\x3E\x3Cspan class="station-time-str"\x3E' + depCellHtml + '\x3C/span\x3E \x3Cspan class="st-live-delay-dep"\x3E\x3C/span\x3E\x3C/div\x3E\x3C/td\x3E' +
        '\x3C/tr\x3E';
        
        if (idx === activeStationIndex) {
            const isOrigin = (idx === 0);
            const isTerminus = (idx === stacjeArray.length - 1 && stacjeArray.length > 1);
            let standingIcon = 'schedule';
            let standingBadgeText = 'Planowy postój pociągu na stacji: ' + escapeHTML(stacjaNazwa);
            if (isTerminus) {
                standingIcon = 'flag';
                standingBadgeText = 'Pociąg zakończył bieg na stacji końcowej: ' + escapeHTML(stacjaNazwa);
            } else if (isOrigin && relNow !== null && stAbs.dep !== null) {
                const minsLeft = stAbs.dep - relNow;
                if (minsLeft > 0) {
                    standingBadgeText = 'Pociąg na stacji początkowej ' + escapeHTML(stacjaNazwa) + ' (planowy odjazd za ' + minsLeft + ' min)';
                } else {
                    standingBadgeText = 'Pociąg na stacji początkowej ' + escapeHTML(stacjaNazwa) + ' (planowy odjazd za chwilę)';
                }
            }
            html += '\x3Ctr class="station-standing-train-row active-station-row"\x3E' +
                '\x3Ctd colspan="3" style="padding: 0; border: none; background: transparent;"\x3E' +
                    '\x3Cdiv class="station-standing-box"\x3E' +
                        '\x3Cdiv class="station-standing-badge"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + standingIcon + '\x3C/span\x3E ' +
                            standingBadgeText +
                        '\x3C/div\x3E' +
                        '\x3Cdiv class="table-train-container standing-station-container"\x3E' +
                            (typeof window.getStandingTrainIndicatorHTML === 'function' ? window.getStandingTrainIndicatorHTML(5, stacjaNazwa) : '') +
                        '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/td\x3E' +
            '\x3C/tr\x3E';
        }

        if (idx === activeBetweenIndex) {
            html += '\x3Ctr class="train-moving-row"\x3E' +
                '\x3Ctd colspan="3" style="padding: 0; border: none; background: transparent;"\x3E' +
                    '\x3Cdiv style="background: rgba(2, 132, 199, 0.1); display: flex; flex-direction: column; padding: 10px 0; overflow: hidden; position: relative; border-radius: 8px;"\x3E' +
                        '\x3Cdiv style="font-size: 0.9rem; font-weight: bold; color: var(--primary); margin-bottom: 5px; text-align: center; z-index: 20;"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm" style="vertical-align: middle;"\x3Edirections_railway\x3C/span\x3E Pociąg na szlaku' +
                        '\x3C/div\x3E' +
                        '\x3Cdiv class="table-train-container"\x3E' +
                            (typeof window.getTrainIndicatorHTML === 'function' ? window.getTrainIndicatorHTML(5) : '') +
                        '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/td\x3E' +
            '\x3C/tr\x3E';
        }
    });
    
    html += '\x3C/tbody\x3E\x3C/table\x3E\x3C/div\x3E';
    const zakladChainHtml = routeZakladChain.length > 0
        ? ('\x3Cdiv class="zaklad-route-chain"\x3E' +
            '\x3Cspan class="zaklad-route-chain-lbl"\x3E\x3Cspan class="material-symbols-outlined"\x3Edomain\x3C/span\x3E Zakłady na trasie:\x3C/span\x3E' +
            routeZakladChain.map((c, ci) => (ci === 0
                ? window.buildZakladPillHtml(c, false)
                : ('\x3Cspan class="zaklad-chain-step"\x3E\x3Cspan class="zaklad-route-chain-arrow"\x3E→\x3C/span\x3E' + window.buildZakladPillHtml(c, false) + '\x3C/span\x3E')
            )).join('') +
        '\x3C/div\x3E')
        : '';
    html = html.replace('__ZAKLAD_CHAIN_SLOT__', zakladChainHtml);
    
    let alertsHtmlBlock = '';
    if (globalInfoMessages.length > 0) {
        alertsHtmlBlock = '\x3Cdiv style="margin-top: 10px; display:flex; flex-direction:column; gap:8px;"\x3E';
        globalInfoMessages.forEach(msg => {
            alertsHtmlBlock += '\x3Cdiv class="train-route-alert-box" style="font-size: 0.85rem; color: var(--break); background: var(--break-bg-subtle); padding: 10px; border-radius: 8px; border: 1px solid var(--break-bg-subtle); text-align: left; display: flex; gap: 8px; align-items: flex-start; line-height: 1.4;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm" style="color: var(--break); flex-shrink: 0;"\x3Einfo\x3C/span\x3E' +
                '\x3Cdiv\x3E' + escapeHTML(msg) + '\x3C/div\x3E' +
            '\x3C/div\x3E';
        });
        alertsHtmlBlock += '\x3C/div\x3E';
    }
    
    html += '\x3Cdiv style="margin-top: 15px; text-align:center; padding: 10px;"\x3E' +
            '\x3Cdiv class="train-schedule-warning-box" style="font-size:0.85rem; color:var(--warning); background: rgba(245, 158, 11, 0.1); padding: 10px; border-radius: 8px; border: 1px solid var(--break-bg-subtle); font-weight:bold; margin-bottom: 10px; display: inline-flex; align-items: center; gap: 6px;"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm"\x3Ewarning\x3C/span\x3E UWAGA: Godziny przyjazdów i odjazdów mogą zależeć od dnia tygodnia.' +
            '\x3C/div\x3E' +
            alertsHtmlBlock +
        '\x3C/div\x3E' +
    '\x3C/div\x3E';
    
    listContainer.innerHTML = html;
    mainBox.style.display = 'block'; 
    mainBox.className = 'bg-train'; 
    const headerResBadge = typeof window.getTrainReservationBadgeHTML === 'function'
        ? window.getTrainReservationBadgeHTML(pNumStr, resRefDate, 'on-header', displayTrainNum, true, pociag)
        : '';
    const headerCatBadge = (pociag.kategoria && typeof window.getTrainCategoryBadgeHTML === 'function')
        ? window.getTrainCategoryBadgeHTML(pociag.kategoria, 'on-header')
        : '';
    const partialSegBannerHtml = (routeResInfo.isPartial && routeResInfo.segments.length > 0)
        ? ('\x3Cdiv class="train-res-segment-banner' + (routeResInfo.isInternational ? ' is-intl' : '') + '"\x3E' + (routeResInfo.isInternational ? 'Obowiązkowa rezerwacja (międzynarodowa) na odcinku: ' : 'Obowiązkowa rezerwacja na odcinku: ') + escapeHTML(window.formatReservationSegmentsText(routeResInfo.segments)) + '\x3C/div\x3E')
        : '';
    const trainNameClean = String(pociag.nazwa || '').trim();
    const headerTitleText = trainNameClean ? (trainNameClean + ' ' + displayTrainNum) : displayTrainNum;
    mainBox.innerHTML = '\x3Cdiv class="train-main-title-wrap"\x3E' +
        (headerCatBadge ? headerCatBadge : '') +
        '\x3Cspan class="train-main-title-text"\x3E' + escapeHTML(headerTitleText) + '\x3C/span\x3E' +
        (headerResBadge ? headerResBadge : '') +
    '\x3C/div\x3E' + partialSegBannerHtml;
    listContainer.style.display = 'block';

    if (typeof window.setupStickyTrainHeader === 'function') {
        window.setupStickyTrainHeader(headerCatBadge, headerTitleText, headerResBadge);
    }

    if (fabContainer) {
        fabContainer.style.display = 'flex';
    }
    if (typeof window.updateDelayFabIndicator === 'function') {
        window.updateDelayFabIndicator();
    }

    // Nie scrolluj automatycznie na tabelę trasy, gdy użytkownik dopiero konfiguruje pociąg w #dutySetupPanel!
    const setupPanelForScroll = document.getElementById('dutySetupPanel');
    const isConfiguringDuty = Boolean(setupPanelForScroll && setupPanelForScroll.style.display !== 'none');
    if (!isConfiguringDuty) {
        if (activeStationIndex !== -1) {
            window.centerOnElement(document.querySelector('.train-route-table tr.active-station-row'));
        } else if (activeBetweenIndex !== -1) {
            window.centerOnElement(document.querySelector('.train-route-table tr.train-moving-row'));
        }
    }

    // Pobranie i prezentacja aktualnego opóźnienia LIVE
    if (typeof window.odswiezOpoznieniePociagu === 'function' && pociag && pociag.numer) {
        if (!czyOpoznieniaWylaczone()) {
            let opDate = null;
            if (bestMatch && bestMatch.originDateObj instanceof Date) {
                const y = bestMatch.originDateObj.getFullYear();
                const m = String(bestMatch.originDateObj.getMonth() + 1).padStart(2, '0');
                const d = String(bestMatch.originDateObj.getDate()).padStart(2, '0');
                opDate = y + '-' + m + '-' + d;
            }
            window.odswiezOpoznieniePociagu(pociag.numer, false, pociag.nazwa || '', opDate);
        }
    }

    // Jeśli w natywnej APK usługa śledzenia GPS nadal działa w tle (np. po powrocie z history.html),
    // natychmiast przywróć aktywny stan GPS i wskaźnik na trasie bez ponownego pytania o uprawnienia.
    if (typeof window.resumeNativeTrackingIfActive === 'function') {
        window.resumeNativeTrackingIfActive();
    }
}

let _stickyTrainObserver = null;
let _stickyTrainListenersBound = false;
let _stickyTrainScrollRaf = null;
let _stickyTrainActive = false;

window.updateStickyTrainHeaderHeight = function() {
    const bar = document.getElementById('stickyTrainHeaderBar');
    if (!bar) return;
    const h = Math.round(bar.getBoundingClientRect().height || 0);
    if (h > 0) {
        document.documentElement.style.setProperty('--sticky-train-bar-h', h + 'px');
    }
};

window.setStickyTrainHeaderVisible = function(visible) {
    const bar = document.getElementById('stickyTrainHeaderBar');
    if (!bar) return;
    const show = Boolean(visible && _stickyTrainActive);
    bar.classList.toggle('is-visible', show);
    bar.setAttribute('aria-hidden', show ? 'false' : 'true');
    bar.setAttribute('tabindex', show ? '0' : '-1');
    if (document.body) {
        document.body.classList.toggle('has-sticky-train-bar', show);
    }
    if (show) {
        window.updateStickyTrainHeaderHeight();
    }
};

window.evaluateStickyTrainHeaderVisibility = function() {
    if (!_stickyTrainActive || currentMode !== 'train') {
        window.setStickyTrainHeaderVisible(false);
        return;
    }
    const mainBox = document.getElementById('mainStatusBox');
    const routeTable = document.querySelector('.train-route-table');
    if (!mainBox || !routeTable || mainBox.style.display === 'none' || !mainBox.classList.contains('bg-train')) {
        window.setStickyTrainHeaderVisible(false);
        return;
    }
    const rect = mainBox.getBoundingClientRect();
    window.setStickyTrainHeaderVisible(rect.bottom <= 4);
};

window.hideStickyTrainHeader = function() {
    _stickyTrainActive = false;
    if (_stickyTrainObserver) {
        try { _stickyTrainObserver.disconnect(); } catch (e) {}
        _stickyTrainObserver = null;
    }
    const titleEl = document.getElementById('stickyTrainHeaderTitle');
    const pillEl = document.getElementById('stickyTrainDelayPill');
    if (titleEl) titleEl.innerHTML = '';
    if (pillEl) {
        pillEl.style.display = 'none';
        pillEl.textContent = '';
        pillEl.className = 'sticky-train-delay-pill';
    }
    window.setStickyTrainHeaderVisible(false);
};

window.updateStickyTrainHeaderDelay = function(delayData, isCancelledRun = false, isPartialCancelledRun = false) {
    const pillEl = document.getElementById('stickyTrainDelayPill');
    if (!pillEl) return;
    if (!_stickyTrainActive || czyOpoznieniaWylaczone() || !delayData || !delayData.found) {
        pillEl.style.display = 'none';
        pillEl.textContent = '';
        pillEl.className = 'sticky-train-delay-pill';
        return;
    }

    const stLower = String(delayData.status || '').toLowerCase();
    const isCanc = Boolean(isCancelledRun || stLower === 'cancelled' || delayData.statusCode === 'X');
    const isPart = Boolean(isPartialCancelledRun || stLower === 'partialcancelled' || delayData.statusCode === 'Q');
    const hasDelay = (delayData.currentDelayMinutes !== null && delayData.currentDelayMinutes !== undefined && !isNaN(Number(delayData.currentDelayMinutes)));
    const d = hasDelay ? Math.trunc(Number(delayData.currentDelayMinutes)) : 0;

    let text = '';
    let cls = 'sticky-train-delay-pill';
    if (isCanc) {
        text = 'Odwołany';
        cls += ' is-cancelled';
    } else if (isPart) {
        text = (d > 0) ? ('Częśc. odwoł. +' + d + 'm') : 'Częśc. odwoł.';
        cls += ' is-partial';
    } else {
        const sev = klasyfikujStopienOpoznienia(d);
        text = (d <= 0) ? '0m' : ('+' + d + 'm');
        cls += ' ' + sev.stickyCls;
    }

    pillEl.className = cls;
    pillEl.textContent = text;
    pillEl.style.display = 'inline-flex';
    window.updateStickyTrainHeaderHeight();
};

window.scrollToTrainHeaderTop = function() {
    const mainBox = document.getElementById('mainStatusBox');
    if (mainBox && mainBox.style.display !== 'none') {
        const rect = mainBox.getBoundingClientRect();
        const targetY = Math.max(0, window.scrollY + rect.top - 12);
        window.scrollTo({ top: targetY, behavior: 'smooth' });
    } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }
};

const FAB_COLLAPSED_STORAGE_KEY = 'AKB_FAB_COLLAPSED_V1';

function isCompactFabViewport() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(max-width: 1120px), (max-height: 500px)').matches;
}

window.applyFabDockCollapsedUi = function(collapsed) {
    const fab = document.getElementById('trainFabContainer');
    const btn = document.getElementById('fabCollapseToggleBtn');
    const icon = document.getElementById('fabCollapseToggleIcon');
    const isCollapsed = Boolean(collapsed);
    if (fab) {
        fab.classList.toggle('is-collapsed', isCollapsed);
    }
    if (btn) {
        btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        btn.title = isCollapsed ? 'Rozwiń pasek narzędzi trasy' : 'Zwiń pasek narzędzi trasy';
    }
    if (icon) {
        icon.textContent = isCollapsed ? 'tune' : 'keyboard_arrow_down';
    }
    if (isCollapsed) {
        const dPop = document.getElementById('delayStatusPopover');
        const sPop = document.getElementById('speedStatusPopover');
        if (dPop) dPop.style.display = 'none';
        if (sPop) sPop.style.display = 'none';
    }
};

window.toggleFabDockCollapsed = function(forceState) {
    const fab = document.getElementById('trainFabContainer');
    const current = Boolean(fab && fab.classList.contains('is-collapsed'));
    const next = (typeof forceState === 'boolean') ? forceState : !current;
    try { localStorage.setItem(FAB_COLLAPSED_STORAGE_KEY, next ? '1' : '0'); } catch (e) {}
    window.applyFabDockCollapsedUi(next);
};

window.initFabDockCollapsedState = function() {
    let rawSaved = null;
    try { rawSaved = localStorage.getItem(FAB_COLLAPSED_STORAGE_KEY); } catch (e) {}
    const shouldCollapse = (rawSaved === '1')
        ? true
        : ((rawSaved === '0') ? false : isCompactFabViewport());
    window.applyFabDockCollapsedUi(shouldCollapse);
};

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', window.initFabDockCollapsedState);
    } else {
        window.initFabDockCollapsedState();
    }
}
if (typeof window !== 'undefined') {
    window.addEventListener('resize', function() {
        let rawSaved = null;
        try { rawSaved = localStorage.getItem(FAB_COLLAPSED_STORAGE_KEY); } catch (e) {}
        if (rawSaved === null) {
            window.applyFabDockCollapsedUi(isCompactFabViewport());
        }
    });
}

window.setupStickyTrainHeader = function(headerCatBadge, headerTitleText, headerResBadge) {
    const bar = document.getElementById('stickyTrainHeaderBar');
    const titleEl = document.getElementById('stickyTrainHeaderTitle');
    const pillEl = document.getElementById('stickyTrainDelayPill');
    const mainBox = document.getElementById('mainStatusBox');
    if (!bar || !titleEl || !mainBox) return;

    _stickyTrainActive = true;
    titleEl.innerHTML = (headerCatBadge ? headerCatBadge : '') +
        '\x3Cspan class="sticky-train-title-text"\x3E' + escapeHTML(headerTitleText || '') + '\x3C/span\x3E' +
        (headerResBadge ? headerResBadge : '');

    if (pillEl) {
        pillEl.style.display = 'none';
        pillEl.textContent = '';
        pillEl.className = 'sticky-train-delay-pill';
    }

    window.updateStickyTrainHeaderHeight();

    if (_stickyTrainObserver) {
        try { _stickyTrainObserver.disconnect(); } catch (e) {}
        _stickyTrainObserver = null;
    }

    if (typeof IntersectionObserver !== 'undefined') {
        _stickyTrainObserver = new IntersectionObserver(function() {
            window.evaluateStickyTrainHeaderVisibility();
        }, { threshold: 0 });
        _stickyTrainObserver.observe(mainBox);
    }

    if (!_stickyTrainListenersBound) {
        _stickyTrainListenersBound = true;
        const scheduleEval = function() {
            if (!_stickyTrainActive) return;
            if (_stickyTrainScrollRaf) return;
            _stickyTrainScrollRaf = window.requestAnimationFrame(function() {
                _stickyTrainScrollRaf = null;
                window.evaluateStickyTrainHeaderVisibility();
            });
        };
        window.addEventListener('scroll', scheduleEval, { passive: true });
        window.addEventListener('resize', function() {
            if (!_stickyTrainActive) return;
            window.updateStickyTrainHeaderHeight();
            window.evaluateStickyTrainHeaderVisibility();
        }, { passive: true });
        bar.addEventListener('keydown', function(ev) {
            if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                window.scrollToTrainHeaderTop();
            }
        });
    }

    window.evaluateStickyTrainHeaderVisibility();
};

window.odswiezStatusyKasNaTrasie = function() {
    const table = document.querySelector('.train-route-table');
    if (!table || !Array.isArray(bazaDanych)) return;

    const now = new Date();
    const swietoNow = sprawdzSwieto(now);
    const dayNow = now.getDay();
    const rows = table.querySelectorAll('tr[data-stacja-nazwa]');

    rows.forEach(function(row) {
        const nowCell = row.querySelector('.station-now-status-cell');
        if (!nowCell) return;
        const pill = nowCell.querySelector('.status-pill');
        if (!pill) return;

        const stName = String(row.getAttribute('data-stacja-nazwa') || '').toUpperCase().trim();
        if (!stName) return;

        const kasyNaStacji = bazaDanych.filter(function(k) {
            return k && k.stacja && String(k.stacja).toUpperCase() === stName;
        });

        let stStatusNow = 'nodata';
        let stTextNow = 'BRAK DANYCH';
        let stColorNow = '#868e96';

        if (kasyNaStacji.length > 0) {
            let hasOpenNow = false;
            let hasBrakIcNow = false;
            let hasBreakNow = false;
            let hasClosedNow = false;
            let hasNodataNow = false;
            let hasBrakNow = false;

            kasyNaStacji.forEach(function(k) {
                const sNow = obliczStatus(k, swietoNow, dayNow, now);
                const isBrakIc = k.brak_ic === true;
                if (sNow.type === 'open' || sNow.type === 'brak_ic') {
                    if (isBrakIc) hasBrakIcNow = true;
                    else hasOpenNow = true;
                } else if (sNow.type === 'break') {
                    if (isBrakIc) hasBrakIcNow = true;
                    else hasBreakNow = true;
                } else if (sNow.type === 'closed') hasClosedNow = true;
                else if (sNow.type === 'nodata') hasNodataNow = true;
                else if (sNow.type === 'brak') hasBrakNow = true;
            });

            if (hasOpenNow) { stStatusNow = 'open'; stTextNow = 'CZYNNA'; stColorNow = 'var(--open)'; }
            else if (hasBrakIcNow) { stStatusNow = 'brak_ic'; stTextNow = 'BRAK IC'; stColorNow = 'var(--holiday, #8b5cf6)'; }
            else if (hasBreakNow) { stStatusNow = 'break'; stTextNow = 'PRZERWA'; stColorNow = 'var(--break)'; }
            else if (hasClosedNow) { stStatusNow = 'closed'; stTextNow = 'NIECZYNNA'; stColorNow = 'var(--closed)'; }
            else if (hasBrakNow) { stStatusNow = 'brak'; stTextNow = 'BRAK KASY'; stColorNow = 'var(--secondary)'; }
            else if (hasNodataNow) { stStatusNow = 'nodata'; stTextNow = 'BRAK DANYCH'; stColorNow = 'var(--nodata)'; }
        }

        const nowTextColor = (stStatusNow === 'break') ? 'var(--break-text)' : 'white';
        if (pill.getAttribute('data-status') !== stStatusNow || pill.innerText !== stTextNow) {
            pill.setAttribute('data-status', stStatusNow);
            pill.style.backgroundColor = stColorNow;
            pill.style.color = nowTextColor;
            pill.innerText = stTextNow;
        }
    });
};

// ============================================================================
// INTEGRACJA OPÓŹNIEŃ POCIĄGÓW (LIVE DELAYS) W WIDOKU AKB
// ============================================================================

window.odswiezOpoznieniePociagu = async function(trainNumber, force = false, trainName = '', operatingDate = null) {
    if (!trainNumber || czyOpoznieniaWylaczone()) {
        if (typeof window.updateDelayFabIndicator === 'function') window.updateDelayFabIndicator();
        return;
    }
    const nr = String(trainNumber).trim();
    const container = document.getElementById('trainLiveDelayContainer');
    if (!container) return;

    window._isFetchingTrainDelay = true;
    if (typeof window.updateDelayFabIndicator === 'function') window.updateDelayFabIndicator();

    try {
        const isAutoMode = (!window._trainDepartureDateMode || window._trainDepartureDateMode === 'auto');
        if (isAutoMode) {
            await pobierzSzybkieOpoznienia({ force: force });
            if (window._currentActiveTrainNumber !== nr) return;

            const activeLive = _findActiveLiveRunForTrainNumber(nr);
            const todayStrNow = getLocalYYYYMMDD(new Date());
            if (activeLive && activeLive.operatingDate && operatingDate && activeLive.operatingDate < todayStrNow && operatingDate >= todayStrNow) {
                const switchKey = nr + '_' + activeLive.operatingDate;
                if (window._autoSwitchedActiveRunKey !== switchKey) {
                    window._autoSwitchedActiveRunKey = switchKey;
                    window._isFetchingTrainDelay = false;
                    wyswietlWidok();
                    return;
                }
            }
        }

        const delayData = await pobierzOpoznienieDlaPociagu(nr, operatingDate, {
            includeDetails: true,
            force: force,
            forceSummary: isAutoMode ? false : force
        });
        if (window._currentActiveTrainNumber !== nr) return;

        if (delayData && delayData.found) {
            const bestMatch = window._currentTrainBestMatch;
            if (bestMatch && typeof window.computeLiveRelNow === 'function') {
                const liveRelNow = window.computeLiveRelNow(bestMatch, new Date());
                if (liveRelNow !== null && liveRelNow !== undefined) {
                    bestMatch.relNow = liveRelNow;
                }
            }
            const firstRow = document.querySelector('.train-route-table tr[data-stacja-idx="0"]');
            const firstDepAttr = firstRow ? (firstRow.getAttribute('data-abs-dep') || firstRow.getAttribute('data-abs-arr')) : null;
            const firstDep = (firstDepAttr !== null && firstDepAttr !== '') ? parseInt(firstDepAttr, 10) : null;
            const relNow = (bestMatch && bestMatch.relNow !== null && bestMatch.relNow !== undefined) ? bestMatch.relNow : null;
            const stLowerCheck = String(delayData.status || '').toLowerCase();
            const curDelayCheck = (delayData.currentDelayMinutes !== null && delayData.currentDelayMinutes !== undefined) ? delayData.currentDelayMinutes : 0;

            let hasAnyConfirmedStation = false;
            if (delayData.live && Array.isArray(delayData.live.stations)) {
                hasAnyConfirmedStation = delayData.live.stations.some(function(s) { return s && s.isConfirmed === true; });
            }

            // Jeśli wybrany wariant nie kursuje dzisiaj (relNow === null) lub jeszcze nie rozpoczął biegu ze stacji początkowej
            if (bestMatch && bestMatch.relNow === null) {
                delayData.found = false;
                delayData.live = null;
                delayData.status = 'NotRunningToday';
            } else if (relNow !== null && !isNaN(relNow) && firstDep !== null && !isNaN(firstDep)) {
                if (relNow < Math.max(0, firstDep - 10) && stLowerCheck !== 'cancelled' && stLowerCheck !== 'partialcancelled' && stLowerCheck !== 'partial_cancelled') {
                    if (relNow < firstDep - 60 || curDelayCheck <= 0 || !hasAnyConfirmedStation) {
                        delayData.found = false;
                        delayData.live = null;
                        delayData.status = 'NotStarted';
                    }
                }
            }
        }

        let isCompleted = false;
        let isCancelledRun = false;
        let isPartialCancelledRun = false;
        let partialInfo = null;
        if (delayData && delayData.found) {
            const stLower = String(delayData.status || '').toLowerCase();
            isCancelledRun = (stLower === 'cancelled');
            partialInfo = delayData.partialCancelInfo || analizujCzescioweOdwolanie(delayData.live, delayData.status, delayData.currentDelayMinutes);
            isPartialCancelledRun = Boolean(partialInfo && partialInfo.isPartialCancelled);
            const isBlockingPartial = Boolean(partialInfo && (partialInfo.isTailCancelled || partialInfo.mode === 'mid_active_gap'));

            if (!isCancelledRun && !isBlockingPartial) {
                if (partialInfo && partialInfo.isCompleted) {
                    isCompleted = true;
                }
                if (!isCompleted && (stLower === 'completed' || stLower === 'terminated' || stLower === 'finished')) {
                    isCompleted = true;
                }
                if (!isCompleted && delayData.progress) {
                    const progMatch = String(delayData.progress).match(/^(\d+)\s*\/\s*(\d+)$/);
                    if (progMatch) {
                        const cStep = parseInt(progMatch[1], 10);
                        const tStep = parseInt(progMatch[2], 10);
                        if (tStep > 0 && cStep >= tStep) isCompleted = true;
                    }
                }
                if (!isCompleted && delayData.live && Array.isArray(delayData.live.stations) && delayData.live.stations.length > 0) {
                    const lastLive = delayData.live.stations[delayData.live.stations.length - 1];
                    if (lastLive && lastLive.isConfirmed === true) isCompleted = true;
                }
            }
        }

        window._currentTrainLiveDelay = {
            trainNumber: nr,
            trainName: trainName || '',
            operatingDate: operatingDate,
            delayData: delayData,
            liveStations: (delayData && delayData.found && delayData.live && Array.isArray(delayData.live.stations))
                ? scalZduplikowaneStacjeLive(delayData.live.stations)
                : [],
            skippedStations: (delayData && delayData.found && delayData.live && Array.isArray(delayData.live.skippedStations))
                ? delayData.live.skippedStations
                : [],
            currentDelayMinutes: (delayData && delayData.found && delayData.currentDelayMinutes !== null && delayData.currentDelayMinutes !== undefined)
                ? delayData.currentDelayMinutes
                : 0,
            generatedAt: (delayData && delayData.generatedAt) ? delayData.generatedAt : '',
            isCompleted: isCompleted,
            isCancelled: isCancelledRun,
            isPartialCancelled: isPartialCancelledRun,
            isTailCancelled: Boolean(partialInfo && partialInfo.isTailCancelled),
            partialCancelMode: partialInfo ? partialInfo.mode : 'none',
            partialCancelInfo: partialInfo
        };

        const currentContainer = document.getElementById('trainLiveDelayContainer');
        if (currentContainer) {
            currentContainer.innerHTML = generujLiveDelayBannerHTML(delayData, nr, trainName);
        }

        if (typeof window.updateStickyTrainHeaderDelay === 'function') {
            window.updateStickyTrainHeaderDelay(delayData, isCancelledRun, isPartialCancelledRun);
        }

        if (typeof window.updateDelayFabIndicator === 'function') {
            window.updateDelayFabIndicator();
        }

        if (delayData && delayData.found && delayData.live && Array.isArray(delayData.live.stations)) {
            window.aktualizujStacjeLiveOpoznieniami(delayData.live.stations, delayData.currentDelayMinutes);
            if (typeof window.checkForegroundHybridDutyCompletion === 'function') {
                window.checkForegroundHybridDutyCompletion(window._currentTrainLiveDelay.liveStations, delayData);
            }
        } else if (delayData && delayData.found && delayData.currentDelayMinutes !== null && delayData.currentDelayMinutes !== undefined) {
            window.aktualizujStacjeLiveOpoznieniami([], delayData.currentDelayMinutes);
        } else {
            document.querySelectorAll('.train-route-table .station-extra-stop-row').forEach(function(el) {
                el.remove();
            });
            document.querySelectorAll('.train-route-table .station-skipped-detour-row').forEach(function(el) {
                el.classList.remove('station-skipped-detour-row');
            });
            document.querySelectorAll('.train-route-table .stop-status-cell-wrap.has-delay-status-change').forEach(function(el) {
                el.classList.remove('has-delay-status-change');
            });
            document.querySelectorAll('.train-route-table .st-live-delay-arr, .train-route-table .st-live-delay-dep, .train-route-table .st-reason-slot, .train-route-table .st-reason-box-slot, .train-route-table .st-detour-slot, .train-route-table .st-delay-status-warn-slot').forEach(function(el) {
                el.innerHTML = '';
            });
            document.querySelectorAll('.train-route-table .station-time-str.is-delay-struck, .train-route-table .station-time-str.is-ontime-hidden').forEach(function(el) {
                el.classList.remove('is-delay-struck');
                el.classList.remove('is-ontime-hidden');
            });
            if (typeof window.przeliczPozycjePociagu === 'function') {
                window.przeliczPozycjePociagu([], 0);
            }
        }
    } catch (e) {
        console.warn('[Delays] Błąd odświeżania opóźnienia:', e);
    } finally {
        window._isFetchingTrainDelay = false;
        if (typeof window.updateDelayFabIndicator === 'function') window.updateDelayFabIndicator();
    }
};

window.forcePollDelaysNow = function() {
    if (czyOpoznieniaWylaczone() || !window._currentActiveTrainNumber) return;
    window._lastAutoDelayPollMs = 0;
    window._wakeDelayRetryCount = 0;
    if (typeof window.updateDelayFabIndicator === 'function') {
        window.updateDelayFabIndicator(true);
    }
};

window.renderDelayStatusPopoverContent = function(pkg) {
    let statusTitle = 'Oczekuję na synchronizację';
    let statusColor = '#f59e0b';
    let statusIcon = 'cloud_sync';
    let descHtml = '';
    let progressBarPct = 0;

    const cycleMin = Math.round((pkg.cycleMs || 600000) / 60000);
    const maxAgeMin = Math.round((pkg.maxAgeMs || 1500000) / 60000);

    const fmtTime = function(ms) {
        if (!ms || isNaN(ms)) return '--:--:--';
        try {
            return new Date(ms).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        } catch (e) {
            return '--:--:--';
        }
    };

    const genTimeStr = fmtTime(pkg.generatedAtMs);
    const validTimeStr = fmtTime(pkg.validUntilMs);

    if (pkg.state === 'disabled') {
        statusTitle = 'Monitoring wyłączony';
        statusColor = 'var(--text-muted)';
        statusIcon = 'block';
        descHtml = '\x3Cdiv style="color: var(--text-muted); margin-top: 4px;"\x3EPobieranie danych o opóźnieniach PLK-API_DELAY jest wyłączone w ustawieniach.\x3C/div\x3E';
    } else if (pkg.state === 'fresh') {
        statusTitle = 'Aktualna';
        statusColor = '#10b981';
        statusIcon = 'cloud_done';
        const totalRemSec = Math.max(0, Math.ceil(pkg.remainingMs / 1000));
        const mm = String(Math.floor(totalRemSec / 60)).padStart(2, '0');
        const ss = String(totalRemSec % 60).padStart(2, '0');
        progressBarPct = Math.max(4, Math.min(100, Math.round((pkg.remainingMs / (pkg.cycleMs || 600000)) * 100)));

        descHtml = '\x3Cdiv style="display:flex; flex-direction:column; gap:4px; margin-top:6px;"\x3E' +
            '\x3Cdiv style="display:flex; justify-content:space-between;"\x3E\x3Cspan style="color:var(--text-muted);"\x3EPobrano (PLK):\x3C/span\x3E \x3Cstrong\x3E' + escapeHTML(genTimeStr) + '\x3C/strong\x3E\x3C/div\x3E' +
            '\x3Cdiv style="display:flex; justify-content:space-between;"\x3E\x3Cspan style="color:var(--text-muted);"\x3EWażna do:\x3C/span\x3E \x3Cstrong\x3E' + escapeHTML(validTimeStr) + '\x3C/strong\x3E\x3C/div\x3E' +
            '\x3Cdiv style="display:flex; justify-content:space-between;"\x3E\x3Cspan style="color:var(--text-muted);"\x3EKolejna paczka za:\x3C/span\x3E \x3Cstrong style="color:#10b981; font-variant-numeric:tabular-nums;"\x3E' + mm + ':' + ss + '\x3C/strong\x3E\x3C/div\x3E' +
            '\x3Cdiv style="width:100%; height:5px; background:rgba(148,163,184,0.2); border-radius:999px; overflow:hidden; margin-top:3px;"\x3E' +
                '\x3Cdiv style="width:' + progressBarPct + '%; height:100%; background:#10b981; transition:width 0.4s ease;"\x3E\x3C/div\x3E' +
            '\x3C/div\x3E' +
        '\x3C/div\x3E';
    } else if (pkg.state === 'syncing') {
        statusTitle = 'Trwa synchronizacja';
        statusColor = '#38bdf8';
        statusIcon = 'sync';
        descHtml = '\x3Cdiv style="display:flex; flex-direction:column; gap:4px; margin-top:6px;"\x3E' +
            (pkg.generatedAtMs ? ('\x3Cdiv style="display:flex; justify-content:space-between;"\x3E\x3Cspan style="color:var(--text-muted);"\x3EOstatnia paczka:\x3C/span\x3E \x3Cstrong\x3E' + escapeHTML(genTimeStr) + '\x3C/strong\x3E\x3C/div\x3E') : '') +
            '\x3Cdiv style="color:#38bdf8; font-size:0.76rem; margin-top:2px;"\x3EPobieranie najnowszej paczki danych z bazy opóźnień PLK-API_DELAY...\x3C/div\x3E' +
        '\x3C/div\x3E';
    } else if (pkg.state === 'waiting') {
        statusTitle = 'Oczekuję na synchronizację';
        statusColor = '#f59e0b';
        statusIcon = 'cloud_sync';
        const waitSec = pkg.retryInMs > 0 ? Math.max(1, Math.ceil(pkg.retryInMs / 1000)) : 0;
        const ageMin = pkg.generatedAtMs ? Math.floor((pkg.ageMs || 0) / 60000) : 0;
        const waitLine = waitSec > 0
            ? ('Próba automatycznego pobrania paczki za \x3Cstrong style="color:#f59e0b; font-variant-numeric:tabular-nums;"\x3E' + waitSec + ' s\x3C/strong\x3E (30 s po wygaśnięciu).')
            : 'Oczekiwanie na uruchomienie próby pobrania paczki z bazy opóźnień.';
        descHtml = '\x3Cdiv style="display:flex; flex-direction:column; gap:4px; margin-top:6px;"\x3E' +
            (pkg.generatedAtMs ? ('\x3Cdiv style="display:flex; justify-content:space-between;"\x3E\x3Cspan style="color:var(--text-muted);"\x3EOstatnia paczka:\x3C/span\x3E \x3Cstrong\x3E' + escapeHTML(genTimeStr) + ' (' + ageMin + ' min temu)\x3C/strong\x3E\x3C/div\x3E') : '') +
            '\x3Cdiv style="color:#f59e0b; font-size:0.76rem; margin-top:2px;"\x3E' + waitLine + '\x3C/div\x3E' +
        '\x3C/div\x3E';
    } else if (pkg.state === 'offline') {
        statusTitle = 'Brak połączenia z bazą opóźnień';
        statusColor = '#f87171';
        statusIcon = 'wifi_off';
        descHtml = '\x3Cdiv style="display:flex; flex-direction:column; gap:4px; margin-top:6px;"\x3E' +
            (pkg.generatedAtMs ? ('\x3Cdiv style="display:flex; justify-content:space-between;"\x3E\x3Cspan style="color:var(--text-muted);"\x3EOstatnia paczka:\x3C/span\x3E \x3Cstrong\x3E' + escapeHTML(genTimeStr) + '\x3C/strong\x3E\x3C/div\x3E') : '') +
            '\x3Cdiv style="color:#f87171; font-size:0.76rem; margin-top:2px;"\x3EUrządzenie jest w trybie offline lub nie udało się połączyć z bazą opóźnień. Ponowne połączenie nastąpi automatycznie.\x3C/div\x3E' +
        '\x3C/div\x3E';
    } else {
        statusTitle = 'Przeterminowana';
        statusColor = '#ef4444';
        statusIcon = 'warning';
        descHtml = '\x3Cdiv style="display:flex; flex-direction:column; gap:4px; margin-top:6px;"\x3E' +
            '\x3Cdiv style="display:flex; justify-content:space-between;"\x3E\x3Cspan style="color:var(--text-muted);"\x3EOstatnia paczka:\x3C/span\x3E \x3Cstrong\x3E' + escapeHTML(genTimeStr) + '\x3C/strong\x3E\x3C/div\x3E' +
            '\x3Cdiv style="color:#ef4444; font-size:0.76rem; margin-top:2px;"\x3EWażność paczki przekroczyła limit ' + maxAgeMin + ' min (przerwa w aktualizacji skryptu po stronie PLK-API_DELAY).\x3C/div\x3E' +
        '\x3C/div\x3E';
    }

    const manualRetryHtml = (pkg.state !== 'disabled' && pkg.state !== 'syncing')
        ? ('\x3Cbutton type="button" onclick="window.forcePollDelaysNow()" style="margin-top:8px; width:100%; min-height:44px; border-radius:8px; border:1px solid var(--table-border); background:var(--toggle-bg); color:var(--text); font-weight:700; font-size:0.78rem; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:5px;"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Esync\x3C/span\x3E Synchronizuj teraz' +
          '\x3C/button\x3E')
        : '';

    return '\x3Cdiv style="display:flex; align-items:center; justify-content:space-between; gap:8px; border-bottom:1px solid var(--table-border); padding-bottom:6px;"\x3E' +
        '\x3Cdiv style="display:flex; align-items:center; gap:6px; font-weight:800; font-size:0.83rem; color:' + statusColor + ';"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + statusIcon + '\x3C/span\x3E ' +
            escapeHTML(statusTitle) +
        '\x3C/div\x3E' +
        '\x3Cbutton type="button" onclick="window.toggleDelayStatusPopover(false)" aria-label="Zamknij" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; min-width:44px; min-height:44px; margin:-10px -10px -10px 0; padding:2px; display:inline-flex; align-items:center; justify-content:center;"\x3E' +
            '\x3Cspan class="material-symbols-outlined icon-sm"\x3Eclose\x3C/span\x3E' +
        '\x3C/button\x3E' +
    '\x3C/div\x3E' +
    '\x3Cdiv style="font-size:0.73rem; color:var(--text-muted); margin-top:4px;"\x3EŹródło: \x3Cstrong style="color:var(--text);"\x3EPLK-API_DELAY\x3C/strong\x3E (cykl ' + cycleMin + ' min)\x3C/div\x3E' +
    descHtml +
    manualRetryHtml;
};

window.updateDelayFabIndicator = function(forceImmediatePoll = false) {
    const btn = document.getElementById('fabDelayStatusBtn');
    const iconEl = document.getElementById('fabDelayStatusIcon');
    const badgeEl = document.getElementById('fabDelayStatusBadge');
    if (!btn || !iconEl || !badgeEl) return;

    const genAt = (window._currentTrainLiveDelay && window._currentTrainLiveDelay.generatedAt)
        ? window._currentTrainLiveDelay.generatedAt
        : '';
    const pkg = pobierzStanPakietuOpoznien(genAt, {
        isSyncing: Boolean(window._isAutoDelayPolling || window._isFetchingTrainDelay),
        lastPollAttemptMs: window._lastAutoDelayPollMs || 0
    });
    const cycleMin = Math.round((pkg.cycleMs || 600000) / 60000);
    const maxAgeMin = Math.round((pkg.maxAgeMs || 1500000) / 60000);

    btn.classList.remove('state-fresh', 'state-stale', 'state-syncing', 'state-waiting', 'state-offline', 'state-nodata', 'state-disabled');

    const applyFabVisuals = function(cls, iconName, badgeText, titleText) {
        btn.classList.remove('state-fresh', 'state-stale', 'state-syncing', 'state-waiting', 'state-offline', 'state-nodata', 'state-disabled');
        btn.classList.add(cls);
        iconEl.innerText = iconName;
        badgeEl.innerText = badgeText;
        btn.title = titleText;
    };

    const triggerAutoPoll = function(bypassThrottle = false) {
        if (document.hidden) return;
        if (window._isWakingUpPwa && !bypassThrottle) return;
        if (currentMode === 'train' && window._currentActiveTrainNumber && !czyOpoznieniaWylaczone()) {
            const nowMs = Date.now();
            if (window._isAutoDelayPolling && window._autoDelayPollStartedAt && (nowMs - window._autoDelayPollStartedAt > 10000)) {
                window._isAutoDelayPolling = false;
            }
            if (!bypassThrottle && typeof navigator !== 'undefined' && navigator.onLine === false) {
                return;
            }
            // Pierwsza próba pobrania po wygaśnięciu paczki dopiero po upływie 30 sekund (chyba że wymuszona)
            if (!bypassThrottle && pkg.generatedAtMs > 0 && pkg.expiredForMs < 30000) {
                return;
            }
            const cooldownPassed = bypassThrottle || (nowMs - (window._lastAutoDelayPollMs || 0) >= 30000);
            if (cooldownPassed && !window._isAutoDelayPolling) {
                window._lastAutoDelayPollMs = nowMs;
                window._autoDelayPollStartedAt = nowMs;
                window._isAutoDelayPolling = true;
                applyFabVisuals('state-syncing', 'sync', 'SYNC', 'Trwa synchronizacja z bazą opóźnień PLK-API_DELAY...');

                const nr = window._currentActiveTrainNumber;
                const info = window._currentTrainLiveDelay;
                const prevGenAt = (info && info.generatedAt) ? info.generatedAt : '';

                pobierzSzybkieOpoznienia({ force: true })
                    .then(function(res) {
                        if (res && res.fetchError) {
                            const retries = window._wakeDelayRetryCount || 0;
                            if (bypassThrottle && retries < 2 && !document.hidden && navigator.onLine !== false && currentMode === 'train' && window._currentActiveTrainNumber === nr) {
                                window._wakeDelayRetryCount = retries + 1;
                                const delayMs = 2500 * (retries + 1);
                                if (window._wakeDelayRetryTimer) clearTimeout(window._wakeDelayRetryTimer);
                                window._wakeDelayRetryTimer = setTimeout(function() {
                                    window._wakeDelayRetryTimer = null;
                                    if (!document.hidden && typeof window.updateDelayFabIndicator === 'function') {
                                        window.updateDelayFabIndicator(true);
                                    }
                                }, delayMs);
                            }
                            return;
                        }
                        window._wakeDelayRetryCount = 0;
                        const newGenAt = (res && res.meta && res.meta.generatedAt) ? res.meta.generatedAt : '';
                        if (newGenAt && (newGenAt !== prevGenAt || !info) && window._currentActiveTrainNumber === nr) {
                            const bestMatch = window._currentTrainBestMatch;
                            let opDate = info ? info.operatingDate : null;
                            if (!opDate && bestMatch && bestMatch.originDateObj instanceof Date) {
                                opDate = getLocalYYYYMMDD(bestMatch.originDateObj);
                            }
                            return window.odswiezOpoznieniePociagu(
                                nr,
                                false,
                                info ? info.trainName : '',
                                opDate
                            );
                        }
                    })
                    .catch(function() {})
                    .finally(function() {
                        window._isAutoDelayPolling = false;
                        if (typeof window.updateDelayFabIndicator === 'function') {
                            window.updateDelayFabIndicator();
                        }
                    });
            }
        }
    };

    if (pkg.state === 'fresh') {
        window._wakeDelayRetryCount = 0;
        applyFabVisuals('state-fresh', 'cloud_done', pkg.label, 'Aktualna • Pakiet opóźnień PLK-API_DELAY ważny jeszcze ' + pkg.label);
    } else if (pkg.state === 'syncing') {
        applyFabVisuals('state-syncing', 'sync', 'SYNC', 'Trwa synchronizacja z bazą opóźnień PLK-API_DELAY...');
    } else if (pkg.state === 'offline') {
        applyFabVisuals('state-offline', 'wifi_off', 'OFF', 'Brak połączenia z bazą opóźnień PLK-API_DELAY');
        triggerAutoPoll(forceImmediatePoll);
    } else if (pkg.state === 'stale') {
        applyFabVisuals('state-stale', 'warning', pkg.label, 'Przeterminowana • Pakiet PLK-API_DELAY wygasł (>' + maxAgeMin + ' min)');
        triggerAutoPoll(forceImmediatePoll);
    } else if (pkg.state === 'disabled') {
        applyFabVisuals('state-disabled', 'block', 'WYŁ', 'Monitoring opóźnień wyłączony w ustawieniach');
    } else {
        // 'waiting' — 4. Oczekuję na synchronizację (w tym odliczanie 30s po wygaśnięciu cyklu)
        applyFabVisuals('state-waiting', 'cloud_sync', pkg.label, 'Oczekuję na synchronizację z bazą opóźnień (cykl ' + cycleMin + ' min)');
        triggerAutoPoll(forceImmediatePoll);
    }

    const popover = document.getElementById('delayStatusPopover');
    if (popover && popover.style.display !== 'none') {
        const curGenAt = (window._currentTrainLiveDelay && window._currentTrainLiveDelay.generatedAt)
            ? window._currentTrainLiveDelay.generatedAt
            : '';
        const latestPkg = pobierzStanPakietuOpoznien(curGenAt, {
            isSyncing: Boolean(window._isAutoDelayPolling || window._isFetchingTrainDelay),
            lastPollAttemptMs: window._lastAutoDelayPollMs || 0
        });
        popover.innerHTML = window.renderDelayStatusPopoverContent(latestPkg);
    }
};

window.toggleDelayStatusPopover = function(forceState) {
    const popover = document.getElementById('delayStatusPopover');
    if (!popover) return;
    const isVisible = popover.style.display !== 'none';
    const nextState = (typeof forceState === 'boolean') ? forceState : !isVisible;
    if (nextState) {
        const speedPop = document.getElementById('speedStatusPopover');
        if (speedPop) speedPop.style.display = 'none';
        const genAt = (window._currentTrainLiveDelay && window._currentTrainLiveDelay.generatedAt)
            ? window._currentTrainLiveDelay.generatedAt
            : '';
        const pkg = pobierzStanPakietuOpoznien(genAt, {
            isSyncing: Boolean(window._isAutoDelayPolling || window._isFetchingTrainDelay),
            lastPollAttemptMs: window._lastAutoDelayPollMs || 0
        });
        popover.innerHTML = window.renderDelayStatusPopoverContent(pkg);
        popover.style.display = 'block';
    } else {
        popover.style.display = 'none';
    }
};

document.addEventListener('click', function(ev) {
    if (ev.target && ev.target.isConnected === false) return;
    const popover = document.getElementById('delayStatusPopover');
    if (popover && popover.style.display !== 'none' && popover.style.display) {
        const btn = document.getElementById('fabDelayStatusBtn');
        if (!popover.contains(ev.target) && !(btn && btn.contains(ev.target))) {
            popover.style.display = 'none';
        }
    }
    const speedPop = document.getElementById('speedStatusPopover');
    if (speedPop && speedPop.style.display !== 'none' && speedPop.style.display) {
        const speedBtn = document.getElementById('fabSpeedBtn');
        if (!speedPop.contains(ev.target) && !(speedBtn && speedBtn.contains(ev.target))) {
            speedPop.style.display = 'none';
        }
    }
});

window.toggleRouteDelayReason = function(btnEl) {
    if (!btnEl) return;
    const targetId = btnEl.dataset ? btnEl.dataset.reasonTarget : '';
    const targetBox = targetId ? document.getElementById(targetId) : null;
    if (!targetBox) return;
    const willOpen = targetBox.hidden;
    targetBox.hidden = !willOpen;
    btnEl.classList.toggle('is-open', willOpen);
    btnEl.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
};

function _extractStationDelayReasons(liveSt) {
    if (!liveSt || typeof liveSt !== 'object') return [];
    const rawReasons = Array.isArray(liveSt.disruptions)
        ? liveSt.disruptions
        : (Array.isArray(liveSt.delayReasons)
            ? liveSt.delayReasons
            : (Array.isArray(liveSt.przyczyny)
                ? liveSt.przyczyny
                : (liveSt.disruption ? [liveSt.disruption] : (liveSt.delayReason ? [liveSt.delayReason] : (liveSt.przyczyna ? [liveSt.przyczyna] : [])))));
    const seen = new Set();
    const cleaned = [];
    rawReasons.forEach(function(item) {
        const txt = String(item || '').replace(/\s+/g, ' ').trim();
        if (txt && !seen.has(txt)) {
            seen.add(txt);
            cleaned.push(txt);
        }
    });
    return cleaned;
}

function _buildLiveStationMap(liveStations) {
    const liveMap = new Map();
    const deduped = scalZduplikowaneStacjeLive(liveStations);
    deduped.forEach(function(st) {
        if (st && st.stationName) {
            const key = String(st.stationName).toUpperCase().replace(/\s+/g, ' ').trim();
            if (key) liveMap.set(key, st);
        }
    });
    return liveMap;
}

const ROUTE_DELAY_DISPLAY_MODE_KEY = 'AKB_ROUTE_DELAY_DISPLAY_MODE';

window.getSavedRouteDelayDisplayMode = function() {
    try {
        return localStorage.getItem(ROUTE_DELAY_DISPLAY_MODE_KEY) === 'time' ? 'time' : 'minutes';
    } catch (e) {
        return 'minutes';
    }
};

window._routeDelayTimeMode = (window.getSavedRouteDelayDisplayMode() === 'time');

function _extractHHMMFromLiveTime(val) {
    if (!val) return '';
    const s = String(val).trim();
    const hmStart = s.match(/^(\d{1,2}):(\d{2})/);
    if (hmStart) {
        const h = parseInt(hmStart[1], 10);
        const m = parseInt(hmStart[2], 10);
        if (!isNaN(h) && !isNaN(m) && h >= 0 && h < 24 && m >= 0 && m < 60) {
            return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
        }
    }
    if (/[Zz]$|[+-]\d{2}:?\d{2}$/.test(s)) {
        const d = new Date(s);
        if (!isNaN(d.getTime())) {
            try {
                return d.toLocaleTimeString('pl-PL', {
                    hour: '2-digit',
                    minute: '2-digit',
                    timeZone: 'Europe/Warsaw'
                });
            } catch (e) {}
        }
    }
    const tMatch = s.match(/T(\d{2}:\d{2})/);
    if (tMatch) return tMatch[1];
    return '';
}

function _parseHHMMToMinSafe(val) {
    const hhmm = _extractHHMMFromLiveTime(val);
    if (!hhmm) return null;
    const parts = hhmm.split(':');
    if (parts.length !== 2) return null;
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (isNaN(h) || isNaN(m)) return null;
    return h * 60 + m;
}

/**
 * Dopasowuje wiersze planowej trasy (rows) do stacji LIVE z zachowaniem kolejności wystąpień,
 * dzięki czemu stacje odwiedzane dwukrotnie (zmiana czoła, np. Szczecin Dąbie, Kłodzko Główne,
 * Białystok Zielone Wzgórza) nigdy się nawzajem nie nadpisują.
 */
function _matchRouteRowsToLiveStations(rows, liveStations) {
    const norm = function(s) {
        return String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
    };
    const rowArr = Array.from(rows || []);
    const deduped = scalZduplikowaneStacjeLive(liveStations);
    const matchedByRowIdx = new Array(rowArr.length).fill(null);
    const matchedLiveIdxByRowIdx = new Array(rowArr.length).fill(-1);
    const matchedRowByLiveIdx = new Array(deduped.length).fill(null);
    const matchedRowIdxByLiveIdx = new Array(deduped.length).fill(-1);

    const rowsByName = new Map();
    rowArr.forEach(function(row, pos) {
        const rawName = row.getAttribute('data-stacja-nazwa');
        if (!rawName) return;
        const key = norm(rawName);
        if (!key) return;
        const planArr = row.getAttribute('data-plan-arr') || '';
        const planDep = row.getAttribute('data-plan-dep') || '';
        const planMin = _parseHHMMToMinSafe(planArr || planDep);
        if (!rowsByName.has(key)) rowsByName.set(key, []);
        rowsByName.get(key).push({ row: row, pos: pos, planMin: planMin });
    });

    const liveByName = new Map();
    deduped.forEach(function(st, lIdx) {
        if (!st || !st.stationName) return;
        const key = norm(st.stationName);
        if (!key) return;
        const livePlanMin = _parseHHMMToMinSafe(st.plannedArrival || st.plannedDeparture || '');
        if (!liveByName.has(key)) liveByName.set(key, []);
        liveByName.get(key).push({ st: st, lIdx: lIdx, planMin: livePlanMin });
    });

    rowsByName.forEach(function(rList, key) {
        const lList = liveByName.get(key);
        if (!lList || lList.length === 0) return;

        if (rList.length === lList.length) {
            for (let i = 0; i < rList.length; i++) {
                const rItem = rList[i];
                const lItem = lList[i];
                matchedByRowIdx[rItem.pos] = lItem.st;
                matchedLiveIdxByRowIdx[rItem.pos] = lItem.lIdx;
                matchedRowByLiveIdx[lItem.lIdx] = rItem.row;
                matchedRowIdxByLiveIdx[lItem.lIdx] = rItem.pos;
            }
            return;
        }

        const usedRows = new Set();
        lList.forEach(function(lItem) {
            let bestR = null;
            let bestDiff = Infinity;
            rList.forEach(function(rItem) {
                if (usedRows.has(rItem.pos)) return;
                if (lItem.planMin !== null && rItem.planMin !== null) {
                    const rawDiff = Math.abs(lItem.planMin - rItem.planMin);
                    const circDiff = Math.min(rawDiff, 1440 - rawDiff);
                    if (circDiff < bestDiff) {
                        bestDiff = circDiff;
                        bestR = rItem;
                    }
                } else if (!bestR) {
                    bestR = rItem;
                }
            });
            if (bestR) {
                usedRows.add(bestR.pos);
                matchedByRowIdx[bestR.pos] = lItem.st;
                matchedLiveIdxByRowIdx[bestR.pos] = lItem.lIdx;
                matchedRowByLiveIdx[lItem.lIdx] = bestR.row;
                matchedRowIdxByLiveIdx[lItem.lIdx] = bestR.pos;
            }
        });
    });

    return {
        deduped: deduped,
        matchedByRowIdx: matchedByRowIdx,
        matchedLiveIdxByRowIdx: matchedLiveIdxByRowIdx,
        matchedRowByLiveIdx: matchedRowByLiveIdx,
        matchedRowIdxByLiveIdx: matchedRowIdxByLiveIdx
    };
}

function _computeDelayedHHMM(plannedStr, delayMinutes, actualTimeRaw) {
    const d = parseInt(delayMinutes, 10);
    if (isNaN(d)) return '';
    const planTrim = String(plannedStr || '').trim();
    const planMatch = planTrim.match(/^(\d{1,2}):(\d{2})$/);
    if (!planMatch) return '';

    const effD = Math.max(0, d);
    if (effD > 0 && actualTimeRaw) {
        const extracted = _extractHHMMFromLiveTime(actualTimeRaw);
        if (extracted) return extracted;
    }

    const planMin = parseInt(planMatch[1], 10) * 60 + parseInt(planMatch[2], 10);
    const totalMin = ((planMin + effD) % 1440 + 1440) % 1440;
    const hh = Math.floor(totalMin / 60);
    const mm = totalMin % 60;
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

function _applyRouteDelayTimeModeToDom() {
    const showTimeMode = Boolean(window._routeDelayTimeMode);
    const checkIcon = '\x3Cspan class="material-symbols-outlined icon-sm"\x3Edone\x3C/span\x3E ';

    document.querySelectorAll('.train-route-table .station-delay-hit, .train-route-table button.station-delay-pill.is-toggleable').forEach(function(hitEl) {
        const d = parseInt(hitEl.dataset.delayMin || '0', 10);
        const projectedTime = hitEl.dataset.projectedTime || '';
        const isConfirmed = hitEl.dataset.confirmed === '1';
        if (!projectedTime || isNaN(d)) return;

        const pill = hitEl.classList.contains('station-delay-pill')
            ? hitEl
            : (hitEl.querySelector('.station-delay-pill') || hitEl);
        const isDelayed = d > 0;
        pill.classList.toggle('is-time-mode', showTimeMode);
        hitEl.setAttribute('aria-pressed', showTimeMode ? 'true' : 'false');

        if (showTimeMode) {
            pill.innerHTML = isConfirmed
                ? (checkIcon + escapeHTML(projectedTime))
                : ('~' + escapeHTML(projectedTime));
            if (isDelayed) {
                hitEl.title = isConfirmed
                    ? ('Rzeczywisty czas: ' + projectedTime + ' (+' + d + ' min) — kliknij, aby wrócić do opóźnienia')
                    : ('Prognozowany czas: ~' + projectedTime + ' (+' + d + ' min) — kliknij, aby wrócić do opóźnienia');
            } else {
                hitEl.title = isConfirmed
                    ? ('Rzeczywisty czas: ' + projectedTime + ' (punktualnie) — kliknij, aby wrócić do opóźnienia')
                    : ('Prognozowany czas: ~' + projectedTime + ' (punktualnie) — kliknij, aby wrócić do opóźnienia');
            }
        } else {
            if (isDelayed) {
                pill.innerHTML = isConfirmed
                    ? (checkIcon + '+' + d + 'm')
                    : ('~+' + d + 'm');
                hitEl.title = (isConfirmed
                    ? 'Rzeczywisty czas (wykonanie potwierdzone przez PKP PLK)'
                    : 'Prognozowane opóźnienie (szacowany czas na stacji)') +
                    ': +' + d + ' min — kliknij, aby pokazać ' + (isConfirmed ? 'rzeczywistą' : 'prognozowaną') + ' godzinę (' + projectedTime + ')';
            } else {
                pill.innerHTML = isConfirmed
                    ? (checkIcon + '0m')
                    : '~0m';
                hitEl.title = (isConfirmed
                    ? 'Rzeczywisty czas (wykonanie potwierdzone przez PKP PLK)'
                    : 'Prognozowane opóźnienie (szacowany czas na stacji)') +
                    ': punktualnie — kliknij, aby pokazać godziny (' + projectedTime + ')';
            }
        }

        const cellWrap = hitEl.closest('.time-cell-value');
        const timeEl = cellWrap ? cellWrap.querySelector('.station-time-str') : null;
        if (timeEl) {
            timeEl.classList.toggle('is-delay-struck', Boolean(showTimeMode && isDelayed));
            timeEl.classList.toggle('is-ontime-hidden', Boolean(showTimeMode && !isDelayed));
        }
    });
}

window.syncRouteDelayDisplayModeUI = function() {
    const mode = window._routeDelayTimeMode ? 'time' : 'minutes';
    const ctrl = document.getElementById('menuDelayModeControl');
    if (!ctrl) return;
    ctrl.querySelectorAll('.menu-seg-btn[data-delay-mode]').forEach(function(btn) {
        const isActive = (btn.dataset.delayMode === mode);
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
};

window.setRouteDelayDisplayMode = function(mode) {
    const normalized = (String(mode || '').trim() === 'time') ? 'time' : 'minutes';
    window._routeDelayTimeMode = (normalized === 'time');
    try {
        localStorage.setItem(ROUTE_DELAY_DISPLAY_MODE_KEY, normalized);
    } catch (e) {}
    _applyRouteDelayTimeModeToDom();
    window.syncRouteDelayDisplayModeUI();
};

window.toggleRouteDelayTimeMode = function() {
    window.setRouteDelayDisplayMode(window._routeDelayTimeMode ? 'minutes' : 'time');
};

window.syncRouteDelayDisplayModeUI();

function _obliczStatusKasyDlaMinutPostoju(stacjaNazwa, evalArr, evalDep, baseOriginDate) {
    if (!stacjaNazwa || evalArr === null || evalArr === undefined || isNaN(evalArr)) return null;
    const kasyNaStacji = (bazaDanych || []).filter(function(k) {
        return k && k.stacja && String(k.stacja).toUpperCase() === stacjaNazwa;
    });
    if (kasyNaStacji.length === 0) return null;

    const effDep = (evalDep !== null && evalDep !== undefined && !isNaN(evalDep)) ? evalDep : evalArr;
    const originDate = (baseOriginDate instanceof Date) ? baseOriginDate : new Date();
    const daysOffset = Math.floor(evalArr / 1440);
    const stopDate = new Date(originDate.getTime());
    stopDate.setDate(stopDate.getDate() + daysOffset);
    const stopDay = stopDate.getDay();
    const stopSwieto = sprawdzSwieto(stopDate);

    let hasOpenStop = false;
    let hasBrakIcStop = false;
    let hasBreakStop = false;
    let hasClosedStop = false;
    let hasBrakStop = false;
    let hasNodataStop = false;

    kasyNaStacji.forEach(function(k) {
        const isBrakIc = k.brak_ic === true;
        const przewoznik = k.przewoznik || k['przewoznik'];
        if (przewoznik && (String(przewoznik).toUpperCase().trim() === 'BRAK' || String(przewoznik).toUpperCase().trim() === 'BRAK KASY BILETOWEJ')) {
            hasBrakStop = true;
            return;
        }
        const sStop = obliczStatus(k, stopSwieto, stopDay, stopDate);
        const hStr = sStop ? sStop.hoursRaw : '';
        const bStr = sStop ? sStop.breaksRaw : '';
        if (!hStr || String(hStr).trim() === '') {
            hasNodataStop = true;
            return;
        }
        const arrMod = ((evalArr % 1440) + 1440) % 1440;
        const depMod = ((effDep % 1440) + 1440) % 1440;
        const sArr = getStatusAtMinute(hStr, bStr, arrMod);
        const sDep = getStatusAtMinute(hStr, bStr, depMod);

        if (sArr === 'open' || sDep === 'open' || sArr === 'brak_ic' || sDep === 'brak_ic') {
            if (isBrakIc) hasBrakIcStop = true;
            else hasOpenStop = true;
        } else if (sArr === 'break' || sDep === 'break') {
            if (isBrakIc) hasBrakIcStop = true;
            else hasBreakStop = true;
        } else if (sArr === 'closed' || sDep === 'closed') {
            hasClosedStop = true;
        } else if (sArr === 'brak' || sDep === 'brak') {
            hasBrakStop = true;
        } else {
            hasNodataStop = true;
        }
    });

    if (hasOpenStop) return { status: 'open', text: 'CZYNNA' };
    if (hasBrakIcStop) return { status: 'brak_ic', text: 'BRAK IC' };
    if (hasBreakStop) return { status: 'break', text: 'PRZERWA' };
    if (hasClosedStop) return { status: 'closed', text: 'NIECZYNNA' };
    if (hasBrakStop) return { status: 'brak', text: 'BRAK KASY' };
    if (hasNodataStop) return { status: 'nodata', text: 'BRAK DANYCH' };
    return null;
}

function _resolveLiveStationDelayMinutes(explicitDelay, plannedIso, actualIso) {
    if (explicitDelay !== null && explicitDelay !== undefined && !isNaN(Number(explicitDelay))) {
        return Math.trunc(Number(explicitDelay));
    }
    if (plannedIso && actualIso) {
        const pStr = String(plannedIso).trim();
        const aStr = String(actualIso).trim();
        if (pStr && aStr) {
            if (pStr === aStr) return 0;
            const pMs = Date.parse(pStr);
            const aMs = Date.parse(aStr);
            if (!isNaN(pMs) && !isNaN(aMs) && Math.abs(aMs - pMs) <= 24 * 60 * 60 * 1000) {
                return Math.trunc((aMs - pMs) / 60000);
            }
        }
    }
    return null;
}

window.aktualizujStacjeLiveOpoznieniami = function(liveStations, currentDelayMinutes) {
    const norm = function(s) {
        return String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
    };

    const showTimeMode = Boolean(window._routeDelayTimeMode);
    const bestMatchRef = window._currentTrainBestMatch;
    const baseOriginDate = (bestMatchRef && bestMatchRef.originDateObj instanceof Date)
        ? bestMatchRef.originDateObj
        : new Date();

    const applyBadgeToSlot = function(slotEl, delayVal, isConf, isCanc, planStr, actualRaw) {
        if (!slotEl) return;
        const cellWrap = slotEl.closest('.time-cell-value');
        const timeEl = cellWrap ? cellWrap.querySelector('.station-time-str') : null;
        if ((delayVal === null || delayVal === undefined) && !isCanc) {
            slotEl.innerHTML = '';
            if (timeEl) {
                timeEl.classList.remove('is-delay-struck');
                timeEl.classList.remove('is-ontime-hidden');
            }
            return;
        }
        const parsedDelay = (delayVal !== null && delayVal !== undefined) ? parseInt(delayVal, 10) : NaN;
        const projTime = (!isCanc && !isNaN(parsedDelay) && planStr)
            ? _computeDelayedHHMM(planStr, parsedDelay, isConf ? actualRaw : null)
            : '';
        slotEl.innerHTML = generujStacjaDelayBadgeHTML(delayVal, isConf, isCanc, projTime ? {
            projectedTime: projTime,
            showTimeMode: showTimeMode
        } : null);
        if (timeEl) {
            const isDelayedPositive = !isCanc && !isNaN(parsedDelay) && parsedDelay > 0;
            timeEl.classList.toggle('is-delay-struck', Boolean(showTimeMode && projTime && isDelayedPositive));
            timeEl.classList.toggle('is-ontime-hidden', Boolean(showTimeMode && projTime && !isDelayedPositive));
        }
    };

    document.querySelectorAll('.train-route-table .station-extra-stop-row').forEach(function(el) {
        el.remove();
    });

    const rows = document.querySelectorAll('.train-route-table tr[data-stacja-nazwa]');
    const rowArr = Array.from(rows);
    const totalRows = rowArr.length;
    const matchRes = _matchRouteRowsToLiveStations(rowArr, liveStations);
    const dedupedLive = matchRes.deduped;
    const liveDelayState = window._currentTrainLiveDelay || null;
    const isCompletedRun = Boolean(liveDelayState && liveDelayState.isCompleted);
    const isCancelledRun = Boolean(liveDelayState && liveDelayState.isCancelled);
    const isPartialCancelledRun = Boolean(liveDelayState && liveDelayState.isPartialCancelled);
    const isTailCancelledRun = Boolean(liveDelayState && liveDelayState.isTailCancelled);
    const partialCancelMode = (liveDelayState && liveDelayState.partialCancelMode) ? liveDelayState.partialCancelMode : 'none';
    const partialCancelInfo = (liveDelayState && liveDelayState.partialCancelInfo) ? liveDelayState.partialCancelInfo : null;
    const hasExplicitStationCancellations = Array.isArray(dedupedLive) && dedupedLive.some(function(st) {
        return st && st.isCancelled === true;
    });

    let lastConfirmedRowIdx = isCompletedRun ? (totalRows - 1) : -1;
    let firstMatchedRowIdx = -1;
    let lastMatchedRowIdx = -1;
    let matchedRowCount = 0;
    rowArr.forEach(function(row, rowPos) {
        const rawName = row.getAttribute('data-stacja-nazwa');
        if (!rawName) return;
        const idx = parseInt(row.getAttribute('data-stacja-idx') || '0', 10);
        const liveSt = matchRes.matchedByRowIdx[rowPos];
        if (liveSt) {
            if (firstMatchedRowIdx === -1 || idx < firstMatchedRowIdx) firstMatchedRowIdx = idx;
            if (idx > lastMatchedRowIdx) lastMatchedRowIdx = idx;
            matchedRowCount++;
            if (!isCompletedRun && liveSt.isConfirmed === true && idx > lastConfirmedRowIdx) {
                lastConfirmedRowIdx = idx;
            }
        }
    });

    let tailCancelStartRowPos = -1;
    if (partialCancelInfo && typeof partialCancelInfo.tailCancelStartIdx === 'number' && partialCancelInfo.tailCancelStartIdx >= 0) {
        for (let lIdx = partialCancelInfo.tailCancelStartIdx; lIdx < dedupedLive.length; lIdx++) {
            const mappedPos = matchRes.matchedRowIdxByLiveIdx[lIdx];
            if (mappedPos !== undefined && mappedPos >= 0) {
                tailCancelStartRowPos = mappedPos;
                break;
            }
        }
    }
    let midGapFromRowPos = -1;
    let midGapFirstStopRowPos = -1;
    let midGapEndRowPos = -1;
    if (isPartialCancelledRun && !isTailCancelledRun && partialCancelInfo && typeof partialCancelInfo.cancelToIdx === 'number' && partialCancelInfo.cancelToIdx >= 0 && partialCancelInfo.cancelToIdx < dedupedLive.length - 1) {
        if (typeof partialCancelInfo.cancelFromIdx === 'number' && partialCancelInfo.cancelFromIdx >= 0) {
            const mFrom = matchRes.matchedRowIdxByLiveIdx[partialCancelInfo.cancelFromIdx];
            if (mFrom !== undefined && mFrom >= 0) midGapFromRowPos = mFrom;
        }
        for (let lIdx = partialCancelInfo.cancelToIdx; lIdx < dedupedLive.length; lIdx++) {
            const mEnd = matchRes.matchedRowIdxByLiveIdx[lIdx];
            if (mEnd !== undefined && mEnd >= 0) {
                midGapEndRowPos = mEnd;
                break;
            }
        }
        if (typeof partialCancelInfo.cancelFirstStopIdx === 'number' && partialCancelInfo.cancelFirstStopIdx >= 0) {
            if (partialCancelInfo.cancelFirstStopIdx >= partialCancelInfo.cancelToIdx && midGapEndRowPos >= 0) {
                midGapFirstStopRowPos = midGapEndRowPos;
            } else {
                for (let lIdx = partialCancelInfo.cancelFirstStopIdx; lIdx < partialCancelInfo.cancelToIdx && lIdx < dedupedLive.length; lIdx++) {
                    const mFirst = matchRes.matchedRowIdxByLiveIdx[lIdx];
                    if (mFirst !== undefined && mFirst >= 0) {
                        midGapFirstStopRowPos = mFirst;
                        break;
                    }
                }
            }
        }
    }
    const hasMidGapCancelSection = Boolean(isPartialCancelledRun && !isTailCancelledRun && midGapEndRowPos >= 0);
    const hasKnownMidGapBounds = Boolean(hasMidGapCancelSection && (midGapFirstStopRowPos >= 0 || midGapFromRowPos >= 0));

    const skippedNormSet = new Set();
    if (liveDelayState && Array.isArray(liveDelayState.skippedStations)) {
        liveDelayState.skippedStations.forEach(function(sn) {
            const n = norm(sn);
            if (n) skippedNormSet.add(n);
        });
    }
    const reorderedNormSet = new Set();
    const clientDetourCheck = analizujObjazdPociagu(dedupedLive, liveDelayState && Array.isArray(liveDelayState.skippedStations) ? liveDelayState.skippedStations : []);
    if (clientDetourCheck && Array.isArray(clientDetourCheck.shiftedStops)) {
        clientDetourCheck.shiftedStops.forEach(function(st) {
            if (st && st.stationName) {
                const n = norm(st.stationName);
                if (n) reorderedNormSet.add(n);
            }
        });
    }
    const canInferSkippedBySpan = !isCancelledRun && firstMatchedRowIdx !== -1 && lastMatchedRowIdx > firstMatchedRowIdx + 1 && matchedRowCount >= 2 && (matchedRowCount / (lastMatchedRowIdx - firstMatchedRowIdx + 1) >= 0.4);
    const detectedSkippedDisplayNames = [];
    let propagatedDelay = (currentDelayMinutes !== null && currentDelayMinutes !== undefined && !isNaN(Number(currentDelayMinutes)))
        ? Math.trunc(Number(currentDelayMinutes))
        : null;

    const rowCancelledFlags = rowArr.map(function(row, rowPos) {
        const idx = parseInt(row.getAttribute('data-stacja-idx') || '0', 10);
        const liveSt = matchRes.matchedByRowIdx[rowPos];
        const isConfirmed = Boolean(liveSt && liveSt.isConfirmed === true);
        const isPassedOrReached = (lastConfirmedRowIdx >= 0 && idx <= lastConfirmedRowIdx);
        const inferredTailCancel = !hasExplicitStationCancellations && (
            (isTailCancelledRun && (
                (tailCancelStartRowPos >= 0 && rowPos >= tailCancelStartRowPos) ||
                (tailCancelStartRowPos < 0 && lastConfirmedRowIdx >= 0 && idx > lastConfirmedRowIdx)
            )) ||
            (partialCancelMode === 'mid_resumed' && tailCancelStartRowPos >= 0 && rowPos >= tailCancelStartRowPos)
        );
        const inferredMidGapCancel = !hasExplicitStationCancellations &&
            hasMidGapCancelSection &&
            rowPos < midGapEndRowPos &&
            (midGapFirstStopRowPos >= 0
                ? rowPos >= midGapFirstStopRowPos
                : (midGapFromRowPos >= 0 ? rowPos > midGapFromRowPos : (lastConfirmedRowIdx >= 0 ? idx > lastConfirmedRowIdx : true)));
        const actualDep = (liveSt && liveSt.departureDelayMinutes !== null && liveSt.departureDelayMinutes !== undefined)
            ? liveSt.departureDelayMinutes
            : null;
        const actualArr = (liveSt && liveSt.arrivalDelayMinutes !== null && liveSt.arrivalDelayMinutes !== undefined)
            ? liveSt.arrivalDelayMinutes
            : null;
        const isSkippedCancelledStop = Boolean(liveSt && !isConfirmed && isPassedOrReached && (
            stacjaMaKomunikatOdwolania(liveSt) ||
            (isPartialCancelledRun && !hasKnownMidGapBounds && actualArr === null && actualDep === null)
        ));
        return Boolean((liveSt && liveSt.isCancelled === true) || isCancelledRun || ((inferredTailCancel || inferredMidGapCancel) && !isConfirmed) || isSkippedCancelledStop);
    });

    rowArr.forEach(function(row, rowPos) {
        const rawName = row.getAttribute('data-stacja-nazwa');
        if (!rawName) return;
        const name = norm(rawName);

        const liveSt = matchRes.matchedByRowIdx[rowPos];
        const arrEl = row.querySelector('.st-live-delay-arr');
        const depEl = row.querySelector('.st-live-delay-dep');
        const planArrStr = row.getAttribute('data-plan-arr') || '';
        const planDepStr = row.getAttribute('data-plan-dep') || '';
        const idx = parseInt(row.getAttribute('data-stacja-idx') || '0', 10);
        const isOriginStation = (idx === 0);
        const isTerminusStation = (idx === totalRows - 1);
        const isOnlyAlighting = row.getAttribute('data-only-alighting') === 'true';
        const isForeignRowEarly = row.getAttribute('data-is-foreign') === '1';
        const isPassedOrReached = (lastConfirmedRowIdx >= 0 && idx <= lastConfirmedRowIdx);
        const inferredPartialCancel = rowCancelledFlags[rowPos];
        const isAdjacentMidGapStart = Boolean(hasMidGapCancelSection && midGapFromRowPos >= 0 && midGapEndRowPos === midGapFromRowPos + 1 && rowPos === midGapFromRowPos);
        const isAdjacentMidGapEnd = Boolean(hasMidGapCancelSection && midGapFromRowPos >= 0 && midGapEndRowPos === midGapFromRowPos + 1 && rowPos === midGapEndRowPos);
        const isSplitCancelledDep = Boolean(!inferredPartialCancel && isPartialCancelledRun && !isTerminusStation && !isOnlyAlighting && ((rowPos + 1 < totalRows && rowCancelledFlags[rowPos + 1] === true) || isAdjacentMidGapStart));
        const isSplitCancelledArr = Boolean(!inferredPartialCancel && isPartialCancelledRun && !isOriginStation && ((rowPos > 0 && rowCancelledFlags[rowPos - 1] === true) || isAdjacentMidGapEnd));
        const isSkippedByDetour = !liveSt && !isForeignRowEarly && (
            skippedNormSet.has(name) ||
            (canInferSkippedBySpan && idx > firstMatchedRowIdx && idx < lastMatchedRowIdx)
        );
        row.classList.toggle('station-skipped-detour-row', isSkippedByDetour);
        if (isSkippedByDetour) {
            detectedSkippedDisplayNames.push(rawName);
        }

        let effArrDelayForStatus = null;
        let effDepDelayForStatus = null;
        let isRowCancelledForStatus = isCancelledRun || isSkippedByDetour;

        const reasonSlot = row.querySelector('.st-reason-slot');
        const reasonBoxSlot = row.querySelector('.st-reason-box-slot');
        const detourSlot = row.querySelector('.st-detour-slot');
        if (detourSlot) {
            const psnVal = (liveSt && liveSt.plannedSequenceNumber !== undefined && liveSt.plannedSequenceNumber !== null) ? Number(liveSt.plannedSequenceNumber) : null;
            const asnVal = (liveSt && liveSt.actualSequenceNumber !== undefined && liveSt.actualSequenceNumber !== null) ? Number(liveSt.actualSequenceNumber) : null;
            const isShiftedStop = Boolean(liveSt && reorderedNormSet.has(name));
            if (isSkippedByDetour) {
                detourSlot.innerHTML = ' \x3Cspan class="st-detour-badge is-skipped" title="Planowy postój pominięty wskutek objazdu (brak stacji w wykonaniu PLK)"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Ealt_route\x3C/span\x3E Pominięta (objazd)' +
                '\x3C/span\x3E';
            } else if (isShiftedStop) {
                const shiftTitle = (psnVal !== null && asnVal !== null)
                    ? ('Zmieniona trasa przejazdu — objazd (planowy punkt PLK #' + psnVal + ' \u2192 faktyczny #' + asnVal + ')')
                    : 'Zmieniona trasa przejazdu — objazd';
                detourSlot.innerHTML = ' \x3Cspan class="st-detour-badge is-shifted" title="' + escapeHTML(shiftTitle) + '"\x3E' +
                    '\x3Cspan class="material-symbols-outlined"\x3Ealt_route\x3C/span\x3E Objazd' +
                '\x3C/span\x3E';
            } else {
                detourSlot.innerHTML = '';
            }
        }
        const stationReasons = _extractStationDelayReasons(liveSt);
        if (reasonSlot && reasonBoxSlot) {
            if (stationReasons.length > 0) {
                const prevBox = reasonBoxSlot.querySelector('.st-reason-box');
                const wasOpen = Boolean(prevBox && !prevBox.hidden);
                const reasonBoxId = 'route-st-reason-box-' + idx;
                const openCls = wasOpen ? ' is-open' : '';
                const ariaExpanded = wasOpen ? 'true' : 'false';
                const hiddenAttr = wasOpen ? '' : ' hidden';
                const btnTitle = stationReasons.length > 1
                    ? ('Pokaż przyczynę opóźnienia (' + stationReasons.length + ')')
                    : 'Pokaż przyczynę opóźnienia';

                reasonSlot.innerHTML =
                    '\x3Cbutton type="button" class="st-reason-btn' + openCls + '" data-reason-target="' + reasonBoxId + '" aria-expanded="' + ariaExpanded + '" aria-controls="' + reasonBoxId + '" onclick="window.toggleRouteDelayReason(this)" title="' + btnTitle + '" aria-label="' + btnTitle + '"\x3E' +
                        '\x3Cspan class="material-symbols-outlined"\x3Ewarning\x3C/span\x3E' +
                    '\x3C/button\x3E';

                let reasonItemsHtml = '';
                stationReasons.forEach(function(rTxt) {
                    reasonItemsHtml += '\x3Cli\x3E' + escapeHTML(rTxt) + '\x3C/li\x3E';
                });
                reasonBoxSlot.innerHTML =
                    '\x3Cdiv class="st-reason-box" id="' + reasonBoxId + '"' + hiddenAttr + '\x3E' +
                        '\x3Cdiv class="st-reason-box-title"\x3E\x3Cspan class="material-symbols-outlined" style="font-size: 0.88rem;"\x3Einfo\x3C/span\x3E Przyczyna opóźnienia\x3C/div\x3E' +
                        '\x3Cul class="st-reason-list"\x3E' + reasonItemsHtml + '\x3C/ul\x3E' +
                    '\x3C/div\x3E';
            } else {
                reasonSlot.innerHTML = '';
                reasonBoxSlot.innerHTML = '';
            }
        }

        if (liveSt) {
            const isConfirmed = liveSt.isConfirmed === true;
            const actualDep = (liveSt.departureDelayMinutes !== null && liveSt.departureDelayMinutes !== undefined)
                ? liveSt.departureDelayMinutes
                : null;
            const actualArr = (liveSt.arrivalDelayMinutes !== null && liveSt.arrivalDelayMinutes !== undefined)
                ? liveSt.arrivalDelayMinutes
                : null;
            const isCancelled = rowCancelledFlags[rowPos];
            isRowCancelledForStatus = isCancelled;
            if (isCancelled || isSplitCancelledArr) {
                // Po odwołanym odcinku nie przenosimy opóźnienia pierwszego składu na drugi skład startujący ze stacji wznowienia
                propagatedDelay = 0;
            }

            // Rozwiązanie pomijanych przez PLK /operations/shortened zerowych prognoz (aa === pa / ad === pd bez adm/ddm)
            const resolvedArr = (!isCancelled && !isSplitCancelledArr) ? _resolveLiveStationDelayMinutes(actualArr, liveSt.plannedArrival, liveSt.actualArrival) : null;
            const resolvedDep = (!isCancelled && !isSplitCancelledDep) ? _resolveLiveStationDelayMinutes(actualDep, liveSt.plannedDeparture, liveSt.actualDeparture) : null;

            // Najpierw przyjazd, potem odjazd — aby propagacja krocząca na stacji i kolejnych stacjach
            // dziedziczyła najświeższą prognozę zamiast przestarzałego currentDelayMinutes
            if (arrEl && !isOriginStation) {
                if (isSplitCancelledArr) {
                    effArrDelayForStatus = null;
                    applyBadgeToSlot(arrEl, null, false, true, planArrStr, null);
                } else if (isPassedOrReached && !isConfirmed && actualArr === null && !isCancelled && !(isCompletedRun && isTerminusStation)) {
                    // Stacja już minięta bez danych PLK (np. odcinek ZKA) - nie wyświetlaj fałszywej prognozy (~)
                    applyBadgeToSlot(arrEl, null, false, false, '', null);
                } else {
                    let arrDelay = null;
                    let effConfirmed = isConfirmed || (isPassedOrReached && actualArr !== null) || (isCompletedRun && isTerminusStation);
                    if (isCancelled) {
                        arrDelay = null;
                    } else if (resolvedArr !== null) {
                        arrDelay = resolvedArr;
                        if (!isPassedOrReached || isConfirmed) {
                            propagatedDelay = Math.max(0, resolvedArr);
                        }
                    } else if (isConfirmed) {
                        arrDelay = 0; // Potwierdzony przyjazd bez opóźnienia = punktualnie (0m)
                        propagatedDelay = 0;
                    } else {
                        arrDelay = (propagatedDelay !== null) ? propagatedDelay : 0;
                    }
                    effArrDelayForStatus = arrDelay;
                    applyBadgeToSlot(arrEl, arrDelay, effConfirmed, isCancelled, planArrStr, liveSt.actualArrival);
                }
            }

            if (depEl) {
                if (isTerminusStation || isOnlyAlighting) {
                    applyBadgeToSlot(depEl, null, false, false, '', null);
                } else if (isSplitCancelledDep) {
                    effDepDelayForStatus = null;
                    applyBadgeToSlot(depEl, null, false, true, planDepStr, null);
                } else if (isPassedOrReached && !isConfirmed && actualDep === null && !isCancelled) {
                    // Stacja już minięta bez danych PLK (np. odcinek ZKA) - nie wyświetlaj fałszywej prognozy (~)
                    applyBadgeToSlot(depEl, null, false, false, '', null);
                } else {
                    let depDelay = null;
                    let effConfirmed = isConfirmed || (isPassedOrReached && actualDep !== null);
                    if (isCancelled) {
                        depDelay = null;
                    } else if (resolvedDep !== null) {
                        depDelay = resolvedDep;
                        if (!isPassedOrReached || isConfirmed) {
                            propagatedDelay = Math.max(0, resolvedDep);
                        }
                    } else if (effConfirmed) {
                        depDelay = 0; // Potwierdzony odjazd bez opóźnienia = punktualnie (0m)
                        propagatedDelay = 0;
                    } else {
                        depDelay = (propagatedDelay !== null) ? propagatedDelay : 0;
                    }
                    effDepDelayForStatus = depDelay;
                    applyBadgeToSlot(depEl, depDelay, effConfirmed, isCancelled, planDepStr, liveSt.actualDeparture);
                }
            }
        } else if (isSkippedByDetour) {
            if (depEl) applyBadgeToSlot(depEl, null, false, false, '', null);
            if (arrEl) applyBadgeToSlot(arrEl, null, false, false, '', null);
        } else if (isCancelledRun || inferredPartialCancel) {
            isRowCancelledForStatus = true;
            propagatedDelay = 0;
            if (depEl) {
                if (isTerminusStation || isOnlyAlighting) {
                    applyBadgeToSlot(depEl, null, false, false, '', null);
                } else {
                    applyBadgeToSlot(depEl, null, false, true, planDepStr, null);
                }
            }
            if (arrEl && !isOriginStation) {
                applyBadgeToSlot(arrEl, null, false, true, planArrStr, null);
            }
        } else if (propagatedDelay !== null) {
            if (isPassedOrReached) {
                if (depEl) applyBadgeToSlot(depEl, null, false, false, '', null);
                if (arrEl && !(isCompletedRun && isTerminusStation)) applyBadgeToSlot(arrEl, null, false, false, '', null);
            } else {
                if (depEl) {
                    if (isTerminusStation || isOnlyAlighting) {
                        applyBadgeToSlot(depEl, null, false, false, '', null);
                    } else {
                        effDepDelayForStatus = propagatedDelay;
                        applyBadgeToSlot(depEl, propagatedDelay, false, false, planDepStr, null);
                    }
                }
                if (arrEl && !isOriginStation) {
                    effArrDelayForStatus = propagatedDelay;
                    applyBadgeToSlot(arrEl, propagatedDelay, false, false, planArrStr, null);
                }
            }
        }

        const warnSlot = row.querySelector('.st-delay-status-warn-slot');
        const stopCellWrap = warnSlot ? warnSlot.closest('.stop-status-cell-wrap') : null;
        if (warnSlot) {
            const isForeignRow = row.getAttribute('data-is-foreign') === '1';
            const planStopStatus = row.getAttribute('data-plan-stop-status') || '';
            const dArr = (effArrDelayForStatus !== null && !isNaN(effArrDelayForStatus)) ? parseInt(effArrDelayForStatus, 10) : null;
            const dDep = (effDepDelayForStatus !== null && !isNaN(effDepDelayForStatus)) ? parseInt(effDepDelayForStatus, 10) : null;
            const maxDelay = Math.max(dArr !== null ? dArr : 0, dDep !== null ? dDep : 0);

            if (isForeignRow || isRowCancelledForStatus || maxDelay <= 0 || !planStopStatus || planStopStatus === 'brak' || planStopStatus === 'nodata') {
                warnSlot.innerHTML = '';
                if (stopCellWrap) stopCellWrap.classList.remove('has-delay-status-change');
            } else {
                const absArrAttr = row.getAttribute('data-abs-arr');
                const absDepAttr = row.getAttribute('data-abs-dep');
                const baseArr = absArrAttr !== null ? parseInt(absArrAttr, 10) : null;
                const baseDep = absDepAttr !== null ? parseInt(absDepAttr, 10) : null;
                const effBaseArr = (baseArr !== null) ? baseArr : baseDep;
                const effBaseDep = (baseDep !== null) ? baseDep : baseArr;
                const useArrDelay = (dArr !== null) ? Math.max(0, dArr) : Math.max(0, dDep || 0);
                const useDepDelay = (dDep !== null) ? Math.max(0, dDep) : Math.max(0, dArr || 0);

                const delayedRes = (effBaseArr !== null)
                    ? _obliczStatusKasyDlaMinutPostoju(name, effBaseArr + useArrDelay, (effBaseDep !== null ? effBaseDep : effBaseArr) + useDepDelay, baseOriginDate)
                    : null;

                if (delayedRes && delayedRes.status !== planStopStatus) {
                    let warnCls = 'is-neutral';
                    let warnIcon = 'info';
                    if (delayedRes.status === 'closed' || delayedRes.status === 'break') {
                        warnCls = 'is-worse';
                        warnIcon = 'warning';
                    } else if (delayedRes.status === 'open') {
                        warnCls = 'is-better';
                        warnIcon = 'check_circle';
                    }
                    warnSlot.innerHTML =
                        '\x3Cspan class="st-delay-status-warn ' + warnCls + '" title="Przy obecnym opóźnieniu status kasy w chwili postoju ulega zmianie"\x3E' +
                            '\x3Cspan class="st-delay-warn-head"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + warnIcon + '\x3C/span\x3E Opóźn.:\x3C/span\x3E' +
                            '\x3Cstrong class="st-delay-warn-val"\x3E' + escapeHTML(delayedRes.text) + '\x3C/strong\x3E' +
                        '\x3C/span\x3E';
                    if (stopCellWrap) stopCellWrap.classList.add('has-delay-status-change');
                } else {
                    warnSlot.innerHTML = '';
                    if (stopCellWrap) stopCellWrap.classList.remove('has-delay-status-change');
                }
            }
        }
    });

    // Wstrzyknięcie dodatkowych, nieplanowanych postojów (objazd) z liveStations do tabeli rozkładu
    // (zarówno psn === null, jak i stacje spoza nocnego rozkładu trasy-ic między dopasowanymi stacjami, wraz z rzeczywistym statusem kasy)
    const detectedExtraDisplayNames = [];
    if (Array.isArray(dedupedLive) && dedupedLive.length > 0) {
        const tbody = document.querySelector('.train-route-table tbody');
        if (tbody) {
            const staticRowByNorm = new Map();
            rowArr.forEach(function(r) {
                const rn = norm(r.getAttribute('data-stacja-nazwa'));
                if (rn && !staticRowByNorm.has(rn)) staticRowByNorm.set(rn, r);
            });

            let firstLiveMatchedIdx = -1;
            let lastLiveMatchedIdx = -1;
            let liveMatchedCnt = 0;
            dedupedLive.forEach(function(st, lIdx) {
                if (!st || !st.stationName) return;
                if (matchRes.matchedRowByLiveIdx[lIdx] || staticRowByNorm.has(norm(st.stationName))) {
                    if (firstLiveMatchedIdx === -1) firstLiveMatchedIdx = lIdx;
                    lastLiveMatchedIdx = lIdx;
                    liveMatchedCnt++;
                }
            });
            const canInferExtraBySpan = (firstLiveMatchedIdx !== -1 && lastLiveMatchedIdx > firstLiveMatchedIdx + 1 && liveMatchedCnt >= 2 && (liveMatchedCnt / (lastLiveMatchedIdx - firstLiveMatchedIdx + 1) >= 0.4));

            const extractHHMM = function(isoStr) {
                if (!isoStr) return '-';
                const m = String(isoStr).match(/T(\d{2}:\d{2})/);
                return m ? m[1] : '-';
            };
            const parseIsoToStopDateAndMin = function(isoStr) {
                if (!isoStr) return null;
                const d = new Date(isoStr);
                if (!isNaN(d.getTime())) {
                    return { dateObj: new Date(d.getFullYear(), d.getMonth(), d.getDate()), mins: d.getHours() * 60 + d.getMinutes() };
                }
                const hhmm = extractHHMM(isoStr);
                if (hhmm && hhmm !== '-') {
                    return { dateObj: new Date(baseOriginDate.getTime()), mins: timeToMinutes(hhmm) };
                }
                return null;
            };
            const statusColorMap = {
                open: 'var(--open)',
                brak_ic: 'var(--holiday, #8b5cf6)',
                break: 'var(--break)',
                closed: 'var(--closed)',
                brak: 'var(--secondary)',
                nodata: 'var(--nodata)'
            };

            const nowDateObj = new Date();
            const nowDay = nowDateObj.getDay();
            const nowSwieto = sprawdzSwieto(nowDateObj);

            let lastAnchorRow = null;
            dedupedLive.forEach(function(st, lIdx) {
                if (!st || !st.stationName) return;
                const stNorm = norm(st.stationName);
                const exactAnchor = matchRes.matchedRowByLiveIdx[lIdx];
                if (exactAnchor) {
                    lastAnchorRow = exactAnchor;
                    return;
                }
                if (staticRowByNorm.has(stNorm)) {
                    lastAnchorRow = staticRowByNorm.get(stNorm);
                    return;
                }
                if (st.isCancelled || stNorm.startsWith('STACJA ')) return;
                const psn = (st.plannedSequenceNumber !== undefined && st.plannedSequenceNumber !== null) ? Number(st.plannedSequenceNumber) : null;
                const asn = (st.actualSequenceNumber !== undefined && st.actualSequenceNumber !== null) ? Number(st.actualSequenceNumber) : null;
                const isExplicitExtra = (st.isExtraStop === true) || (psn === null && asn !== null);
                const isSpanExtra = canInferExtraBySpan && lIdx > firstLiveMatchedIdx && lIdx < lastLiveMatchedIdx;
                if (!isExplicitExtra && !isSpanExtra) return;

                detectedExtraDisplayNames.push(st.stationName);

                const arrIso = st.actualArrival || st.plannedArrival || null;
                const depIso = st.actualDeparture || st.plannedDeparture || null;
                const arrTime = extractHHMM(arrIso);
                const depTime = extractHHMM(depIso);
                const arrDelayHtml = (st.arrivalDelayMinutes !== null && st.arrivalDelayMinutes !== undefined)
                    ? generujStacjaDelayBadgeHTML(st.arrivalDelayMinutes, st.isConfirmed === true, false, null)
                    : '';
                const depDelayHtml = (st.departureDelayMinutes !== null && st.departureDelayMinutes !== undefined)
                    ? generujStacjaDelayBadgeHTML(st.departureDelayMinutes, st.isConfirmed === true, false, null)
                    : '';

                // Radio i GSM-R dla dodatkowej stacji z bazy AKB / słownika stacji
                const kasyExtra = (bazaDanych || []).filter(function(k) {
                    return k && k.stacja && String(k.stacja).toUpperCase() === stNorm;
                });
                let extraRadioStr = '';
                let extraRadioMain = '';
                let extraGsmR = 0;
                const stExtraRadioKasa = kasyExtra.find(function(k) {
                    return k && (k.kanaly_radiowe || k.radio || k.kanal_glowny || k.gsm_r !== undefined);
                });
                if (stExtraRadioKasa) {
                    extraRadioStr = String(stExtraRadioKasa.kanaly_radiowe || stExtraRadioKasa.radio || '').trim();
                    extraRadioMain = String(stExtraRadioKasa.kanal_glowny || '').trim();
                    if (stExtraRadioKasa.gsm_r !== undefined) {
                        extraGsmR = (stExtraRadioKasa.gsm_r === 1 || stExtraRadioKasa.gsm_r === '1' || stExtraRadioKasa.gsm_r === true) ? 1 : 0;
                    }
                }
                if (window._cachedStationList && window._cachedStationList.length > 0) {
                    const dictHit = window._cachedStationList.find(function(s) {
                        return s && s.stacja && String(s.stacja).toUpperCase().trim() === stNorm;
                    });
                    if (dictHit) {
                        if (!extraRadioStr && (dictHit.kanaly_radiowe || dictHit.radio)) extraRadioStr = String(dictHit.kanaly_radiowe || dictHit.radio).trim();
                        if (!extraRadioMain && dictHit.kanal_glowny) extraRadioMain = String(dictHit.kanal_glowny).trim();
                        if (!extraGsmR && dictHit.gsm_r !== undefined) extraGsmR = (dictHit.gsm_r === 1 || dictHit.gsm_r === '1' || dictHit.gsm_r === true) ? 1 : 0;
                    }
                }
                let extraRadioHtml = '';
                const extraRadioInfo = window.parseRadioChannels ? window.parseRadioChannels(extraRadioStr, extraRadioMain) : null;
                if (extraRadioInfo) {
                    if (extraRadioInfo.isRownorzedne) {
                        extraRadioHtml = ' \x3Cspan class="station-radio-tag" style="color: var(--text-muted); font-size: 0.82em; font-weight: 600; white-space: nowrap; margin-left: 4px;"\x3E(' + escapeHTML(extraRadioInfo.channels.join(', ')) + ')\x3C/span\x3E';
                    } else if (extraRadioInfo.hasMultiple) {
                        extraRadioHtml = ' \x3Cspan class="station-radio-tag" style="color: var(--text-muted); font-size: 0.82em; font-weight: 600; white-space: nowrap; margin-left: 4px;"\x3E(\x3Cspan style="color: var(--text-color); font-weight: 800;"\x3E\u2605 ' + escapeHTML(extraRadioInfo.main) + '\x3C/span\x3E, ' + escapeHTML(extraRadioInfo.secondary.join(', ')) + ')\x3C/span\x3E';
                    } else {
                        extraRadioHtml = ' \x3Cspan class="station-radio-tag" style="color: var(--text-muted); font-size: 0.82em; font-weight: 600; white-space: nowrap; margin-left: 4px;"\x3E(' + escapeHTML(extraRadioInfo.main) + ')\x3C/span\x3E';
                    }
                }
                const extraGsmRHtml = (extraGsmR === 1)
                    ? ' \x3Cspan class="station-gsmr-tag" style="background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.4); font-size: 0.72em; font-weight: 700; padding: 1px 5px; border-radius: 4px; margin-left: 4px; vertical-align: middle; white-space: nowrap;"\x3EGSM-R\x3C/span\x3E'
                    : '';

                // Wyliczenie statusu kasy dla dodatkowego postoju (na czas postoju + obecnie)
                const extraCountry = (window.stationCountries && window.stationCountries[stNorm]) || 'Polska';
                let extraStatusColsHtml = '';
                if (extraCountry !== 'Polska') {
                    extraStatusColsHtml =
                        '\x3Ctd data-label="Czas planowego postoju:"\x3E\x3Cspan style="color: var(--text-muted); font-style: italic;"\x3EStacja Zagraniczna\x3C/span\x3E\x3C/td\x3E' +
                        '\x3Ctd data-label="Obecnie:"\x3E\x3Cspan style="color: var(--text-muted); font-style: italic;"\x3E-\x3C/span\x3E\x3C/td\x3E';
                } else {
                    const arrParsed = parseIsoToStopDateAndMin(arrIso || depIso);
                    const depParsed = parseIsoToStopDateAndMin(depIso || arrIso);
                    const stopRes = (arrParsed && arrParsed.mins !== null)
                        ? _obliczStatusKasyDlaMinutPostoju(stNorm, arrParsed.mins, (depParsed && depParsed.mins !== null) ? depParsed.mins : arrParsed.mins, arrParsed.dateObj)
                        : null;
                    const stopSt = stopRes ? stopRes.status : 'nodata';
                    const stopTxt = stopRes ? stopRes.text : 'BRAK DANYCH';
                    const stopBg = statusColorMap[stopSt] || '#868e96';
                    const stopFg = (stopSt === 'break') ? 'var(--break-text)' : 'white';

                    let nowSt = 'nodata';
                    let nowTxt = 'BRAK DANYCH';
                    if (kasyExtra.length > 0) {
                        let hOpen = false, hBrakIc = false, hBreak = false, hClosed = false, hBrak = false, hNd = false;
                        kasyExtra.forEach(function(k) {
                            const sN = obliczStatus(k, nowSwieto, nowDay);
                            const isBi = k.brak_ic === true;
                            if (sN.type === 'open' || sN.type === 'brak_ic') { if (isBi) hBrakIc = true; else hOpen = true; }
                            else if (sN.type === 'break') { if (isBi) hBrakIc = true; else hBreak = true; }
                            else if (sN.type === 'closed') hClosed = true;
                            else if (sN.type === 'brak') hBrak = true;
                            else hNd = true;
                        });
                        if (hOpen) { nowSt = 'open'; nowTxt = 'CZYNNA'; }
                        else if (hBrakIc) { nowSt = 'brak_ic'; nowTxt = 'BRAK IC'; }
                        else if (hBreak) { nowSt = 'break'; nowTxt = 'PRZERWA'; }
                        else if (hClosed) { nowSt = 'closed'; nowTxt = 'NIECZYNNA'; }
                        else if (hBrak) { nowSt = 'brak'; nowTxt = 'BRAK KASY'; }
                        else if (hNd) { nowSt = 'nodata'; nowTxt = 'BRAK DANYCH'; }
                    }
                    const nowBg = statusColorMap[nowSt] || '#868e96';
                    const nowFg = (nowSt === 'break') ? 'var(--break-text)' : 'white';

                    extraStatusColsHtml =
                        '\x3Ctd class="station-stop-status-cell" data-label="Czas postoju (objazd):"\x3E' +
                            '\x3Cspan class="status-pill" data-status="' + escapeHTML(stopSt) + '" style="background-color: ' + stopBg + '; color: ' + stopFg + ';"\x3E' + escapeHTML(stopTxt) + '\x3C/span\x3E' +
                        '\x3C/td\x3E' +
                        '\x3Ctd class="station-now-status-cell" data-label="Obecnie:"\x3E' +
                            '\x3Cspan class="status-pill" data-status="' + escapeHTML(nowSt) + '" style="background-color: ' + nowBg + '; color: ' + nowFg + ';"\x3E' + escapeHTML(nowTxt) + '\x3C/span\x3E' +
                        '\x3C/td\x3E';
                }

                const tr = document.createElement('tr');
                tr.className = 'station-extra-stop-row';
                tr.innerHTML =
                    '\x3Ctd class="station-name-td" data-label="Stacja"\x3E' +
                        '\x3Cdiv class="station-cell-wrapper"\x3E' +
                            '\x3Cdiv class="station-name-line"\x3E' +
                                '\x3Ca class="station-clickable" data-stacja="' + escapeHTML(stNorm) + '" onclick="window.jumpToStation(this.dataset.stacja)"\x3E' + escapeHTML(stNorm) + '\x3C/a\x3E' +
                                extraRadioHtml +
                                extraGsmRHtml +
                                ' \x3Cspan class="st-detour-badge is-extra" title="Dodatkowy postój na objeździe (poza planowym rozkładem jazdy)"\x3E\x3Cspan class="material-symbols-outlined"\x3Eadd_location_alt\x3C/span\x3E Dodatkowy postój\x3C/span\x3E' +
                            '\x3C/div\x3E' +
                        '\x3C/div\x3E' +
                    '\x3C/td\x3E' +
                    '\x3Ctd data-label="Przyjazd:"\x3E\x3Cdiv class="time-cell-value"\x3E\x3Cspan class="station-time-str"\x3E' + escapeHTML(arrTime) + '\x3C/span\x3E ' + arrDelayHtml + '\x3C/div\x3E\x3C/td\x3E' +
                    '\x3Ctd data-label="Odjazd:"\x3E\x3Cdiv class="time-cell-value"\x3E\x3Cspan class="station-time-str"\x3E' + escapeHTML(depTime) + '\x3C/span\x3E ' + depDelayHtml + '\x3C/div\x3E\x3C/td\x3E';

                if (lastAnchorRow && lastAnchorRow.parentNode === tbody) {
                    lastAnchorRow.insertAdjacentElement('afterend', tr);
                    lastAnchorRow = tr;
                } else {
                    tbody.appendChild(tr);
                    lastAnchorRow = tr;
                }
            });
        }
    }

    // Uzupełnienie banera LIVE o pominięte lub dodatkowe stacje wykryte przez porównanie z rozkładem
    if (detectedSkippedDisplayNames.length > 0 || detectedExtraDisplayNames.length > 0) {
        const bannerEl = document.querySelector('#trainLiveDelayContainer .live-delay-banner');
        if (bannerEl && !bannerEl.querySelector('.live-delay-detour-row')) {
            const clientDetourParts = [];
            if (detectedSkippedDisplayNames.length > 0) {
                const skipPreview = detectedSkippedDisplayNames.slice(0, 4).join(', ') + (detectedSkippedDisplayNames.length > 4 ? (' (+' + (detectedSkippedDisplayNames.length - 4) + ')') : '');
                clientDetourParts.push('Pominięte stacje: ' + skipPreview);
            }
            if (detectedExtraDisplayNames.length > 0) {
                const extraPreview = detectedExtraDisplayNames.slice(0, 4).join(', ') + (detectedExtraDisplayNames.length > 4 ? (' (+' + (detectedExtraDisplayNames.length - 4) + ')') : '');
                clientDetourParts.push('Dodatkowe postoje: ' + extraPreview);
            }
            const noticeDiv = document.createElement('div');
            noticeDiv.className = 'live-delay-stations-flow live-delay-detour-row';
            noticeDiv.style.marginTop = '6px';
            noticeDiv.style.paddingTop = '6px';
            noticeDiv.style.borderTop = '1px dashed rgba(245, 158, 11, 0.35)';
            noticeDiv.innerHTML =
                '\x3Cdiv class="live-delay-station-step" style="color: #f59e0b;"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: #f59e0b;"\x3Ealt_route\x3C/span\x3E ' +
                    '\x3Cstrong style="color: #f59e0b; font-size: 0.8rem;"\x3EObjazd / zmiana trasy:\x3C/strong\x3E ' +
                    '\x3Cspan style="color: var(--text); font-size: 0.8rem;"\x3E' + escapeHTML(clientDetourParts.join(' • ')) + '\x3C/span\x3E' +
                '\x3C/div\x3E';
            bannerEl.appendChild(noticeDiv);
        }
    }

    if (typeof window.przeliczPozycjePociagu === 'function') {
        window.przeliczPozycjePociagu(liveStations, currentDelayMinutes);
    }
};

window.przeliczPozycjePociagu = function(liveStations, currentDelayMinutes) {
    const table = document.querySelector('.train-route-table');
    if (!table) return;

    const rows = Array.from(table.querySelectorAll('tr[data-stacja-nazwa]'));
    if (!rows || rows.length === 0) return;

    const bestMatch = window._currentTrainBestMatch;
    if (!bestMatch || bestMatch.relNow === null || bestMatch.relNow === undefined) return;

    const liveRelNow = typeof window.computeLiveRelNow === 'function'
        ? window.computeLiveRelNow(bestMatch, new Date())
        : bestMatch.relNow;
    bestMatch.relNow = liveRelNow;
    const relNow = liveRelNow;
    const dMin = (currentDelayMinutes !== null && currentDelayMinutes !== undefined && !isNaN(currentDelayMinutes))
        ? Math.max(0, parseInt(currentDelayMinutes, 10))
        : 0;

    const norm = function(s) {
        return String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
    };

    const posMatchRes = _matchRouteRowsToLiveStations(rows, liveStations);

    let targetStationIdx = -1;
    let targetBetweenIdx = -1;

    // Krok 0: Jeśli pociąg ma potwierdzony status zakończenia biegu lub odwołania
    const liveDelayState = window._currentTrainLiveDelay || null;
    const isCompletedRun = Boolean(liveDelayState && liveDelayState.isCompleted);
    const isCancelledRun = Boolean(liveDelayState && liveDelayState.isCancelled);
    const isPartialCancelledRun = Boolean(liveDelayState && liveDelayState.isPartialCancelled);
    const partialCancelMode = (liveDelayState && liveDelayState.partialCancelMode) ? liveDelayState.partialCancelMode : 'none';
    const isTailCancelledRun = isPartialCancelledRun && (partialCancelMode === 'tail_cancelled' || (liveDelayState && liveDelayState.isTailCancelled));
    const isActiveMidGapRun = isPartialCancelledRun && (partialCancelMode === 'mid_active_gap');
    const partialCancelInfo = (liveDelayState && liveDelayState.partialCancelInfo) ? liveDelayState.partialCancelInfo : null;

    // Krok 1: Weryfikacja stacji potwierdzonych w PLK (liveStations z zachowaniem kolejności wystąpień)
    let lastConfirmedRowIdx = -1;
    for (let i = 0; i < rows.length; i++) {
        const st = posMatchRes.matchedByRowIdx[i];
        if (st && st.isConfirmed === true) {
            lastConfirmedRowIdx = i;
        }
    }

    if (isCancelledRun) {
        targetStationIdx = 0;
    } else if (isCompletedRun || (lastConfirmedRowIdx >= 0 && lastConfirmedRowIdx === rows.length - 1)) {
        targetStationIdx = rows.length - 1;
    } else if (isTailCancelledRun || isActiveMidGapRun) {
        targetStationIdx = lastConfirmedRowIdx >= 0 ? lastConfirmedRowIdx : 0;
    } else if (lastConfirmedRowIdx >= 0) {
        const resolveRowForecastDelays = function(rowIdx, fallbackD) {
            const st = posMatchRes.matchedByRowIdx[rowIdx];
            if (!st || st.isCancelled === true) {
                return { arrD: fallbackD, depD: fallbackD };
            }
            const rArr = _resolveLiveStationDelayMinutes(st.arrivalDelayMinutes, st.plannedArrival, st.actualArrival);
            const rDep = _resolveLiveStationDelayMinutes(st.departureDelayMinutes, st.plannedDeparture, st.actualDeparture);
            const arrD = (rArr !== null) ? Math.max(0, rArr) : fallbackD;
            const depD = (rDep !== null) ? Math.max(0, rDep) : arrD;
            return { arrD: arrD, depD: depD };
        };

        let rollingDelay = dMin;
        for (let i = lastConfirmedRowIdx + 1; i < rows.length; i++) {
            const r = rows[i];
            const arrStr = r.getAttribute('data-abs-arr');
            const depStr = r.getAttribute('data-abs-dep');
            const arr = arrStr !== null ? parseInt(arrStr, 10) : null;
            const dep = depStr !== null ? parseInt(depStr, 10) : null;

            const curForecast = resolveRowForecastDelays(i, rollingDelay);
            rollingDelay = curForecast.depD;

            const estArr = (arr !== null ? arr : dep) + curForecast.arrD;
            const estDep = (dep !== null ? dep : arr) + curForecast.depD;

            if (i === lastConfirmedRowIdx + 1 && relNow < estArr) {
                targetBetweenIdx = lastConfirmedRowIdx;
                break;
            }
            if (relNow >= estArr && relNow <= estDep) {
                targetStationIdx = i;
                break;
            }
            if (i < rows.length - 1) {
                const nextRow = rows[i + 1];
                const nextArrStr = nextRow.getAttribute('data-abs-arr');
                const nextDepStr = nextRow.getAttribute('data-abs-dep');
                const nArr = nextArrStr !== null ? parseInt(nextArrStr, 10) : null;
                const nDep = nextDepStr !== null ? parseInt(nextDepStr, 10) : null;
                const nextForecast = resolveRowForecastDelays(i + 1, rollingDelay);
                const nextEstArr = (nArr !== null ? nArr : nDep) + nextForecast.arrD;
                if (relNow > estDep && relNow < nextEstArr) {
                    targetBetweenIdx = i;
                    break;
                }
            } else if (relNow > estDep) {
                targetStationIdx = rows.length - 1;
                break;
            }
        }
    } else {
        // Brak stacji potwierdzonych: obliczenie pozycji wg relNow z uwzględnieniem opóźnienia
        const effectiveRelNow = relNow - dMin;

        for (let i = 0; i < rows.length; i++) {
            const arrStr = rows[i].getAttribute('data-abs-arr');
            const depStr = rows[i].getAttribute('data-abs-dep');
            const arr = arrStr !== null ? parseInt(arrStr, 10) : null;
            const dep = depStr !== null ? parseInt(depStr, 10) : null;
            const effArr = (i === 0 && dep !== null) ? Math.max(0, dep - 10) : arr;

            if (effArr !== null && dep !== null && effectiveRelNow >= effArr && effectiveRelNow <= dep) {
                targetStationIdx = i;
                break;
            }
            if (i < rows.length - 1) {
                const nextArrStr = rows[i + 1].getAttribute('data-abs-arr');
                const nextArr = nextArrStr !== null ? parseInt(nextArrStr, 10) : null;
                if (dep !== null && nextArr !== null && effectiveRelNow > dep && effectiveRelNow < nextArr) {
                    targetBetweenIdx = i;
                    break;
                }
            } else if (dep !== null && effectiveRelNow > dep && effectiveRelNow <= dep + 60) {
                targetStationIdx = rows.length - 1;
                break;
            }
        }
    }

    // Weryfikacja stacji zagranicznych (monitoring tylko na sieci PKP PLK)
    if (targetStationIdx >= 0) {
        const rawName = rows[targetStationIdx].getAttribute('data-stacja-nazwa');
        const country = (window.stationCountries && window.stationCountries[norm(rawName)]) || 'Polska';
        if (country !== 'Polska') targetStationIdx = -1;
    }
    if (targetBetweenIdx >= 0) {
        const raw1 = rows[targetBetweenIdx].getAttribute('data-stacja-nazwa');
        const raw2 = (targetBetweenIdx + 1 < rows.length) ? rows[targetBetweenIdx + 1].getAttribute('data-stacja-nazwa') : '';
        const c1 = (window.stationCountries && window.stationCountries[norm(raw1)]) || 'Polska';
        const c2 = (window.stationCountries && window.stationCountries[norm(raw2)]) || 'Polska';
        if (c1 !== 'Polska' || c2 !== 'Polska') targetBetweenIdx = -1;
    }

    const isStoppingDueToCancel = (isCancelledRun || isTailCancelledRun || isActiveMidGapRun);
    const buildStandingBadgeInner = function(idx, stName) {
        const isTerminus = (idx === rows.length - 1 && rows.length > 1);
        let standingIcon = 'schedule';
        let standingBadgeText = 'Planowy postój pociągu na stacji: ' + escapeHTML(stName);
        if (isCancelledRun) {
            standingIcon = 'block';
            standingBadgeText = 'Pociąg odwołany na całej trasie';
        } else if (isTailCancelledRun) {
            standingIcon = 'block';
            standingBadgeText = lastConfirmedRowIdx >= 0
                ? 'Bieg pociągu odwołany na dalszej części trasy (ostatnia stacja: ' + escapeHTML(stName) + ')'
                : 'Pociąg odwołany na części trasy';
        } else if (isActiveMidGapRun) {
            const seg = (partialCancelInfo && partialCancelInfo.cancelledSegment) ? partialCancelInfo.cancelledSegment : null;
            standingIcon = 'block';
            standingBadgeText = (seg && seg.fromStation && seg.toStation)
                ? ('Odwołany odcinek: ' + escapeHTML(seg.fromStation) + ' \u2192 ' + escapeHTML(seg.toStation))
                : 'Odwołany odcinek trasy';
        } else if (isCompletedRun || isTerminus) {
            standingIcon = 'flag';
            standingBadgeText = isPartialCancelledRun
                ? ('Pociąg zakończył bieg na stacji końcowej: ' + escapeHTML(stName) + ' (część trasy była odwołana)')
                : ('Pociąg zakończył bieg na stacji końcowej: ' + escapeHTML(stName));
        } else if (idx === 0) {
            standingBadgeText = 'Pociąg na stacji początkowej ' + escapeHTML(stName);
        }
        if (!isCancelledRun && dMin > 0) {
            standingBadgeText += ' (opóźnienie: +' + dMin + ' min)';
        }
        return '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + standingIcon + '\x3C/span\x3E ' + standingBadgeText;
    };

    const curActiveRow = table.querySelector('tr.active-station-row.station-with-train');
    const curStandingRow = table.querySelector('tr.station-standing-train-row');
    const curMovingRow = table.querySelector('tr.train-moving-row');

    const curActiveIdx = curActiveRow ? parseInt(curActiveRow.getAttribute('data-stacja-idx') || '-1', 10) : -1;
    let curMovingIdx = -1;
    if (curMovingRow && curMovingRow.previousElementSibling) {
        curMovingIdx = parseInt(curMovingRow.previousElementSibling.getAttribute('data-stacja-idx') || '-1', 10);
    }

    const standingColorStyle = isStoppingDueToCancel ? 'color: #ef4444;' : '';

    if (curActiveIdx === targetStationIdx && curMovingIdx === targetBetweenIdx) {
        if (targetStationIdx >= 0 && curStandingRow) {
            const stName = rows[targetStationIdx].getAttribute('data-stacja-nazwa') || '';
            const badgeEl = curStandingRow.querySelector('.station-standing-badge');
            if (badgeEl) {
                badgeEl.style.color = isStoppingDueToCancel ? '#ef4444' : '';
                badgeEl.innerHTML = buildStandingBadgeInner(targetStationIdx, stName);
            }
        }
        return;
    }

    if (curStandingRow) curStandingRow.remove();
    if (curMovingRow) curMovingRow.remove();
    rows.forEach(function(r) {
        r.classList.remove('active-station-row', 'station-with-train');
    });

    if (targetStationIdx >= 0 && targetStationIdx < rows.length) {
        const targetRow = rows[targetStationIdx];
        targetRow.classList.add('active-station-row', 'station-with-train');
        const stName = targetRow.getAttribute('data-stacja-nazwa') || '';

        const standingHtml = '\x3Ctr class="station-standing-train-row active-station-row"\x3E' +
            '\x3Ctd colspan="3" style="padding: 0; border: none; background: transparent;"\x3E' +
                '\x3Cdiv class="station-standing-box"\x3E' +
                    '\x3Cdiv class="station-standing-badge" style="' + standingColorStyle + '"\x3E' +
                        buildStandingBadgeInner(targetStationIdx, stName) +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="table-train-container standing-station-container"\x3E' +
                        (typeof window.getStandingTrainIndicatorHTML === 'function' ? window.getStandingTrainIndicatorHTML(5, stName) : '') +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
            '\x3C/td\x3E' +
        '\x3C/tr\x3E';

        targetRow.insertAdjacentHTML('afterend', standingHtml);
        window.centerOnElement(targetRow);
    } else if (targetBetweenIdx >= 0 && targetBetweenIdx < rows.length) {
        const targetRow = rows[targetBetweenIdx];
        let movingBadgeText = 'Pociąg na szlaku';
        if (dMin > 0) {
            movingBadgeText += ' (opóźnienie: +' + dMin + ' min)';
        }

        const movingHtml = '\x3Ctr class="train-moving-row"\x3E' +
            '\x3Ctd colspan="3" style="padding: 0; border: none; background: transparent;"\x3E' +
                '\x3Cdiv style="background: rgba(2, 132, 199, 0.1); display: flex; flex-direction: column; padding: 10px 0; overflow: hidden; position: relative; border-radius: 8px;"\x3E' +
                    '\x3Cdiv style="font-size: 0.9rem; font-weight: bold; color: var(--primary); margin-bottom: 5px; text-align: center; z-index: 20;"\x3E' +
                        '\x3Cspan class="material-symbols-outlined icon-sm" style="vertical-align: middle;"\x3Edirections_railway\x3C/span\x3E ' + escapeHTML(movingBadgeText) +
                    '\x3C/div\x3E' +
                    '\x3Cdiv class="table-train-container"\x3E' +
                        (typeof window.getTrainIndicatorHTML === 'function' ? window.getTrainIndicatorHTML(5) : '') +
                    '\x3C/div\x3E' +
                '\x3C/div\x3E' +
            '\x3C/td\x3E' +
        '\x3C/tr\x3E';

        targetRow.insertAdjacentHTML('afterend', movingHtml);
        const newlyInserted = targetRow.nextElementSibling;
        if (newlyInserted) {
            window.centerOnElement(newlyInserted);
        }
    }
};

window.wypelnijOpoznieniaWariantow = async function() {
    if (czyOpoznieniaWylaczone()) return;
    const badges = document.querySelectorAll('.train-variant-delay-badge[data-train-nr]');
    if (!badges || badges.length === 0) return;

    try {
        const res = await pobierzSzybkieOpoznienia();
        const delaysMap = res && res.map ? res.map : null;
        if (!delaysMap) return;

        const nowDate = new Date();
        const todayStr = getLocalYYYYMMDD(nowDate);
        const yestDate = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1);
        const yesterdayStr = getLocalYYYYMMDD(yestDate);

        badges.forEach(function(el) {
            const nr = el.getAttribute('data-train-nr');
            const info = nr ? _findActiveLiveRunForTrainNumber(nr, delaysMap) : null;
            if (!nr || !info) {
                el.innerHTML = '';
                return;
            }
            const expectedDate = el.getAttribute('data-train-date') || '';
            const isActiveYesterdayForColdTodayCard = Boolean(
                info.operatingDate === yesterdayStr &&
                expectedDate &&
                expectedDate >= todayStr
            );
            if (expectedDate && info.operatingDate && info.operatingDate !== expectedDate && !isActiveYesterdayForColdTodayCard) {
                el.innerHTML = '';
                return;
            }
            const originDepRaw = el.getAttribute('data-origin-dep');
            const relNowRaw = el.getAttribute('data-rel-now');
            const originDep = (originDepRaw !== null && originDepRaw !== '') ? parseInt(originDepRaw, 10) : null;
            const relNow = (relNowRaw !== null && relNowRaw !== '') ? parseInt(relNowRaw, 10) : null;
            const cur = info.currentDelayMinutes;
            const stLower = String(info.status || '').toLowerCase();

            if (!isActiveYesterdayForColdTodayCard) {
                if (relNowRaw === '') {
                    el.innerHTML = '';
                    return;
                }
                if (originDep !== null && !isNaN(originDep) && relNow !== null && !isNaN(relNow)) {
                    if (relNow < Math.max(0, originDep - 10) && stLower !== 'cancelled' && !(cur > 0 && relNow >= originDep - 60)) {
                        el.innerHTML = '';
                        return;
                    }
                }
            }
            const fmt = formatujStatusOpoznienia(cur);
            const badgeText = isActiveYesterdayForColdTodayCard ? (fmt.text + ' (z wczoraj)') : fmt.text;
            el.innerHTML = '\x3Cspan class="live-delay-badge" style="font-size: 0.78rem; padding: 3px 8px; background: ' + fmt.color + '; color: #ffffff;"\x3E' +
                '\x3Cspan class="live-delay-dot" style="width: 6px; height: 6px;"\x3E\x3C/span\x3E ' + escapeHTML(badgeText) +
            '\x3C/span\x3E';
        });
    } catch (e) {
        // Cicho w trybie offline
    }
};


window.locateTrainByTime = (silent = false) => {
    const rows = Array.from(document.querySelectorAll('.train-route-table tr'));
    if (rows.length === 0) return !silent && alert("Najpierw wyszukaj trasę pociągu!");

    window.activeTrackingMode = 'time';
    if (typeof window.touchSearchActivity === 'function') window.touchSearchActivity('train');
    if (typeof window.resetSpeedFabDisplay === 'function') window.resetSpeedFabDisplay(true);
    const speedPop = document.getElementById('speedStatusPopover');
    if (speedPop) speedPop.style.display = 'none';

    // Wyłącz aktywne śledzenie GPS
    if (window.AkbNative && window.AkbNative.isNative && typeof window.AkbNative.stopBackgroundTracking === 'function') {
        window.AkbNative.stopBackgroundTracking();
    }
    if (window._trainGpsWatchId !== null && window._trainGpsWatchId !== undefined) {
        try { navigator.geolocation.clearWatch(window._trainGpsWatchId); } catch (e) {}
        window._trainGpsWatchId = null;
    }
    if (window._trainGpsPollInterval) {
        clearInterval(window._trainGpsPollInterval);
        window._trainGpsPollInterval = null;
    }
    const gpsBtn = document.getElementById('fabGpsBtn');
    if (gpsBtn) {
        gpsBtn.classList.remove('fab-active');
        gpsBtn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
    }
    document.querySelectorAll('.gps-distance-indicator').forEach(el => el.remove());
    if (typeof window.dismissStationApproachToast === 'function') window.dismissStationApproachToast();
    const btn = document.getElementById('fabTimeBtn');
    if (btn) btn.classList.add('fab-active');

    if (!silent && btn) {
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E';
    }

    setTimeout(() => {
        const now = new Date();
        let currentMinutes = now.getHours() * 60 + now.getMinutes();
        let targetRow = null;
        let standingRow = null;
        let dayOffset = 0;
        let prevRawMin = -1;
        let parsedRows = [];

        const liveInfo = (!czyOpoznieniaWylaczone() && window._currentTrainLiveDelay) ? window._currentTrainLiveDelay : null;
        const dMin = (liveInfo && liveInfo.currentDelayMinutes !== null && liveInfo.currentDelayMinutes !== undefined && !isNaN(liveInfo.currentDelayMinutes))
            ? Math.max(0, parseInt(liveInfo.currentDelayMinutes, 10))
            : 0;
        const isCompletedRun = Boolean(liveInfo && liveInfo.isCompleted);

        const norm = function(s) {
            return String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
        };
        const liveMap = new Map();
        if (liveInfo && Array.isArray(liveInfo.liveStations)) {
            liveInfo.liveStations.forEach(function(st) {
                if (st && st.stationName) {
                    liveMap.set(norm(st.stationName), st);
                }
            });
        }

        const stationRows = rows.filter(r => !r.querySelector('th') && !r.classList.contains('train-moving-row') && !r.classList.contains('station-standing-train-row') && !r.classList.contains('border-crossing-row'));

        for (let i = 0; i < stationRows.length; i++) {
            const row = stationRows[i];
            const isIntermediate = (i > 0 && i < stationRows.length - 1);

            if (row.dataset.absArr !== undefined && row.dataset.absDep !== undefined) {
                const absArr = parseInt(row.dataset.absArr, 10);
                const absDep = parseInt(row.dataset.absDep, 10);
                if (!isNaN(absArr) && !isNaN(absDep)) {
                    parsedRows.push({ row: row, absArr: absArr, absDep: absDep, absMin: absDep });
                    continue;
                }
            }

            const cells = row.querySelectorAll('td');
            if (cells.length >= 3) {
                const arrText = cells[1].innerText.trim();
                const depText = cells[2].innerText.trim();
                const arrMatch = arrText.match(/(\d{2}):(\d{2})/);
                const depMatch = depText.match(/(\d{2}):(\d{2})/);

                let arrRaw = arrMatch ? (parseInt(arrMatch[1], 10) * 60 + parseInt(arrMatch[2], 10)) : null;
                let depRaw = depMatch ? (parseInt(depMatch[1], 10) * 60 + parseInt(depMatch[2], 10)) : null;

                const onlyAlighting = isIntermediate && (depRaw === null && arrRaw !== null);
                const onlyBoarding = isIntermediate && (arrRaw === null && depRaw !== null);

                if (arrRaw === null && depRaw !== null) arrRaw = depRaw;
                if (depRaw === null && arrRaw !== null) depRaw = arrRaw;

                if (arrRaw !== null && depRaw !== null) {
                    if (prevRawMin !== -1 && arrRaw < prevRawMin && (prevRawMin - arrRaw) > 180) {
                        dayOffset += 1440;
                    }
                    let absArr = dayOffset + arrRaw;
                    prevRawMin = arrRaw;

                    if (prevRawMin !== -1 && depRaw < prevRawMin && (prevRawMin - depRaw) > 180) {
                        dayOffset += 1440;
                    }
                    let absDep = dayOffset + depRaw;
                    prevRawMin = depRaw;

                    if (onlyAlighting) absDep = absArr + 1;
                    if (onlyBoarding) absArr = Math.max(0, absDep - 1);

                    parsedRows.push({ row: row, absArr: absArr, absDep: absDep, absMin: absDep });
                }
            }
        }

        if (parsedRows.length > 0) {
            const firstStation = parsedRows[0];
            const lastStation = parsedRows[parsedRows.length - 1];
            const originDep = firstStation.absDep;
            const originWindowStart = Math.max(0, originDep - 10);
            const endT = lastStation.absDep + dMin;
            const maxDays = Math.floor(endT / 1440);

            if (window._currentTrainBestMatch && window._currentTrainBestMatch.isManualOverride) {
                currentMinutes = currentMinutes + (window._currentTrainBestMatch.daysAgo || 0) * 1440;
            } else if (window._currentTrainBestMatch && typeof window._currentTrainBestMatch.daysAgo === 'number' && window._currentTrainBestMatch.daysAgo > 0) {
                currentMinutes = currentMinutes + window._currentTrainBestMatch.daysAgo * 1440;
            } else if (maxDays >= 1) {
                for (let d = maxDays; d >= 1; d--) {
                    const shifted = currentMinutes + d * 1440;
                    if (shifted >= originWindowStart && shifted <= endT + 60) {
                        currentMinutes = shifted;
                        break;
                    }
                }
            }

            if (window._currentTrainBestMatch) {
                window._currentTrainBestMatch.relNow = currentMinutes;
            }

            let lastConfirmedIdx = -1;
            for (let i = 0; i < parsedRows.length; i++) {
                const rawName = parsedRows[i].row.getAttribute('data-stacja-nazwa') || '';
                const st = liveMap.get(norm(rawName));
                if (st && st.isConfirmed === true) {
                    lastConfirmedIdx = i;
                }
            }

            if (isCompletedRun || (lastConfirmedIdx >= 0 && lastConfirmedIdx === parsedRows.length - 1)) {
                standingRow = parsedRows[parsedRows.length - 1].row;
            } else if (lastConfirmedIdx >= 0) {
                for (let i = lastConfirmedIdx + 1; i < parsedRows.length; i++) {
                    const estArr = parsedRows[i].absArr + dMin;
                    const estDep = parsedRows[i].absDep + dMin;
                    if (i === lastConfirmedIdx + 1 && currentMinutes < estArr) {
                        targetRow = parsedRows[i].row;
                        break;
                    }
                    if (currentMinutes >= estArr && currentMinutes <= estDep) {
                        standingRow = parsedRows[i].row;
                        break;
                    }
                    if (i < parsedRows.length - 1) {
                        const nextEstArr = parsedRows[i + 1].absArr + dMin;
                        if (currentMinutes > estDep && currentMinutes < nextEstArr) {
                            targetRow = parsedRows[i + 1].row;
                            break;
                        }
                    } else if (currentMinutes > estDep) {
                        standingRow = parsedRows[parsedRows.length - 1].row;
                        break;
                    }
                }
            } else {
                // 1. Sprawdzamy czy pociąg stoi na stacji z uwzględnieniem opóźnienia dMin
                for (let i = 0; i < parsedRows.length; i++) {
                    const effArr = (i === 0) ? originWindowStart : (parsedRows[i].absArr + dMin);
                    const effDep = parsedRows[i].absDep + dMin;
                    if (currentMinutes >= effArr && currentMinutes <= effDep) {
                        standingRow = parsedRows[i].row;
                        break;
                    }
                }

                // 2. Jeśli nie stoi na stacji, sprawdzamy czy jedzie na szlaku POMIĘDZY kolejnymi stacjami
                if (!standingRow) {
                    for (let i = 0; i < parsedRows.length - 1; i++) {
                        const curDep = parsedRows[i].absDep + dMin;
                        const nextArr = parsedRows[i + 1].absArr + dMin;
                        if (currentMinutes > curDep && currentMinutes < nextArr) {
                            targetRow = parsedRows[i + 1].row;
                            break;
                        }
                    }
                }

                // 3. Jeśli minął planowy przyjazd (+ opóźnienie) na stacji końcowej w ciągu ostatniej godziny
                if (!standingRow && !targetRow && parsedRows.length > 1) {
                    const termDep = lastStation.absDep + dMin;
                    if (currentMinutes > termDep && currentMinutes <= termDep + 60) {
                        standingRow = lastStation.row;
                    }
                }
            }
        }

        document.querySelectorAll('.train-moving-row').forEach(el => el.remove());
        document.querySelectorAll('.station-standing-train-row').forEach(el => el.remove());
        document.querySelectorAll('.train-route-table tr.active-station-row').forEach(el => {
            el.classList.remove('active-station-row', 'station-with-train');
        });

        if (standingRow) {
            standingRow.classList.add('active-station-row', 'station-with-train');
            const stationNameEl = standingRow.querySelector('.station-clickable') || standingRow.querySelector('td');
            const stationName = stationNameEl ? stationNameEl.innerText.trim() : '';
            const isOriginStation = (parsedRows.length > 0 && standingRow === parsedRows[0].row);
            const isTerminusStation = (parsedRows.length > 1 && standingRow === parsedRows[parsedRows.length - 1].row);

            let standingIcon = 'schedule';
            let standingBadgeText = 'Planowy postój pociągu na stacji: ' + escapeHTML(stationName);
            if (isTerminusStation) {
                standingIcon = 'flag';
                standingBadgeText = 'Pociąg zakończył bieg na stacji końcowej: ' + escapeHTML(stationName);
                if (dMin > 0) {
                    standingBadgeText += ' (opóźnienie: +' + dMin + ' min)';
                }
            } else if (isOriginStation) {
                const minsLeft = (parsedRows[0].absDep + dMin) - currentMinutes;
                if (minsLeft > 0) {
                    standingBadgeText = 'Pociąg na stacji początkowej ' + escapeHTML(stationName) + ' (odjazd za ' + minsLeft + ' min' + (dMin > 0 ? ', opóźnienie: +' + dMin + ' min' : '') + ')';
                } else {
                    standingBadgeText = 'Pociąg na stacji początkowej ' + escapeHTML(stationName) + ' (odjazd za chwilę' + (dMin > 0 ? ', opóźnienie: +' + dMin + ' min' : '') + ')';
                }
            } else if (dMin > 0) {
                standingBadgeText += ' (opóźnienie: +' + dMin + ' min)';
            }

            const standingTr = document.createElement('tr');
            standingTr.className = 'station-standing-train-row active-station-row';
            standingTr.innerHTML = 
                '\x3Ctd colspan="3" style="padding: 0; border: none; background: transparent;"\x3E' +
                    '\x3Cdiv class="station-standing-box"\x3E' +
                        '\x3Cdiv class="station-standing-badge"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm"\x3E' + standingIcon + '\x3C/span\x3E ' +
                            standingBadgeText +
                        '\x3C/div\x3E' +
                        '\x3Cdiv class="table-train-container standing-station-container"\x3E' +
                            (typeof window.getStandingTrainIndicatorHTML === 'function' ? window.getStandingTrainIndicatorHTML(5, stationName) : '') +
                        '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/td\x3E';
            standingRow.parentNode.insertBefore(standingTr, standingRow.nextSibling);
            if (!silent) window.centerOnElement(standingRow);
        } else if (targetRow) {
            let movingLabel = 'Planowe położenie pociągu (na szlaku)';
            if (dMin > 0) {
                movingLabel = 'Położenie pociągu na szlaku (opóźnienie: +' + dMin + ' min)';
            }
            const indicatorTr = document.createElement('tr');
            indicatorTr.className = 'train-moving-row';
            indicatorTr.innerHTML = 
                '\x3Ctd colspan="100%" style="padding: 0; border: none;"\x3E' +
                    '\x3Cdiv style="background: rgba(2, 132, 199, 0.1); display: flex; flex-direction: column; padding: 10px 0; overflow: hidden; position: relative; border-radius: 8px;"\x3E' +
                        '\x3Cdiv style="font-size: 0.9rem; font-weight: bold; color: var(--primary); margin-bottom: 5px; text-align: center; z-index: 20;"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm" style="vertical-align: middle;"\x3Eschedule\x3C/span\x3E ' + escapeHTML(movingLabel) +
                        '\x3C/div\x3E' +
                        '\x3Cdiv class="table-train-container"\x3E' +
                            (typeof window.getTrainIndicatorHTML === 'function' ? window.getTrainIndicatorHTML(5) : '') +
                        '\x3C/div\x3E' +
                    '\x3C/div\x3E' +
                '\x3C/td\x3E';
            targetRow.parentNode.insertBefore(indicatorTr, targetRow);
            if (!silent) window.centerOnElement(indicatorTr);
        } else {
            if (parsedRows.length > 0 && currentMinutes < Math.max(0, parsedRows[0].absDep - 10)) {
                const minsLeft = (parsedRows[0].absDep + dMin) - currentMinutes;
                const hoursLeft = Math.floor(minsLeft / 60);
                const remMins = minsLeft % 60;
                const timeStr = hoursLeft > 0 ? (hoursLeft + ' godz. ' + remMins + ' min') : (remMins + ' min');
                const depCells = parsedRows[0].row.querySelectorAll('td');
                const depStr = depCells.length >= 3 ? depCells[2].innerText.trim() : '';

                if (!silent) {
                    alert('Pociąg jeszcze nie wyruszył w trasę (planowy odjazd o ' + (depStr || 'wyznaczonej godzinie') + ', za ok. ' + timeStr + ').');
                    window.centerOnElement(parsedRows[0].row);
                }
            } else {
                if (!silent) alert('Według rozkładu pociąg zakończył już bieg.');
            }
        }
        
        if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Eschedule\x3C/span\x3E';
    }, silent ? 0 : 400);
};

window.locateTrainByGPS = async (silent = false) => {
    // Jeśli śledzenie GPS jest już włączone i użytkownik kliknie ponownie w przycisk, wyłączamy je (toggle)
    if (!silent && window.activeTrackingMode === 'gps') {
        window.stopTrainTracking();
        return;
    }

    const rows = Array.from(document.querySelectorAll('.train-route-table tr:not(.train-moving-row):not(.station-standing-train-row):not(thead tr)'));
    if (rows.length === 0) return !silent && alert("Najpierw wyszukaj trasę pociągu!");
    if (window.AkbNative && window.AkbNative.isNative) {
        const permitted = await window.AkbNative.ensureLocationPermission();
        if (!permitted) {
            if (!silent) alert('Brak zgody na dostęp do lokalizacji GPS. Zezwól aplikacji w ustawieniach Androida i spróbuj ponownie.');
            return;
        }
    }
    if (!navigator.geolocation) return !silent && alert("Twoje urządzenie nie wspiera GPS.");

    window.activeTrackingMode = 'gps';
    window.requestWakeLock();
    if (typeof window.touchSearchActivity === 'function') window.touchSearchActivity('train');
    if (!silent && typeof window.resetSpeedFabDisplay === 'function') window.resetSpeedFabDisplay(true);
    if (typeof window.syncSpeedFabVisibility === 'function') window.syncSpeedFabVisibility();

    // Odblokowanie hybrydowego toru audio (HTML5 <audio> WAV + Web Audio API) podczas gestu użytkownika
    if (!silent && typeof window.unlockStationAlertAudio === 'function') {
        window.unlockStationAlertAudio();
    }

    if (window.AkbNative && window.AkbNative.isNative) {
        window.AkbNative.requestNotificationPermission();
    } else if ('Notification' in window && Notification.permission === 'default') {
        try { Notification.requestPermission(); } catch (e) {}
    }

    const btn = document.getElementById('fabGpsBtn');
    const originalIcon = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
    const timeBtn = document.getElementById('fabTimeBtn');
    if (timeBtn) {
        timeBtn.classList.remove('fab-active');
        timeBtn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Eschedule\x3C/span\x3E';
    }
    if (btn) btn.classList.add('fab-active');

    if (!silent && btn) {
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E';
    }

    // Załaduj i pamiętaj słownik stacji w pamięci podręcznej RAM dla błyskawicznych kalkulacji GPS w czasie rzeczywistym
    if (!window._cachedStationList || window._cachedStationList.length === 0) {
        try {
            let rawDict = await localforage.getItem(STORAGE_KEY + '_STATIONS_DICT');
            if (typeof rawDict === 'string') {
                try { rawDict = JSON.parse(rawDict); } catch (err) {}
            }
            if (Array.isArray(rawDict)) {
                window._cachedStationList = rawDict;
            } else if (rawDict && typeof rawDict === 'object') {
                window._cachedStationList = Object.values(rawDict);
            }
        } catch (e) {}

        if (!window._cachedStationList || window._cachedStationList.length === 0) {
            if (Array.isArray(bazaDanych) && bazaDanych.length > 0) {
                window._cachedStationList = bazaDanych;
            }
        }

        if ((!window._cachedStationList || window._cachedStationList.length === 0) && navigator.onLine) {
            try {
                const docRef = doc(publicDb, 'public_data', 'stations_dict');
                const docSnap = await getDoc(docRef);
                if (docSnap.exists()) {
                    window._cachedStationList = docSnap.data().data || [];
                    if (Array.isArray(docSnap.data().zakladBorders)) {
                        window.zakladBorderPoints = docSnap.data().zakladBorders;
                    }
                    if (Array.isArray(docSnap.data().zakladBorderOverrides)) {
                        window.zakladBorderOverrides = docSnap.data().zakladBorderOverrides;
                    }
                }
            } catch (netErr) {
                console.warn("Brak połączenia z chmurą dla stations_dict:", netErr);
            }
        }
    }
    const stationsList = window._cachedStationList || [];

    const processPosition = (position, isAccurate, shouldCenter = false) => {
        const userLat = position.coords.latitude;
        const userLng = position.coords.longitude;

        if (typeof window.updateSpeedFromGpsPosition === 'function') {
            window.updateSpeedFromGpsPosition(position, isAccurate);
        }

        try {
            const currentRows = Array.from(document.querySelectorAll('.train-route-table tr:not(.train-moving-row):not(.station-standing-train-row):not(thead tr)'));
            if (currentRows.length === 0) return;

            let closestRowIndex = -1;
            let closestMatchedPos = -1;
            let minDistance = Infinity;
            const rowDistances = [];

            for (let i = 0; i < currentRows.length; i++) {
                const row = currentRows[i];
                if (row.classList.contains('border-crossing-row') || row.classList.contains('zaklad-start-row') || row.classList.contains('zaklad-crossing-row')) continue;
                const attrName = row.getAttribute('data-stacja-nazwa');
                let stationName = attrName ? attrName.trim().toUpperCase() : '';
                if (!stationName) {
                    const stationNameCell = row.querySelector('td:first-child');
                    if (!stationNameCell) continue;
                    const clickableEl = stationNameCell.querySelector('.station-clickable');
                    stationName = ((clickableEl ? clickableEl.textContent : stationNameCell.textContent) || '').trim().toUpperCase();
                }
                if (!stationName) continue;
                const stationData = window.findStationInDictFast(stationName, null);

                if (stationData) {
                    let stLat = null;
                    let stLng = null;
                    if (stationData.lokalizacja_gps) {
                        stLat = stationData.lokalizacja_gps.latitude !== undefined ? stationData.lokalizacja_gps.latitude : stationData.lokalizacja_gps._lat;
                        stLng = stationData.lokalizacja_gps.longitude !== undefined ? stationData.lokalizacja_gps.longitude : stationData.lokalizacja_gps._long;
                    } else if (stationData.lat !== undefined && stationData.lng !== undefined) {
                        stLat = stationData.lat;
                        stLng = stationData.lng;
                    }

                    if (typeof stLat === 'number' && typeof stLng === 'number' && !isNaN(stLat) && !isNaN(stLng)) {
                        const dist = getDistance(userLat, userLng, stLat, stLng);
                        const matchedIdx = rowDistances.length;
                        rowDistances.push({
                            index: i,
                            matchedIdx: matchedIdx,
                            name: stationName,
                            lat: stLat,
                            lng: stLng,
                            distance: dist,
                            row: row
                        });
                        
                        if (dist < minDistance) {
                            minDistance = dist;
                            closestRowIndex = i;
                            closestMatchedPos = matchedIdx;
                        }
                    }
                }
            }

            if (closestRowIndex === -1 || rowDistances.length === 0) {
                if (!silent) alert("Nie udało się dopasować współrzędnych stacji z tej trasy do bazy GPS.");
                if (!silent && btn) btn.innerHTML = originalIcon;
                return;
            }

            // Wyznaczenie wektora ruchu pociągu (heading lub różnica GPS)
            const cosLat = Math.cos(userLat * Math.PI / 180);
            const KM_PER_DEG = 111.32;
            let moveUx = null;
            let moveUy = null;

            const rawHeading = position.coords && typeof position.coords.heading === 'number' && !isNaN(position.coords.heading)
                ? position.coords.heading
                : null;
            const rawSpeed = position.coords && typeof position.coords.speed === 'number' && !isNaN(position.coords.speed)
                ? position.coords.speed
                : null;

            if (rawHeading !== null && rawHeading >= 0 && (rawSpeed === null || rawSpeed > 1.2)) {
                const headingRad = rawHeading * Math.PI / 180;
                moveUx = Math.sin(headingRad);
                moveUy = Math.cos(headingRad);
            } else if (window._lastTrainGpsFix && (Date.now() - window._lastTrainGpsFix.time) < 10 * 60 * 1000) {
                const dxKm = (userLng - window._lastTrainGpsFix.lng) * KM_PER_DEG * cosLat;
                const dyKm = (userLat - window._lastTrainGpsFix.lat) * KM_PER_DEG;
                const movedKm = Math.sqrt(dxKm * dxKm + dyKm * dyKm);
                if (movedKm >= 0.15) {
                    moveUx = dxKm / movedKm;
                    moveUy = dyKm / movedKm;
                }
            }

            if (!window._lastTrainGpsFix || getDistance(userLat, userLng, window._lastTrainGpsFix.lat, window._lastTrainGpsFix.lng) >= 0.15) {
                window._lastTrainGpsFix = { lat: userLat, lng: userLng, time: Date.now() };
            }

            // Płynna aktualizacja odległości w podglądzie stacji (bez przerysowywania całego DOM)
            const color = isAccurate ? 'var(--success)' : 'var(--warning)';
            const bgColor = isAccurate ? 'rgba(22, 163, 74, 0.1)' : 'rgba(245, 158, 11, 0.1)';
            const accuracyText = !isAccurate 
                ? '\x3Cspan style="font-size: 0.7rem; font-weight: normal; opacity: 0.8; margin-top: 4px; display: block; text-align: center;"\x3E(Lokalizacja przybliżona - sieć komórkowa/Wi-Fi)\x3C/span\x3E' 
                : '';

            rowDistances.forEach(rd => {
                const isClosest = rd.index === closestRowIndex;
                const stationNameTd = rd.row.querySelector('.station-name-td');
                if (stationNameTd) {
                    let cellWrapper = stationNameTd.querySelector('.station-cell-wrapper');
                    if (!cellWrapper) {
                        cellWrapper = document.createElement('div');
                        cellWrapper.className = 'station-cell-wrapper';
                        while (stationNameTd.firstChild) {
                            cellWrapper.appendChild(stationNameTd.firstChild);
                        }
                        stationNameTd.appendChild(cellWrapper);
                    }
                    
                    // Usuwamy destrukcyjne style inline z <td>, aby zachować display: table-cell w Safari
                    stationNameTd.style.removeProperty('display');
                    stationNameTd.style.removeProperty('flex-direction');
                    stationNameTd.style.removeProperty('align-items');
                    stationNameTd.style.removeProperty('justify-content');
                    
                    const distColor = isClosest ? color : 'var(--text-muted)';
                    const distBg = isClosest ? bgColor : 'transparent';
                    const distBorder = isClosest ? ('1px solid ' + color) : '1px dashed var(--border)';
                    
                    let distDiv = cellWrapper.querySelector('.gps-distance-indicator');
                    if (!distDiv) {
                        distDiv = document.createElement('div');
                        distDiv.className = 'gps-distance-indicator';
                        cellWrapper.appendChild(distDiv);
                    }
                    const distKmText = rd.distance.toFixed(1);
                    const renderSig = distKmText + '|' + (isClosest ? '1' : '0') + '|' + (isAccurate ? '1' : '0');
                    if (distDiv.dataset.renderSig !== renderSig) {
                        distDiv.dataset.renderSig = renderSig;
                        distDiv.className = 'gps-distance-indicator' + (isClosest ? ' closest' : '');
                        distDiv.style.color = distColor;
                        const extraText = (isClosest && !isAccurate) ? accuracyText : '';
                        distDiv.innerHTML = 
                            '\x3Cspan class="gps-dist-pill" style="background: ' + distBg + '; border: ' + distBorder + '; font-weight: ' + (isClosest ? '800' : '600') + ';"\x3E' +
                                '\x3Cspan class="material-symbols-outlined icon-sm" style="font-size: 0.95rem;"\x3Enear_me\x3C/span\x3E ~' + distKmText + ' km' +
                            '\x3C/span\x3E' + extraText;
                    }
                }
            });

            if (minDistance <= 0.85) {
                // ==========================================
                // TRYB STACJA: Pociąg w obrębie stacji (<= 850m)
                // ==========================================
                if (typeof window.dismissStationApproachToast === 'function') {
                    window.dismissStationApproachToast();
                }
                const closestRow = currentRows[closestRowIndex];
                const closestObj = rowDistances[closestMatchedPos];
                const stationName = closestObj ? closestObj.name : '';

                // Jeśli był wcześniej wskaźnik szlaku (moving row), usuwamy go
                document.querySelectorAll('.train-moving-row').forEach(el => el.remove());

                // Usuń podświetlenie z innych stacji (jeśli zmieniła się stacja)
                currentRows.forEach((r, idx) => {
                    if (idx !== closestRowIndex) {
                        r.classList.remove('active-station-row', 'station-with-train');
                    }
                });

                closestRow.classList.add('active-station-row', 'station-with-train');

                const existingStandingTr = document.querySelector('.station-standing-train-row');
                const isStandingAlreadyHere = existingStandingTr && (closestRow.nextElementSibling === existingStandingTr);

                if (isStandingAlreadyHere) {
                    // Stacja się nie zmieniła: aktualizujemy TYLKO tekst plakietki bez przerysowywania SVG i tła
                    const badge = existingStandingTr.querySelector('.station-standing-badge');
                    if (badge) {
                        badge.className = 'station-standing-badge ' + (isAccurate ? 'gps-active' : 'gps-approx');
                        badge.innerHTML = 
                            '\x3Cspan class="material-symbols-outlined icon-sm" style="animation: train-pulse 1.5s infinite;"\x3Emy_location\x3C/span\x3E ' +
                            (isAccurate ? 'Twoja lokalizacja (GPS Satelity): ' : 'Lokalizacja przybliżona: ') +
                            'Pociąg w obrębie stacji ' + escapeHTML(stationName) + ' (~' + minDistance.toFixed(1) + ' km)';
                    }
                } else {
                    // Usuń ewentualny stary wiersz postoju
                    if (existingStandingTr) existingStandingTr.remove();

                    const standingTr = document.createElement('tr');
                    standingTr.className = 'station-standing-train-row active-station-row';
                    standingTr.innerHTML = 
                        '\x3Ctd colspan="3" style="padding: 0; border: none; background: transparent;"\x3E' +
                            '\x3Cdiv class="station-standing-box"\x3E' +
                                '\x3Cdiv class="station-standing-badge ' + (isAccurate ? 'gps-active' : 'gps-approx') + '"\x3E' +
                                    '\x3Cspan class="material-symbols-outlined icon-sm" style="animation: train-pulse 1.5s infinite;"\x3Emy_location\x3C/span\x3E ' +
                                    (isAccurate ? 'Twoja lokalizacja (GPS Satelity): ' : 'Lokalizacja przybliżona: ') +
                                    'Pociąg w obrębie stacji ' + escapeHTML(stationName) + ' (~' + minDistance.toFixed(1) + ' km)' +
                                '\x3C/div\x3E' +
                                '\x3Cdiv class="table-train-container standing-station-container"\x3E' +
                                    (typeof window.getStandingTrainIndicatorHTML === 'function' ? window.getStandingTrainIndicatorHTML(5, stationName) : '') +
                                '\x3C/div\x3E' +
                            '\x3C/div\x3E' +
                        '\x3C/td\x3E';

                    closestRow.parentNode.insertBefore(standingTr, closestRow.nextSibling);
                }

                if (shouldCenter) {
                    window.centerOnElement(closestRow);
                }
            } else if (rowDistances.length >= 2) {
                // ==========================================
                // TRYB SZLAK: Pociąg jedzie pomiędzy stacjami
                // ==========================================
                // Usuń podświetlenie stacji i stary wiersz postoju
                document.querySelectorAll('.station-standing-train-row').forEach(el => el.remove());
                document.querySelectorAll('.train-route-table tr.active-station-row').forEach(el => {
                    el.classList.remove('active-station-row', 'station-with-train');
                });

                let bestSegIdx = 0;
                let bestScore = Infinity;

                for (let k = 0; k < rowDistances.length - 1; k++) {
                    const A = rowDistances[k];
                    const B = rowDistances[k + 1];

                    const Ax = (A.lng - userLng) * KM_PER_DEG * cosLat;
                    const Ay = (A.lat - userLat) * KM_PER_DEG;
                    const Bx = (B.lng - userLng) * KM_PER_DEG * cosLat;
                    const By = (B.lat - userLat) * KM_PER_DEG;

                    const Vx = Bx - Ax;
                    const Vy = By - Ay;
                    const L2 = Vx * Vx + Vy * Vy;
                    const L = Math.sqrt(L2);

                    const t = L2 > 0.0001 ? (((-Ax) * Vx + (-Ay) * Vy) / L2) : 0;
                    const tc = Math.max(0, Math.min(1, t));
                    const Qx = Ax + tc * Vx;
                    const Qy = Ay + tc * Vy;
                    const dPerp = Math.sqrt(Qx * Qx + Qy * Qy);

                    const dAB = getDistance(A.lat, A.lng, B.lat, B.lng);
                    const dEllipse = Math.max(0, A.distance + B.distance - dAB);
                    const dLongOut = t < 0 ? (-t * L) : (t > 1 ? ((t - 1) * L) : 0);

                    let headingPenalty = 0;
                    if (moveUx !== null && moveUy !== null) {
                        const distB = Math.sqrt(Bx * Bx + By * By);
                        const distA = Math.sqrt(Ax * Ax + Ay * Ay);
                        if (distB > 0.1) {
                            const cosToB = (moveUx * Bx + moveUy * By) / distB;
                            const cosFromA = distA > 0.1 ? ((moveUx * (-Ax) + moveUy * (-Ay)) / distA) : 0;
                            if (B.distance < 3.5 && cosToB > 0.3) headingPenalty -= 1.5 * cosToB;
                            if (A.distance < 3.5 && cosFromA < -0.3) headingPenalty += 2.0 * (-cosFromA);
                        }
                    } else if (A.distance < 1.8 && k === closestMatchedPos) {
                        headingPenalty += 0.9;
                    }

                    const score = dPerp + 0.75 * dEllipse + 1.25 * dLongOut + headingPenalty;
                    if (score < bestScore) {
                        bestScore = score;
                        bestSegIdx = k;
                    }
                }

                const segStart = rowDistances[bestSegIdx];
                const segEnd = rowDistances[bestSegIdx + 1];
                const insertBeforeIndex = segEnd.index;
                const targetRow = rowDistances.find(r => r.index === insertBeforeIndex)?.row || currentRows[closestRowIndex];

                // --- POWIADOMIENIE Z DŹWIĘKIEM PRZED STACJĄ DOCELOWĄ ---
                // Na 5 km przed stacją lub 50% dystansu między stacjami jeśli są bliżej siebie
                const distBetweenStations = getDistance(segStart.lat, segStart.lng, segEnd.lat, segEnd.lng);
                const approachThresholdKm = Math.min(5.0, distBetweenStations * 0.5);
                if (segEnd.distance <= approachThresholdKm && segEnd.distance > 0.85) {
                    window.triggerStationApproachAlert(segEnd.name, segEnd.distance);
                } else if (segEnd.distance <= 0.85) {
                    if (typeof window.dismissStationApproachToast === 'function') {
                        window.dismissStationApproachToast();
                    }
                }

                // Etykiety odległości: od stacji odjazdu i do stacji docelowej
                const segmentDistancesHtml = 
                    '\x3Cdiv class="train-segment-distances"\x3E' +
                        '\x3Cdiv class="train-segment-pill origin"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm train-segment-pill-icon origin-icon"\x3Etrip_origin\x3C/span\x3E' +
                            '\x3Cspan class="train-segment-pill-text"\x3E' +
                                '\x3Cspan class="nowrap-token"\x3EOdjechano z:\x3C/span\x3E ' +
                                '\x3Cstrong style="color:var(--text);"\x3E' + escapeHTML(segStart.name) + '\x3C/strong\x3E ' +
                                '\x3Cspan class="nowrap-token"\x3E(~' + segStart.distance.toFixed(1) + ' km temu)\x3C/span\x3E' +
                            '\x3C/span\x3E' +
                        '\x3C/div\x3E' +
                        '\x3Cdiv class="train-segment-pill destination"\x3E' +
                            '\x3Cspan class="material-symbols-outlined icon-sm train-segment-pill-icon dest-icon"\x3Elocation_on\x3C/span\x3E' +
                            '\x3Cspan class="train-segment-pill-text"\x3E' +
                                '\x3Cspan class="nowrap-token"\x3EDo stacji:\x3C/span\x3E ' +
                                '\x3Cstrong style="color:var(--primary);"\x3E' + escapeHTML(segEnd.name) + '\x3C/strong\x3E ' +
                                '\x3Cspan class="nowrap-token"\x3E(pozostało ~' + segEnd.distance.toFixed(1) + ' km)\x3C/span\x3E' +
                            '\x3C/span\x3E' +
                        '\x3C/div\x3E' +
                    '\x3C/div\x3E';

                const segmentLabel = 'Szlak: ' + escapeHTML(segStart.name) + ' \x3Cspan class="material-symbols-outlined icon-sm" style="font-size:0.95rem; vertical-align:middle;"\x3Earrow_forward\x3C/span\x3E ' + escapeHTML(segEnd.name);
                const segmentSubHtml = '\x3Cdiv class="segment-sub-title" style="font-size: 0.8rem; font-weight: 600; color: var(--text); opacity: 0.9; margin-bottom: 4px; text-align: center; z-index: 20;"\x3E' + segmentLabel + '\x3C/div\x3E';

                const existingMovingTr = document.querySelector('.train-moving-row');
                const isMovingAlreadyHere = existingMovingTr && (targetRow.previousElementSibling === existingMovingTr);

                if (isMovingAlreadyHere) {
                    // Szlak nie zmienił pozycji: uaktualniamy TYLKO etykiety tekstowe i dystanse bez restartowania animacji CSS pociągu i torów!
                    const headerEl = existingMovingTr.querySelector('.moving-loc-header');
                    if (headerEl) {
                        headerEl.style.color = color;
                        headerEl.innerHTML = 
                            '\x3Cspan class="material-symbols-outlined icon-sm" style="animation: train-pulse 1.5s infinite;"\x3Emy_location\x3C/span\x3E ' +
                            (isAccurate ? 'Twoja lokalizacja (GPS Satelity)' : 'Twoja lokalizacja (Przybliżona sieć)');
                    }
                    const subTitleEl = existingMovingTr.querySelector('.segment-sub-title');
                    if (subTitleEl) subTitleEl.innerHTML = segmentLabel;

                    let distBox = existingMovingTr.querySelector('.train-segment-distances-wrapper');
                    if (distBox) distBox.innerHTML = segmentDistancesHtml;
                } else {
                    // Usuń ewentualny stary wiersz w innym miejscu
                    if (existingMovingTr) existingMovingTr.remove();

                    const indicatorTr = document.createElement('tr');
                    indicatorTr.className = 'train-moving-row';
                    indicatorTr.innerHTML = 
                        '\x3Ctd colspan="100%" style="padding: 0; border: none;"\x3E' +
                            '\x3Cdiv style="background: ' + bgColor + '; display: flex; flex-direction: column; padding: 10px 0; overflow: hidden; position: relative; border-radius: 8px;"\x3E' +
                                '\x3Cdiv class="moving-loc-header" style="font-size: 0.9rem; font-weight: bold; color: ' + color + '; margin-bottom: 2px; text-align: center; z-index: 20; display: flex; align-items: center; justify-content: center; gap: 6px;"\x3E' +
                                    '\x3Cspan class="material-symbols-outlined icon-sm" style="animation: train-pulse 1.5s infinite;"\x3Emy_location\x3C/span\x3E ' +
                                    (isAccurate ? 'Twoja lokalizacja (GPS Satelity)' : 'Twoja lokalizacja (Przybliżona sieć)') +
                                '\x3C/div\x3E' +
                                segmentSubHtml +
                                '\x3Cdiv class="train-segment-distances-wrapper"\x3E' +
                                    segmentDistancesHtml +
                                '\x3C/div\x3E' +
                                '\x3Cdiv class="table-train-container"\x3E' +
                                    (typeof window.getTrainIndicatorHTML === 'function' ? window.getTrainIndicatorHTML(5) : '') +
                                '\x3C/div\x3E' +
                            '\x3C/div\x3E' +
                        '\x3C/td\x3E';
                    
                    targetRow.parentNode.insertBefore(indicatorTr, targetRow);
                }

                if (shouldCenter) {
                    const rowToCenter = document.querySelector('.train-moving-row') || targetRow;
                    window.centerOnElement(rowToCenter);
                }
            }

        } catch (e) {
            if (!silent) alert("Błąd kalkulacji GPS: " + e.message);
        }
        if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
    };

    // 1. W natywnej APK (Android) priorytetowo uruchamiamy usługę pierwszoplanową AkbTrackingService
    //    oraz natywny LocationManager (eliminuje utratę uprawnień WebView po powrocie z history.html).
    let hasCentered = silent;
    if (window.AkbNative && window.AkbNative.isNative && typeof window.AkbNative.startBackgroundTracking === 'function') {
        try {
            try { sessionStorage.setItem('AKB_NATIVE_GPS_ACTIVE', '1'); } catch (e) {}

            const activeDutyForGps = window.getActiveDuty();
            const currentTrainNumStr = String(window._currentActiveTrainNumber || window.lastSearchedTrainNum || '').trim();
            const isDutyActiveForThisTrain = Boolean(activeDutyForGps && String(activeDutyForGps.trainNum) === currentTrainNumStr);

            const nativeStops = [];
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                if (row.classList.contains('border-crossing-row') || row.classList.contains('zaklad-start-row') || row.classList.contains('zaklad-crossing-row')) continue;
                const rowStIdxRaw = row.getAttribute('data-stacja-idx');
                const rowStIdx = (rowStIdxRaw !== null && rowStIdxRaw !== '') ? parseInt(rowStIdxRaw, 10) : -1;
                if (isDutyActiveForThisTrain && rowStIdx !== -1 && (rowStIdx < activeDutyForGps.fromIdx || rowStIdx > activeDutyForGps.toIdx)) {
                    continue;
                }
                const attrStName = row.getAttribute('data-stacja-nazwa');
                let stName = attrStName ? attrStName.trim().toUpperCase() : '';
                if (!stName) {
                    const cell = row.querySelector('td:first-child');
                    if (!cell) continue;
                    const clickable = cell.querySelector('.station-clickable');
                    stName = ((clickable ? clickable.textContent : cell.textContent) || '').trim().toUpperCase();
                }
                if (!stName) continue;
                const stObj = window.findStationInDictFast(stName, null);
                if (!stObj) continue;
                let stLat = null;
                let stLng = null;
                if (stObj.lokalizacja_gps) {
                    stLat = stObj.lokalizacja_gps.latitude !== undefined ? stObj.lokalizacja_gps.latitude : stObj.lokalizacja_gps._lat;
                    stLng = stObj.lokalizacja_gps.longitude !== undefined ? stObj.lokalizacja_gps.longitude : stObj.lokalizacja_gps._long;
                } else if (stObj.lat !== undefined && stObj.lng !== undefined) {
                    stLat = stObj.lat;
                    stLng = stObj.lng;
                }
                if (typeof stLat === 'number' && typeof stLng === 'number' && !isNaN(stLat) && !isNaN(stLng)) {
                    const platEl = row.querySelector('.station-platform-tag');
                    const platRaw = platEl ? String(platEl.textContent || '').trim() : '';
                    const radioEl = row.querySelector('.station-radio-tag');
                    let radioRaw = radioEl ? String(radioEl.textContent || '').replace(/[()]/g, '').trim() : '';
                    if (!radioRaw && stObj) {
                        radioRaw = String(stObj.kanal_glowny || stObj.kanaly_radiowe || stObj.radio || '').split(',')[0].trim();
                    }
                    const gsmREl = row.querySelector('.station-gsmr-tag');
                    const hasGsmR = Boolean(gsmREl || (stObj && (stObj.gsm_r === 1 || stObj.gsm_r === '1' || stObj.gsm_r === true)));
                    const planTimeStr = String(row.getAttribute('data-plan-arr') || row.getAttribute('data-plan-dep') || '').trim();
                    const delayArrEl = row.querySelector('.st-live-delay-arr');
                    const delayDepEl = row.querySelector('.st-live-delay-dep');
                    let delayRaw = String((delayArrEl && delayArrEl.textContent) || (delayDepEl && delayDepEl.textContent) || '').trim();
                    if (delayRaw && delayRaw.length > 10) delayRaw = delayRaw.slice(0, 10);
                    nativeStops.push({
                        name: stName,
                        lat: stLat,
                        lng: stLng,
                        platform: platRaw,
                        radio: radioRaw,
                        gsmR: hasGsmR,
                        planTime: planTimeStr,
                        delay: delayRaw
                    });
                }
            }

            const titleEl = document.querySelector('.sticky-train-title-text') || document.querySelector('.train-main-title-text');
            const trainKey = isDutyActiveForThisTrain ? activeDutyForGps.trainKey : (currentTrainNumStr || 'TRAIN');
            const trainLabel = (titleEl && titleEl.innerText && titleEl.innerText.trim())
                ? titleEl.innerText.trim()
                : ('Pociąg ' + currentTrainNumStr);
            const opDateStr = (isDutyActiveForThisTrain && activeDutyForGps.operatingDate)
                ? activeDutyForGps.operatingDate
                : getLocalYYYYMMDD((window._currentTrainBestMatch && window._currentTrainBestMatch.originDateObj instanceof Date) ? window._currentTrainBestMatch.originDateObj : new Date());

            if (typeof window.AkbNative.setBackgroundTrackingCallbacks === 'function') {
                await window.AkbNative.setBackgroundTrackingCallbacks({
                    onLocation: function(data) {
                        if (window.activeTrackingMode !== 'gps' || !document.querySelector('.train-route-table')) return;
                        if (!data || typeof data.latitude !== 'number' || typeof data.longitude !== 'number') return;
                        if (typeof window.touchSearchActivity === 'function') window.touchSearchActivity('train');
                        const syntheticPos = {
                            coords: {
                                latitude: data.latitude,
                                longitude: data.longitude,
                                accuracy: typeof data.accuracy === 'number' ? data.accuracy : 25,
                                speed: typeof data.speed === 'number' ? data.speed : null,
                                heading: typeof data.heading === 'number' ? data.heading : null
                            },
                            timestamp: typeof data.timestamp === 'number' ? data.timestamp : Date.now()
                        };
                        processPosition(syntheticPos, Boolean(data.isAccurate), !hasCentered);
                        hasCentered = true;
                        if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
                    },
                    onStationAlert: function(data) {
                        if (!data || !data.stationName) return;
                        if (data.alertKey && window._stationApproachAlertsFired) {
                            window._stationApproachAlertsFired.add(String(data.alertKey));
                        }
                        if (typeof window.showStationApproachToast === 'function') {
                            window.showStationApproachToast(data.stationName, typeof data.distanceKm === 'number' ? data.distanceKm : 4.0);
                        }
                    },
                    onStationArrival: function(data) {
                        if (!data || !data.stationName) return;
                        if (typeof window.dismissStationApproachToast === 'function') {
                            window.dismissStationApproachToast();
                        }
                        const meters = (typeof data.distanceKm === 'number' && !isNaN(data.distanceKm))
                            ? Math.max(0, Math.round(data.distanceKm * 1000))
                            : 300;
                        if (window.AkbNative && typeof window.AkbNative.showToast === 'function') {
                            window.AkbNative.showToast('Wjazd na stację: ' + data.stationName + ' (~' + meters + ' m)', 4000);
                        }
                    },
                    onDutyCompleted: function(data) {
                        if (window.StacjaBetaLog) {
                            window.StacjaBetaLog.log('info', 'duty', 'duty_completed_ui', {
                                reason: data && data.reason ? String(data.reason) : 'unknown',
                                to: data && data.toStation ? String(data.toStation) : ''
                            });
                            window.StacjaBetaLog.flush('duty_completed', true);
                        }
                        if (typeof window.handleDutyAutoCompleted === 'function') {
                            window.handleDutyAutoCompleted(data && data.reason, data && data.toStation);
                        }
                    },
                    onStopped: function() {
                        try { sessionStorage.removeItem('AKB_NATIVE_GPS_ACTIVE'); } catch (e) {}
                        if (window.activeTrackingMode === 'gps') {
                            window.stopTrainTracking();
                        }
                    },
                    onQueueChanged: function(data) {
                        if (data && typeof data.queueJson === 'string') {
                            try {
                                const arr = JSON.parse(data.queueJson);
                                if (Array.isArray(arr)) window.saveDutyQueueLocal(arr);
                            } catch (e) {}
                        }
                        if (data && typeof data.nextWakeAtMs === 'number') {
                            window._dutyQueueNextWakeAtMs = data.nextWakeAtMs;
                        }
                        if (typeof window.renderDutyQueuePanel === 'function') {
                            window.renderDutyQueuePanel();
                        }
                    },
                    onDutyAutoStarted: function(data) {
                        if (data && typeof data.dutyJson === 'string') {
                            try {
                                const autoDuty = JSON.parse(data.dutyJson);
                                if (autoDuty && autoDuty.trainNumber && typeof window.activateDutyFromQueueItem === 'function') {
                                    window.activateDutyFromQueueItem(autoDuty, false);
                                }
                            } catch (e) {}
                        }
                    }
                });
            }

            const started = await window.AkbNative.startBackgroundTracking({
                trainLabel: trainLabel,
                trainKey: trainKey,
                trainNumber: currentTrainNumStr,
                operatingDate: opDateStr,
                fromStation: isDutyActiveForThisTrain ? activeDutyForGps.fromStation : (nativeStops[0] ? nativeStops[0].name : ''),
                toStation: isDutyActiveForThisTrain ? activeDutyForGps.toStation : (nativeStops.length > 0 ? nativeStops[nativeStops.length - 1].name : ''),
                toStationIsTerminal: isDutyActiveForThisTrain ? Boolean(activeDutyForGps.toStationIsTerminal) : true,
                toStationPlannedArrivalMs: isDutyActiveForThisTrain ? (activeDutyForGps.toStationPlannedArrivalMs || 0) : 0,
                stops: nativeStops,
                alertsEnabled: window.isStationApproachAlertsEnabled(),
                ttsEnabled: (typeof window.AkbNative.isTtsEnabled === 'function') ? window.AkbNative.isTtsEnabled() : true,
                criticalMode: (typeof window.AkbNative.isCriticalModeEnabled === 'function') ? window.AkbNative.isCriticalModeEnabled() : true
            });
            if (window.StacjaBetaLog && typeof window.StacjaBetaLog.setActiveTrainNumber === 'function') {
                window.StacjaBetaLog.setActiveTrainNumber(currentTrainNumStr);
            }
            if (started && isDutyActiveForThisTrain && typeof window.renderActiveDutyBanner === 'function') {
                window.renderActiveDutyBanner(activeDutyForGps);
            }

            if (started) {
                // Natychmiastowy odczyt początkowy przez natywny LocationManager (bez czekania na kolejny cykl GPS)
                if (typeof window.AkbNative.getNativeCurrentPosition === 'function') {
                    window.AkbNative.getNativeCurrentPosition({
                        enableHighAccuracy: true,
                        timeoutMs: 9000,
                        maximumAgeMs: 20000
                    }).then((nativePos) => {
                        if (window.activeTrackingMode !== 'gps' || !document.querySelector('.train-route-table')) return;
                        if (nativePos) {
                            processPosition(nativePos, nativePos.isAccurate, !hasCentered);
                            hasCentered = true;
                            if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
                            return;
                        }
                        return window.AkbNative.getNativeCurrentPosition({
                            enableHighAccuracy: false,
                            timeoutMs: 8000,
                            maximumAgeMs: 90000
                        }).then((fallbackPos) => {
                            if (window.activeTrackingMode !== 'gps' || !document.querySelector('.train-route-table')) return;
                            if (fallbackPos) {
                                processPosition(fallbackPos, false, !hasCentered);
                                hasCentered = true;
                            } else if (!silent && !hasCentered) {
                                alert("Błąd lokalizacji: Nie udało się jeszcze ustalić pozycji GPS ani sieciowej. Usługa śledzenia pracuje nadal w tle — spróbuj podejść bliżej okna pociągu.");
                            }
                            if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
                        });
                    }).catch(() => {
                        if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
                    });
                } else if (!silent && btn) {
                    btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
                }

                if (!silent && !localStorage.getItem('AKB_APK_BATTERY_HINT_SHOWN') && typeof window.AkbNative.isIgnoringBatteryOptimizations === 'function') {
                    window.AkbNative.isIgnoringBatteryOptimizations().then((ignoring) => {
                        if (!ignoring) {
                            localStorage.setItem('AKB_APK_BATTERY_HINT_SHOWN', '1');
                            window.AkbNative.showToast('Wskazówka: w Menu możesz wyłączyć ograniczenia baterii dla pewnego GPS w tle.', 4200);
                        }
                    }).catch(() => {});
                }
                return;
            }
        } catch (nativeTrackErr) {
            console.warn('[AKB] Błąd uruchamiania natywnego śledzenia w tle, przełączam na fallback WebView:', nativeTrackErr);
        }
    }

    // 2. Fallback WebView / PWA: natychmiastowy odczyt GPS + watchPosition + interwał 8s
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            processPosition(pos, true, !hasCentered);
            hasCentered = true;
            if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
        }, 
        (error1) => {
            console.warn("Dokładny GPS niedostępny dla locateTrainByGPS (kod: " + error1.code + "), przełączam na sieć...", error1);
            navigator.geolocation.getCurrentPosition(
                (pos) => {
                    processPosition(pos, false, !hasCentered);
                    hasCentered = true;
                    if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
                }, 
                (error2) => {
                    if (!silent) {
                        alert("Błąd lokalizacji: Nie udało się ustalić pozycji ani przez satelity GPS, ani przez sieć komórkową (BTS). Spróbuj podejść bliżej okna pociągu.");
                    }
                    if (!silent && btn) btn.innerHTML = '\x3Cspan class="material-symbols-outlined"\x3Emy_location\x3C/span\x3E';
                },
                { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 } 
            );
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 } 
    );

    if (window._trainGpsWatchId !== null && window._trainGpsWatchId !== undefined) {
        try { navigator.geolocation.clearWatch(window._trainGpsWatchId); } catch (e) {}
        window._trainGpsWatchId = null;
    }
    try {
        window._trainGpsWatchId = navigator.geolocation.watchPosition(
            (pos) => {
                if (window.activeTrackingMode === 'gps' && document.querySelector('.train-route-table')) {
                    processPosition(pos, true, false);
                }
            },
            (err) => console.warn("WatchPosition ostrzeżenie:", err),
            { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 }
        );
    } catch (e) {
        console.warn("Błąd uruchomienia watchPosition:", e);
    }

    if (window._trainGpsPollInterval) clearInterval(window._trainGpsPollInterval);
    window._trainGpsPollInterval = setInterval(() => {
        if (window.activeTrackingMode === 'gps' && document.querySelector('.train-route-table')) {
            navigator.geolocation.getCurrentPosition(
                (pos) => processPosition(pos, true, false),
                null,
                { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
            );
        } else {
            clearInterval(window._trainGpsPollInterval);
            window._trainGpsPollInterval = null;
        }
    }, 8000);
};

window.resumeNativeTrackingIfActive = async () => {
    if (!window.AkbNative || !window.AkbNative.isNative || typeof window.AkbNative.getTrackingState !== 'function') return;
    if (window.activeTrackingMode === 'gps') return;
    if (!document.querySelector('.train-route-table')) return;
    if (window._resumingNativeTracking) return;
    window._resumingNativeTracking = true;
    try {
        const st = await window.AkbNative.getTrackingState();
        const activeDutyCheck = (typeof window.getActiveDuty === 'function') ? window.getActiveDuty() : null;
        if (st && st.lastCompletedDutyKey && activeDutyCheck && st.lastCompletedDutyKey === activeDutyCheck.trainKey && !st.running) {
            if (typeof window.handleDutyAutoCompleted === 'function') {
                window.handleDutyAutoCompleted(
                    st.lastCompletedDutyReason || 'hybrid_gps_plk',
                    st.lastCompletedDutyToStation || st.lastCompletedDutyStation || activeDutyCheck.toStation
                );
            }
            return;
        }
        if (!st || !st.running) {
            try { sessionStorage.removeItem('AKB_NATIVE_GPS_ACTIVE'); } catch (e) {}
            return;
        }
        const currentTrainKey = String(window._currentActiveTrainNumber || window.lastSearchedTrainNum || '').trim();
        const activeDuty = (typeof window.getActiveDuty === 'function') ? window.getActiveDuty() : null;
        const expectedDutyKey = (activeDuty && String(activeDuty.trainNum || '').trim() === currentTrainKey)
            ? String(activeDuty.trainKey || '').trim()
            : '';
        const activeServiceKey = String(st.trainKey || '').trim();
        if (activeServiceKey && currentTrainKey && activeServiceKey !== currentTrainKey && (!expectedDutyKey || activeServiceKey !== expectedDutyKey)) {
            return;
        }
        if (window.activeTrackingMode !== 'gps' && document.querySelector('.train-route-table')) {
            await window.locateTrainByGPS(true);
        }
    } catch (err) {
        console.warn('[AKB] Błąd przywracania natywnego śledzenia GPS:', err);
    } finally {
        window._resumingNativeTracking = false;
    }
};

window.startActualTrainGpsTracking = window.locateTrainByGPS;

// Odświeżanie GPS po wybudzeniu PWA jest obsługiwane centralnie w window.handlePwaWakeUp()

const getDistanceFromLatLonInKm = getDistance;

let deferredPrompt = null;
const PWA_SHEET_SNOOZE_KEY = 'AKB_PWA_SHEET_SNOOZE_UNTIL';
const PWA_SHEET_SNOOZE_MS = 24 * 60 * 60 * 1000;
window._pwaSheetScheduledTimer = null;

function getPwaEnvironment() {
    const ua = navigator.userAgent || '';
    const params = new URLSearchParams(window.location.search || '');
    const previewMode = (params.get('previewPwa') || '').toLowerCase();
    const isPreview = Boolean(previewMode);
    const isStandalone = !isPreview && Boolean(
        (window.AkbNative && window.AkbNative.isNative) ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        window.navigator.standalone === true ||
        (document.referrer && document.referrer.indexOf('android-app://') !== -1)
    );
    const isIOS = (previewMode === 'ios') || (/iPad|iPhone|iPod/.test(ua) && !window.MSStream) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = (previewMode === 'android') || /Android/i.test(ua);
    const isMobile = isPreview || isIOS || isAndroid || /Mobile|Tablet/i.test(ua);
    const isInAppBrowser = (previewMode === 'webview') || /FBAN|FBAV|Instagram|WhatsApp|Line\/|Twitter|LinkedInApp|Snapchat|MicroMessenger|; wv\)/i.test(ua);
    const isIOSChrome = isIOS && /CriOS/i.test(ua);
    const isIOSFirefox = isIOS && /FxiOS/i.test(ua);
    return {
        isStandalone,
        isIOS,
        isAndroid,
        isMobile,
        isInAppBrowser,
        isIOSChrome,
        isIOSFirefox,
        canNativePrompt: Boolean(deferredPrompt) || previewMode === '1' || previewMode === 'native' || previewMode === 'sheet',
        previewMode
    };
}

window.syncPwaInstallUi = function() {
    const env = getPwaEnvironment();
    const banner = document.getElementById('pwaInstallBanner');
    const menuWrap = document.getElementById('pwaMenuInstallWrap');
    const shouldShow = !env.isStandalone && (env.isMobile || env.canNativePrompt);

    if (banner) {
        banner.style.display = shouldShow ? 'block' : 'none';
        if (shouldShow) {
            const kickerEl = document.getElementById('pwaBannerKicker');
            const titleEl = document.getElementById('pwaBannerTitle');
            const textEl = document.getElementById('pwaBannerText');
            const iconEl = document.getElementById('pwaBannerIcon');
            const ctaLabelEl = document.getElementById('pwaBannerCtaLabel');
            const ctaIconEl = document.getElementById('pwaBannerCtaIcon');

            if (env.isInAppBrowser) {
                if (kickerEl) kickerEl.textContent = 'PRZEGLĄDARKA W KOMUNIKATORZE';
                if (titleEl) titleEl.textContent = 'Otwórz w przeglądarce i zainstaluj';
                if (textEl) textEl.textContent = 'Aby aplikacja działała OFFLINE w pociągu, otwórz ją w Chrome lub Safari.';
                if (iconEl) iconEl.textContent = 'open_in_browser';
                if (ctaLabelEl) ctaLabelEl.textContent = 'Jak to zrobić';
                if (ctaIconEl) ctaIconEl.textContent = 'arrow_forward';
            } else if (env.canNativePrompt) {
                if (kickerEl) kickerEl.textContent = 'TRYB PRZEGLĄDARKI • BRAK PEŁNEGO OFFLINE';
                if (titleEl) titleEl.textContent = 'Zainstaluj aplikację na telefonie';
                if (textEl) textEl.textContent = 'Działaj bez zasięgu w pociągu i nie trać wybranej sekcji ani ulubionych.';
                if (iconEl) iconEl.textContent = 'install_mobile';
                if (ctaLabelEl) ctaLabelEl.textContent = 'Zainstaluj';
                if (ctaIconEl) ctaIconEl.textContent = 'download';
            } else if (env.isIOS) {
                if (kickerEl) kickerEl.textContent = 'IPHONE / IPAD • TRYB PRZEGLĄDARKI';
                if (titleEl) titleEl.textContent = 'Zainstaluj na ekranie głównym (OFFLINE)';
                if (textEl) textEl.textContent = 'Safari czyści pamięć przeglądarki. Dodaj ikonę, aby zachować bazy bez zasięgu.';
                if (iconEl) iconEl.textContent = 'install_mobile';
                if (ctaLabelEl) ctaLabelEl.textContent = 'Instrukcja';
                if (ctaIconEl) ctaIconEl.textContent = 'arrow_forward';
            } else {
                if (kickerEl) kickerEl.textContent = 'TRYB PRZEGLĄDARKI • BRAK PEŁNEGO OFFLINE';
                if (titleEl) titleEl.textContent = 'Dodaj aplikację na ekran główny';
                if (textEl) textEl.textContent = 'Zainstaluj ikonę na pulpicie telefonu, aby bazy i sekcja działały OFFLINE.';
                if (iconEl) iconEl.textContent = 'install_mobile';
                if (ctaLabelEl) ctaLabelEl.textContent = 'Instrukcja';
                if (ctaIconEl) ctaIconEl.textContent = 'arrow_forward';
            }
        }
    }

    if (menuWrap) {
        menuWrap.style.display = shouldShow ? 'block' : 'none';
    }

    const sheet = document.getElementById('pwaInstallSheet');
    if (sheet && sheet.classList.contains('active')) {
        if (env.isStandalone) {
            window.closePwaInstallSheet(false);
        } else {
            window.renderPwaSheetContent();
        }
    }
};

window.renderPwaSheetContent = function() {
    const bodyEl = document.getElementById('pwaSheetDynamicBody');
    const badgeEl = document.getElementById('pwaSheetBadge');
    const titleEl = document.getElementById('pwaSheetTitle');
    if (!bodyEl) return;

    const env = getPwaEnvironment();

    if (env.canNativePrompt) {
        if (badgeEl) badgeEl.textContent = 'SZYBKA INSTALACJA (1 KLIK)';
        if (titleEl) titleEl.textContent = 'Zainstaluj Asystenta Kas na telefonie';
        bodyEl.innerHTML =
            '\x3Cbutton type="button" class="pwa-sheet-primary-btn" onclick="window.triggerNativePwaInstall()"\x3E' +
                '\x3Cspan class="material-symbols-outlined" aria-hidden="true"\x3Edownload\x3C/span\x3E' +
                '\x3Cspan\x3EZainstaluj aplikację teraz\x3C/span\x3E' +
            '\x3C/button\x3E';
        return;
    }

    if (env.isInAppBrowser) {
        if (badgeEl) badgeEl.textContent = 'OTWARTE W KOMUNIKATORZE';
        if (titleEl) titleEl.textContent = 'Otwórz w Safari lub Chrome, aby zainstalować';
        bodyEl.innerHTML =
            '\x3Cdiv class="pwa-sheet-steps-box is-warning"\x3E' +
                '\x3Cp class="pwa-sheet-steps-title"\x3E\x3Cspan class="material-symbols-outlined" style="font-size:19px; color:var(--warning);"\x3Eopen_in_browser\x3C/span\x3E Jak przejść do pełnej przeglądarki:\x3C/p\x3E' +
                '\x3Col class="pwa-sheet-steps-list"\x3E' +
                    '\x3Cli\x3E\x3Cspan class="pwa-step-num"\x3E1\x3C/span\x3E\x3Cspan\x3EStuknij menu \x3Cstrong\x3E⋮\x3C/strong\x3E lub \x3Cstrong\x3E•••\x3C/strong\x3E (albo ikonę kompasu) w rogu ekranu.\x3C/span\x3E\x3C/li\x3E' +
                    '\x3Cli\x3E\x3Cspan class="pwa-step-num"\x3E2\x3C/span\x3E\x3Cspan\x3EWybierz \x3Cstrong\x3E„Otwórz w Chrome”\x3C/strong\x3E (Android) lub \x3Cstrong\x3E„Otwórz w Safari”\x3C/strong\x3E (iPhone), a potem dodaj aplikację na ekran główny.\x3C/span\x3E\x3C/li\x3E' +
                '\x3C/ol\x3E' +
            '\x3C/div\x3E';
        return;
    }

    if (env.isIOS) {
        if (badgeEl) badgeEl.textContent = 'INSTRUKCJA DLA IPHONE / IPAD';
        if (titleEl) titleEl.textContent = 'Dodaj do ekranu początkowego (3 kroki)';
        const shareLocationHint = env.isIOSChrome ? 'w prawym górnym rogu paska adresu' : 'na dolnym pasku Safari';
        const extraIosNote = env.isIOSFirefox
            ? '\x3Cp class="pwa-sheet-note"\x3EWskazówka: jeśli w Firefoxie brakuje opcji „Do ekranu początkowego”, otwórz ten adres w przeglądarce \x3Cstrong\x3ESafari\x3C/strong\x3E.\x3C/p\x3E'
            : '';
        bodyEl.innerHTML =
            '\x3Cdiv class="pwa-sheet-steps-box"\x3E' +
                '\x3Cp class="pwa-sheet-steps-title"\x3E\x3Cspan class="material-symbols-outlined" style="font-size:19px; color:var(--primary);"\x3Einstall_mobile\x3C/span\x3E Instalacja w 10 sekund:\x3C/p\x3E' +
                '\x3Col class="pwa-sheet-steps-list"\x3E' +
                    '\x3Cli\x3E\x3Cspan class="pwa-step-num"\x3E1\x3C/span\x3E\x3Cspan\x3EStuknij ikonę \x3Cstrong\x3EUdostępnij\x3C/strong\x3E \x3Cspan class="material-symbols-outlined pwa-step-icon-inline"\x3Eios_share\x3C/span\x3E (' + shareLocationHint + ').\x3C/span\x3E\x3C/li\x3E' +
                    '\x3Cli\x3E\x3Cspan class="pwa-step-num"\x3E2\x3C/span\x3E\x3Cspan\x3EPrzewiń listę w dół i wybierz \x3Cstrong\x3E„Do ekranu początkowego”\x3C/strong\x3E \x3Cspan class="material-symbols-outlined pwa-step-icon-inline"\x3Eadd_box\x3C/span\x3E.\x3C/span\x3E\x3C/li\x3E' +
                    '\x3Cli\x3E\x3Cspan class="pwa-step-num"\x3E3\x3C/span\x3E\x3Cspan\x3EPotwierdź przyciskiem \x3Cstrong\x3E„Dodaj”\x3C/strong\x3E w prawym górnym rogu — gotowe!\x3C/span\x3E\x3C/li\x3E' +
                '\x3C/ol\x3E' +
                extraIosNote +
            '\x3C/div\x3E';
        return;
    }

    if (badgeEl) badgeEl.textContent = 'INSTRUKCJA INSTALACJI';
    if (titleEl) titleEl.textContent = 'Dodaj aplikację na ekran główny (2 kroki)';
    bodyEl.innerHTML =
        '\x3Cdiv class="pwa-sheet-steps-box"\x3E' +
            '\x3Cp class="pwa-sheet-steps-title"\x3E\x3Cspan class="material-symbols-outlined" style="font-size:19px; color:var(--primary);"\x3Einstall_mobile\x3C/span\x3E Instalacja w menu przeglądarki:\x3C/p\x3E' +
            '\x3Col class="pwa-sheet-steps-list"\x3E' +
                '\x3Cli\x3E\x3Cspan class="pwa-step-num"\x3E1\x3C/span\x3E\x3Cspan\x3EStuknij menu przeglądarki \x3Cspan class="material-symbols-outlined pwa-step-icon-inline"\x3Emore_vert\x3C/span\x3E (\x3Cstrong\x3E⋮\x3C/strong\x3E) w rogu ekranu.\x3C/span\x3E\x3C/li\x3E' +
                '\x3Cli\x3E\x3Cspan class="pwa-step-num"\x3E2\x3C/span\x3E\x3Cspan\x3EWybierz \x3Cstrong\x3E„Zainstaluj aplikację”\x3C/strong\x3E lub \x3Cstrong\x3E„Dodaj do ekranu głównego”\x3C/strong\x3E \x3Cspan class="material-symbols-outlined pwa-step-icon-inline"\x3Eadd_to_home_screen\x3C/span\x3E i potwierdź.\x3C/span\x3E\x3C/li\x3E' +
            '\x3C/ol\x3E' +
        '\x3C/div\x3E';
};

window.openPwaInstallSheet = function() {
    const env = getPwaEnvironment();
    if (env.isStandalone) return;
    const sheet = document.getElementById('pwaInstallSheet');
    if (!sheet) return;
    window.renderPwaSheetContent();
    sheet.style.display = 'flex';
    setTimeout(() => {
        sheet.classList.add('active');
    }, 10);
};

window.closePwaInstallSheet = function(snooze24h) {
    const sheet = document.getElementById('pwaInstallSheet');
    if (sheet) {
        sheet.classList.remove('active');
        setTimeout(() => {
            if (!sheet.classList.contains('active')) sheet.style.display = 'none';
        }, 220);
    }
    if (snooze24h) {
        try {
            localStorage.setItem(PWA_SHEET_SNOOZE_KEY, String(Date.now() + PWA_SHEET_SNOOZE_MS));
        } catch (e) {}
    }
};

window.triggerNativePwaInstall = async function() {
    if (!deferredPrompt) {
        window.renderPwaSheetContent();
        return;
    }
    try {
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        deferredPrompt = null;
        if (outcome === 'accepted') {
            window.closePwaInstallSheet(false);
            const banner = document.getElementById('pwaInstallBanner');
            const menuWrap = document.getElementById('pwaMenuInstallWrap');
            if (banner) banner.style.display = 'none';
            if (menuWrap) menuWrap.style.display = 'none';
        } else {
            window.closePwaInstallSheet(true);
            window.syncPwaInstallUi();
        }
    } catch (e) {
        deferredPrompt = null;
        window.syncPwaInstallUi();
    }
};

window.handlePwaInstallClick = function(source) {
    if (source === 'menu') {
        const menuEl = document.getElementById('menuOverlay');
        if (menuEl) menuEl.classList.remove('active');
    }
    const env = getPwaEnvironment();
    if (env.isStandalone) return;
    if (deferredPrompt && (source === 'banner' || source === 'banner_btn' || source === 'menu')) {
        window.triggerNativePwaInstall();
        return;
    }
    window.openPwaInstallSheet();
};

function isAnyBlockingModalVisible() {
    const loader = document.getElementById('trainLoaderOverlay');
    if (loader && loader.style.display !== 'none' && window.getComputedStyle(loader).display !== 'none') return true;
    const blockingIds = ['telemetryModal', 'sectionModal', 'menuOverlay', 'reportModal', 'radioReportModal', 'troubleModal', 'pwaInstallSheet'];
    for (let i = 0; i < blockingIds.length; i++) {
        const el = document.getElementById(blockingIds[i]);
        if (el && el.classList.contains('active')) return true;
    }
    return false;
}

window.schedulePwaInstallSheet = function(delayMs) {
    const env = getPwaEnvironment();
    if (env.isStandalone || !window._appBooted) return;
    if (!env.isMobile && !env.canNativePrompt) return;

    try {
        const snoozeUntil = parseInt(localStorage.getItem(PWA_SHEET_SNOOZE_KEY) || '0', 10);
        if (!isNaN(snoozeUntil) && Date.now() < snoozeUntil) return;
    } catch (e) {}

    if (window._pwaSheetScheduledTimer) {
        clearTimeout(window._pwaSheetScheduledTimer);
    }
    window._pwaSheetScheduledTimer = setTimeout(() => {
        window._pwaSheetScheduledTimer = null;
        if (isAnyBlockingModalVisible()) return;
        const freshEnv = getPwaEnvironment();
        if (freshEnv.isStandalone || (!freshEnv.isMobile && !freshEnv.canNativePrompt)) return;
        window.openPwaInstallSheet();
    }, typeof delayMs === 'number' ? delayMs : 2200);
};

// Migracja ze starej trwałej flagi AKB_PWA_DISMISSED (użytkownicy iOS zablokowani po 1 kliknięciu)
try { localStorage.removeItem('AKB_PWA_DISMISSED'); } catch (e) {}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    window.syncPwaInstallUi();
    if (window._appBooted) {
        window.schedulePwaInstallSheet(1800);
    }
});

window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    window.closePwaInstallSheet(false);
    const banner = document.getElementById('pwaInstallBanner');
    const menuWrap = document.getElementById('pwaMenuInstallWrap');
    if (banner) banner.style.display = 'none';
    if (menuWrap) menuWrap.style.display = 'none';
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const sheet = document.getElementById('pwaInstallSheet');
        if (sheet && sheet.classList.contains('active')) {
            window.closePwaInstallSheet(true);
        }
    }
});

window.syncPwaInstallUi();

// ==========================================
// GŁÓWNY SILNIK URUCHAMIAJĄCY (BOOTLOADER)
// ==========================================
function _startForegroundAppTimers() {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.removeAttribute('data-page-hidden');
    }

    if (document.getElementById('dateBar') && !window._zegarInterval) {
        window._zegarInterval = setInterval(window.initZegar, 1000);
    }

    if (window._appBooted && !window._trainRefreshInterval) {
        window._trainRefreshInterval = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            if (document.getElementById('mainStatusBox')?.style.display === 'block') {
                if (window.activeTrackingMode === 'time') {
                    window.locateTrainByTime(true);
                } else if (window.activeTrackingMode === 'gps') {
                    const native = window.StacjaNative || window.AkbNative;
                    if (native && native.isNative && typeof native.getTrackingState === 'function') {
                        // Na Androidzie natywna usługa strumieniuje GPS co 4 s — nie restartuj jej co 30 s, chyba że została zatrzymana
                        native.getTrackingState().then((st) => {
                            if ((!st || !st.running) && window.activeTrackingMode === 'gps' && !document.hidden) {
                                window.locateTrainByGPS(true);
                            }
                        }).catch(() => {});
                    } else {
                        window.locateTrainByGPS(true);
                    }
                }
            }
        }, 30000);
    }

    if (window._appBooted && !window._bgSyncInterval) {
        window._bgSyncInterval = setInterval(async () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            if (window._isSyncingData || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
            const now = Date.now();
            const lastTrainsSync = localStorage.getItem('TRAINS_SYNC_TIMESTAMP');
            const trainsTtlStr = localStorage.getItem('TRAINS_SYNC_TTL');
            const trainsExpired = Boolean(lastTrainsSync && trainsTtlStr && (now - parseInt(lastTrainsSync, 10)) > parseInt(trainsTtlStr, 10));
            const lastStationsSync = localStorage.getItem('STATIONS_SYNC_TIMESTAMP');
            const stationsTtlStr = localStorage.getItem('STATIONS_SYNC_TTL');
            const stationsExpired = Boolean(lastStationsSync && stationsTtlStr && (now - parseInt(lastStationsSync, 10)) > parseInt(stationsTtlStr, 10));

            if (trainsExpired && stationsExpired) {
                await window.pobierzDane('all');
            } else if (trainsExpired) {
                await window.pobierzDane('pociagi');
            } else if (stationsExpired) {
                await window.pobierzDane('stacje');
            }
        }, 5 * 60 * 1000);
    }
}

function _stopForegroundAppTimers() {
    if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.setAttribute('data-page-hidden', 'true');
    }
    if (window._zegarInterval) {
        clearInterval(window._zegarInterval);
        window._zegarInterval = null;
    }
    if (window._trainRefreshInterval) {
        clearInterval(window._trainRefreshInterval);
        window._trainRefreshInterval = null;
    }
    if (window._bgSyncInterval) {
        clearInterval(window._bgSyncInterval);
        window._bgSyncInterval = null;
    }
}

if (typeof document !== 'undefined' && !window._saBatteryTimersVisibilityBound) {
    window._saBatteryTimersVisibilityBound = true;
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            _stopForegroundAppTimers();
        } else {
            _startForegroundAppTimers();
        }
    });
}

function bootApplication() {
    if (typeof window.updateTelemetryMenuButton === 'function') {
        window.updateTelemetryMenuButton();
    }
    if (typeof window.updateStationAlertsMenuButton === 'function') {
        window.updateStationAlertsMenuButton();
    }
    if (typeof window.refreshPermissionsReadinessUi === 'function') {
        window.refreshPermissionsReadinessUi(false);
    }
    if (typeof window.syncDutyQueueFromNative === 'function') {
        window.syncDutyQueueFromNative();
    }
    if (!hasValidUserSection()) {
        window.openSectionModal();
        return;
    }
    if (window._appBooted) return;
    window._appBooted = true;

    let forceDbUpdate = false;
    if (localStorage.getItem('FORCE_DB_UPDATE') === 'true') {
        forceDbUpdate = true;
        localStorage.removeItem('FORCE_DB_UPDATE'); 
    }

    window.pobierzDane('all', forceDbUpdate, true)
        .then(() => window.checkDbVersion())
        .catch(err => console.error("Krytyczny błąd podczas pobierania danych na starcie:", err))
        .finally(() => {
            if (typeof window.refreshPermissionsReadinessUi === 'function') {
                window.refreshPermissionsReadinessUi(false);
            }
            setTimeout(() => {
                if (typeof window.silentCheckGitHubUpdateOnBoot === 'function') {
                    window.silentCheckGitHubUpdateOnBoot();
                }
            }, 2200);
        });

    setTimeout(() => {
        if (typeof window.flushTelemetryQueue === 'function') {
            window.flushTelemetryQueue();
        }
    }, 2500);

    window.aktualizujPociagiWTle = function() { return window.pobierzDane('pociagi'); };

    if (window._trainRefreshInterval) { clearInterval(window._trainRefreshInterval); window._trainRefreshInterval = null; }
    if (window._bgSyncInterval) { clearInterval(window._bgSyncInterval); window._bgSyncInterval = null; }
    _startForegroundAppTimers();
}

function registerAppServiceWorker() {
    // W Stacja Alert paczka Android APK działa w 100% offline na lokalnych zasobach Capacitora (dist-web/) + OTA ZIP,
    // bez zewnętrznego pliku sw.js (pomijamy rejestrację, aby uniknąć błędów 404).
    return;
}

try {
    if (document.getElementById('dateBar')) {
        window.initZegar();
        if (window._zegarInterval) { clearInterval(window._zegarInterval); window._zegarInterval = null; }
        _startForegroundAppTimers();
        if (typeof window.sprawdzDokladnoscZegara === 'function') {
            setTimeout(function() { window.sprawdzDokladnoscZegara(false); }, 1500);
        }
    }

    const isBot = /bot|googlebot|crawler|spider|robot|crawling/i.test(navigator.userAgent);
    if (isBot) {
        console.warn("Wykryto Bota. Całkowite odcięcie pobierania z bazy Firebase.");
    } else {
        // Stacja Alert nie korzysta z telemetrii AKB — uruchamiamy aplikację bezpośrednio
        bootApplication();
    }

} catch (e) {
    console.error("Krytyczny błąd sekwencji startowej:", e);
}

window.openReportModal = (stacja, preselectedCarrierId) => {
    document.getElementById('rep_stacja').value = stacja;
    const kasyNaStacji = bazaDanych.filter(k => k.stacja === stacja);
    
    const sel = document.getElementById('rep_carrier_select');
    sel.innerHTML = '';
    kasyNaStacji.forEach(k => {
        const opt = document.createElement('option');
        opt.value = k._carrierId;
        opt.textContent = k.przewoznik;
        if(k._carrierId === preselectedCarrierId) opt.selected = true;
        sel.appendChild(opt);
    });
    
    const n1 = Math.floor(Math.random() * 9) + 1;
    const n2 = Math.floor(Math.random() * 9) + 1;
    window.repCaptchaAnswer = n1 + n2;
    document.getElementById('rep_captcha_label').innerText = `Weryfikacja antyspamowa: Ile to ${n1} + ${n2}?`;
    document.getElementById('rep_captcha').value = '';
    document.getElementById('rep_bot_check').value = ''; 
    
    window.loadCarrierDataIntoReport();
    
    document.getElementById('reportModal').style.display = 'flex';
    setTimeout(() => document.getElementById('reportModal').classList.add('active'), 10);
};

window.addRepScheduleGroup = function(daysArr = null, godziny = '', przerwy = '') {
    const container = document.getElementById('rep_schedule_groups');
    if (!container) return;

    const assigned = {};
    container.querySelectorAll('.rep-day-group-block .rep-day-pill.active').forEach(btn => {
        if (btn.dataset.day) assigned[btn.dataset.day] = true;
    });
    const initialDays = Array.isArray(daysArr)
        ? daysArr.slice()
        : CUSTOM_DAY_ORDER.filter(k => !assigned[k]);

    const id = Date.now() + '_' + Math.random().toString(36).substr(2, 5);
    const block = document.createElement('div');
    block.className = 'rep-day-group-block';
    block.style.cssText = 'border: 1px dashed var(--glass-border); border-radius: 10px; padding: 12px; margin-bottom: 12px; background: rgba(59, 130, 246, 0.04); position: relative;';

    let pillsHtml = '';
    CUSTOM_DAY_ORDER.forEach(dk => {
        const isActive = initialDays.includes(dk);
        pillsHtml += '\x3Cbutton type="button" class="rep-day-pill' + (isActive ? ' active' : '') + '" data-day="' + dk + '" onclick="window.toggleRepGroupDay(this)"\x3E' + CUSTOM_DAY_SHORTS[dk] + '\x3C/button\x3E';
    });

    block.innerHTML =
        '\x3Cdiv style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;"\x3E' +
            '\x3Cstrong style="font-size:0.88rem; color:var(--primary);"\x3EDni tygodnia\x3C/strong\x3E' +
            '\x3Cbutton type="button" class="mini-btn" style="color:var(--closed); border-color:transparent;" onclick="this.closest(\'.rep-day-group-block\').remove()" title="Usuń grupę"\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Edelete\x3C/span\x3E\x3C/button\x3E' +
        '\x3C/div\x3E' +
        '\x3Cdiv class="rep-day-pills" style="display:flex; flex-wrap:wrap; gap:5px; margin-bottom:10px;"\x3E' + pillsHtml + '\x3C/div\x3E' +
        '\x3Cdiv class="report-grid"\x3E' +
            '\x3Cdiv\x3E\x3Cdiv class="form-label-row"\x3E\x3Clabel\x3EGodziny\x3C/label\x3E\x3C/div\x3E\x3Cdiv id="rep_sg_h_' + id + '" class="time-editor-wrapper rep-sg-h" data-id="rep_sg_h_' + id + '"\x3E\x3C/div\x3E\x3C/div\x3E' +
            '\x3Cdiv\x3E\x3Cdiv class="form-label-row"\x3E\x3Clabel\x3EPrzerwy\x3C/label\x3E\x3C/div\x3E\x3Cdiv id="rep_sg_p_' + id + '" class="time-editor-wrapper rep-sg-p" data-id="rep_sg_p_' + id + '"\x3E\x3C/div\x3E\x3C/div\x3E' +
        '\x3C/div\x3E';

    container.appendChild(block);
    window.renderTimeEditor('rep_sg_h_' + id, godziny);
    window.renderTimeEditor('rep_sg_p_' + id, przerwy);
};

window.toggleRepGroupDay = function(btnEl) {
    if (!btnEl) return;
    const dk = btnEl.dataset.day;
    const parentBlock = btnEl.closest('.rep-day-group-block');
    const willActivate = !btnEl.classList.contains('active');
    if (willActivate) {
        const container = document.getElementById('rep_schedule_groups');
        if (container) {
            container.querySelectorAll('.rep-day-group-block').forEach(b => {
                if (b !== parentBlock) {
                    const other = b.querySelector('.rep-day-pill[data-day="' + dk + '"]');
                    if (other) other.classList.remove('active');
                }
            });
        }
        btnEl.classList.add('active');
    } else {
        btnEl.classList.remove('active');
    }
};

window.loadCarrierDataIntoReport = function() {
    const stacja = document.getElementById('rep_stacja').value;
    const carrierId = document.getElementById('rep_carrier_select').value;
    const kasa = bazaDanych.find(k => k.stacja === stacja && k._carrierId === carrierId);
    
    if (!kasa) return;
    
    document.getElementById('rep_epa').value = kasa.epa || '';
    document.getElementById('rep_docId').value = kasa._docId || '';
    
    const sgContainer = document.getElementById('rep_schedule_groups');
    if (sgContainer) {
        sgContainer.innerHTML = '';
        const groups = normalizeOfficeSchedule(kasa);
        if (groups.length > 0) {
            groups.forEach(gr => window.addRepScheduleGroup(gr.dni || [], gr.godziny || '', gr.przerwy || 'Brak'));
        } else {
            window.addRepScheduleGroup(['pn', 'wt', 'sr', 'czw', 'pt'], '', 'Brak');
            window.addRepScheduleGroup(['sob'], '', 'Brak');
            window.addRepScheduleGroup(['nd'], '', 'Brak');
        }
    }
    
    const excContainer = document.getElementById('rep_exceptions_container');
    excContainer.innerHTML = '';
    if (kasa.wyjatki && Array.isArray(kasa.wyjatki)) {
        kasa.wyjatki.forEach(w => window.addRepExceptionBlock(w.daty, w.godziny, w.przerwy));
    }
};

window.submitReport = async function() {
    if (document.getElementById('rep_bot_check').value !== '') return;
    if (parseInt(document.getElementById('rep_captcha').value, 10) !== window.repCaptchaAnswer) {
        alert('Błędny wynik weryfikacji antyspamowej!');
        return;
    }
    
    const btn = document.getElementById('rep_submitBtn');
    const oldText = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Wysyłanie...';
    
    try {
        const stacja = document.getElementById('rep_stacja').value;
        const carrierId = document.getElementById('rep_carrier_select').value;
        const epa = document.getElementById('rep_epa').value;
        const docId = document.getElementById('rep_docId').value;
        const kto = document.getElementById('rep_kto').value;
        const uwagi = document.getElementById('rep_uwagi').value;
        
        const formatDate = (ds) => {
            if (!ds) return '';
            const p = ds.split('-');
            if (p.length === 3) return `${p[2]}.${p[1]}.${p[0]}`;
            return ds;
        };

        const wyjatkiArr = [];
        document.querySelectorAll('.rep-exception-block').forEach(block => {
            let dateParts = [];
            block.querySelectorAll('.exc-date-row').forEach(row => {
                if (row.classList.contains('single-date-row')) {
                    let v = row.querySelector('.rep-exc-d-single').value;
                    if (v) dateParts.push(formatDate(v));
                } else if (row.classList.contains('range-date-row')) {
                    let v1 = row.querySelector('.rep-exc-d-from').value;
                    let v2 = row.querySelector('.rep-exc-d-to').value;
                    let f1 = formatDate(v1);
                    let f2 = formatDate(v2);
                    if (f1 && f2 && f1 !== f2) dateParts.push(`${f1} do ${f2}`);
                    else if (f1) dateParts.push(f1);
                    else if (f2) dateParts.push(f2);
                }
            });

            let finalDateStr = dateParts.join(', ');
            const hId = block.querySelector('.rep-exc-h').dataset.id;
            const pId = block.querySelector('.rep-exc-p').dataset.id;
            
            if (finalDateStr) {
                wyjatkiArr.push({
                    daty: finalDateStr,
                    godziny: window.getTimeEditorValue(hId),
                    przerwy: window.getTimeEditorValue(pId)
                });
            }
        });

        const harmonogramArr = [];
        document.querySelectorAll('#rep_schedule_groups .rep-day-group-block').forEach(block => {
            const dni = [];
            block.querySelectorAll('.rep-day-pill.active').forEach(btn => {
                if (btn.dataset.day) dni.push(btn.dataset.day);
            });
            dni.sort((a, b) => CUSTOM_DAY_ORDER.indexOf(a) - CUSTOM_DAY_ORDER.indexOf(b));
            const hEl = block.querySelector('.rep-sg-h');
            const pEl = block.querySelector('.rep-sg-p');
            if (dni.length > 0 && hEl && pEl) {
                harmonogramArr.push({
                    dni: dni,
                    godziny: window.getTimeEditorValue(hEl.dataset.id),
                    przerwy: window.getTimeEditorValue(pEl.dataset.id)
                });
            }
        });

        const payload = {
            stacja: stacja,
            carrierId: carrierId,
            epa: epa,
            docId: docId,
            kto: kto,
            uwagi: uwagi,
            timestamp: Date.now(),
            status: 'Oczekujące',
            harmonogram: harmonogramArr,
            wyjatki: wyjatkiArr
        };
        
        await addDoc(collection(db, 'zgloszenia_aktualizacji'), payload);
        
        alert('Dziękujemy! Twoje zgłoszenie zostało wysłane i oczekuje na weryfikację.');
        document.getElementById('reportModal').classList.remove('active');
        
    } catch (e) {
        console.error(e);
        alert('Wystąpił błąd podczas wysyłania: ' + formatFirebaseError(e));
    } finally {
        btn.disabled = false;
        btn.innerHTML = oldText;
    }
};

window.openTroubleModal = () => {
    const menuEl = document.getElementById('menuOverlay');
    if (menuEl) menuEl.classList.remove('active');
    const n1 = Math.floor(Math.random() * 9) + 1;
    const n2 = Math.floor(Math.random() * 9) + 1;
    window.trCaptchaAnswer = n1 + n2;
    document.getElementById('tr_captcha_label').innerText = `Weryfikacja: Ile to ${n1} + ${n2}?`;
    document.getElementById('tr_captcha').value = '';
    document.getElementById('tr_bot_check').value = ''; 
    document.getElementById('tr_name').value = '';
    document.getElementById('tr_phone').value = '';
    document.getElementById('tr_desc').value = '';
    
    document.getElementById('troubleModal').style.display = 'flex';
    setTimeout(() => document.getElementById('troubleModal').classList.add('active'), 10);
};

window.submitTroubleReport = async function() {
    if (document.getElementById('tr_bot_check').value !== '') return;
    if (parseInt(document.getElementById('tr_captcha').value, 10) !== window.trCaptchaAnswer) {
        alert('Błędny wynik weryfikacji antyspamowej!');
        return;
    }
    
    const btn = document.getElementById('tr_submitBtn');
    const oldText = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Wysyłanie...';
    
    try {
        const name = String(document.getElementById('tr_name').value || '').trim().slice(0, 100);
        const phone = String(document.getElementById('tr_phone').value || '').trim().slice(0, 40);
        const desc = String(document.getElementById('tr_desc').value || '').trim().slice(0, 2000);

        const payload = {
            appName: 'Stacja Alert',
            name: name,
            phone: phone,
            desc: desc,
            version: String(window.APP_VERSION || 'v1.0.7-BETA').slice(0, 40),
            appBuild: String(window.APP_BUILD || '1').slice(0, 20),
            userSection: String(localStorage.getItem('AKB_USER_SECTION') || 'Nie wybrano').slice(0, 80),
            userAgent: String(navigator.userAgent || 'unknown').slice(0, 350),
            status: 'Nowe',
            timestamp: Date.now(),
            createdAt: serverTimestamp()
        };

        await addDoc(collection(stacjaDb, 'zgloszenia_awarii'), payload);
        
        alert('Awaria została zgłoszona! Skontaktujemy się w razie potrzeby.');
        document.getElementById('troubleModal').classList.remove('active');
        
    } catch (e) {
        console.error(e);
        alert('Wystąpił błąd podczas wysyłania awarii: ' + formatFirebaseError(e));
    } finally {
        btn.disabled = false;
        btn.innerHTML = oldText;
    }
};

// --- OBSŁUGA MODALA ZGŁASZANIA KANAŁÓW RADIOWYCH ---
let repSelectedRadioChannels = new Set();
let repPrimaryRadioChannel = null;

window.openRadioReportModal = function(stacja, epa) {
    const modal = document.getElementById('radioReportModal');
    if (!modal) return;

    document.getElementById('rep_rad_stacja').value = stacja || '';
    document.getElementById('rep_rad_epa').value = epa || '';
    const stDisp = document.getElementById('rep_rad_stacja_disp');
    const epaDisp = document.getElementById('rep_rad_epa_disp');
    if (stDisp) stDisp.textContent = stacja || '-';
    if (epaDisp) epaDisp.textContent = epa || 'Brak';

    // Pobierz aktualne kanały stacji ze słownika stacji lub bazy
    repSelectedRadioChannels.clear();
    repPrimaryRadioChannel = null;

    let currentRadio = '';
    let currentMain = '';
    let currentGsmR = 0;
    const normSt = String(stacja || '').trim().toUpperCase();
    const normEpa = epa !== undefined && epa !== null ? String(epa).trim() : '';
    let stationFromDict = null;
    if (Array.isArray(window._cachedStationList) && window._cachedStationList.length > 0) {
        stationFromDict = window._cachedStationList.find(function(s) {
            if (!s) return false;
            if (normEpa && s.epa !== undefined && String(s.epa).trim() === normEpa) return true;
            const sName = String(s.stacja || s.name || '').trim().toUpperCase();
            return normSt && sName === normSt;
        });
    }
    if (stationFromDict) {
        currentRadio = stationFromDict.kanaly_radiowe || stationFromDict.radio || '';
        currentMain = stationFromDict.kanal_glowny || '';
        if (stationFromDict.gsm_r !== undefined) {
            currentGsmR = (stationFromDict.gsm_r === 1 || stationFromDict.gsm_r === '1' || stationFromDict.gsm_r === true) ? 1 : 0;
        }
    } else {
        const kMatch = bazaDanych.find(function(k) { return k.stacja === stacja; });
        if (kMatch) {
            currentRadio = kMatch.kanaly_radiowe || kMatch.radio || '';
            currentMain = kMatch.kanal_glowny || '';
            if (kMatch.gsm_r !== undefined) {
                currentGsmR = (kMatch.gsm_r === 1 || kMatch.gsm_r === '1' || kMatch.gsm_r === true) ? 1 : 0;
            }
        }
    }

    const gsmRCheckbox = document.getElementById('rep_rad_gsm_r');
    if (gsmRCheckbox) gsmRCheckbox.checked = (currentGsmR === 1);

    const pkpStandardChannels = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'];
    const rawRadio = String(currentRadio || '').trim();
    const radioTokens = rawRadio ? rawRadio.split(/[,;/]+/).map(function(p) { return p.trim().toUpperCase(); }).filter(Boolean) : [];
    const customTokens = [];
    radioTokens.forEach(function(token) {
        if (pkpStandardChannels.includes(token)) {
            repSelectedRadioChannels.add(token);
        } else if (!customTokens.includes(token)) {
            customTokens.push(token);
        }
    });

    const repCustomInp = document.getElementById('rep_rad_custom_input');
    const repCustomRow = document.getElementById('rep_rad_custom_row');
    if (customTokens.length > 0) {
        if (repCustomInp) repCustomInp.value = customTokens.join(', ');
        if (repCustomRow) repCustomRow.style.display = 'block';
    } else {
        if (repCustomInp) repCustomInp.value = '';
        if (repCustomRow) repCustomRow.style.display = 'none';
    }

    const allLoadedChannels = Array.from(repSelectedRadioChannels).concat(customTokens);
    const cleanMain = String(currentMain || '').trim().toUpperCase();
    if (cleanMain === 'BRAK' || cleanMain === 'NONE') {
        repPrimaryRadioChannel = 'BRAK';
    } else if (cleanMain && allLoadedChannels.includes(cleanMain)) {
        repPrimaryRadioChannel = cleanMain;
    } else if (allLoadedChannels.length === 1) {
        repPrimaryRadioChannel = allLoadedChannels[0];
    } else if (allLoadedChannels.length > 1 && !cleanMain) {
        repPrimaryRadioChannel = 'BRAK';
    } else {
        repPrimaryRadioChannel = allLoadedChannels[0] || null;
    }

    // Captcha
    const n1 = Math.floor(Math.random() * 9) + 1;
    const n2 = Math.floor(Math.random() * 9) + 1;
    window.repRadCaptchaAnswer = n1 + n2;
    const captchaLbl = document.getElementById('rep_rad_captcha_label');
    if (captchaLbl) captchaLbl.innerText = 'Weryfikacja: Ile to ' + n1 + ' + ' + n2 + '?';
    const captchaInp = document.getElementById('rep_rad_captcha');
    if (captchaInp) captchaInp.value = '';
    const botInp = document.getElementById('rep_rad_bot_check');
    if (botInp) botInp.value = '';

    window.syncRepRadioUI();

    modal.style.display = 'flex';
    setTimeout(function() { modal.classList.add('active'); }, 10);
};

window.closeRadioReportModal = function() {
    const modal = document.getElementById('radioReportModal');
    if (modal) {
        modal.classList.remove('active');
        setTimeout(function() { modal.style.display = 'none'; }, 200);
    }
};

function getRepCustomRadioTokens() {
    const customInput = document.getElementById('rep_rad_custom_input');
    if (!customInput || !customInput.value) return [];
    const raw = String(customInput.value).trim().toUpperCase();
    if (!raw) return [];
    const tokens = raw.split(/[,;/]+/).map(function(p) { return p.trim(); }).filter(Boolean);
    const unique = [];
    tokens.forEach(function(t) {
        if (!repSelectedRadioChannels.has(t) && !unique.includes(t)) {
            unique.push(t);
        }
    });
    return unique;
}

window.toggleRepCustomRadioInput = function() {
    const row = document.getElementById('rep_rad_custom_row');
    if (!row) return;
    const isHidden = (row.style.display === 'none' || !row.style.display);
    row.style.display = isHidden ? 'block' : 'none';
    if (isHidden) {
        const inp = document.getElementById('rep_rad_custom_input');
        if (inp) inp.focus();
    }
};

window.toggleRepRadioChannel = function(channel) {
    if (!channel) return;
    const ch = String(channel).trim().toUpperCase();
    if (repSelectedRadioChannels.has(ch)) {
        repSelectedRadioChannels.delete(ch);
        if (repPrimaryRadioChannel === ch) {
            const remaining = Array.from(repSelectedRadioChannels).sort().concat(getRepCustomRadioTokens());
            repPrimaryRadioChannel = remaining.length === 1 ? remaining[0] : (remaining.length > 1 ? remaining[0] : null);
        }
    } else {
        repSelectedRadioChannels.add(ch);
        const allCurr = Array.from(repSelectedRadioChannels).sort().concat(getRepCustomRadioTokens());
        if (!repPrimaryRadioChannel || allCurr.length === 1) {
            repPrimaryRadioChannel = ch;
        } else if (allCurr.length > 1 && repPrimaryRadioChannel !== 'BRAK' && !allCurr.includes(repPrimaryRadioChannel)) {
            repPrimaryRadioChannel = ch;
        }
    }
    window.syncRepRadioUI();
};

window.selectRepPrimaryRadio = function(channel) {
    if (!channel) return;
    const ch = String(channel).trim().toUpperCase();
    if (ch === 'BRAK') {
        repPrimaryRadioChannel = 'BRAK';
    } else {
        const allCurr = Array.from(repSelectedRadioChannels).concat(getRepCustomRadioTokens());
        if (allCurr.includes(ch)) {
            repPrimaryRadioChannel = ch;
        }
    }
    window.syncRepRadioUI();
};

window.syncRepRadioUI = function() {
    const allChannels = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'];
    const grid = document.getElementById('rep_rad_grid');
    const mainStatus = document.getElementById('rep_rad_main_status');
    const mainPills = document.getElementById('rep_rad_main_pills');
    const hiddenKanaly = document.getElementById('rep_rad_kanaly');
    const hiddenGlowny = document.getElementById('rep_rad_glowny');

    const stdList = Array.from(repSelectedRadioChannels).sort();
    const customList = getRepCustomRadioTokens();
    const combinedList = stdList.concat(customList);
    const totalCount = combinedList.length;

    if (totalCount === 1) {
        repPrimaryRadioChannel = combinedList[0];
    } else if (totalCount > 1) {
        if (!repPrimaryRadioChannel || (repPrimaryRadioChannel !== 'BRAK' && !combinedList.includes(repPrimaryRadioChannel))) {
            repPrimaryRadioChannel = combinedList[0];
        }
    } else {
        repPrimaryRadioChannel = null;
    }

    // Aktualizacja siatki 7 przycisków
    if (grid) {
        let gridHtml = '';
        allChannels.forEach(function(ch) {
            const isSel = repSelectedRadioChannels.has(ch);
            const isMain = (ch === repPrimaryRadioChannel);
            let btnClass = 'radio-channel-btn';
            if (isSel) btnClass += ' active';
            if (isMain) btnClass += ' is-main';
            let label = (isMain ? '★ ' : '') + ch;
            gridHtml += '\x3Cbutton type="button" class="' + btnClass + '" data-channel="' + escapeHTML(ch) + '" onclick="window.toggleRepRadioChannel(this.dataset.channel)"\x3E' + escapeHTML(label) + '\x3C/button\x3E';
        });
        grid.innerHTML = gridHtml;
    }

    // Aktualizacja sekcji wyboru kanału głównego
    if (totalCount === 0) {
        if (mainStatus) mainStatus.textContent = 'Brak zaznaczonych kanałów (stacja bez kanału radiowego).';
        if (mainPills) mainPills.innerHTML = '\x3Cspan style="color:var(--text-muted); font-size:0.85rem;"\x3E(Nie wybrano żadnego kanału)\x3C/span\x3E';
        if (hiddenKanaly) hiddenKanaly.value = '';
        if (hiddenGlowny) hiddenGlowny.value = '';
    } else if (totalCount === 1) {
        const singleCh = combinedList[0];
        if (mainStatus) mainStatus.textContent = 'Wybrano 1 kanał (automatycznie główny):';
        if (mainPills) {
            mainPills.innerHTML = '\x3Cbutton type="button" class="radio-main-pill selected" data-channel="' + escapeHTML(singleCh) + '"\x3E' +
                '\x3Cspan class="material-symbols-outlined" style="font-size:16px;"\x3Estar\x3C/span\x3E ' + escapeHTML(singleCh) + ' (GŁÓWNY)' +
            '\x3C/button\x3E';
        }
        if (hiddenKanaly) hiddenKanaly.value = singleCh;
        if (hiddenGlowny) hiddenGlowny.value = singleCh;
    } else {
        let pillsHtml = '';

        if (repPrimaryRadioChannel === 'BRAK') {
            if (mainStatus) mainStatus.textContent = 'Kanały równorzędne (brak jednego wiodącego):';
            combinedList.forEach(function(ch) {
                pillsHtml += '\x3Cbutton type="button" class="radio-main-pill" data-channel="' + escapeHTML(ch) + '" onclick="window.selectRepPrimaryRadio(this.dataset.channel)"\x3E' +
                    '\x3Cspan class="material-symbols-outlined icon-sm" style="color: var(--text-muted); font-size: 16px;"\x3Eradio_button_unchecked\x3C/span\x3E ' + escapeHTML(ch) +
                '\x3C/button\x3E';
            });
            pillsHtml += '\x3Cbutton type="button" class="radio-main-pill selected" data-channel="BRAK"\x3E' +
                '\x3Cspan class="material-symbols-outlined" style="font-size: 16px;"\x3Ebalance\x3C/span\x3E Brak głównego (równorzędne)' +
            '\x3C/button\x3E';

            if (hiddenKanaly) hiddenKanaly.value = combinedList.join(', ');
            if (hiddenGlowny) hiddenGlowny.value = 'BRAK';
        } else {
            if (mainStatus) mainStatus.textContent = 'Dotknij kanału, aby ustawić jako główny:';
            const others = combinedList.filter(function(c) { return c !== repPrimaryRadioChannel; });
            const ordered = [repPrimaryRadioChannel].concat(others);

            ordered.forEach(function(ch) {
                const isMain = (ch === repPrimaryRadioChannel);
                if (isMain) {
                    pillsHtml += '\x3Cbutton type="button" class="radio-main-pill selected" data-channel="' + escapeHTML(ch) + '"\x3E' +
                        '\x3Cspan class="material-symbols-outlined" style="font-size: 16px;"\x3Estar\x3C/span\x3E ' + escapeHTML(ch) + ' (GŁÓWNY)' +
                    '\x3C/button\x3E';
                } else {
                    pillsHtml += '\x3Cbutton type="button" class="radio-main-pill" data-channel="' + escapeHTML(ch) + '" onclick="window.selectRepPrimaryRadio(this.dataset.channel)"\x3E' +
                        '\x3Cspan class="material-symbols-outlined icon-sm" style="color: var(--text-muted); font-size: 16px;"\x3Eradio_button_unchecked\x3C/span\x3E ' + escapeHTML(ch) +
                    '\x3C/button\x3E';
                }
            });

            pillsHtml += '\x3Cbutton type="button" class="radio-main-pill" data-channel="BRAK" onclick="window.selectRepPrimaryRadio(this.dataset.channel)"\x3E' +
                '\x3Cspan class="material-symbols-outlined icon-sm" style="color: var(--text-muted); font-size: 16px;"\x3Ebalance\x3C/span\x3E Brak głównego (równorzędne)' +
            '\x3C/button\x3E';

            if (hiddenKanaly) hiddenKanaly.value = ordered.join(', ');
            if (hiddenGlowny) hiddenGlowny.value = repPrimaryRadioChannel;
        }
        if (mainPills) mainPills.innerHTML = pillsHtml;
    }
};

window.submitRadioReport = async function() {
    const botCheck = document.getElementById('rep_rad_bot_check');
    if (botCheck && botCheck.value !== '') return;

    const captchaVal = parseInt(document.getElementById('rep_rad_captcha').value, 10);
    if (captchaVal !== window.repRadCaptchaAnswer) {
        alert('Błędny wynik weryfikacji antyspamowej!');
        return;
    }

    const stacja = (document.getElementById('rep_rad_stacja').value || '').trim();
    const epa = (document.getElementById('rep_rad_epa').value || '').trim();
    const kanaly = (document.getElementById('rep_rad_kanaly').value || '').trim();
    const glowny = (document.getElementById('rep_rad_glowny').value || '').trim();
    const kto = (document.getElementById('rep_rad_kto').value || '').trim();
    const uwagi = (document.getElementById('rep_rad_uwagi').value || '').trim();

    if (!stacja) {
        alert('Brak nazwy stacji!');
        return;
    }

    const btn = document.getElementById('rep_rad_submitBtn');
    const oldText = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin"\x3Esync\x3C/span\x3E Wysyłanie...';

    try {
        const isGsmR = (document.getElementById('rep_rad_gsm_r') && document.getElementById('rep_rad_gsm_r').checked) ? 1 : 0;
        const payload = {
            typ: 'radio',
            stacja: stacja,
            epa: epa ? (isNaN(Number(epa)) ? epa : Number(epa)) : '',
            kanaly_radiowe: kanaly,
            kanal_glowny: glowny || 'BRAK',
            gsm_r: isGsmR,
            kto: kto,
            uwagi: uwagi,
            timestamp: Date.now(),
            status: 'Oczekujące'
        };

        await addDoc(collection(db, 'zgloszenia_aktualizacji'), payload);

        alert('Dziękujemy! Twoje zgłoszenie kanałów radiowych dla stacji ' + stacja + ' zostało wysłane i oczekuje na weryfikację w Centrum Zgłoszeń.');
        window.closeRadioReportModal();
    } catch (e) {
        console.error(e);
        alert('Wystąpił błąd podczas wysyłania: ' + formatFirebaseError(e));
    } finally {
        btn.disabled = false;
        btn.innerHTML = oldText;
    }
};

window.checkUpdatesManually = async function() {
    const btn = document.getElementById('btnCheckUpdates');
    if (!btn) return;
    
    btn.disabled = true;
    btn.innerHTML = '\x3Cspan class="material-symbols-outlined spin" style="font-size:1.1rem;"\x3Esync\x3C/span\x3E Szukam...';
    btn.style.color = 'var(--text-muted)';
    btn.style.borderColor = 'var(--text-muted)';
    btn.style.background = 'transparent';
    
    try {
        const status = await window.checkDbVersion(true); 
        if (!status) return; 
        
        btn.style.color = 'white';
        
        if (typeof window.updateStats === 'function') {
            window.updateStats();
        }

        const countNeeds = (status.needsOffices ? 1 : 0) + (status.needsStations ? 1 : 0) + (status.needsTrains ? 1 : 0);
        
        if (status.isMissingMeta) {
            btn.style.background = 'var(--danger)';
            btn.style.borderColor = 'var(--danger)';
            btn.title = "Wykryto brak daty synchronizacji lub czasu życia danych. Zalecana pełna aktualizacja.";
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Ewarning\x3C/span\x3E Wymaga aktualizacji';
        } else if (countNeeds > 1) {
            btn.style.background = 'var(--danger)';
            btn.style.borderColor = 'var(--danger)';
            btn.title = "Wykryto nowsze wersje wielu baz danych na serwerze.";
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Ewarning\x3C/span\x3E Wymaga aktualizacji';
        } else if (status.needsOffices) {
            btn.style.background = '#d97706';
            btn.style.borderColor = '#d97706';
            btn.title = "Dostępna nowa baza kas biletowych.";
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Estorefront\x3C/span\x3E Kasy nieaktualne';
        } else if (status.needsStations) {
            btn.style.background = '#0284c7';
            btn.style.borderColor = '#0284c7';
            btn.title = "Dostępny nowy słownik stacji.";
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Emap\x3C/span\x3E Stacje nieaktualne';
        } else if (status.needsTrains) {
            btn.style.background = '#d97706';
            btn.style.borderColor = '#d97706';
            btn.title = "Dostępny nowy rozkład pociągów.";
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Etrain\x3C/span\x3E Pociągi nieaktualne';
        } else if (status.offline) {
            btn.style.background = 'transparent';
            btn.style.color = 'var(--text-muted)';
            btn.style.borderColor = 'var(--text-muted)';
            btn.title = "Brak połączenia z siecią, nie można sprawdzić aktualizacji na serwerze.";
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Ewifi_off\x3C/span\x3E Tryb offline';
        } else {
            btn.style.background = 'var(--success)';
            btn.style.borderColor = 'var(--success)';
            btn.title = "Wszystkie bazy są w najnowszej wersji.";
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Echeck_circle\x3C/span\x3E Bazy aktualne';
        }
        
        // Zamykanie menu po wykryciu aktualizacji, by odsłonić inteligentny baner
        if (status.needsOffices || status.needsStations || status.needsTrains) {
            setTimeout(() => {
                const overlay = document.getElementById('menuOverlay');
                if (overlay) overlay.classList.remove('active');
            }, 1500);
        }
        
    } catch(e) {
        console.error(e);
        btn.style.background = 'transparent';
        btn.style.color = 'var(--danger)';
        btn.style.borderColor = 'var(--danger)';
        btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Eerror\x3C/span\x3E Błąd sieci';
    } finally {
        setTimeout(() => {
            btn.disabled = false;
            btn.style.background = 'transparent';
            btn.style.color = 'var(--primary)';
            btn.style.borderColor = 'var(--primary)';
            btn.innerHTML = '\x3Cspan class="material-symbols-outlined" style="font-size:1.1rem;"\x3Ecloud_sync\x3C/span\x3E Sprawdź';
        }, 6000);
    }
};
