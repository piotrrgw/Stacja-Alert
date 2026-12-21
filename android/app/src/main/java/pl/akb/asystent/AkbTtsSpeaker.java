package pl.akb.asystent;

import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Natywny syntezator mowy (Android TextToSpeech) dla aplikacji AKB APK.
 * Działa w pełni offline, również w tle i przy zablokowanym ekranie (wewnątrz AkbTrackingService).
 * Po wybrzmieniu 3-krotnego gongu zbliżania wypowiada komunikat „Zbliżasz się do stacji ...”,
 * rozwijając kolejowe skróty PKP oraz szanując tryb cichy i aktywne rozmowy telefoniczne.
 */
public final class AkbTtsSpeaker {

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
    private static AudioFocusRequest activeFocusRequest;
    private static final AudioManager.OnAudioFocusChangeListener DUMMY_FOCUS_LISTENER = focusChange -> {};

    private AkbTtsSpeaker() {}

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
                    synchronized (AkbTtsSpeaker.class) {
                        initializing = false;
                        if (status == TextToSpeech.SUCCESS && tts != null) {
                            int langRes = tts.setLanguage(PL_LOCALE);
                            if (langRes == TextToSpeech.LANG_MISSING_DATA) {
                                polishSupported = false;
                                statusCode = "missing_data";
                            } else if (langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
                                polishSupported = false;
                                statusCode = "not_supported";
                            } else {
                                polishSupported = true;
                                statusCode = "ready";
                                tts.setSpeechRate(0.95f);
                                tts.setPitch(1.0f);
                                configureTtsAudioAttributes(tts);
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
                                queuedSpeechText = null;
                                speakNowInternal(toSpeak);
                            }
                        } else {
                            ready = true;
                            polishSupported = false;
                            statusCode = "error";
                            queuedSpeechText = null;
                        }
                    }
                    if (callback != null) {
                        MAIN_HANDLER.post(() -> callback.onStatus(polishSupported, statusCode));
                    }
                });
            } catch (Exception e) {
                synchronized (AkbTtsSpeaker.class) {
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

    private static void configureTtsAudioAttributes(TextToSpeech engine) {
        if (engine == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            engine.setAudioAttributes(attrs);
        } catch (Exception ignored) {}
    }

    /**
     * Planuje wypowiedzenie komunikatu „Zbliżasz się do stacji <Nazwa>” z opóźnieniem
     * (domyślnie 2700 ms, tuż po zakończeniu 3-krotnego gongu akb_ding_dong_3x.wav).
     */
    public static synchronized void speakApproachAfterChime(Context ctx, String rawStationName, long delayMs) {
        if (ctx != null) {
            appContext = ctx.getApplicationContext();
        }
        String spokenStation = formatStationNameForSpeech(rawStationName);
        if (spokenStation.isEmpty()) return;
        final String phrase = "Zbliżasz się do stacji " + spokenStation;

        // Rozgrzej silnik TTS od razu w trakcie grania gongu, żeby po delayMs był natychmiast gotowy
        ensureInitialized(appContext, null);

        if (pendingSpeakTask != null) {
            MAIN_HANDLER.removeCallbacks(pendingSpeakTask);
            pendingSpeakTask = null;
        }
        queuedSpeechText = null;

        long safeDelay = Math.max(0L, delayMs);
        pendingSpeakTask = () -> {
            synchronized (AkbTtsSpeaker.class) {
                pendingSpeakTask = null;
                if (!ready) {
                    queuedSpeechText = phrase;
                    ensureInitialized(appContext, null);
                    return;
                }
                if (!polishSupported || tts == null) {
                    return;
                }
                speakNowInternal(phrase);
            }
        };
        MAIN_HANDLER.postDelayed(pendingSpeakTask, safeDelay);
    }

    private static void speakNowInternal(String phrase) {
        if (appContext == null || tts == null || !polishSupported) return;
        if (!canSpeakPolitely(appContext)) return;

        requestAudioFocusSafely(appContext);

        try {
            String utteranceId = "akb_approach_" + System.currentTimeMillis();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                Bundle params = new Bundle();
                params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_NOTIFICATION);
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
                tts.speak(phrase, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
            } else {
                @SuppressWarnings("deprecation")
                java.util.HashMap<String, String> legacyParams = new java.util.HashMap<>();
                legacyParams.put(TextToSpeech.Engine.KEY_PARAM_STREAM, String.valueOf(AudioManager.STREAM_NOTIFICATION));
                legacyParams.put(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
                tts.speak(phrase, TextToSpeech.QUEUE_FLUSH, legacyParams);
            }

            if (pendingFocusReleaseTask != null) {
                MAIN_HANDLER.removeCallbacks(pendingFocusReleaseTask);
            }
            pendingFocusReleaseTask = AkbTtsSpeaker::releaseAudioFocusSafely;
            MAIN_HANDLER.postDelayed(pendingFocusReleaseTask, 10000L);
        } catch (Exception ignored) {
            releaseAudioFocusSafely();
        }
    }

    private static boolean canSpeakPolitely(Context ctx) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return true;
            // Nie przerywaj aktywnej rozmowy telefonicznej ani dzwonka
            int mode = am.getMode();
            if (mode == AudioManager.MODE_IN_CALL
                || mode == AudioManager.MODE_IN_COMMUNICATION
                || mode == AudioManager.MODE_RINGTONE) {
                return false;
            }
            // Szanuj tryb wyciszenia i samych wibracji
            int ringer = am.getRingerMode();
            if (ringer == AudioManager.RINGER_MODE_SILENT || ringer == AudioManager.RINGER_MODE_VIBRATE) {
                return false;
            }
        } catch (Exception ignored) {}
        return true;
    }

    private static void requestAudioFocusSafely(Context ctx) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                activeFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener(DUMMY_FOCUS_LISTENER)
                    .build();
                am.requestAudioFocus(activeFocusRequest);
            } else {
                @SuppressWarnings("deprecation")
                int ignored = am.requestAudioFocus(
                    DUMMY_FOCUS_LISTENER,
                    AudioManager.STREAM_NOTIFICATION,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                );
            }
        } catch (Exception ignored) {}
    }

    private static void releaseAudioFocusSafely() {
        if (pendingFocusReleaseTask != null) {
            MAIN_HANDLER.removeCallbacks(pendingFocusReleaseTask);
            pendingFocusReleaseTask = null;
        }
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

    /**
     * Normalizuje nazwę stacji kolejowej z bazy AKB (zwykle WIELKIE LITERY i skróty PKP)
     * na naturalną polską wymowę, aby syntezator nie literował słów (np. HEL, GŁ., WSCH.).
     */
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

        // Rozwiń typowe skróty kolejowe PKP z zachowaniem rodzaju gramatycznego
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
