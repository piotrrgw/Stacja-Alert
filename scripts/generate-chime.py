#!/usr/bin/env python3
"""
Generuje dwa wyraźnie rozróżnialne sygnały dźwiękowe WAV (44.1 kHz / 16-bit PCM mono)
do zasobów Androida (android/app/src/main/res/raw/):

1. akb_ding_dong_3x.wav
   - Alarm zbliżania do stacji (<= min(5 km, 50% odcinka)):
   - 3-krotny gong kolejowy PKP w górę: Bim (698.46 Hz / F5) -> Bam (880.00 Hz / A5) x3 (2.58 s)

2. akb_station_arrival.wav
   - Gong wjazdu / postoju na stacji (<= 500 m od punktu stacji):
   - Ciepły, miękki 3-tonowy gong przyjazdowy w dół: A5 (880 Hz) -> F#5 (739.99 Hz) -> D5 (587.33 Hz)
     z delikatną harmoniczną dzwonka, powtórzony 2-krotnie (1.98 s) — od razu odróżnialny uchem
     od alarmu zbliżania.
"""
import math
import struct
import wave
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = REPO_ROOT / "android" / "app" / "src" / "main" / "res" / "raw"
APPROACH_WAV = RAW_DIR / "akb_ding_dong_3x.wav"
ARRIVAL_WAV = RAW_DIR / "akb_station_arrival.wav"

SAMPLE_RATE = 44100


def write_tones_wav(out_path: Path, total_duration: float, tones: list[dict], overtone_ratio: float = 0.0) -> None:
    num_samples = int(math.ceil(SAMPLE_RATE * total_duration))
    buf = [0.0] * num_samples
    two_pi = 2.0 * math.pi

    for tone in tones:
        freq = tone["freq"]
        start = tone["start"]
        dur = tone["duration"]
        peak = tone["peak"]
        attack_sec = tone.get("attack", 0.04)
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
            sample = math.sin(two_pi * freq * rel_t)
            if overtone_ratio > 0.0:
                # Subtelna oktawa wyżej nadaje ciepły, dzwonkowy charakter sygnału przyjazdowego
                overtone_env = math.exp(-rel_t * 6.5)
                sample += overtone_ratio * overtone_env * math.sin(two_pi * (freq * 2.0) * rel_t)
            buf[i] += sample * env

    max_abs = max((abs(v) for v in buf), default=1.0)
    scale = (0.96 / max_abs) if max_abs > 0.96 else 1.0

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
    print(f"[chime] Wygenerowano {out_path.name} ({total_duration:.2f} s, {size_kb:.1f} KiB)")


def main() -> None:
    # 1. Alarm zbliżania: 3x w górę (Bim F5 -> Bam A5)
    approach_tones = [
        {"freq": 698.46, "start": 0.00, "duration": 0.40, "peak": 0.95},
        {"freq": 880.00, "start": 0.30, "duration": 0.48, "peak": 1.00},
        {"freq": 698.46, "start": 0.82, "duration": 0.40, "peak": 0.95},
        {"freq": 880.00, "start": 1.12, "duration": 0.48, "peak": 1.00},
        {"freq": 698.46, "start": 1.64, "duration": 0.40, "peak": 0.95},
        {"freq": 880.00, "start": 1.94, "duration": 0.58, "peak": 1.00},
    ]
    write_tones_wav(APPROACH_WAV, 2.58, approach_tones, overtone_ratio=0.0)

    # 2. Wjazd na stację (<= 500 m): 2x ciepły 3-tonowy akord opadający (A5 -> F#5 -> D5)
    arrival_tones = [
        # Cykl 1
        {"freq": 880.00, "start": 0.00, "duration": 0.32, "peak": 0.85, "attack": 0.025},
        {"freq": 739.99, "start": 0.19, "duration": 0.36, "peak": 0.90, "attack": 0.025},
        {"freq": 587.33, "start": 0.38, "duration": 0.54, "peak": 0.98, "attack": 0.025},
        # Cykl 2
        {"freq": 880.00, "start": 0.98, "duration": 0.32, "peak": 0.85, "attack": 0.025},
        {"freq": 739.99, "start": 1.17, "duration": 0.36, "peak": 0.90, "attack": 0.025},
        {"freq": 587.33, "start": 1.36, "duration": 0.62, "peak": 1.00, "attack": 0.025},
    ]
    write_tones_wav(ARRIVAL_WAV, 2.02, arrival_tones, overtone_ratio=0.18)


if __name__ == "__main__":
    main()
