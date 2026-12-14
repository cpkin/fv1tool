#!/usr/bin/env python3
"""
Builds the GestureSuggestor built-in sound kit into public/GestureSuggestor/sounds/.

Every sound is modeled from how the real instrument makes noise rather than recorded:
  shaker      PhISEM particle model (beads hitting a shell), separate accent and back strokes
  snap        finger snap: short crack, ring and skin thump
  kick        pitch-dropping drum head, beater click, low thud
  clap        several hand slaps a few milliseconds apart plus room tail
  hat         808-style metallic squares through high filters, short decay
  woodblock   three wood modes with fast decays and a strike click
  cowbell     808-style two-square cowbell
  ukulele     Karplus-Strong plucked strings, C chord, separate down-strum and up-strum
  bowl        inharmonic singing-bowl partials with slow beating
  click-hi/lo metronome ticks

Run:  python3 scripts/gesturesuggestor-sounds.py
Needs numpy and scipy. Output: 44.1 kHz, 16-bit, mono WAV.
To use your own recordings instead, overwrite the files (same names) or load them in the page.
"""
import os
import wave

import numpy as np
from scipy import signal

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), "..", "public", "GestureSuggestor", "sounds")


def t_axis(dur):
    return np.arange(int(dur * SR)) / SR


def bandpass(x, lo, hi, order=2):
    b, a = signal.butter(order, [lo / (SR / 2), hi / (SR / 2)], btype="band")
    return signal.lfilter(b, a, x)


def highpass(x, f, order=2):
    b, a = signal.butter(order, f / (SR / 2), btype="high")
    return signal.lfilter(b, a, x)


def lowpass(x, f, order=2):
    b, a = signal.butter(order, f / (SR / 2), btype="low")
    return signal.lfilter(b, a, x)


def fade_out(x, ms=5):
    n = min(len(x), int(SR * ms / 1000))
    x = x.copy()
    x[-n:] *= np.linspace(1, 0, n)
    return x


def write(name, x, peak_db=-1.0):
    x = np.asarray(x, dtype=np.float64)
    peak = np.max(np.abs(x)) or 1.0
    x = fade_out(x / peak * 10 ** (peak_db / 20))
    pcm = np.clip(np.round(x * 32767), -32768, 32767).astype("<i2")
    os.makedirs(OUT, exist_ok=True)
    with wave.open(os.path.join(OUT, name + ".wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    print(f"{name}.wav  {len(x) / SR * 1000:.0f} ms")


# ---------------------------------------------------------------- shaker
def shaker(seed, energy, swish, dur=0.16):
    """PhISEM (Perry Cook): random bead collisions excite a resonant shell."""
    rng = np.random.default_rng(seed)
    n = int(dur * SR)
    out = np.zeros(n)
    noise = rng.uniform(-1, 1, n)
    # Energy put in by the stroke: rises over ~6 ms as the hand stops, then the beads settle.
    rise = int(0.006 * SR)
    shake = np.zeros(n)
    shake[:rise] = np.linspace(0.2, 1.0, rise) * energy
    decay = 0.99935
    for i in range(rise, n):
        shake[i] = shake[i - 1] * decay
    level = 0.0
    sound_decay = 0.955
    collisions = 60 / 1024  # bead count / 1024, as in the original model
    hits = rng.random(n) < collisions
    for i in range(n):
        if hits[i]:
            level += shake[i] * (0.6 + 0.8 * rng.random())
        out[i] = level * noise[i]
        level *= sound_decay
    shell = bandpass(out, 3800, 9500) + 0.5 * bandpass(out, 6500, 12000)
    # A soft pre-stroke swish of beads rolling before the hit (heard on the accented stroke).
    if swish > 0:
        pre = int(0.035 * SR)
        roll = bandpass(rng.uniform(-1, 1, pre), 4000, 10000) * np.linspace(0, 1, pre) ** 2 * swish
        shell = np.concatenate([roll, shell])
    return shell


for k, seed in enumerate([11, 23, 37], start=1):
    write(f"shaker-a{k}", shaker(seed, 1.0, 0.18), peak_db=-1.5)
    write(f"shaker-b{k}", shaker(seed + 100, 0.7, 0.0), peak_db=-4.0)


# ---------------------------------------------------------------- kick
def kick(seed, dur=0.55):
    rng = np.random.default_rng(seed)
    t = t_axis(dur)
    f = 47 + (165 - 47) * np.exp(-t / 0.032)
    phase = 2 * np.pi * np.cumsum(f) / SR
    env = np.minimum(1, t / 0.0008) * np.exp(-t / 0.26)
    body = np.sin(phase) * env
    click = bandpass(rng.uniform(-1, 1, len(t)), 1800, 6000) * np.exp(-t / 0.0035) * 0.35
    tick = np.sin(2 * np.pi * 1150 * t) * np.exp(-t / 0.006) * 0.15
    thud = lowpass(rng.uniform(-1, 1, len(t)), 260) * np.exp(-t / 0.03) * 0.9
    x = body + click + tick + thud
    return np.tanh(1.6 * x) / np.tanh(1.6)


write("kick-1", kick(5))
write("kick-2", kick(6))


# ---------------------------------------------------------------- clap
def clap(seed, dur=0.4):
    rng = np.random.default_rng(seed)
    t = t_axis(dur)
    noise = bandpass(rng.uniform(-1, 1, len(t)), 900, 2600)
    x = np.zeros_like(t)
    for i, start in enumerate([0.0, 0.010, 0.021, 0.034]):
        on = t >= start
        x[on] += noise[on] * np.exp(-(t[on] - start) / 0.0055) * (0.75 + 0.1 * i)
    tail_on = t >= 0.034
    x[tail_on] += noise[tail_on] * np.exp(-(t[tail_on] - 0.034) / 0.07) * 0.55
    return highpass(x, 500)


write("clap-1", clap(8))


# ---------------------------------------------------------------- closed hat
def hat(seed, dur=0.14):
    rng = np.random.default_rng(seed)
    t = t_axis(dur)
    freqs = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0]
    metal = sum(signal.square(2 * np.pi * f * 1.7 * t + rng.random() * 6) for f in freqs)
    noise = rng.uniform(-1, 1, len(t)) * 1.5
    x = highpass(bandpass(metal + noise, 7000, 15000), 7000)
    return x * np.exp(-t / 0.022)


write("hat-1", hat(3))


# ---------------------------------------------------------------- woodblock
def woodblock(seed, dur=0.25):
    rng = np.random.default_rng(seed)
    t = t_axis(dur)
    modes = [(990, 0.060, 1.0), (2620, 0.022, 0.45), (4150, 0.010, 0.25)]
    x = sum(a * np.sin(2 * np.pi * f * t) * np.exp(-t / d) for f, d, a in modes)
    x += bandpass(rng.uniform(-1, 1, len(t)), 2000, 8000) * np.exp(-t / 0.0015) * 0.6
    return x


write("woodblock-1", woodblock(4))


# ---------------------------------------------------------------- cowbell
def cowbell(dur=0.6):
    t = t_axis(dur)
    x = signal.square(2 * np.pi * 540 * t) + signal.square(2 * np.pi * 800 * t)
    x = bandpass(x, 600, 3000, order=3)
    env = 0.65 * np.exp(-t / 0.012) + 0.35 * np.exp(-t / 0.22)
    return x * env


write("cowbell-1", cowbell())


# ---------------------------------------------------------------- ukulele strum
def pluck(freq, dur, seed, brightness=0.5):
    """Karplus-Strong plucked string with a soft (nylon) excitation."""
    rng = np.random.default_rng(seed)
    n = int(dur * SR)
    # The two-point average adds half a sample of delay, so the loop is half a sample shorter.
    p = int(round(SR / freq - 0.5))
    buf = lowpass(rng.uniform(-1, 1, p + 2), 1500 + 5000 * brightness)
    out = np.zeros(n)
    line = list(buf)
    damping = 0.9985 if brightness else 0.996
    for i in range(n):
        a = line[i % len(line)]
        b = line[(i + 1) % len(line)]
        y = damping * 0.5 * (a + b)
        out[i] = a
        line[i % len(line)] = y
    return out


def ukulele(dur=2.2, up=False):
    """C major on a G-C-E-A ukulele (0003): G4, C4, E4, C5.
    Down-strum: strings hit top to bottom (G first), full and even.
    Up-strum: bottom to top (C5 first), faster, lighter and brighter, with the last strings only grazed."""
    notes = [392.0, 261.63, 329.63, 523.25]
    order = [3, 2, 1, 0] if up else [0, 1, 2, 3]
    gap = 0.009 if up else 0.013
    x = np.zeros(int(dur * SR))
    for n, i in enumerate(order):
        start = int(n * gap * SR)
        level = [1.0, 0.85, 0.6, 0.45][n] if up else 0.9 + 0.05 * n
        s = pluck(notes[i], dur - n * gap, (60 if up else 40) + i, brightness=0.75 if up else 0.5)
        x[start:start + len(s)] += s * level
    body = bandpass(x, 220 if up else 180, 6000 if up else 5000)
    t = t_axis(dur)
    return body * np.exp(-t / (0.75 if up else 0.9))


write("ukulele-1", ukulele())
write("ukulele-up-1", ukulele(up=True), peak_db=-3)


# ---------------------------------------------------------------- singing bowl
def bowl(dur=6.0):
    t = t_axis(dur)
    f0 = 196.0
    parts = [(1.0, 6.0, 1.0, 0.6), (2.71, 4.0, 0.55, 1.1), (5.15, 2.4, 0.3, 1.7), (8.17, 1.4, 0.16, 2.3)]
    x = np.zeros_like(t)
    for ratio, decay, amp, beat in parts:
        f = f0 * ratio
        x += amp * (np.sin(2 * np.pi * f * t) + np.sin(2 * np.pi * (f + beat) * t)) * np.exp(-t / decay)
    strike = np.minimum(1, t / 0.004)
    return x * strike


write("bowl-1", bowl())


# ---------------------------------------------------------------- finger snap
def snap(seed, dur=0.18):
    """The crack of the middle finger hitting the palm: a very short bright burst, a short ring, a little skin thump."""
    rng = np.random.default_rng(seed)
    t = t_axis(dur)
    crack = highpass(rng.uniform(-1, 1, len(t)), 1400) * np.exp(-t / 0.0045)
    ring = np.sin(2 * np.pi * (2300 + 200 * rng.random()) * t) * np.exp(-t / 0.012) * 0.35
    thump = lowpass(rng.uniform(-1, 1, len(t)), 400) * np.exp(-t / 0.01) * 0.6
    tail = bandpass(rng.uniform(-1, 1, len(t)), 1500, 6000) * np.exp(-t / 0.035) * 0.12
    return np.minimum(1, t / 0.0004) * (crack + ring + thump + tail)


write("snap-1", snap(91))
write("snap-2", snap(92))


# ---------------------------------------------------------------- metronome clicks
def tick(freq, dur=0.03):
    t = t_axis(dur)
    return np.sin(2 * np.pi * freq * t) * np.exp(-t / 0.006)


write("click-hi", tick(1600), peak_db=-6)
write("click-lo", tick(1050), peak_db=-6)
