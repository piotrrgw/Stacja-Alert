import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getAuth,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    updateProfile,
    GoogleAuthProvider,
    signInWithPopup,
    signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
    getFirestore,
    collection,
    doc,
    getDoc,
    getDocs,
    query,
    orderBy,
    limit,
    addDoc,
    setDoc,
    updateDoc,
    deleteDoc,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const STACJA_CONFIG = {
    apiKey: "AIzaSyB7BFSstRDo2AlsiaQ0d8FgWgCt5hXJS4w",
    authDomain: "stacja-alert.firebaseapp.com",
    projectId: "stacja-alert",
    storageBucket: "stacja-alert.firebasestorage.app",
    messagingSenderId: "300602573750",
    appId: "1:300602573750:web:4f2e5a5c2bf755be933717"
};

const BOOTSTRAP_SUPERADMIN_EMAIL = "piotrrgw@gmail.com";
const ALL_MODULES = ["telemetry", "reports", "config", "logs"];
const MODULE_LABELS = {
    telemetry: "Telemetria",
    reports: "Zgłoszenia awarii",
    config: "Konfiguracja i komunikaty",
    logs: "Logi beta"
};

const app = initializeApp(STACJA_CONFIG);
const auth = getAuth(app);
const db = getFirestore(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

const state = {
    user: null,
    profile: null,
    isSuperAdmin: false,
    modules: [],
    activeTab: "telemetry",
    telemetryClients: [],
    reports: [],
    betaLogs: [],
    reportFilter: "all",
    systemConfig: {
        maintenanceMode: false,
        maintenanceMessage: "",
        disableTelemetry: false,
        betaLogsEnabled: true,
        betaLogsMinLevel: "info",
        betaDebugClients: [],
        announcements: []
    },
    admins: []
};

function hasModule(mod) {
    if (state.isSuperAdmin) return true;
    return Array.isArray(state.modules) && state.modules.indexOf(mod) !== -1;
}

async function writeAuditLog(action, target, details) {
    if (!state.user || !state.user.email) return;
    try {
        await addDoc(collection(db, "audit_logs"), {
            action: String(action || "action").slice(0, 64),
            target: String(target || "-").slice(0, 160),
            details: String(details || "").slice(0, 500),
            actorEmail: String(state.user.email).slice(0, 160),
            actorUid: String(state.user.uid).slice(0, 128),
            createdAt: serverTimestamp()
        });
    } catch (e) {
        console.warn("[StacjaAlert Audit] Nie udało się zapisać logu audytu:", e);
    }
}

let toastTimer = null;

function esc(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&" + "amp;")
        .replace(/</g, "&" + "lt;")
        .replace(/>/g, "&" + "gt;")
        .replace(/"/g, "&" + "quot;")
        .replace(/'/g, "&" + "#39;");
}

function showToast(msg, isError) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = String(msg || "");
    el.style.borderColor = isError ? "#ef4444" : "#38bdf8";
    el.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function() {
        el.classList.add("hidden");
    }, 3600);
}

function showAuthError(msg) {
    const box = document.getElementById("authErrorBox");
    if (!box) return;
    if (!msg) {
        box.classList.add("hidden");
        box.textContent = "";
        return;
    }
    box.textContent = msg;
    box.classList.remove("hidden");
}

function formatAuthError(err) {
    const code = err && err.code ? String(err.code) : "";
    if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
        return "Nieprawidłowy adres e-mail lub hasło.";
    }
    if (code === "auth/email-already-in-use") {
        return "Ten adres e-mail jest już zarejestrowany. Zaloguj się.";
    }
    if (code === "auth/weak-password") {
        return "Hasło jest za słabe (wymagane min. 6 znaków).";
    }
    if (code === "auth/popup-closed-by-user") {
        return "Zamknięto okno logowania Google.";
    }
    if (code === "auth/unauthorized-domain") {
        return "Domena nie jest autoryzowana w Firebase Auth.";
    }
    return (err && err.message) ? err.message : "Wystąpił błąd uwierzytelniania.";
}

function tsToMs(val) {
    if (!val) return 0;
    if (typeof val === "number") return val;
    if (typeof val.toMillis === "function") return val.toMillis();
    if (typeof val.seconds === "number") return val.seconds * 1000;
    const p = Date.parse(val);
    return isNaN(p) ? 0 : p;
}

function formatDateTime(ms) {
    if (!ms) return "—";
    try {
        return new Date(ms).toLocaleString("pl-PL");
    } catch (e) {
        return "—";
    }
}

function isBootstrapUser(user) {
    return Boolean(
        user &&
        user.email &&
        user.email.toLowerCase() === BOOTSTRAP_SUPERADMIN_EMAIL &&
        user.emailVerified === true
    );
}

function setScreen(mode) {
    document.getElementById("authScreen").classList.toggle("hidden", mode !== "auth");
    document.getElementById("pendingScreen").classList.toggle("hidden", mode !== "pending");
    document.getElementById("adminShell").classList.toggle("hidden", mode !== "admin");
}

function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".nav-tab").forEach(function(btn) {
        btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.getElementById("tabTelemetry").classList.toggle("hidden", tabName !== "telemetry");
    document.getElementById("tabReports").classList.toggle("hidden", tabName !== "reports");
    document.getElementById("tabLogs").classList.toggle("hidden", tabName !== "logs");
    document.getElementById("tabConfig").classList.toggle("hidden", tabName !== "config");
    document.getElementById("tabAdmins").classList.toggle("hidden", tabName !== "admins");
}

async function ensureAdminProfile(user) {
    const ref = doc(db, "admins", user.uid);
    const snap = await getDoc(ref);
    const providerId = (user.providerData && user.providerData[0] && user.providerData[0].providerId === "google.com")
        ? "google"
        : "password";
    const bootstrap = isBootstrapUser(user);

    if (!snap.exists()) {
        const newProfile = {
            uid: user.uid,
            email: String(user.email || "").slice(0, 160),
            displayName: String(user.displayName || "").slice(0, 100),
            provider: providerId,
            role: bootstrap ? "superadmin" : "pending",
            active: bootstrap,
            modules: bootstrap ? ALL_MODULES.slice() : [],
            createdAt: serverTimestamp(),
            lastLoginAt: serverTimestamp()
        };
        await setDoc(ref, newProfile);
        return {
            uid: user.uid,
            email: newProfile.email,
            displayName: newProfile.displayName,
            provider: providerId,
            role: newProfile.role,
            active: newProfile.active,
            modules: newProfile.modules
        };
    }

    const existing = snap.data() || {};
    try {
        await updateDoc(ref, {
            displayName: String(user.displayName || existing.displayName || "").slice(0, 100),
            lastLoginAt: serverTimestamp()
        });
    } catch (e) {}

    if (bootstrap && (!existing.active || existing.role !== "superadmin" || !Array.isArray(existing.modules) || existing.modules.length < ALL_MODULES.length)) {
        try {
            await updateDoc(ref, {
                active: true,
                role: "superadmin",
                modules: ALL_MODULES.slice(),
                updatedAt: serverTimestamp(),
                updatedBy: String(user.email || "").slice(0, 160)
            });
            existing.active = true;
            existing.role = "superadmin";
            existing.modules = ALL_MODULES.slice();
        } catch (e) {}
    }

    return existing;
}

// =============================================================================
// ŁADOWANIE DANYCH Z FIRESTORE (stacja-alert)
// =============================================================================
async function loadAllAdminData() {
    const btn = document.getElementById("btnRefreshAllData");
    if (btn) btn.disabled = true;
    try {
        const tasks = [];
        if (hasModule("telemetry")) tasks.push(loadTelemetry());
        if (hasModule("reports")) tasks.push(loadReports());
        if (hasModule("logs")) tasks.push(loadBetaLogs());
        if (hasModule("config")) tasks.push(loadSystemConfig());
        if (state.isSuperAdmin) tasks.push(loadAdmins());
        await Promise.all(tasks);
        if (hasModule("telemetry")) renderTelemetry();
        if (hasModule("logs")) renderBetaLogs();
    } catch (err) {
        console.error(err);
        showToast("Błąd pobierania danych: " + (err && err.message ? err.message : "brak uprawnień"), true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function loadTelemetry() {
    const snap = await getDocs(collection(db, "system", "telemetry", "clients"));
    const rows = [];
    snap.forEach(function(d) {
        const data = d.data() || {};
        data._id = d.id;
        data._lastSeenMs = tsToMs(data.lastSeenAt) || 0;
        rows.push(data);
    });
    rows.sort(function(a, b) { return b._lastSeenMs - a._lastSeenMs; });
    state.telemetryClients = rows;
    renderTelemetry();
}

function renderTelemetry() {
    const all = state.telemetryClients;
    const now = Date.now();
    const active24 = all.filter(function(r) { return r._lastSeenMs && (now - r._lastSeenMs) <= 24 * 3600 * 1000; }).length;
    const active7d = all.filter(function(r) { return r._lastSeenMs && (now - r._lastSeenMs) <= 7 * 24 * 3600 * 1000; }).length;
    const androidCnt = all.filter(function(r) { return r.platform === "android"; }).length;
    const webCnt = all.length - androidCnt;

    document.getElementById("countTelemetry").textContent = String(all.length);
    document.getElementById("kpiTotalDevices").textContent = String(all.length);
    document.getElementById("kpiActive24h").textContent = String(active24);
    document.getElementById("kpiActive7d").textContent = String(active7d);
    document.getElementById("kpiPlatforms").textContent = androidCnt + " / " + webCnt;

    const verMap = {};
    const secMap = {};
    all.forEach(function(r) {
        const vKey = (r.appVersion || "?") + " (b" + (r.appBuild || "?") + ")";
        verMap[vKey] = (verMap[vKey] || 0) + 1;
        const sKey = r.userSection || "Nie wybrano";
        secMap[sKey] = (secMap[sKey] || 0) + 1;
    });

    const verEl = document.getElementById("versionBreakdownChips");
    const verEntries = Object.entries(verMap).sort(function(a, b) { return b[1] - a[1]; });
    verEl.innerHTML = verEntries.length === 0
        ? "\x3Cspan style='color:var(--muted); font-size:0.84rem;'\x3EBrak danych telemetrii\x3C/span\x3E"
        : verEntries.map(function(e) {
            return "\x3Cspan class='stat-chip'\x3E" + esc(e[0]) + ": \x3Cstrong style='color:var(--primary);'\x3E" + e[1] + "\x3C/strong\x3E\x3C/span\x3E";
        }).join("");

    const secEl = document.getElementById("sectionBreakdownChips");
    const secEntries = Object.entries(secMap).sort(function(a, b) { return b[1] - a[1]; });
    secEl.innerHTML = secEntries.length === 0
        ? "\x3Cspan style='color:var(--muted); font-size:0.84rem;'\x3EBrak danych\x3C/span\x3E"
        : secEntries.map(function(e) {
            return "\x3Cspan class='stat-chip'\x3E" + esc(e[0]) + ": \x3Cstrong style='color:var(--ok);'\x3E" + e[1] + "\x3C/strong\x3E\x3C/span\x3E";
        }).join("");

    const q = String((document.getElementById("telemetrySearch") && document.getElementById("telemetrySearch").value) || "").trim().toLowerCase();
    const filtered = q ? all.filter(function(r) {
        const hay = [r.clientId, r.appVersion, r.userSection, r.networkType, r.platform, r.lastUpdateTrigger].join(" ").toLowerCase();
        return hay.indexOf(q) !== -1;
    }) : all;

    const tbody = document.getElementById("telemetryTableBody");
    if (filtered.length === 0) {
        tbody.innerHTML = "\x3Ctr\x3E\x3Ctd colspan='7' style='text-align:center; color:var(--muted); padding:20px;'\x3EBrak urządzeń pasujących do filtra.\x3C/td\x3E\x3C/tr\x3E";
        return;
    }

    const logsByClient = buildBetaLogsDeviceMap();
    let html = "";
    filtered.forEach(function(r) {
        const shortId = String(r._id || "").slice(0, 18);
        const devLogs = logsByClient[r._id] || null;
        const modelLabel = devLogs && devLogs.deviceModel ? (" • " + devLogs.deviceModel) : "";
        let logsBtn = "";
        if (hasModule("logs") && devLogs) {
            const logBtnCls = devLogs.errorCount > 0 ? "btn-danger" : "btn-primary";
            logsBtn = " \x3Cbutton type='button' class='btn " + logBtnCls + " btn-sm js-open-device-logs' data-client-id='" + esc(r._id) + "' title='Pokaż połączone logi beta tego urządzenia'\x3ELogi (" + devLogs.eventCount + (devLogs.errorCount > 0 ? (" / " + devLogs.errorCount + " err") : "") + ")\x3C/button\x3E";
        }
        const delBtn = state.isSuperAdmin
            ? " \x3Cbutton type='button' class='btn btn-danger btn-sm js-del-client' data-id='" + esc(r._id) + "' title='Usuń wpis'\x3E\x3Cspan class='material-symbols-outlined' style='font-size:1rem;'\x3Edelete\x3C/span\x3E\x3C/button\x3E"
            : "";
        html +=
            "\x3Ctr\x3E" +
                "\x3Ctd\x3E\x3Ccode style='font-size:0.8rem;'\x3E" + esc(shortId) + "\x3C/code\x3E\x3Cdiv style='font-size:0.72rem; color:var(--muted);'\x3E" + esc((r.platform || "?") + " • " + (r.screenSize || "") + modelLabel) + "\x3C/div\x3E\x3C/td\x3E" +
                "\x3Ctd\x3E\x3Cstrong\x3E" + esc(r.appVersion || "?") + "\x3C/strong\x3E \x3Cspan style='color:var(--muted); font-size:0.78rem;'\x3E(b" + esc(r.appBuild || "?") + " / nat:" + esc(r.nativeVersionCode || "?") + ")\x3C/span\x3E\x3C/td\x3E" +
                "\x3Ctd\x3E" + esc(r.userSection || "—") + "\x3C/td\x3E" +
                "\x3Ctd\x3E" + esc(r.networkType || "—") + "\x3C/td\x3E" +
                "\x3Ctd style='font-size:0.78rem;'\x3E" + esc(r.lastSyncTrains || "Brak") + "\x3C/td\x3E" +
                "\x3Ctd style='font-size:0.8rem;'\x3E" + esc(r.lastSeen || formatDateTime(r._lastSeenMs)) + "\x3Cdiv style='font-size:0.72rem; color:var(--muted);'\x3E" + esc(r.lastUpdateTrigger || "") + "\x3C/div\x3E\x3C/td\x3E" +
                "\x3Ctd style='white-space:nowrap;'\x3E" +
                    "\x3Cbutton type='button' class='btn btn-ghost btn-sm js-view-history' data-id='" + esc(r._id) + "'\x3EHistoria\x3C/button\x3E" +
                    logsBtn +
                    delBtn +
                "\x3C/td\x3E" +
            "\x3C/tr\x3E";
    });
    tbody.innerHTML = html;
}

function openClientHistoryModal(clientId) {
    const item = state.telemetryClients.find(function(c) { return c._id === clientId; });
    if (!item) return;
    document.getElementById("historyModalTitle").textContent = "Urządzenie: " + clientId;
    const hist = Array.isArray(item.history) ? item.history.slice().reverse() : [];
    let body = "\x3Cdiv style='font-size:0.8rem; color:var(--muted); margin-bottom:12px; word-break:break-all;'\x3EUA: " + esc(item.userAgent || "—") + "\x3C/div\x3E";
    if (hist.length === 0) {
        body += "\x3Cp style='color:var(--muted);'\x3EBrak zapisanych zdarzeń.\x3C/p\x3E";
    } else {
        hist.forEach(function(h) {
            body += "\x3Cdiv class='item-card' style='padding:10px;'\x3E" +
                "\x3Cdiv style='display:flex; justify-content:space-between; gap:8px; font-weight:700; font-size:0.84rem;'\x3E" +
                    "\x3Cspan\x3E" + esc(h.trigger || "—") + "\x3C/span\x3E" +
                    "\x3Cspan style='color:var(--primary);'\x3E" + esc(h.time || "—") + "\x3C/span\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv style='font-size:0.76rem; color:var(--muted); margin-top:4px;'\x3EWersja: " + esc(h.version || "?") + " (b" + esc(h.build || "?") + ") • Sieć: " + esc(h.network || "?") + "\x3C/div\x3E" +
            "\x3C/div\x3E";
        });
    }
    document.getElementById("historyModalBody").innerHTML = body;
    document.getElementById("historyModal").classList.remove("hidden");
}

async function deleteTelemetryClient(clientId) {
    if (!state.isSuperAdmin) return;
    if (!window.confirm("Usunąć wpis telemetrii urządzenia " + clientId + "?")) return;
    await deleteDoc(doc(db, "system", "telemetry", "clients", clientId));
    await writeAuditLog("telemetry_delete", clientId, "Usunięto wpis telemetrii urządzenia.");
    showToast("Usunięto wpis telemetrii.");
    await loadTelemetry();
}

// =============================================================================
// ZGŁOSZENIA AWARII (zgloszenia_awarii)
// =============================================================================
async function loadReports() {
    const snap = await getDocs(collection(db, "zgloszenia_awarii"));
    const rows = [];
    snap.forEach(function(d) {
        const data = d.data() || {};
        data._id = d.id;
        data._ts = tsToMs(data.createdAt) || Number(data.timestamp || 0);
        rows.push(data);
    });
    rows.sort(function(a, b) { return b._ts - a._ts; });
    state.reports = rows;
    renderReports();
}

function renderReports() {
    const openCount = state.reports.filter(function(r) { return (r.status || "Nowe") === "Nowe"; }).length;
    const badge = document.getElementById("countReports");
    badge.textContent = String(openCount);
    badge.classList.toggle("is-alert", openCount > 0);

    const list = state.reportFilter === "all"
        ? state.reports
        : state.reports.filter(function(r) { return (r.status || "Nowe") === state.reportFilter; });

    const container = document.getElementById("reportsListContainer");
    if (list.length === 0) {
        container.innerHTML = "\x3Cp style='color:var(--muted); text-align:center; padding:18px;'\x3EBrak zgłoszeń w tej kategorii.\x3C/p\x3E";
        return;
    }

    let html = "";
    list.forEach(function(r) {
        const st = r.status || "Nowe";
        const pillCls = st === "Rozwiązane" ? "st-rozwiazane" : (st === "W trakcie" ? "st-trakcie" : "st-nowe");
        const delBtn = state.isSuperAdmin
            ? "\x3Cbutton type='button' class='btn btn-danger btn-sm js-del-report' data-id='" + esc(r._id) + "'\x3EUsuń\x3C/button\x3E"
            : "";
        html +=
            "\x3Cdiv class='item-card'\x3E" +
                "\x3Cdiv class='item-head'\x3E" +
                    "\x3Cstrong style='font-size:0.96rem;'\x3E" + esc(r.name || "Anonim") + " \x3Ca href='tel:" + esc(r.phone || "") + "' style='color:var(--primary); text-decoration:none; margin-left:6px;'\x3E" + esc(r.phone || "") + "\x3C/a\x3E\x3C/strong\x3E" +
                    "\x3Cspan class='status-pill " + pillCls + "'\x3E" + esc(st) + "\x3C/span\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv class='item-meta'\x3E" +
                    "\x3Cspan\x3EData: " + esc(formatDateTime(r._ts)) + "\x3C/span\x3E" +
                    "\x3Cspan\x3EWersja: " + esc(r.version || "?") + " (b" + esc(r.appBuild || "?") + ")\x3C/span\x3E" +
                    "\x3Cspan\x3ESekcja: " + esc(r.userSection || "—") + "\x3C/span\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv style='font-size:0.9rem; line-height:1.5; white-space:pre-line; background:rgba(0,0,0,0.22); padding:10px 12px; border-radius:8px;'\x3E" + esc(r.desc || "") + "\x3C/div\x3E" +
                "\x3Cdiv class='field' style='margin-top:10px; margin-bottom:0;'\x3E" +
                    "\x3Clabel\x3ENotatka administratora\x3C/label\x3E" +
                    "\x3Cinput type='text' class='js-report-note' data-id='" + esc(r._id) + "' value='" + esc(r.adminNote || "") + "' maxlength='1000' placeholder='Dodaj notatkę wewnętrzną...'\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv class='item-actions'\x3E" +
                    "\x3Cbutton type='button' class='btn btn-ghost btn-sm js-set-report-status' data-id='" + esc(r._id) + "' data-status='Nowe'\x3ENowe\x3C/button\x3E" +
                    "\x3Cbutton type='button' class='btn btn-warning btn-sm js-set-report-status' data-id='" + esc(r._id) + "' data-status='W trakcie'\x3EW trakcie\x3C/button\x3E" +
                    "\x3Cbutton type='button' class='btn btn-success btn-sm js-set-report-status' data-id='" + esc(r._id) + "' data-status='Rozwiązane'\x3ERozwiązane\x3C/button\x3E" +
                    delBtn +
                "\x3C/div\x3E" +
            "\x3C/div\x3E";
    });
    container.innerHTML = html;
}

async function updateReportStatus(reportId, newStatus) {
    const noteEl = document.querySelector(".js-report-note[data-id='" + reportId + "']");
    const noteVal = noteEl ? String(noteEl.value || "").trim().slice(0, 1000) : "";
    await updateDoc(doc(db, "zgloszenia_awarii", reportId), {
        status: newStatus,
        adminNote: noteVal,
        updatedAt: serverTimestamp(),
        updatedBy: String((state.user && state.user.email) || "").slice(0, 160)
    });
    await writeAuditLog("report_status_update", reportId, "Status: " + newStatus);
    showToast("Zapisano status zgłoszenia: " + newStatus);
    await loadReports();
}

async function deleteReport(reportId) {
    if (!state.isSuperAdmin) return;
    if (!window.confirm("Trwale usunąć to zgłoszenie awarii?")) return;
    await deleteDoc(doc(db, "zgloszenia_awarii", reportId));
    await writeAuditLog("report_delete", reportId, "Trwale usunięto zgłoszenie awarii.");
    showToast("Usunięto zgłoszenie.");
    await loadReports();
}

// =============================================================================
// LOGI DIAGNOSTYCZNE BETA (beta_logs) — POGRUPOWANE PER URZĄDZENIE (clientId)
// =============================================================================
const LOG_LEVEL_RANK = { info: 1, warn: 2, error: 3, fatal: 4 };
let activeModalDeviceClientId = null;
let activeModalLogFilter = "all";

function buildBetaLogsDeviceMap() {
    const telByClient = {};
    (state.telemetryClients || []).forEach(function(t) {
        telByClient[t._id] = t;
    });

    const map = {};
    (state.betaLogs || []).forEach(function(b) {
        const cid = String(b.clientId || b._id || "unknown");
        if (!map[cid]) {
            const tel = telByClient[cid] || null;
            map[cid] = {
                clientId: cid,
                deviceModel: b.deviceModel || "Urządzenie",
                androidSdk: b.androidSdk || 0,
                platform: b.platform || (tel && tel.platform) || "android",
                appVersion: b.appVersion || (tel && tel.appVersion) || "?",
                appBuild: b.appBuild || (tel && tel.appBuild) || "?",
                nativeVersionCode: b.nativeVersionCode || (tel && tel.nativeVersionCode) || "?",
                userSection: (tel && tel.userSection) || "",
                networkType: (tel && tel.networkType) || "",
                lastTrainNumber: b.trainNumber || "",
                lastTs: b._ts || 0,
                maxLevel: "info",
                maxRank: 1,
                batchCount: 0,
                eventCount: 0,
                errorCount: 0,
                categoriesSet: new Set(),
                batches: [],
                entries: []
            };
        }
        const g = map[cid];
        g.batches.push(b);
        g.batchCount += 1;
        g.eventCount += Number(b.eventCount || (b._entries ? b._entries.length : 0));
        g.errorCount += Number(b.errorCount || 0);
        if ((b._ts || 0) > g.lastTs) {
            g.lastTs = b._ts || 0;
            if (b.appVersion) g.appVersion = b.appVersion;
            if (b.appBuild) g.appBuild = b.appBuild;
            if (b.nativeVersionCode) g.nativeVersionCode = b.nativeVersionCode;
            if (b.deviceModel) g.deviceModel = b.deviceModel;
            if (b.androidSdk) g.androidSdk = b.androidSdk;
        }
        if (!g.lastTrainNumber && b.trainNumber) {
            g.lastTrainNumber = b.trainNumber;
        }
        const bLvl = String(b.maxLevel || "info").toLowerCase();
        const bRank = LOG_LEVEL_RANK[bLvl] || 1;
        if (bRank > g.maxRank) {
            g.maxRank = bRank;
            g.maxLevel = bLvl;
        }
        (Array.isArray(b.categories) ? b.categories : []).forEach(function(c) {
            g.categoriesSet.add(c);
        });
        (Array.isArray(b._entries) ? b._entries : []).forEach(function(ev) {
            g.entries.push(Object.assign({ _batchId: b._id, _ver: b.appVersion, _train: b.trainNumber || "" }, ev));
        });
    });

    Object.keys(map).forEach(function(cid) {
        const g = map[cid];
        g.categories = Array.from(g.categoriesSet);
        g.entries.sort(function(a, b) { return (Number(b.t) || 0) - (Number(a.t) || 0); });
    });
    return map;
}

async function loadBetaLogs() {
    const qRef = query(collection(db, "beta_logs"), orderBy("createdAt", "desc"), limit(200));
    const snap = await getDocs(qRef);
    const rows = [];
    snap.forEach(function(d) {
        const data = d.data() || {};
        data._id = d.id;
        data._ts = tsToMs(data.createdAt) || Number(data.endedAt || 0);
        try {
            data._entries = JSON.parse(data.entriesJson || "[]");
            if (!Array.isArray(data._entries)) data._entries = [];
        } catch (e) {
            data._entries = [];
        }
        rows.push(data);
    });
    state.betaLogs = rows;
    renderBetaLogs();
}

function renderBetaLogs() {
    const allBatches = state.betaLogs;
    const deviceMap = buildBetaLogsDeviceMap();
    const devices = Object.values(deviceMap).sort(function(a, b) { return b.lastTs - a.lastTs; });

    let totalEvents = 0;
    let totalErrors = 0;
    devices.forEach(function(g) {
        totalEvents += g.eventCount;
        totalErrors += g.errorCount;
    });

    const badge = document.getElementById("countBetaLogs");
    if (badge) {
        badge.textContent = String(totalErrors > 0 ? totalErrors : devices.length);
        badge.classList.toggle("is-alert", totalErrors > 0);
    }
    const elBatches = document.getElementById("kpiLogsBatches");
    if (elBatches) elBatches.textContent = String(allBatches.length);
    const elEvents = document.getElementById("kpiLogsEvents");
    if (elEvents) elEvents.textContent = String(totalEvents);
    const elErrs = document.getElementById("kpiLogsErrors");
    if (elErrs) elErrs.textContent = String(totalErrors);
    const elDevs = document.getElementById("kpiLogsDevices");
    if (elDevs) elDevs.textContent = String(devices.length);

    const searchQ = String((document.getElementById("betaLogsSearch") && document.getElementById("betaLogsSearch").value) || "").trim().toLowerCase();
    const lvlFilter = String((document.getElementById("betaLogsLevelFilter") && document.getElementById("betaLogsLevelFilter").value) || "all");
    const catFilter = String((document.getElementById("betaLogsCatFilter") && document.getElementById("betaLogsCatFilter").value) || "all");

    const filtered = devices.filter(function(g) {
        if (lvlFilter === "error" && g.errorCount <= 0) return false;
        if (lvlFilter === "warn" && g.maxLevel === "info") return false;
        if (catFilter !== "all" && g.categories.indexOf(catFilter) === -1) return false;
        if (searchQ) {
            const hay = [
                g.clientId, g.deviceModel, g.userSection, g.lastTrainNumber, g.appVersion,
                g.categories.join(" "),
                g.batches.map(function(b) { return b.entriesJson || ""; }).join(" ")
            ].join(" ").toLowerCase();
            if (hay.indexOf(searchQ) === -1) return false;
        }
        return true;
    });

    const container = document.getElementById("betaLogsListContainer");
    if (!container) return;
    if (filtered.length === 0) {
        container.innerHTML = "\x3Cp style='color:var(--muted); text-align:center; padding:18px;'\x3EBrak urządzeń pasujących do filtra.\x3C/p\x3E";
        return;
    }

    let html = "";
    filtered.forEach(function(g) {
        const lvl = g.maxLevel || "info";
        const pillCls = (lvl === "error" || lvl === "fatal") ? "st-nowe" : (lvl === "warn" ? "st-trakcie" : "st-rozwiazane");
        const catsHtml = g.categories.map(function(c) {
            return "\x3Cspan class='stat-chip' style='font-size:0.74rem; padding:3px 8px;'\x3E" + esc(c) + "\x3C/span\x3E";
        }).join(" ");
        const secBadge = g.userSection
            ? " • \x3Cspan style='color:var(--ok); font-weight:700;'\x3E" + esc(g.userSection) + "\x3C/span\x3E"
            : "";
        const trainBadge = g.lastTrainNumber
            ? " • \x3Cstrong style='color:var(--primary);'\x3EPoc. " + esc(g.lastTrainNumber) + "\x3C/strong\x3E"
            : "";
        const delBtn = state.isSuperAdmin
            ? "\x3Cbutton type='button' class='btn btn-danger btn-sm js-del-device-logs' data-client-id='" + esc(g.clientId) + "'\x3EUsuń logi (" + g.batchCount + ")\x3C/button\x3E"
            : "";
        html +=
            "\x3Cdiv class='item-card'\x3E" +
                "\x3Cdiv class='item-head'\x3E" +
                    "\x3Cdiv\x3E" +
                        "\x3Cstrong style='font-size:1rem;'\x3E" + esc(g.deviceModel) + "\x3C/strong\x3E" + secBadge + trainBadge +
                        "\x3Cdiv style='font-size:0.78rem; color:var(--muted); margin-top:2px;'\x3E\x3Ccode\x3E" + esc(g.clientId) + "\x3C/code\x3E • " + esc(g.appVersion) + " (b" + esc(g.appBuild) + " / SDK " + esc(g.androidSdk) + ")\x3C/div\x3E" +
                    "\x3C/div\x3E" +
                    "\x3Cspan class='status-pill " + pillCls + "'\x3E" + esc(lvl.toUpperCase()) + " • " + esc(g.eventCount) + " zd." + (g.errorCount > 0 ? (" (" + g.errorCount + " err)") : "") + "\x3C/span\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv class='item-meta'\x3E" +
                    "\x3Cspan\x3EOstatnia paczka: " + esc(formatDateTime(g.lastTs)) + "\x3C/span\x3E" +
                    "\x3Cspan\x3EPołączonych paczek: \x3Cstrong\x3E" + esc(g.batchCount) + "\x3C/strong\x3E\x3C/span\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv style='display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px;'\x3E" + catsHtml + "\x3C/div\x3E" +
                "\x3Cdiv class='item-actions'\x3E" +
                    "\x3Cbutton type='button' class='btn btn-primary btn-sm js-open-device-logs' data-client-id='" + esc(g.clientId) + "'\x3EPokaż oś czasu urządzenia (" + esc(g.eventCount) + ")\x3C/button\x3E" +
                    "\x3Cbutton type='button' class='btn btn-ghost btn-sm js-dl-device-logs' data-client-id='" + esc(g.clientId) + "'\x3EPobierz JSON\x3C/button\x3E" +
                    delBtn +
                "\x3C/div\x3E" +
            "\x3C/div\x3E";
    });
    container.innerHTML = html;
}

function renderDeviceLogsModalBody() {
    if (!activeModalDeviceClientId) return;
    const deviceMap = buildBetaLogsDeviceMap();
    const g = deviceMap[activeModalDeviceClientId];
    if (!g) return;

    document.getElementById("historyModalTitle").textContent = "Logi urządzenia: " + g.deviceModel + (g.userSection ? (" (" + g.userSection + ")") : "");

    const filterBtns = [
        { k: "all", lbl: "Wszystkie (" + g.entries.length + ")" },
        { k: "error", lbl: "Błędy (" + g.errorCount + ")" },
        { k: "warn", lbl: "Ostrzeżenia+" },
        { k: "gps", lbl: "GPS" },
        { k: "duty", lbl: "Obsługa / PLK" },
        { k: "alert", lbl: "Alerty / TTS" }
    ].map(function(f) {
        const cls = activeModalLogFilter === f.k ? "btn-primary" : "btn-ghost";
        return "\x3Cbutton type='button' class='btn " + cls + " btn-sm js-modal-log-filter' data-filter='" + f.k + "'\x3E" + esc(f.lbl) + "\x3C/button\x3E";
    }).join(" ");

    const list = g.entries.filter(function(ev) {
        const lvl = String(ev.l || "info").toLowerCase();
        const cat = String(ev.c || "").toLowerCase();
        if (activeModalLogFilter === "error") return lvl === "error" || lvl === "fatal";
        if (activeModalLogFilter === "warn") return lvl === "warn" || lvl === "error" || lvl === "fatal";
        if (activeModalLogFilter === "gps") return cat === "gps";
        if (activeModalLogFilter === "duty") return cat === "duty" || cat === "plk";
        if (activeModalLogFilter === "alert") return cat === "alert" || cat === "tts";
        return true;
    });

    let body =
        "\x3Cdiv style='font-size:0.78rem; color:var(--muted); margin-bottom:10px;'\x3E" +
            "ID: \x3Ccode\x3E" + esc(g.clientId) + "\x3C/code\x3E • " + esc(g.appVersion) + " (b" + esc(g.appBuild) + ", nat:" + esc(g.nativeVersionCode) + ") • SDK: " + esc(g.androidSdk) + " • Paczek: " + esc(g.batchCount) +
        "\x3C/div\x3E" +
        "\x3Cdiv style='display:flex; flex-wrap:wrap; gap:6px; margin-bottom:12px;'\x3E" + filterBtns + "\x3C/div\x3E";

    if (list.length === 0) {
        body += "\x3Cp style='color:var(--muted);'\x3EBrak zdarzeń w tym filtrze.\x3C/p\x3E";
    } else {
        list.slice(0, 300).forEach(function(ev) {
            const lvl = String(ev.l || "info").toLowerCase();
            const borderCol = (lvl === "error" || lvl === "fatal") ? "#ef4444" : (lvl === "warn" ? "#f59e0b" : "#334155");
            const dataStr = ev.d ? JSON.stringify(ev.d) : "";
            const verTag = ev._ver ? (" • " + ev._ver) : "";
            body +=
                "\x3Cdiv class='item-card' style='padding:10px; border-left:3px solid " + borderCol + ";'\x3E" +
                    "\x3Cdiv style='display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap; font-size:0.82rem;'\x3E" +
                        "\x3Cstrong\x3E[" + esc(lvl.toUpperCase()) + " / " + esc(ev.c || "?") + " / " + esc(ev.s || "?") + "] " + esc(ev.e || "event") + "\x3C/strong\x3E" +
                        "\x3Cspan style='color:var(--primary); font-variant-numeric:tabular-nums;'\x3E" + esc(formatDateTime(Number(ev.t || 0)) + verTag) + "\x3C/span\x3E" +
                    "\x3C/div\x3E" +
                    (dataStr ? ("\x3Ccode style='display:block; margin-top:6px; font-size:0.75rem; color:var(--muted); word-break:break-all; background:rgba(0,0,0,0.22); padding:6px 8px; border-radius:6px;'\x3E" + esc(dataStr) + "\x3C/code\x3E") : "") +
                "\x3C/div\x3E";
        });
    }
    document.getElementById("historyModalBody").innerHTML = body;
}

function openBetaLogsDeviceModal(clientId) {
    activeModalDeviceClientId = clientId;
    activeModalLogFilter = "all";
    renderDeviceLogsModalBody();
    document.getElementById("historyModal").classList.remove("hidden");
}

function downloadBetaLogsDeviceJson(clientId) {
    const deviceMap = buildBetaLogsDeviceMap();
    const g = deviceMap[clientId];
    if (!g) return;
    const exportObj = {
        clientId: g.clientId,
        deviceModel: g.deviceModel,
        androidSdk: g.androidSdk,
        platform: g.platform,
        appVersion: g.appVersion,
        appBuild: g.appBuild,
        nativeVersionCode: g.nativeVersionCode,
        userSection: g.userSection || null,
        batchCount: g.batchCount,
        eventCount: g.eventCount,
        errorCount: g.errorCount,
        exportedAt: formatDateTime(Date.now()),
        entries: g.entries.map(function(ev) {
            return { t: ev.t, time: formatDateTime(Number(ev.t || 0)), l: ev.l, c: ev.c, s: ev.s, e: ev.e, ver: ev._ver || "", d: ev.d || undefined };
        })
    };
    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "stacja-alert-device-" + g.clientId.replace(/[^a-zA-Z0-9_-]/g, "_") + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}

async function deleteDeviceBetaLogs(clientId) {
    if (!state.isSuperAdmin || !clientId) return;
    const toDelete = state.betaLogs.filter(function(b) { return b.clientId === clientId; });
    if (toDelete.length === 0) return;
    if (!window.confirm("Usunąć wszystkie (" + toDelete.length + ") paczki logów urządzenia " + clientId + "?")) return;
    for (let i = 0; i < toDelete.length; i++) {
        await deleteDoc(doc(db, "beta_logs", toDelete[i]._id));
    }
    await writeAuditLog("beta_logs_device_delete", clientId, "Usunięto " + toDelete.length + " paczek logów urządzenia.");
    showToast("Usunięto " + toDelete.length + " paczek logów urządzenia.");
    await loadBetaLogs();
    if (hasModule("telemetry")) renderTelemetry();
}

async function purgeExpiredBetaLogs() {
    if (!state.isSuperAdmin) return;
    const now = Date.now();
    const expired = state.betaLogs.filter(function(b) {
        const expMs = tsToMs(b.expiresAt);
        if (expMs > 0) return expMs <= now;
        return b._ts > 0 && (now - b._ts) > 14 * 24 * 3600 * 1000;
    });
    if (expired.length === 0) {
        showToast("Brak przeterminowanych paczek (> 14 dni).");
        return;
    }
    if (!window.confirm("Usunąć " + expired.length + " przeterminowanych paczek logów (> 14 dni)?")) return;
    for (let i = 0; i < expired.length; i++) {
        await deleteDoc(doc(db, "beta_logs", expired[i]._id));
    }
    await writeAuditLog("beta_logs_purge", "beta_logs", "Usunięto " + expired.length + " paczek > 14 dni.");
    showToast("Usunięto " + expired.length + " starych paczek logów.");
    await loadBetaLogs();
}

// =============================================================================
// KONFIGURACJA I KOMUNIKATY (system/config)
// =============================================================================
async function loadSystemConfig() {
    const snap = await getDoc(doc(db, "system", "config"));
    if (snap.exists()) {
        const d = snap.data() || {};
        state.systemConfig = {
            maintenanceMode: Boolean(d.maintenanceMode),
            maintenanceMessage: String(d.maintenanceMessage || ""),
            disableTelemetry: Boolean(d.disableTelemetry),
            minAppBuild: Math.max(0, parseInt(d.minAppBuild || "0", 10) || 0),
            minAppVersion: String(d.minAppVersion || ""),
            minAppMessage: String(d.minAppMessage || ""),
            betaLogsEnabled: d.betaLogsEnabled !== false,
            betaLogsMinLevel: (d.betaLogsMinLevel === "warn" || d.betaLogsMinLevel === "error") ? d.betaLogsMinLevel : "info",
            betaDebugClients: Array.isArray(d.betaDebugClients) ? d.betaDebugClients.slice(0, 30) : [],
            announcements: Array.isArray(d.announcements) ? d.announcements : []
        };
    } else {
        state.systemConfig = {
            maintenanceMode: false,
            maintenanceMessage: "",
            disableTelemetry: false,
            minAppBuild: 0,
            minAppVersion: "",
            minAppMessage: "",
            betaLogsEnabled: true,
            betaLogsMinLevel: "info",
            betaDebugClients: [],
            announcements: []
        };
    }
    renderSystemConfig();
}

function renderSystemConfig() {
    document.getElementById("cfgMaintenanceMode").checked = state.systemConfig.maintenanceMode;
    document.getElementById("cfgMaintenanceMsg").value = state.systemConfig.maintenanceMessage;
    document.getElementById("cfgDisableTelemetry").checked = state.systemConfig.disableTelemetry;
    const elMinBuild = document.getElementById("cfgMinAppBuild");
    if (elMinBuild) elMinBuild.value = String(state.systemConfig.minAppBuild || 0);
    const elMinVer = document.getElementById("cfgMinAppVersion");
    if (elMinVer) elMinVer.value = state.systemConfig.minAppVersion || "";
    const elMinMsg = document.getElementById("cfgMinAppMessage");
    if (elMinMsg) elMinMsg.value = state.systemConfig.minAppMessage || "";
    const elBetaEn = document.getElementById("cfgBetaLogsEnabled");
    if (elBetaEn) elBetaEn.checked = state.systemConfig.betaLogsEnabled !== false;
    const elBetaLvl = document.getElementById("cfgBetaLogsMinLevel");
    if (elBetaLvl) elBetaLvl.value = state.systemConfig.betaLogsMinLevel || "info";

    const container = document.getElementById("announcementsListContainer");
    const list = state.systemConfig.announcements;
    if (!list || list.length === 0) {
        container.innerHTML = "\x3Cp style='color:var(--muted); font-size:0.86rem;'\x3EBrak aktywnych komunikatów w aplikacji Stacja Alert.\x3C/p\x3E";
        return;
    }

    let html = "";
    list.forEach(function(a, idx) {
        const isActive = a.active !== false;
        const typeLabel = a.type === "danger" ? "Pilny alarm" : (a.type === "warning" ? "Ostrzeżenie" : "Informacja");
        html +=
            "\x3Cdiv class='item-card'\x3E" +
                "\x3Cdiv class='item-head'\x3E" +
                    "\x3Cstrong\x3E" + esc(a.title || "Komunikat") + "\x3C/strong\x3E" +
                    "\x3Cspan class='status-pill " + (isActive ? "st-rozwiazane" : "st-nowe") + "'\x3E" + (isActive ? "Widoczny" : "Ukryty") + " • " + esc(typeLabel) + "\x3C/span\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv style='font-size:0.86rem; color:var(--muted); white-space:pre-line;'\x3E" + esc(a.message || "") + "\x3C/div\x3E" +
                "\x3Cdiv class='item-actions'\x3E" +
                    "\x3Cbutton type='button' class='btn btn-ghost btn-sm js-toggle-ann' data-idx='" + idx + "'\x3E" + (isActive ? "Ukryj" : "Aktywuj") + "\x3C/button\x3E" +
                    "\x3Cbutton type='button' class='btn btn-danger btn-sm js-del-ann' data-idx='" + idx + "'\x3EUsuń\x3C/button\x3E" +
                "\x3C/div\x3E" +
            "\x3C/div\x3E";
    });
    container.innerHTML = html;
}

function sanitizeAnnouncementsForRules(list) {
    if (!Array.isArray(list)) return [];
    const allowedTypes = ["info", "warning", "danger"];
    return list.slice(0, 20).map(function(a, idx) {
        const typeVal = allowedTypes.indexOf(a && a.type) !== -1 ? a.type : "info";
        const createdVal = parseInt(a && a.createdAt, 10);
        return {
            id: String((a && a.id) || ("ann_" + Date.now() + "_" + idx)).slice(0, 64),
            title: String((a && a.title) || "Komunikat").trim().slice(0, 120) || "Komunikat",
            message: String((a && a.message) || "-").trim().slice(0, 1000) || "-",
            type: typeVal,
            active: (a && a.active !== false),
            createdAt: (createdVal && createdVal > 0) ? createdVal : Date.now()
        };
    });
}

async function saveSystemConfigToFirestore() {
    const cleanAnn = sanitizeAnnouncementsForRules(state.systemConfig.announcements);
    const elBetaEn = document.getElementById("cfgBetaLogsEnabled");
    const elBetaLvl = document.getElementById("cfgBetaLogsMinLevel");
    const betaLvlRaw = elBetaLvl ? String(elBetaLvl.value || "info") : "info";
    const betaLvl = (betaLvlRaw === "warn" || betaLvlRaw === "error") ? betaLvlRaw : "info";
    const elMinBuild = document.getElementById("cfgMinAppBuild");
    const elMinVer = document.getElementById("cfgMinAppVersion");
    const elMinMsg = document.getElementById("cfgMinAppMessage");
    const minBuildVal = Math.max(0, Math.min(100000, parseInt(elMinBuild ? elMinBuild.value : "0", 10) || 0));
    const payload = {
        maintenanceMode: Boolean(document.getElementById("cfgMaintenanceMode").checked),
        maintenanceMessage: String(document.getElementById("cfgMaintenanceMsg").value || "").trim().slice(0, 500),
        disableTelemetry: Boolean(document.getElementById("cfgDisableTelemetry").checked),
        minAppBuild: minBuildVal,
        minAppVersion: String(elMinVer ? elMinVer.value : "").trim().slice(0, 40),
        minAppMessage: String(elMinMsg ? elMinMsg.value : "").trim().slice(0, 400),
        betaLogsEnabled: elBetaEn ? Boolean(elBetaEn.checked) : true,
        betaLogsMinLevel: betaLvl,
        announcements: cleanAnn,
        updatedAt: serverTimestamp(),
        updatedBy: String((state.user && state.user.email) || "").slice(0, 160)
    };
    if (Array.isArray(state.systemConfig.betaDebugClients) && state.systemConfig.betaDebugClients.length > 0) {
        payload.betaDebugClients = state.systemConfig.betaDebugClients
            .map(function(x) { return String(x || "").trim(); })
            .filter(Boolean)
            .slice(0, 30);
    }
    await setDoc(doc(db, "system", "config"), payload);
    state.systemConfig.maintenanceMode = payload.maintenanceMode;
    state.systemConfig.maintenanceMessage = payload.maintenanceMessage;
    state.systemConfig.disableTelemetry = payload.disableTelemetry;
    state.systemConfig.minAppBuild = payload.minAppBuild;
    state.systemConfig.minAppVersion = payload.minAppVersion;
    state.systemConfig.minAppMessage = payload.minAppMessage;
    state.systemConfig.betaLogsEnabled = payload.betaLogsEnabled;
    state.systemConfig.betaLogsMinLevel = payload.betaLogsMinLevel;
    state.systemConfig.announcements = cleanAnn;
    await writeAuditLog(
        "config_update",
        "system/config",
        "maintenance=" + payload.maintenanceMode + ", minBuild=" + payload.minAppBuild + ", disableTelemetry=" + payload.disableTelemetry + ", betaLogs=" + payload.betaLogsEnabled + "(" + payload.betaLogsMinLevel + "), ann=" + cleanAnn.length
    );
    showToast("Zapisano konfigurację Stacja Alert w Firestore.");
    renderSystemConfig();
}

// =============================================================================
// ZARZĄDZANIE KONTAMI ADMINISTRATORÓW (SUPER ADMIN ONLY)
// =============================================================================
async function loadAdmins() {
    if (!state.isSuperAdmin) return;
    const snap = await getDocs(collection(db, "admins"));
    const rows = [];
    snap.forEach(function(d) {
        const data = d.data() || {};
        data._id = d.id;
        rows.push(data);
    });
    rows.sort(function(a, b) {
        if (!a.active && b.active) return -1;
        if (a.active && !b.active) return 1;
        return String(a.email || "").localeCompare(String(b.email || ""));
    });
    state.admins = rows;
    renderAdmins();
}

function renderAdmins() {
    const pendingCnt = state.admins.filter(function(a) { return !a.active; }).length;
    const badge = document.getElementById("countPendingAdmins");
    badge.textContent = String(pendingCnt);
    badge.classList.toggle("is-alert", pendingCnt > 0);

    const container = document.getElementById("adminsListContainer");
    if (state.admins.length === 0) {
        container.innerHTML = "\x3Cp style='color:var(--muted);'\x3EBrak kont.\x3C/p\x3E";
        return;
    }

    let html = "";
    state.admins.forEach(function(a) {
        const isSelf = state.user && a._id === state.user.uid;
        const isBootstrapRow = String(a.email || "").toLowerCase() === BOOTSTRAP_SUPERADMIN_EMAIL;
        const roleCls = a.role === "superadmin" ? "role-superadmin" : (a.active ? "role-admin" : "role-pending");
        const roleTxt = a.role === "superadmin"
            ? "Super Admin"
            : (a.active ? "Administrator (Aktywny)" : "Nieaktywne (Oczekuje)");
        const mods = Array.isArray(a.modules) ? a.modules : [];

        let modulesHtml = "";
        if (a.active && a.role === "admin" && !isSelf) {
            const checkboxes = ALL_MODULES.map(function(modKey) {
                const checked = mods.indexOf(modKey) !== -1 ? " checked" : "";
                return "\x3Clabel style='display:inline-flex; align-items:center; gap:6px; padding:6px 10px; border-radius:999px; background:rgba(15,23,42,0.55); border:1px solid var(--border); font-size:0.8rem; cursor:pointer; min-height:36px;'\x3E" +
                    "\x3Cinput type='checkbox' class='js-admin-mod-chk' data-uid='" + esc(a._id) + "' data-mod='" + esc(modKey) + "'" + checked + "\x3E" +
                    "\x3Cspan\x3E" + esc(MODULE_LABELS[modKey] || modKey) + "\x3C/span\x3E" +
                "\x3C/label\x3E";
            }).join("");
            modulesHtml = "\x3Cdiv style='margin-top:10px; display:flex; flex-wrap:wrap; align-items:center; gap:8px;'\x3E" +
                "\x3Cspan style='font-size:0.78rem; color:var(--muted); font-weight:700;'\x3EModuły:\x3C/span\x3E" +
                checkboxes +
                "\x3Cbutton type='button' class='btn btn-primary btn-sm js-admin-act' data-uid='" + esc(a._id) + "' data-op='save_modules'\x3EZapisz moduły\x3C/button\x3E" +
            "\x3C/div\x3E";
        } else if (a.role === "superadmin") {
            modulesHtml = "\x3Cdiv style='margin-top:8px; font-size:0.78rem; color:var(--muted);'\x3EModuły: pełny dostęp (wszystkie moduły + zarządzanie kontami)\x3C/div\x3E";
        }

        let actionsHtml = "";
        if (isSelf) {
            actionsHtml = "\x3Cspan style='font-size:0.8rem; color:var(--muted);'\x3ETo jest Twoje bieżące konto\x3C/span\x3E";
        } else if (isBootstrapRow) {
            actionsHtml = "\x3Cspan style='font-size:0.8rem; color:var(--muted);'\x3EGłówne konto właściciela (chronione regułami)\x3C/span\x3E";
        } else {
            if (!a.active) {
                actionsHtml += "\x3Cbutton type='button' class='btn btn-success btn-sm js-admin-act' data-uid='" + esc(a._id) + "' data-op='activate_admin'\x3EAktywuj jako Admin\x3C/button\x3E";
            } else {
                actionsHtml += "\x3Cbutton type='button' class='btn btn-warning btn-sm js-admin-act' data-uid='" + esc(a._id) + "' data-op='deactivate'\x3EDezaktywuj\x3C/button\x3E";
            }
            if (a.role !== "superadmin") {
                actionsHtml += "\x3Cbutton type='button' class='btn btn-ghost btn-sm js-admin-act' data-uid='" + esc(a._id) + "' data-op='make_superadmin'\x3ENadaj Super Admina\x3C/button\x3E";
            } else {
                actionsHtml += "\x3Cbutton type='button' class='btn btn-ghost btn-sm js-admin-act' data-uid='" + esc(a._id) + "' data-op='make_admin'\x3EZmień na Admina\x3C/button\x3E";
            }
            actionsHtml += "\x3Cbutton type='button' class='btn btn-danger btn-sm js-admin-act' data-uid='" + esc(a._id) + "' data-op='delete'\x3EUsuń\x3C/button\x3E";
        }

        html +=
            "\x3Cdiv class='item-card'\x3E" +
                "\x3Cdiv class='item-head'\x3E" +
                    "\x3Cdiv\x3E" +
                        "\x3Cstrong\x3E" + esc(a.displayName || a.email || a._id) + "\x3C/strong\x3E" +
                        "\x3Cdiv style='font-size:0.8rem; color:var(--muted);'\x3E" + esc(a.email || "") + " • " + esc(a.provider || "password") + "\x3C/div\x3E" +
                    "\x3C/div\x3E" +
                    "\x3Cspan class='role-badge " + roleCls + "'\x3E" + esc(roleTxt) + "\x3C/span\x3E" +
                "\x3C/div\x3E" +
                "\x3Cdiv class='item-meta'\x3E" +
                    "\x3Cspan\x3EUtworzono: " + esc(formatDateTime(tsToMs(a.createdAt))) + "\x3C/span\x3E" +
                    "\x3Cspan\x3EOstatnie logowanie: " + esc(formatDateTime(tsToMs(a.lastLoginAt))) + "\x3C/span\x3E" +
                "\x3C/div\x3E" +
                modulesHtml +
                "\x3Cdiv class='item-actions'\x3E" + actionsHtml + "\x3C/div\x3E" +
            "\x3C/div\x3E";
    });
    container.innerHTML = html;
}

async function handleAdminAccountAction(uid, op) {
    if (!state.isSuperAdmin || !uid) return;
    const ref = doc(db, "admins", uid);
    const actor = String((state.user && state.user.email) || "").slice(0, 160);
    if (op === "delete") {
        if (!window.confirm("Usunąć profil tego administratora z bazy Firestore?")) return;
        await deleteDoc(ref);
        await writeAuditLog("admin_delete", uid, "Usunięto konto administratora.");
        showToast("Usunięto konto administratora.");
    } else if (op === "activate_admin") {
        await updateDoc(ref, { active: true, role: "admin", modules: ALL_MODULES.slice(), updatedAt: serverTimestamp(), updatedBy: actor });
        await writeAuditLog("admin_activate", uid, "Aktywowano jako admin z modułami: " + ALL_MODULES.join(", "));
        showToast("Aktywowano konto jako Administrator.");
    } else if (op === "deactivate") {
        await updateDoc(ref, { active: false, role: "pending", modules: [], updatedAt: serverTimestamp(), updatedBy: actor });
        await writeAuditLog("admin_deactivate", uid, "Dezaktywowano konto i cofnięto moduły.");
        showToast("Konto zostało dezaktywowane.");
    } else if (op === "make_superadmin") {
        if (!window.confirm("Nadać temu kontu pełne uprawnienia Super Administratora?")) return;
        await updateDoc(ref, { active: true, role: "superadmin", modules: ALL_MODULES.slice(), updatedAt: serverTimestamp(), updatedBy: actor });
        await writeAuditLog("admin_promote_superadmin", uid, "Nadano rolę Super Admin.");
        showToast("Nadano rolę Super Administratora.");
    } else if (op === "make_admin") {
        await updateDoc(ref, { active: true, role: "admin", modules: ALL_MODULES.slice(), updatedAt: serverTimestamp(), updatedBy: actor });
        await writeAuditLog("admin_demote_admin", uid, "Zmieniono rolę na Admin.");
        showToast("Zmieniono rolę na Administrator.");
    } else if (op === "save_modules") {
        const selected = [];
        document.querySelectorAll(".js-admin-mod-chk[data-uid='" + uid + "']").forEach(function(chk) {
            if (chk.checked && ALL_MODULES.indexOf(chk.dataset.mod) !== -1) {
                selected.push(chk.dataset.mod);
            }
        });
        await updateDoc(ref, { active: true, role: "admin", modules: selected, updatedAt: serverTimestamp(), updatedBy: actor });
        await writeAuditLog("admin_modules_update", uid, "Moduły: " + (selected.join(", ") || "brak"));
        showToast("Zapisano moduły dostępu (" + selected.length + ").");
    }
    await loadAdmins();
}

// =============================================================================
// ZDARZENIA UI I AUTH
// =============================================================================
function bindUiEvents() {
    document.getElementById("tabLoginBtn").addEventListener("click", function() {
        showAuthError("");
        document.getElementById("tabLoginBtn").classList.add("active");
        document.getElementById("tabRegisterBtn").classList.remove("active");
        document.getElementById("loginForm").classList.remove("hidden");
        document.getElementById("registerForm").classList.add("hidden");
    });

    document.getElementById("tabRegisterBtn").addEventListener("click", function() {
        showAuthError("");
        document.getElementById("tabRegisterBtn").classList.add("active");
        document.getElementById("tabLoginBtn").classList.remove("active");
        document.getElementById("registerForm").classList.remove("hidden");
        document.getElementById("loginForm").classList.add("hidden");
    });

    document.getElementById("btnGoogleLogin").addEventListener("click", async function() {
        showAuthError("");
        try {
            await signInWithPopup(auth, googleProvider);
        } catch (err) {
            showAuthError(formatAuthError(err));
        }
    });

    document.getElementById("loginForm").addEventListener("submit", async function(ev) {
        ev.preventDefault();
        showAuthError("");
        const email = document.getElementById("loginEmail").value.trim();
        const pass = document.getElementById("loginPassword").value;
        try {
            await signInWithEmailAndPassword(auth, email, pass);
        } catch (err) {
            showAuthError(formatAuthError(err));
        }
    });

    document.getElementById("registerForm").addEventListener("submit", async function(ev) {
        ev.preventDefault();
        showAuthError("");
        const name = document.getElementById("regName").value.trim().slice(0, 100);
        const email = document.getElementById("regEmail").value.trim();
        const pass = document.getElementById("regPassword").value;
        try {
            const cred = await createUserWithEmailAndPassword(auth, email, pass);
            if (cred.user && name) {
                try { await updateProfile(cred.user, { displayName: name }); } catch (e) {}
            }
            showToast("Konto zostało utworzone i oczekuje na aktywację przez Super Admina.");
        } catch (err) {
            showAuthError(formatAuthError(err));
        }
    });

    const doLogout = async function() {
        await signOut(auth);
        state.user = null;
        state.profile = null;
        state.isSuperAdmin = false;
        setScreen("auth");
    };
    document.getElementById("btnAdminLogout").addEventListener("click", doLogout);
    document.getElementById("btnPendingLogout").addEventListener("click", doLogout);

    document.getElementById("btnCheckActivation").addEventListener("click", async function() {
        if (!state.user) return;
        await handleSignedInUser(state.user);
    });

    document.getElementById("btnRefreshAllData").addEventListener("click", loadAllAdminData);

    document.querySelectorAll(".nav-tab").forEach(function(btn) {
        btn.addEventListener("click", function() {
            switchTab(btn.dataset.tab);
        });
    });

    document.getElementById("telemetrySearch").addEventListener("input", renderTelemetry);

    document.getElementById("telemetryTableBody").addEventListener("click", function(ev) {
        const histBtn = ev.target.closest(".js-view-history");
        if (histBtn) {
            openClientHistoryModal(histBtn.dataset.id);
            return;
        }
        const logsBtn = ev.target.closest(".js-open-device-logs");
        if (logsBtn) {
            openBetaLogsDeviceModal(logsBtn.dataset.clientId);
            return;
        }
        const delBtn = ev.target.closest(".js-del-client");
        if (delBtn) {
            deleteTelemetryClient(delBtn.dataset.id);
        }
    });

    document.getElementById("historyModalBody").addEventListener("click", function(ev) {
        const fBtn = ev.target.closest(".js-modal-log-filter");
        if (fBtn) {
            activeModalLogFilter = fBtn.dataset.filter || "all";
            renderDeviceLogsModalBody();
        }
    });

    document.getElementById("btnCloseHistoryModal").addEventListener("click", function() {
        activeModalDeviceClientId = null;
        document.getElementById("historyModal").classList.add("hidden");
    });

    document.getElementById("reportFilterBtns").addEventListener("click", function(ev) {
        const btn = ev.target.closest("button[data-filter]");
        if (!btn) return;
        state.reportFilter = btn.dataset.filter;
        document.querySelectorAll("#reportFilterBtns button").forEach(function(b) {
            b.className = b.dataset.filter === state.reportFilter ? "btn btn-primary btn-sm" : "btn btn-ghost btn-sm";
        });
        renderReports();
    });

    document.getElementById("reportsListContainer").addEventListener("click", function(ev) {
        const stBtn = ev.target.closest(".js-set-report-status");
        if (stBtn) {
            updateReportStatus(stBtn.dataset.id, stBtn.dataset.status).catch(function(e) {
                showToast("Błąd zapisu statusu: " + e.message, true);
            });
            return;
        }
        const delBtn = ev.target.closest(".js-del-report");
        if (delBtn) {
            deleteReport(delBtn.dataset.id).catch(function(e) {
                showToast("Błąd usuwania: " + e.message, true);
            });
        }
    });

    document.getElementById("betaLogsSearch").addEventListener("input", renderBetaLogs);
    document.getElementById("betaLogsLevelFilter").addEventListener("change", renderBetaLogs);
    document.getElementById("betaLogsCatFilter").addEventListener("change", renderBetaLogs);
    const btnPurge = document.getElementById("btnPurgeOldBetaLogs");
    if (btnPurge) {
        btnPurge.addEventListener("click", function() {
            purgeExpiredBetaLogs().catch(function(e) {
                showToast("Błąd czyszczenia logów: " + e.message, true);
            });
        });
    }

    document.getElementById("betaLogsListContainer").addEventListener("click", function(ev) {
        const openBtn = ev.target.closest(".js-open-device-logs");
        if (openBtn) {
            openBetaLogsDeviceModal(openBtn.dataset.clientId);
            return;
        }
        const dlBtn = ev.target.closest(".js-dl-device-logs");
        if (dlBtn) {
            downloadBetaLogsDeviceJson(dlBtn.dataset.clientId);
            return;
        }
        const delBtn = ev.target.closest(".js-del-device-logs");
        if (delBtn) {
            deleteDeviceBetaLogs(delBtn.dataset.clientId).catch(function(e) {
                showToast("Błąd usuwania logów urządzenia: " + e.message, true);
            });
        }
    });

    document.getElementById("btnSaveSystemConfig").addEventListener("click", function() {
        saveSystemConfigToFirestore().catch(function(e) {
            showToast("Błąd zapisu konfiguracji: " + e.message, true);
        });
    });

    document.getElementById("btnAddAnnouncement").addEventListener("click", function() {
        const title = String(document.getElementById("annTitle").value || "").trim();
        const message = String(document.getElementById("annMessage").value || "").trim();
        const type = String(document.getElementById("annType").value || "info");
        if (!title || !message) {
            showToast("Wpisz tytuł oraz treść komunikatu.", true);
            return;
        }
        state.systemConfig.announcements.unshift({
            id: "ann_" + Date.now(),
            title: title.slice(0, 120),
            message: message.slice(0, 1000),
            type: type,
            active: true,
            createdAt: Date.now()
        });
        document.getElementById("annTitle").value = "";
        document.getElementById("annMessage").value = "";
        saveSystemConfigToFirestore().catch(function(e) {
            showToast("Błąd zapisu komunikatu: " + e.message, true);
        });
    });

    document.getElementById("announcementsListContainer").addEventListener("click", function(ev) {
        const tBtn = ev.target.closest(".js-toggle-ann");
        if (tBtn) {
            const idx = parseInt(tBtn.dataset.idx, 10);
            const item = state.systemConfig.announcements[idx];
            if (item) {
                item.active = (item.active === false);
                saveSystemConfigToFirestore().catch(function(e) { showToast(e.message, true); });
            }
            return;
        }
        const dBtn = ev.target.closest(".js-del-ann");
        if (dBtn) {
            const idx = parseInt(dBtn.dataset.idx, 10);
            if (!isNaN(idx)) {
                state.systemConfig.announcements.splice(idx, 1);
                saveSystemConfigToFirestore().catch(function(e) { showToast(e.message, true); });
            }
        }
    });

    document.getElementById("adminsListContainer").addEventListener("click", function(ev) {
        const btn = ev.target.closest(".js-admin-act");
        if (!btn) return;
        handleAdminAccountAction(btn.dataset.uid, btn.dataset.op).catch(function(e) {
            showToast("Błąd operacji na koncie: " + e.message, true);
        });
    });
}

async function handleSignedInUser(user) {
    state.user = user;
    try {
        const profile = await ensureAdminProfile(user);
        state.profile = profile;
        const isSuper = isBootstrapUser(user) || (profile.active === true && profile.role === "superadmin");
        const isActive = isSuper || (profile.active === true && (profile.role === "admin" || profile.role === "superadmin"));
        state.isSuperAdmin = isSuper;
        state.modules = isSuper ? ALL_MODULES.slice() : (Array.isArray(profile.modules) ? profile.modules : []);

        if (!isActive || (!isSuper && state.modules.length === 0)) {
            document.getElementById("pendingUserEmail").textContent = user.email || user.uid;
            setScreen("pending");
            return;
        }

        document.getElementById("topbarUserEmail").textContent = user.email || user.uid;
        const roleBadge = document.getElementById("topbarRoleBadge");
        roleBadge.textContent = isSuper ? "Super Admin" : "Administrator";
        roleBadge.className = isSuper ? "role-badge role-superadmin" : "role-badge role-admin";

        const tabVisibility = {
            telemetry: hasModule("telemetry"),
            reports: hasModule("reports"),
            logs: hasModule("logs"),
            config: hasModule("config"),
            admins: isSuper
        };
        document.querySelectorAll(".nav-tab").forEach(function(btn) {
            const t = btn.dataset.tab;
            btn.classList.toggle("hidden", !tabVisibility[t]);
        });
        const firstAllowed = ["telemetry", "reports", "logs", "config", "admins"].find(function(t) { return tabVisibility[t]; }) || "telemetry";
        switchTab(firstAllowed);
        const purgeBtn = document.getElementById("btnPurgeOldBetaLogs");
        if (purgeBtn) purgeBtn.classList.toggle("hidden", !isSuper);

        setScreen("admin");
        await loadAllAdminData();
    } catch (err) {
        console.error(err);
        showAuthError("Błąd profilu administratora: " + (err && err.message ? err.message : "odmowa dostępu"));
        setScreen("auth");
    }
}

bindUiEvents();

onAuthStateChanged(auth, function(user) {
    if (!user) {
        state.user = null;
        state.profile = null;
        state.isSuperAdmin = false;
        setScreen("auth");
        return;
    }
    handleSignedInUser(user);
});
