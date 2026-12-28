window.renderFooter = () => {
    const footerElements = document.querySelectorAll('footer');
    const appName = window.APP_NAME || "Stacja Alert";
    const appVersion = window.APP_VERSION || "v1.0.7-BETA";
    const appBuild = window.APP_BUILD ? (" (build " + window.APP_BUILD + ")") : "";
    const appBirthDate = window.APP_BIRTH_DATE || "11.11.2025 12:23";
    const creators = "Piotr M, Thundo, Alan (Gemini)";

    const serviceDaysBadge = (typeof window.getServiceDaysBadge === 'function')
        ? window.getServiceDaysBadge()
        : "";

    const footerHTML = "" +
        "\x3Cstyle\x3E" +
        ".custom-footer-wrapper { text-align: center; padding: 20px 15px 30px 15px; border-top: none; background: var(--card-bg, transparent); margin-top: auto; width: 100%; box-sizing: border-box; }" +
        ".footer-static-top { font-size: 0.92rem; color: var(--text-main, var(--text, inherit)); margin-bottom: 12px; line-height: 1.5; }" +
        ".footer-version { font-weight: 700; color: var(--primary-color, var(--primary, #0284c7)); }" +
        ".footer-birth { font-size: 0.78rem; color: var(--text-muted, #64748b); font-weight: 600; margin-top: 4px; display: inline-flex; align-items: center; justify-content: center; padding: 4px 10px; }" +
        ".footer-disclaimer { font-size: 0.78rem; color: var(--text-muted, #64748b); line-height: 1.5; max-width: 780px; margin: 0 auto; font-style: italic; }" +
        "\x3C/style\x3E" +
        "\x3Cdiv class=\"custom-footer-wrapper\" role=\"contentinfo\"\x3E" +
        "\x3Cdiv class=\"footer-static-top\"\x3E" +
            "\x3Cstrong\x3E" + appName + "\x3C/strong\x3E \u2022 Współautorzy: " + creators + " \x3Cbr\x3E" +
            "\x3Cspan class=\"footer-version\"\x3EWersja aplikacji: " + appVersion + appBuild + "\x3C/span\x3E\x3Cbr\x3E" +
            "\x3Cdiv class=\"footer-birth\"\x3E🚆 W trasie z Wami od: " + appBirthDate + "\x3Cspan class=\"footer-service-days\"\x3E" + serviceDaysBadge + "\x3C/span\x3E\x3C/div\x3E" +
        "\x3C/div\x3E" +
        "\x3Cdiv class=\"footer-disclaimer\"\x3E" +
            "Stacja Alert jest niezależnym narzędziem pomocniczym dla drużyn pociągowych. Dane rozkładowe i opóźnienia pochodzą z ogólnodostępnych źródeł kolejowych." +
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

window.updateFooterServiceDays = () => {
    const badgeText = (typeof window.getServiceDaysBadge === 'function') ? window.getServiceDaysBadge() : '';
    document.querySelectorAll('.footer-service-days').forEach(el => {
        el.textContent = badgeText;
    });
};

window.startFooterAutoRecalculation = () => {
    if (window._footerServiceDaysInterval) {
        clearInterval(window._footerServiceDaysInterval);
        window._footerServiceDaysInterval = null;
    }
    if (!document.hidden) {
        window._footerServiceDaysInterval = setInterval(window.updateFooterServiceDays, 60000);
    }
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

window.openContactEmail = () => {
    const subject = encodeURIComponent("Stacja Alert - kontakt z aplikacji");
    window.location.href = "mailto:kontakt.asystentkasbiletowych@gmail.com?subject=" + subject;
};

document.addEventListener("DOMContentLoaded", () => {
    window.renderFooter();
    window.startFooterAutoRecalculation();
});
