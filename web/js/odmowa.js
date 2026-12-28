// Przydatne odnośniki kolejowe dla drużyn pociągowych
const BAZA_LINKOW = {
    "PORTAL PASAŻERA PKP PLK": "https://portalpasazera.pl/",
    "PKP INTERCITY — ROZKŁAD I KOMUNIKATY": "https://www.intercity.pl/"
};

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&' + 'amp;')
        .replace(/</g, '&' + 'lt;')
        .replace(/>/g, '&' + 'gt;')
        .replace(/"/g, '&' + 'quot;')
        .replace(/'/g, '&' + '#039;');
}

document.addEventListener("DOMContentLoaded", () => {
    const container = document.getElementById('linksContainer');
    
    // Generowanie kafelków z linkami
    for (const [carrier, url] of Object.entries(BAZA_LINKOW)) {
        const card = document.createElement('a');
        card.href = url;
        card.target = "_blank";
        card.rel = "noopener noreferrer";
        card.className = "carrier-link-card";
        
        card.innerHTML = 
            '\x3Cstrong\x3E' + escapeHTML(carrier) + '\x3C/strong\x3E' +
            '\x3Cspan\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eopen_in_new\x3C/span\x3E Otwórz serwis\x3C/span\x3E';
        
        container.appendChild(card);
    }
});

// Funkcja powrotu do aplikacji
window.changeDecision = function() {
    localStorage.setItem('SA_TELEMETRY_DISABLED', 'false');
    window.location.href = 'index.html';
};