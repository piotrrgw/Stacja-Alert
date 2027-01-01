package pl.stacjaalert.app;

import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import org.json.JSONObject;

/**
 * Natywny syntezator mowy (Android TextToSpeech) dla aplikacji Stacja Alert.
 * Działa w pełni offline, w tle i przy zablokowanym ekranie.
 * Obsługuje tryb krytyczny (USAGE_ALARM / STREAM_ALARM — przebija wyciszenie i DND)
 * oraz tryb standardowy (szanujący wyciszenie), zawsze pomijając aktywne rozmowy telefoniczne.
 */
public final class StationTtsSpeaker {

    public interface StatusCallback {
        void onStatus(boolean available, String status);
    }

    private static final Locale PL_LOCALE = Locale.forLanguageTag("pl-PL");
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final Set<String> FEMININE_CITIES = new HashSet<>(Arrays.asList(
        "warszawa", "gdynia", "bydgoszcz", "łódź", "częstochowa", "piła",
        "zielona góra", "jelenia góra", "świdnica", "legnica", "nysa",
        "biała podlaska", "dąbrowa górnicza", "ruda śląska", "stalowa wola",
        "ostróda", "iława", "mława", "ostrołęka", "łomża", "gdańsk oliwa"
    ));

    private static Context appContext;
    private static TextToSpeech tts;
    private static boolean initializing = false;
    private static boolean ready = false;
    private static boolean polishSupported = false;
    private static String statusCode = "initializing";

    private static Runnable pendingSpeakTask;
    private static Runnable pendingFocusReleaseTask;
    private static String queuedSpeechText;
    private static boolean queuedCriticalMode = true;
    private static AudioFocusRequest activeFocusRequest;
    private static PowerManager.WakeLock ttsWakeLock;
    private static final AudioManager.OnAudioFocusChangeListener DUMMY_FOCUS_LISTENER = focusChange -> {};

    private StationTtsSpeaker() {}

    public static synchronized void warmup(Context ctx) {
        ensureInitialized(ctx, null);
    }

    public static synchronized void checkAvailability(Context ctx, StatusCallback callback) {
        if (ready) {
            if (callback != null) {
                MAIN_HANDLER.post(() -> callback.onStatus(polishSupported, statusCode));
            }
            return;
        }
        ensureInitialized(ctx, callback);
    }

    private static synchronized void ensureInitialized(Context ctx, StatusCallback callback) {
        if (ctx != null && appContext == null) {
            appContext = ctx.getApplicationContext();
        }
        if (appContext == null) {
            if (callback != null) {
                MAIN_HANDLER.post(() -> callback.onStatus(false, "error"));
            }
            return;
        }
        if (ready && tts != null) {
            if (callback != null) {
                MAIN_HANDLER.post(() -> callback.onStatus(polishSupported, statusCode));
            }
            return;
        }
        if (initializing) {
            if (callback != null) {
                MAIN_HANDLER.postDelayed(() -> callback.onStatus(polishSupported, ready ? statusCode : "initializing"), 900L);
            }
            return;
        }

        initializing = true;
        statusCode = "initializing";
        MAIN_HANDLER.post(() -> {
            try {
                tts = new TextToSpeech(appContext, status -> {
                    synchronized (StationTtsSpeaker.class) {
                        initializing = false;
                        if (status == TextToSpeech.SUCCESS && tts != null) {
                            int langRes = tts.setLanguage(PL_LOCALE);
                            if (langRes == TextToSpeech.LANG_MISSING_DATA) {
                                polishSupported = false;
                                statusCode = "missing_data";
                                try { BetaLogStore.log(appContext, "warn", "tts", "tts_init_missing_pl", null); } catch (Exception ignored) {}
                            } else if (langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
                                polishSupported = false;
                                statusCode = "not_supported";
                                try { BetaLogStore.log(appContext, "warn", "tts", "tts_init_no_pl", null); } catch (Exception ignored) {}
                            } else {
                                polishSupported = true;
                                statusCode = "ready";
                                tts.setSpeechRate(0.95f);
                                tts.setPitch(1.0f);
                                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                                    @Override public void onStart(String utteranceId) {}
                                    @Override public void onDone(String utteranceId) { releaseAudioFocusSafely(); }
                                    @Override public void onError(String utteranceId) { releaseAudioFocusSafely(); }
                                    @Override public void onStop(String utteranceId, boolean interrupted) { releaseAudioFocusSafely(); }
                                });
                            }
                            ready = true;
                            if (polishSupported && queuedSpeechText != null) {
                                String toSpeak = queuedSpeechText;
                                boolean crit = queuedCriticalMode;
                                queuedSpeechText = null;
                                speakNowInternal(toSpeak, crit);
                            }
                        } else {
                            ready = true;
                            polishSupported = false;
                            statusCode = "error";
                            queuedSpeechText = null;
                            try { BetaLogStore.log(appContext, "error", "tts", "tts_init_error", new JSONObject().put("status", status)); } catch (Exception ignored) {}
                        }
                    }
                    if (callback != null) {
                        MAIN_HANDLER.post(() -> callback.onStatus(polishSupported, statusCode));
                    }
                });
            } catch (Exception e) {
                synchronized (StationTtsSpeaker.class) {
                    initializing = false;
                    ready = true;
                    polishSupported = false;
                    statusCode = "error";
                    queuedSpeechText = null;
                }
                if (callback != null) {
                    MAIN_HANDLER.post(() -> callback.onStatus(false, "error"));
                }
            }
        });
    }

    private static void applyTtsAudioAttributes(TextToSpeech engine, boolean criticalMode) {
        if (engine == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(criticalMode ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_NOTIFICATION_EVENT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            engine.setAudioAttributes(attrs);
        } catch (Exception ignored) {}
    }

    public static synchronized void speakApproachAfterChime(Context ctx, String rawStationName, long delayMs, boolean criticalMode) {
        String spokenStation = formatStationNameForSpeech(rawStationName);
        if (spokenStation.isEmpty()) return;
        speakPhraseAfterDelay(ctx, "Zbliżasz się do stacji " + spokenStation, delayMs, criticalMode);
    }

    public static synchronized void speakIncomingTrainAfterChime(Context ctx, String rawStationName, long delayMs, boolean criticalMode) {
        String spokenStation = formatStationNameForSpeech(rawStationName);
        if (spokenStation.isEmpty()) return;
        speakPhraseAfterDelay(ctx, "Twój pociąg zbliża się do stacji " + spokenStation, delayMs, criticalMode);
    }

    public static synchronized void speakPhraseAfterDelay(Context ctx, String phrase, long delayMs, boolean criticalMode) {
        if (ctx != null) {
            appContext = ctx.getApplicationContext();
        }
        if (phrase == null || phrase.trim().isEmpty()) return;
        final String cleanPhrase = phrase.trim();

        ensureInitialized(appContext, null);

        if (pendingSpeakTask != null) {
            MAIN_HANDLER.removeCallbacks(pendingSpeakTask);
            pendingSpeakTask = null;
        }
        queuedSpeechText = null;

        long safeDelay = Math.max(0L, delayMs);
        acquireTtsWakeLockSafely(safeDelay + 12000L);
        pendingSpeakTask = () -> {
            synchronized (StationTtsSpeaker.class) {
                pendingSpeakTask = null;
                if (!ready) {
                    queuedSpeechText = cleanPhrase;
                    queuedCriticalMode = criticalMode;
                    ensureInitialized(appContext, null);
                    return;
                }
                if (!polishSupported || tts == null) {
                    releaseTtsWakeLockSafely();
                    return;
                }
                speakNowInternal(cleanPhrase, criticalMode);
            }
        };
        MAIN_HANDLER.postDelayed(pendingSpeakTask, safeDelay);
    }

    private static void speakNowInternal(String phrase, boolean criticalMode) {
        if (appContext == null || tts == null || !polishSupported) {
            releaseTtsWakeLockSafely();
            return;
        }
        if (!canSpeakNow(appContext, criticalMode)) {
            try {
                BetaLogStore.log(appContext, "info", "tts", "tts_skipped_audio_state", new JSONObject().put("critical", criticalMode));
            } catch (Exception ignored) {}
            releaseTtsWakeLockSafely();
            return;
        }

        applyTtsAudioAttributes(tts, criticalMode);
        requestAudioFocusSafely(appContext, criticalMode);

        int streamType = criticalMode ? AudioManager.STREAM_ALARM : AudioManager.STREAM_NOTIFICATION;
        try {
            String utteranceId = "stacja_alert_approach_" + System.currentTimeMillis();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                Bundle params = new Bundle();
                params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, streamType);
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
                tts.speak(phrase, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
            } else {
                @SuppressWarnings("deprecation")
                java.util.HashMap<String, String> legacyParams = new java.util.HashMap<>();
                legacyParams.put(TextToSpeech.Engine.KEY_PARAM_STREAM, String.valueOf(streamType));
                legacyParams.put(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
                tts.speak(phrase, TextToSpeech.QUEUE_FLUSH, legacyParams);
            }
            try {
                BetaLogStore.log(appContext, "info", "tts", "tts_spoken", new JSONObject().put("critical", criticalMode).put("len", phrase.length()));
            } catch (Exception ignored) {}

            if (pendingFocusReleaseTask != null) {
                MAIN_HANDLER.removeCallbacks(pendingFocusReleaseTask);
            }
            pendingFocusReleaseTask = StationTtsSpeaker::releaseAudioFocusSafely;
            MAIN_HANDLER.postDelayed(pendingFocusReleaseTask, 10000L);
        } catch (Exception e) {
            try {
                BetaLogStore.log(appContext, "error", "tts", "tts_speak_error", new JSONObject().put("msg", String.valueOf(e.getMessage())));
            } catch (Exception ignored) {}
            releaseAudioFocusSafely();
        }
    }

    private static boolean canSpeakNow(Context ctx, boolean criticalMode) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return true;
            // Nigdy nie przerywaj trwającej rozmowy telefonicznej
            int mode = am.getMode();
            if (mode == AudioManager.MODE_IN_CALL
                || mode == AudioManager.MODE_IN_COMMUNICATION
                || mode == AudioManager.MODE_RINGTONE) {
                return false;
            }
            // W trybie krytycznym przebijamy wyciszenie/DND (strumień ALARM); w zwykłym szanujemy wyciszenie
            if (!criticalMode) {
                int ringer = am.getRingerMode();
                if (ringer == AudioManager.RINGER_MODE_SILENT || ringer == AudioManager.RINGER_MODE_VIBRATE) {
                    return false;
                }
            }
        } catch (Exception ignored) {}
        return true;
    }

    private static void requestAudioFocusSafely(Context ctx, boolean criticalMode) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(criticalMode ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_NOTIFICATION_EVENT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                activeFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener(DUMMY_FOCUS_LISTENER)
                    .build();
                am.requestAudioFocus(activeFocusRequest);
            } else {
                int stream = criticalMode ? AudioManager.STREAM_ALARM : AudioManager.STREAM_NOTIFICATION;
                @SuppressWarnings("deprecation")
                int ignored = am.requestAudioFocus(
                    DUMMY_FOCUS_LISTENER,
                    stream,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                );
            }
        } catch (Exception ignored) {}
    }

    private static void acquireTtsWakeLockSafely(long timeoutMs) {
        if (appContext == null) return;
        try {
            if (ttsWakeLock == null) {
                PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    ttsWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StacjaAlert:TtsSpeakWakeLock");
                    ttsWakeLock.setReferenceCounted(false);
                }
            }
            if (ttsWakeLock != null) {
                ttsWakeLock.acquire(Math.max(3000L, Math.min(25000L, timeoutMs)));
            }
        } catch (Exception ignored) {}
    }

    private static void releaseTtsWakeLockSafely() {
        try {
            if (ttsWakeLock != null && ttsWakeLock.isHeld()) {
                ttsWakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private static void releaseAudioFocusSafely() {
        if (pendingFocusReleaseTask != null) {
            MAIN_HANDLER.removeCallbacks(pendingFocusReleaseTask);
            pendingFocusReleaseTask = null;
        }
        releaseTtsWakeLockSafely();
        if (appContext == null) return;
        try {
            AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (activeFocusRequest != null) {
                    am.abandonAudioFocusRequest(activeFocusRequest);
                    activeFocusRequest = null;
                }
            } else {
                @SuppressWarnings("deprecation")
                int ignored = am.abandonAudioFocus(DUMMY_FOCUS_LISTENER);
            }
        } catch (Exception ignored) {}
    }

    public static synchronized void cancelPending() {
        if (pendingSpeakTask != null) {
            MAIN_HANDLER.removeCallbacks(pendingSpeakTask);
            pendingSpeakTask = null;
        }
        queuedSpeechText = null;
        if (tts != null) {
            try { tts.stop(); } catch (Exception ignored) {}
        }
        releaseAudioFocusSafely();
    }

    public static boolean openInstallVoiceData(Context ctx) {
        if (ctx == null) return false;
        try {
            Intent installIntent = new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA);
            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(installIntent);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public static String formatStationNameForSpeech(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replaceAll("\\s+", " ");
        if (cleaned.isEmpty()) return "";

        String lower = cleaned.toLowerCase(PL_LOCALE);
        boolean isFeminine = false;
        for (String city : FEMININE_CITIES) {
            if (lower.equals(city) || lower.startsWith(city + " ") || lower.startsWith(city + "-")) {
                isFeminine = true;
                break;
            }
        }

        String s = lower;
        s = s.replaceAll("\\bgł\\.(?=\\s|$)", isFeminine ? "główna" : "główny");
        s = s.replaceAll("\\bgł(?=\\s|$)", isFeminine ? "główna" : "główny");
        s = s.replaceAll("\\bcentr\\.(?=\\s|$)", isFeminine ? "centralna" : "centralny");
        s = s.replaceAll("\\bcentr(?=\\s|$)", isFeminine ? "centralna" : "centralny");
        s = s.replaceAll("\\bwsch\\.(?=\\s|$)", isFeminine ? "wschodnia" : "wschodni");
        s = s.replaceAll("\\bwsch(?=\\s|$)", isFeminine ? "wschodnia" : "wschodni");
        s = s.replaceAll("\\bzach\\.(?=\\s|$)", isFeminine ? "zachodnia" : "zachodni");
        s = s.replaceAll("\\bzach(?=\\s|$)", isFeminine ? "zachodnia" : "zachodni");
        s = s.replaceAll("\\bpłn\\.(?=\\s|$)", isFeminine ? "północna" : "północny");
        s = s.replaceAll("\\bpłd\\.(?=\\s|$)", isFeminine ? "południowa" : "południowy");
        s = s.replaceAll("\\bpoł\\.(?=\\s|$)", isFeminine ? "południowa" : "południowy");
        s = s.replaceAll("\\bosob\\.(?=\\s|$)", isFeminine ? "osobowa" : "osobowy");
        s = s.replaceAll("\\bfabr\\.(?=\\s|$)", "fabryczna");
        s = s.replaceAll("\\bkal\\.(?=\\s|$)", "kaliska");
        s = s.replaceAll("\\bos\\.(?=\\s|$)", "osiedle");
        s = s.replaceAll("\\bm\\.(?=\\s|$)", "miasto");
        s = s.replaceAll("\\bwlkp\\.(?=\\s|$)", "wielkopolski");
        s = s.replaceAll("\\bśl\\.(?=\\s|$)", "śląski");
        s = s.replaceAll("\\bmaz\\.(?=\\s|$)", "mazowiecki");
        s = s.replaceAll("\\bpom\\.(?=\\s|$)", "pomorski");
        s = s.replaceAll("\\bkuj\\.(?=\\s|$)", "kujawski");
        s = s.replaceAll("\\bpodl\\.(?=\\s|$)", "podlaski");
        s = s.replaceAll("\\bzdr\\.(?=\\s|$)", "zdrój");

        return s.replaceAll("\\s+", " ").trim();
    }
}
