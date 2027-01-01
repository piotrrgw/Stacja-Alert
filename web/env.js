// =============================================================================
// KONFIGURACJA WERSJI APLIKACJI — STACJA ALERT
// Odczytywana zarówno w warstwie web (window), jak i w skryptach budowania / Gradle.
// =============================================================================
var APP_NAME = "Stacja Alert";
var APP_VERSION = "v1.0.11-BETA";
var APP_BUILD = "12";
var NATIVE_VERSION_CODE = 7;
var GITHUB_REPO = "piotrrgw/Stacja-Alert";
var APP_BIRTH_DATE = "27.12.2026";
var APP_BIRTH_ISO = "2026-12-27T08:00:00+01:00";

if (typeof window !== 'undefined') {
    window.APP_NAME = APP_NAME;
    window.APP_VERSION = APP_VERSION;
    window.APP_BUILD = APP_BUILD;
    window.NATIVE_VERSION_CODE = NATIVE_VERSION_CODE;
    window.GITHUB_REPO = GITHUB_REPO;
    window.APP_BIRTH_DATE = APP_BIRTH_DATE;
    window.APP_BIRTH_ISO = APP_BIRTH_ISO;
}
if (typeof self !== 'undefined') {
    self.APP_NAME = APP_NAME;
    self.APP_VERSION = APP_VERSION;
    self.APP_BUILD = APP_BUILD;
    self.NATIVE_VERSION_CODE = NATIVE_VERSION_CODE;
    self.GITHUB_REPO = GITHUB_REPO;
    self.APP_BIRTH_DATE = APP_BIRTH_DATE;
    self.APP_BIRTH_ISO = APP_BIRTH_ISO;
}
