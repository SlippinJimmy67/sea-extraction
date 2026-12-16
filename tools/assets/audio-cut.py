"""Audio prep for Saltwake (run with python3 -I). Decodes via ffmpeg, slices single events, mono/normalize, encodes OGG Vorbis.
usage: audio-cut.py <src> <out.ogg> [--shot N] [--start s] [--dur s] [--max s] [--gain dB] [--stereo] [--loop xfade_s] [--lowpass Hz] [--highpass Hz] [--pitch ratio]
  --shot N   take the N-th transient (0-based) found by onset detection, up to the next one or --max seconds
  --loop X   make a seamless loop: crossfade the tail X seconds into the head
"""
import sys, subprocess, numpy as np, argparse

ap = argparse.ArgumentParser()
ap.add_argument('src'); ap.add_argument('out')
ap.add_argument('--shot', type=int); ap.add_argument('--start', type=float, default=0); ap.add_argument('--dur', type=float)
ap.add_argument('--max', type=float, default=1.6); ap.add_argument('--gain', type=float, default=-1.0)
ap.add_argument('--stereo', action='store_true'); ap.add_argument('--loop', type=float)
ap.add_argument('--lowpass', type=float); ap.add_argument('--highpass', type=float); ap.add_argument('--pitch', type=float)
ap.add_argument('--q', type=float, default=4); ap.add_argument('--gap', type=float, default=0.3); ap.add_argument('--thr', type=float, default=0.5)
a = ap.parse_args()
SR = 44100
ch = 2 if a.stereo else 1
filt = []
if a.lowpass: filt.append(f'lowpass=f={a.lowpass}')
if a.highpass: filt.append(f'highpass=f={a.highpass}')
if a.pitch: filt.append(f'asetrate={int(SR * a.pitch)},aresample={SR}')
cmd = ['ffmpeg', '-v', 'error', '-i', a.src] + (['-af', ','.join(filt)] if filt else []) + ['-ac', str(ch), '-ar', str(SR), '-f', 'f32le', '-']
x = np.frombuffer(subprocess.run(cmd, capture_output=True, check=True).stdout, dtype=np.float32).reshape(-1, ch).copy()

if a.shot is not None:
    env = np.abs(x).max(axis=1)
    win = int(0.005 * SR)
    e = np.convolve(env, np.ones(win) / win, mode='same')
    thr = e.max() * a.thr
    onsets = []; i = 0; quiet = int(a.gap * SR)
    while i < len(e):
        if e[i] > thr and (not onsets or i - onsets[-1] > quiet):
            onsets.append(i); i += max(1, int(min(0.15, a.gap) * SR))
        else: i += 1
    k = a.shot if a.shot >= 0 else len(onsets) + a.shot
    o = onsets[min(k, len(onsets) - 1)]
    s = max(0, o - int(0.008 * SR))
    end = onsets[k + 1] - int(0.01 * SR) if k + 1 < len(onsets) else len(x)
    end = min(end, s + int(a.max * SR))
    x = x[s:end]
    print(f'{len(onsets)} onsets, took #{a.shot} at {o / SR:.2f}s len {(end - s) / SR:.2f}s')
else:
    s = int(a.start * SR); e = len(x) if a.dur is None else s + int(a.dur * SR)
    x = x[s:e]

if a.loop:
    n = int(a.loop * SR)
    t = np.linspace(0, 1, n)[:, None]
    y = x[:-n].copy()
    y[:n] = x[-n:] * (1 - t) + x[:n] * t
    x = y
else:
    # short fades
    fi = min(len(x), int(0.004 * SR)); fo = min(len(x), int(0.12 * SR))
    x[:fi] *= np.linspace(0, 1, fi)[:, None]
    x[-fo:] *= np.linspace(1, 0, fo)[:, None] ** 2

peak = np.abs(x).max() or 1
x = x / peak * (10 ** (a.gain / 20))
p = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', str(ch), '-i', '-', '-c:a', 'libvorbis', '-q:a', str(a.q), a.out], input=x.astype(np.float32).tobytes())
assert p.returncode == 0
print(a.out, f'{len(x) / SR:.2f}s')
