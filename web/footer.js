window.renderFooter = () => {
    const footerElements = document.querySelectorAll('footer');
    
    // POBIERANIE WERSJI I DATY NARODZIN Z PLIKU ENV.JS
    const appVersion = window.APP_VERSION || "v.Nieznana";
    const appBirthDate = window.APP_BIRTH_DATE || "11.11.2025 12:23";
    const creators = "Piotr M, Thundo, Alan (Gemini)";

    const serviceDaysBadge = (typeof window.getServiceDaysBadge === 'function') 
        ? window.getServiceDaysBadge() 
        : "";
    
    let dbEditorsList = [];
    try {
        const cachedList = localStorage.getItem('AKB_EDITORS_LIST');
        if (cachedList) {
            const parsed = JSON.parse(cachedList);
            if (Array.isArray(parsed)) {
                dbEditorsList = parsed.map(x => String(x || '').trim()).filter(Boolean);
            }
        }
    } catch (e) { console.warn("Błąd ładowania listy edytorów z cache"); }

    const isIcMode = (typeof window !== 'undefined' && window.IS_IC_MODE);
    const hasRealEditors = dbEditorsList.length > 0;
    const baseEditors = hasRealEditors ? dbEditorsList : ["Zespół Edytorów Asystenta Kas"];
    const finalEditorsList = isIcMode 
        ? [...baseEditors]
        : [
            ...baseEditors,
            "Ty też możesz dołączyć do zespołu edytorów!",
            "\x3Cspan style='color: var(--primary-color, #0284c7); font-weight: 800; cursor: pointer;' onclick='window.openContactEmail()'\x3ESkontaktuj się z nami.\x3C/span\x3E"
        ];
    
    // Podwójna tablica do płynnego, nieskończonego przesuwania (Marquee)
    const infiniteEditors = [...finalEditorsList, ...finalEditorsList];
    const editorsHtml = infiniteEditors.map(editor => "\x3Cdiv class=\"editor-item\"\x3E" + editor + "\x3C/div\x3E").join('');
    const marqueeBlockHtml = finalEditorsList.length > 0
        ? ("\x3Cdiv class=\"marquee-title\"\x3EPodziękowania dla zespołu oficjalnych edytorów bazy:\x3C/div\x3E" +
           "\x3Cdiv class=\"vertical-marquee-container\" title=\"Zespół edytorów (zatrzymaj najechaniem)\"\x3E" +
               "\x3Cdiv class=\"vertical-marquee-content\" aria-hidden=\"true\"\x3E" +
                   editorsHtml +
               "\x3C/div\x3E" +
           "\x3C/div\x3E")
        : "";
    
    const footerHTML = "" +
        "\x3Cstyle\x3E" +
        ".custom-footer-wrapper { text-align: center; padding: 20px 15px 30px 15px; border-top: none; background: var(--card-bg, transparent); margin-top: auto; width: 100%; box-sizing: border-box; }" +
        ".footer-static-top { font-size: 0.95rem; color: var(--text-main, var(--text, inherit)); margin-bottom: 15px; line-height: 1.5; }" +
        ".footer-version { font-weight: 700; color: var(--primary-color, var(--primary, #0284c7)); }" +
        ".footer-birth { font-size: 0.78rem; color: var(--text-muted, #64748b); font-weight: 600; margin-top: 2px; cursor: pointer; user-select: none; display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 6px 12px; box-sizing: border-box; border-radius: 8px; transition: all 0.2s ease; }" +
        ".footer-birth:hover, .footer-birth:active { background: rgba(2, 132, 199, 0.12); color: var(--primary-color, #0284c7); text-decoration: underline dotted; }" +
        ".marquee-title { font-size: 0.75rem; color: var(--text-muted, #94a3b8); text-transform: uppercase; letter-spacing: 1px; font-weight: 700; margin-bottom: 5px; }" +
        ".vertical-marquee-container { width: 100%; max-width: 350px; height: 72px; margin: 0 auto 15px auto; overflow: hidden; position: relative; -webkit-mask-image: linear-gradient(to bottom, transparent 0%, black 25%, black 75%, transparent 100%); mask-image: linear-gradient(to bottom, transparent 0%, black 25%, black 75%, transparent 100%); cursor: default; }" +
        ".vertical-marquee-content { display: flex; flex-direction: column; animation: marquee-scroll-vertical 15s linear infinite; }" +
        ".vertical-marquee-container:hover .vertical-marquee-content, .vertical-marquee-container:active .vertical-marquee-content { animation-play-state: paused; }" +
        ".editor-item { height: 24px; line-height: 24px; font-size: 0.85rem; color: var(--text-muted, #64748b); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }" +
        "@keyframes marquee-scroll-vertical { 0% { transform: translateY(0); } 100% { transform: translateY(-50%); } }" +
        ".footer-disclaimer { font-size: 0.8rem; color: var(--text-muted, #64748b); line-height: 1.5; max-width: 800px; margin: 0 auto; font-style: italic; }" +
        "\x3C/style\x3E" +
        "\x3Cdiv class=\"custom-footer-wrapper\" role=\"contentinfo\"\x3E" +
        "\x3Cdiv class=\"footer-static-top\"\x3E" +
            "Współautorzy: " + creators + " \x3Cbr\x3E" +
            "\x3Cspan class=\"footer-version\"\x3EWersja aplikacji: " + appVersion + "\x3C/span\x3E" + "\x3Cbr\x3E" +
            "\x3Cdiv class=\"footer-birth\" onclick=\"window.openHistoricalVersion()\" onkeydown=\"if(event.key==='Enter'||event.key===' '){event.preventDefault();window.openHistoricalVersion();}\" role=\"button\" tabindex=\"0\" title=\"🕰️ Wehikuł Czasu: Kliknij, aby zobaczyć pierwszą wersję Asystenta Kas (11.11.2025)!\"\x3E🎂 W trasie z Wami od: " + appBirthDate + "\x3Cspan class=\"footer-service-days\"\x3E" + serviceDaysBadge + "\x3C/span\x3E\x3C/div\x3E" +
        "\x3C/div\x3E" +
            marqueeBlockHtml +
            "\x3Cdiv class=\"footer-disclaimer\"\x3E" +
                "Aplikacja nie jest oficjalnym narzędziem żadnego z przewoźników. Prezentowane informacje bazują na ogólnodostępnych danych publikowanych na oficjalnych stronach internetowych przewoźników kolejowych." +
            "\x3C/div\x3E" +
        "\x3C/div\x3E";
    
    footerElements.forEach(footer => {
        footer.innerHTML = footerHTML;
        footer.style.padding = '0';
        footer.style.background = 'transparent';
        footer.style.border = 'none';
        footer.style.marginTop = 'auto';
    });
};

// Obliczanie dni służby na podstawie różnicy dni kalendarzowych (przeskok o północy)
window.getServiceDaysBadge = () => {
    const appBirthIso = window.APP_BIRTH_ISO || "2025-11-11T12:23:00+01:00";
    try {
        const birth = new Date(appBirthIso);
        if (isNaN(birth.getTime())) return "";
        const now = new Date();
        const startOfBirth = new Date(birth.getFullYear(), birth.getMonth(), birth.getDate()).getTime();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        if (startOfToday > startOfBirth) {
            const diffDays = Math.round((startOfToday - startOfBirth) / (1000 * 60 * 60 * 24));
            if (diffDays > 0) {
                const unit = (diffDays === 1) ? "dzień" : "dni";
                return " \u2022 " + diffDays + " " + unit + " na szlaku";
            }
        }
    } catch (e) {}
    return "";
};

// Samoczynna aktualizacja tekstu licznika dni bez konieczności przeładowania całej stopki i restartu animacji marquee
window.updateFooterServiceDays = () => {
    const badgeText = (typeof window.getServiceDaysBadge === 'function') ? window.getServiceDaysBadge() : '';
    const elements = document.querySelectorAll('.footer-service-days');
    elements.forEach(el => {
        el.textContent = badgeText;
    });
};

// Zegar i nasłuchiwacze automatycznego przeliczania (przy przejściu przez północ oraz po wybudzeniu ekranu)
window.startFooterAutoRecalculation = () => {
    if (window._footerServiceDaysInterval) {
        clearInterval(window._footerServiceDaysInterval);
        window._footerServiceDaysInterval = null;
    }
    // Cykliczne sprawdzanie co 60 sekund z ochroną baterii (pauza gdy zakładka w tle)
    if (!document.hidden) {
        window._footerServiceDaysInterval = setInterval(window.updateFooterServiceDays, 60000);
    }

    // Przeliczenie natychmiast po powrocie do aplikacji / odblokowaniu ekranu telefonu
    if (!window._footerVisibilityBound) {
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                if (window._footerServiceDaysInterval) {
                    clearInterval(window._footerServiceDaysInterval);
                    window._footerServiceDaysInterval = null;
                }
            } else {
                window.updateFooterServiceDays();
                if (!window._footerServiceDaysInterval) {
                    window._footerServiceDaysInterval = setInterval(window.updateFooterServiceDays, 60000);
                }
            }
        });
        window.addEventListener('focus', () => {
            window.updateFooterServiceDays();
        });
        window._footerVisibilityBound = true;
    }
};

// Uproszczona funkcja otwierająca e-mail bez dodatkowej diagnostyki
window.openContactEmail = () => {
    const subject = encodeURIComponent("Chcę dołączyć do zespołu !");
    const mailtoUrl = "mailto:kontakt.asystentkasbiletowych@gmail.com?subject=" + subject;
    
    window.location.href = mailtoUrl;
};

// Easter Egg - przejście do pierwotnej wersji Asystenta Kas Biletowych (11.11.2025)
window.openHistoricalVersion = () => {
    window.location.href = 'index_old.html';
};

// Nowa funkcja pobierająca najświeższą stopkę w tle (REST API z 24-godzinnym TTL w localStorage)
const FOOTER_SYNC_TTL_MS = 24 * 60 * 60 * 1000;

window.fetchFreshFooter = async (force = false) => {
    try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        const hasCachedList = Boolean(localStorage.getItem('AKB_EDITORS_LIST'));
        const lastFetchedTs = parseInt(localStorage.getItem('AKB_EDITORS_LIST_TS') || '0', 10);
        if (!force && hasCachedList && lastFetchedTs > 0 && (Date.now() - lastFetchedTs < FOOTER_SYNC_TTL_MS)) {
            return;
        }

        const response = await fetch('https://firestore.googleapis.com/v1/projects/asystent-kas-biletowych/databases/(default)/documents/system/footer');
        if (response.ok) {
            const data = await response.json();
            
            // Dekodowanie JSONa z chmury Firebase do zwykłej tablicy
            const editorsMap = data.fields?.editorsMap?.mapValue?.fields || {};
            const editorsList = Object.values(editorsMap)
                .map(field => (field && typeof field.stringValue === 'string') ? field.stringValue.trim() : '')
                .filter(Boolean);
            editorsList.sort((a, b) => a.localeCompare(b, 'pl'));
            
            const newCached = JSON.stringify(editorsList);
            const oldCached = localStorage.getItem('AKB_EDITORS_LIST');
            localStorage.setItem('AKB_EDITORS_LIST_TS', String(Date.now()));
            
            // Jeśli baza w chmurze różni się od tego, co jest w telefonie -> aktualizujemy!
            if (newCached !== oldCached) {
                localStorage.setItem('AKB_EDITORS_LIST', newCached);
                window.renderFooter(); // Przebudowa w locie
            }
        }
    } catch (e) {
        // Użytkownik jest offline, więc nic nie robimy. Aplikacja użyje ostatniej wersji z pamięci.
        console.warn("Praca offline - stopka nie została sprawdzona w chmurze.");
    }
};

document.addEventListener("DOMContentLoaded", () => {
    window.renderFooter(); // 1. Natychmiastowe załadowanie z pamięci telefonu
    window.startFooterAutoRecalculation(); // 2. Uruchomienie samoczynnego przeliczania dni na szlaku
    window.fetchFreshFooter(); // 3. Ciche dociągnięcie w tle i ewentualna podmiana
});
