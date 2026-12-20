#!/usr/bin/env python3
"""
Generuje 3-krotny gong kolejowy PKP (Bim 698.46 Hz -> Bam 880.00 Hz x3)
jako plik WAV 44.1 kHz / 16-bit PCM mono do zasobów Androida:
  android/app/src/main/res/raw/akb_ding_dong_3x.wav

Parametry brzmienia odpowiadają dokładnie syntezie gongu z web/js/index.js,
powtórzonej trzykrotnie dla natywnego kanału alarmu stacyjnego w tle.
"""
import math
import struct
import wave
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_WAV = REPO_ROOT / "android" / "app" / "src" / "main" / "res" / "raw" / "akb_ding_dong_3x.wav"

SAMPLE_RATE = 44100
TOTAL_DURATION = 2.58

# 3 pełne cykle: Bim (F5 = 698.46 Hz) -> Bam (A5 = 880.00 Hz)
TONES = [
    # Cykl 1
    {"freq": 698.46, "start": 0.00, "duration": 0.40, "peak": 0.95},
    {"freq": 880.00, "start": 0.30, "duration": 0.48, "peak": 1.00},
    # Cykl 2
    {"freq": 698.46, "start": 0.82, "duration": 0.40, "peak": 0.95},
    {"freq": 880.00, "start": 1.12, "duration": 0.48, "peak": 1.00},
    # Cykl 3
    {"freq": 698.46, "start": 1.64, "duration": 0.40, "peak": 0.95},
    {"freq": 880.00, "start": 1.94, "duration": 0.58, "peak": 1.00},
]


def generate_chime_wav(out_path: Path) -> None:
    num_samples = int(math.ceil(SAMPLE_RATE * TOTAL_DURATION))
    buf = [0.0] * num_samples
    two_pi = 2.0 * math.pi
    attack_sec = 0.04

    for tone in TONES:
        freq = tone["freq"]
        start = tone["start"]
        dur = tone["duration"]
        peak = tone["peak"]
        decay_dur = max(0.05, dur - attack_sec)

        start_idx = int(math.floor(start * SAMPLE_RATE))
        end_idx = min(num_samples, int(math.ceil((start + dur + 0.03) * SAMPLE_RATE)))

        for i in range(start_idx, end_idx):
            rel_t = (i - start_idx) / SAMPLE_RATE
            if rel_t <= attack_sec:
                lin = rel_t / attack_sec
                env = peak * (lin * lin)
            elif rel_t <= dur:
                env = peak * math.pow(0.001 / peak, (rel_t - attack_sec) / decay_dur)
            else:
                tail = 1.0 - ((rel_t - dur) / 0.03)
                env = (0.001 * tail) if tail > 0.0 else 0.0
            buf[i] += math.sin(two_pi * freq * rel_t) * env

    # Normalizacja z lekkim zapasem (0.98) aby uniknąć przesteru w momencie nakładania tonów
    max_abs = max((abs(v) for v in buf), default=1.0)
    scale = (0.98 / max_abs) if max_abs > 0.98 else 1.0

    pcm_frames = bytearray()
    for v in buf:
        clamped = max(-1.0, min(1.0, v * scale))
        sample_int = int(round(clamped * 32767.0)) if clamped >= 0.0 else int(round(clamped * 32768.0))
        sample_int = max(-32768, min(32767, sample_int))
        pcm_frames.extend(struct.pack("<h", sample_int))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm_frames)

    size_kb = out_path.stat().st_size / 1024.0
    print(f"[chime] Wygenerowano {out_path} ({TOTAL_DURATION:.2f} s, {size_kb:.1f} KiB)")


if __name__ == "__main__":
    generate_chime_wav(OUT_WAV)
