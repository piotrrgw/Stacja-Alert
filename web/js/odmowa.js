// Oczyszczony słownik - tylko główne nazwy przewoźników i ich linki
const BAZA_LINKOW = {
    "PKP INTERCITY": "https://www.intercity.pl/pl/site/dla-pasazera/kup-bilet/wyszukiwarka-kas-i-biletomatow.html",
    "POLREGIO": "https://polregio.pl/pl/dla-podroznych/gdzie-kupic-bilet/kasy-biletowe/",
    "ARRIVA RP": "https://arriva.pl/1032/kasy-biletowe",
    "KOLEJE ŚLĄSKIE": "https://www.kolejeslaskie.com/kup_bilet/na-dworcu/",
    "KOLEJE MAZOWIECKIE": "https://www.mazowieckie.com.pl/pl/strefa-podroznych/wyszukiwarka-kas-biletomatow",
    "ŁÓDZKA KOLEJ AGLOMERACYJNA": "https://lka.lodzkie.pl/kasy-biletowe/",
    "KOLEJE WIELKOPOLSKIE": "https://koleje-wielkopolskie.com.pl/dla-pasazera/kasy-biletowe/",
    "KOLEJE DOLNOŚLĄSKIE": "https://kolejedolnoslaskie.pl/informacje-o-kanalach-sprzedazy/kasy-biletowe/",
    "KOLEJE MAŁOPOLSKIE": "https://www.kolejemalopolskie.com.pl/pl/dla-pasazera/gdzie-kupic-bilet-kolejowy",
    "SZYBKA KOLEJ MIEJSKA W TRÓJMIEŚCIE": "https://www.skm.pkp.pl/dla-pasazera/taryfy-i-przepisy/wykaz-kas-i-automatow"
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
            '\x3Cspan\x3E\x3Cspan class="material-symbols-outlined icon-sm"\x3Eopen_in_new\x3C/span\x3E Otwórz wykaz kas\x3C/span\x3E';
        
        container.appendChild(card);
    }
});

// Funkcja powrotu do aplikacji
window.changeDecision = function() {
    // Resetujemy flagę telemetrii
    localStorage.removeItem('AKB_TELEMETRY_CONSENT');
    // Wracamy do głównego ekranu
    window.location.href = 'index.html';
};