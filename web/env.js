// --- GŁÓWNY PLIK KONFIGURACYJNY APLIKACJI ---
// To jedyne miejsce, w którym od teraz zmieniasz wersję!

const APP_VERSION = "v6.38.24"; // Wersja dla ludzi (w stopce i logach telemetrii)
const APP_BUILD = "130";       // Wersja techniczna (podbijaj o 1, aby wymusić czyszczenie cache u wszystkich)
const APP_BIRTH_DATE = "11.11.2025 12:23"; // Historyczna data narodzin i pierwszej publikacji AKB
const APP_BIRTH_ISO = "2025-11-11T12:23:00+01:00";

// Magia pozwalająca na odczyt w HTML (window) oraz w Service Workerze (self)
if (typeof window !== 'undefined') {
    window.APP_VERSION = APP_VERSION;
    window.APP_BUILD = APP_BUILD;
    window.APP_BIRTH_DATE = APP_BIRTH_DATE;
    window.APP_BIRTH_ISO = APP_BIRTH_ISO;
} else if (typeof self !== 'undefined') {
    self.APP_VERSION = APP_VERSION;
    self.APP_BUILD = APP_BUILD;
    self.APP_BIRTH_DATE = APP_BIRTH_DATE;
    self.APP_BIRTH_ISO = APP_BIRTH_ISO;
}