// =============================================================================
// CENTRALNY TŁUMACZ BŁĘDÓW FIREBASE AUTH, FIRESTORE I SIECI (AKB)
// Konwertuje surowe kody i angielskie komunikaty Firebase/sieci na czytelny język polski,
// zachowując własne polskie komunikaty błędów rzucane przez logikę aplikacji.
// =============================================================================

const AUTH_ERROR_MESSAGES = {
    'auth/network-request-failed': 'Brak połączenia z serwerem. Sprawdź dostęp do internetu i spróbuj ponownie.',
    'auth/invalid-credential': 'Nieprawidłowy adres e-mail lub hasło.',
    'auth/wrong-password': 'Podane hasło jest nieprawidłowe.',
    'auth/user-not-found': 'Nie znaleziono konta powiązanego z tym adresem e-mail.',
    'auth/invalid-email': 'Podany adres e-mail ma nieprawidłowy format.',
    'auth/too-many-requests': 'Zbyt wiele prób w krótkim czasie. Odczekaj chwilę i spróbuj ponownie.',
    'auth/user-disabled': 'To konto zostało zablokowane przez administratora.',
    'auth/email-already-in-use': 'Konto z tym adresem e-mail już istnieje.',
    'auth/weak-password': 'Hasło jest zbyt słabe (wymagane minimum 6 znaków).',
    'auth/requires-recent-login': 'Ta operacja wymaga ponownego zalogowania. Wyloguj się, zaloguj ponownie i spróbuj jeszcze raz.',
    'auth/operation-not-allowed': 'Ta metoda logowania lub operacja jest wyłączona w konfiguracji systemu.',
    'auth/expired-action-code': 'Link weryfikacyjny lub resetujący wygasł. Wygeneruj nowy.',
    'auth/invalid-action-code': 'Link weryfikacyjny jest nieprawidłowy lub został już wykorzystany.',
    'auth/popup-closed-by-user': 'Okno logowania zostało zamknięte przed zakończeniem procesu.',
    'auth/popup-blocked': 'Przeglądarka zablokowała okno logowania. Zezwól na wyskakujące okna i spróbuj ponownie.',
    'auth/timeout': 'Przekroczono czas oczekiwania na odpowiedź serwera autoryzacji. Spróbuj ponownie.',
    'auth/quota-exceeded': 'Przekroczono limit zapytań serwera autoryzacji. Spróbuj ponownie później.',
    'auth/internal-error': 'Wystąpił wewnętrzny błąd serwera autoryzacji. Spróbuj ponownie za chwilę.',
    'auth/invalid-api-key': 'Nieprawidłowa konfiguracja klucza API Firebase. Skontaktuj się z administratorem.',
    'auth/app-deleted': 'Instancja połączenia z serwerem została zamknięta. Odśwież stronę.',
    'auth/credential-already-in-use': 'Te dane logowania są już przypisane do innego konta.',
    'auth/missing-email': 'Podaj adres e-mail.',
    'auth/missing-password': 'Podaj hasło.',
    'auth/user-token-expired': 'Sesja logowania wygasła. Zaloguj się ponownie.',
    'auth/invalid-user-token': 'Sesja logowania jest nieprawidłowa. Zaloguj się ponownie.',
    'auth/web-storage-unsupported': 'Przeglądarka blokuje pamięć lokalną (cookies/localStorage), co uniemożliwia logowanie.'
};

const FIRESTORE_ERROR_MESSAGES = {
    'permission-denied': 'Brak uprawnień do wykonania tej operacji w bazie danych.',
    'unavailable': 'Serwer bazy danych jest chwilowo niedostępny lub brak połączenia z internetem. Spróbuj ponownie.',
    'deadline-exceeded': 'Przekroczono czas oczekiwania na odpowiedź bazy danych. Sprawdź zasięg sieci i spróbuj ponownie.',
    'resource-exhausted': 'Przekroczono dzienny limit operacji bazy danych. Spróbuj ponownie później.',
    'not-found': 'Nie znaleziono żądanego rekordu w bazie danych.',
    'already-exists': 'Taki rekord już istnieje w bazie danych.',
    'unauthenticated': 'Brak aktywnej sesji logowania. Zaloguj się ponownie i spróbuj jeszcze raz.',
    'failed-precondition': 'Operacja nie może zostać wykonana w bieżącym stanie bazy danych.',
    'aborted': 'Operacja została przerwana z powodu konfliktu równoczesnego zapisu. Spróbuj ponownie.',
    'cancelled': 'Operacja została anulowana.',
    'invalid-argument': 'Przesłano nieprawidłowe dane do bazy. Sprawdź poprawność wprowadzonych wartości.',
    'out-of-range': 'Podana wartość wykracza poza dozwolony zakres.',
    'unimplemented': 'Ta operacja nie jest obsługiwana przez serwer.',
    'internal': 'Wystąpił wewnętrzny błąd serwera bazy danych. Spróbuj ponownie za chwilę.',
    'data-loss': 'Wykryto problem ze spójnością danych na serwerze. Spróbuj ponownie lub zgłoś to administratorowi.',
    'unknown': 'Wystąpił nieznany błąd komunikacji z serwerem. Spróbuj ponownie.'
};

const REST_CODE_ALIASES = {
    'INVALID_LOGIN_CREDENTIALS': 'auth/invalid-credential',
    'EMAIL_NOT_FOUND': 'auth/user-not-found',
    'INVALID_PASSWORD': 'auth/wrong-password',
    'USER_DISABLED': 'auth/user-disabled',
    'EMAIL_EXISTS': 'auth/email-already-in-use',
    'TOO_MANY_ATTEMPTS_TRY_LATER': 'auth/too-many-requests',
    'TOKEN_EXPIRED': 'auth/user-token-expired',
    'INVALID_ID_TOKEN': 'auth/invalid-user-token',
    'PERMISSION_DENIED': 'permission-denied',
    'UNAVAILABLE': 'unavailable',
    'DEADLINE_EXCEEDED': 'deadline-exceeded',
    'RESOURCE_EXHAUSTED': 'resource-exhausted',
    'NOT_FOUND': 'not-found',
    'ALREADY_EXISTS': 'already-exists',
    'UNAUTHENTICATED': 'unauthenticated',
    'FAILED_PRECONDITION': 'failed-precondition',
    'ABORTED': 'aborted',
    'CANCELLED': 'cancelled',
    'INVALID_ARGUMENT': 'invalid-argument',
    'OUT_OF_RANGE': 'out-of-range',
    'UNIMPLEMENTED': 'unimplemented',
    'INTERNAL': 'internal',
    'DATA_LOSS': 'data-loss'
};

function normalizeErrorCode(rawCode) {
    if (!rawCode || typeof rawCode !== 'string') return '';
    const trimmed = rawCode.trim();
    if (REST_CODE_ALIASES[trimmed]) {
        return REST_CODE_ALIASES[trimmed];
    }
    const lower = trimmed.toLowerCase();
    if (lower.indexOf('firestore/') === 0) {
        return lower.slice('firestore/'.length);
    }
    return lower;
}

function extractEmbeddedCode(message) {
    if (!message || typeof message !== 'string') return '';
    // Np. "Firebase: Error (auth/network-request-failed)." lub "(firestore/permission-denied)"
    const parenMatch = message.match(/\(([a-z0-9_-]+(?:\/[a-z0-9_-]+)?)\)/i);
    if (parenMatch && parenMatch[1]) {
        return normalizeErrorCode(parenMatch[1]);
    }
    const upperKeys = Object.keys(REST_CODE_ALIASES);
    for (let i = 0; i < upperKeys.length; i++) {
        if (message.indexOf(upperKeys[i]) !== -1) {
            return REST_CODE_ALIASES[upperKeys[i]];
        }
    }
    return '';
}

function lookupCodeMessage(code) {
    if (!code) return '';
    if (AUTH_ERROR_MESSAGES[code]) return AUTH_ERROR_MESSAGES[code];
    if (FIRESTORE_ERROR_MESSAGES[code]) return FIRESTORE_ERROR_MESSAGES[code];
    return '';
}

export function formatFirebaseError(err, fallbackMsg) {
    const defaultFallback = fallbackMsg || 'Wystąpił nieoczekiwany błąd komunikacji z serwerem. Spróbuj ponownie.';
    if (!err) return defaultFallback;

    const rawCode = typeof err === 'object' && typeof err.code === 'string' ? err.code : '';
    const rawName = typeof err === 'object' && typeof err.name === 'string' ? err.name : '';
    const rawMsg = typeof err === 'string'
        ? err
        : (typeof err.message === 'string' ? err.message : '');

    // 1. Bezpośrednie mapowanie po kodzie błędu (err.code)
    const normalizedCode = normalizeErrorCode(rawCode);
    const byCode = lookupCodeMessage(normalizedCode);
    if (byCode) return byCode;

    // 2. Kod zaszyty w treści komunikatu, np. "Firebase: Error (auth/network-request-failed)."
    const embeddedCode = extractEmbeddedCode(rawMsg);
    const byEmbedded = lookupCodeMessage(embeddedCode);
    if (byEmbedded) return byEmbedded;

    // 3. Rozpoznanie po nazwie błędu lub znanych frazach angielskich (sieć / Firestore / limity)
    const lowerMsg = rawMsg.toLowerCase();

    if (rawName === 'AbortError' || lowerMsg.indexOf('timed out') !== -1 || lowerMsg.indexOf('timeout') !== -1) {
        return 'Przekroczono czas oczekiwania na odpowiedź serwera. Sprawdź połączenie i spróbuj ponownie.';
    }
    if (
        lowerMsg.indexOf('client is offline') !== -1 ||
        lowerMsg.indexOf('could not reach cloud firestore backend') !== -1 ||
        lowerMsg.indexOf('internet_disconnected') !== -1
    ) {
        return 'Brak połączenia z internetem — nie udało się połączyć z bazą danych.';
    }
    if (
        lowerMsg.indexOf('failed to fetch') !== -1 ||
        lowerMsg.indexOf('networkerror') !== -1 ||
        lowerMsg.indexOf('network error') !== -1 ||
        lowerMsg.indexOf('network request failed') !== -1 ||
        lowerMsg.indexOf('load failed') !== -1 ||
        lowerMsg.indexOf('err_network') !== -1
    ) {
        return 'Błąd połączenia sieciowego. Sprawdź dostęp do internetu i spróbuj ponownie.';
    }
    if (
        lowerMsg.indexOf('missing or insufficient permissions') !== -1 ||
        lowerMsg.indexOf('insufficient permissions') !== -1
    ) {
        return FIRESTORE_ERROR_MESSAGES['permission-denied'];
    }
    if (lowerMsg.indexOf('requires an index') !== -1) {
        return 'Zapytanie wymaga utworzenia indeksu w bazie Firestore.';
    }
    if (lowerMsg.indexOf('quota exceeded') !== -1) {
        return FIRESTORE_ERROR_MESSAGES['resource-exhausted'];
    }
    if (
        lowerMsg.indexOf('exceeds the maximum allowed size') !== -1 ||
        lowerMsg.indexOf('longer than 1048487 bytes') !== -1
    ) {
        return 'Przekroczono maksymalny dopuszczalny rozmiar dokumentu w bazie danych (1 MB).';
    }
    if (lowerMsg.indexOf('unsupported field value: undefined') !== -1) {
        return 'Próba zapisu pustego (niezdefiniowanego) pola w bazie danych.';
    }

    // 4. Ochrona przed wyciekiem surowego "Firebase: Error (...)" bez dopasowania w słowniku
    if (lowerMsg.indexOf('firebase: error') !== -1 || lowerMsg.indexOf('firebaseerror') !== -1) {
        return defaultFallback;
    }

    // 5. Zachowanie własnych, czytelnych komunikatów (np. polskich błędów walidacji/sum kontrolnych)
    if (rawMsg && rawMsg.trim().length > 0) {
        return rawMsg.trim();
    }

    return defaultFallback;
}

if (typeof window !== 'undefined') {
    window.formatFirebaseError = formatFirebaseError;
}
