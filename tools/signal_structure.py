#!/usr/bin/env python3
"""Examine the deterministic structure of the synthetic takes (FFT /
autocorrelation) so the backup crosstalk segment inside the primary gap can
be identified against the expected musical continuation.

Run with: python3 -I tools/signal_structure.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128
GAP_LO, GAP_HI = 5120, 7488


def load(path):
    with wave.open(path, "rb") as w:
        raw = w.readframes(w.getnframes())
        n = w.getnframes()
    mv = memoryview(raw).cast("h")
    return n, [mv[0::2], mv[1::2]]


def dft_peaks(seg, rate=8000, top=8):
    n = len(seg)
    re = [0.0] * n
    # naive DFT only on first half spectrum, decimate by using bins of interest
    mags = []
    for k in range(n // 2):
        c = 0.0
        s = 0.0
        ang = -2 * math.pi * k / n
        ca, sa = math.cos(ang), math.sin(ang)
        wr, wi = 1.0, 0.0
        for x in seg:
            c += wr * x
            s += wi * x
            wr, wi = wr * ca - wi * sa, wr * sa + wi * ca
        mags.append((math.hypot(c, s) / n, k * rate / n))
    mags.sort(reverse=True)
    return mags[:top]


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    p = [[int(v) for v in pl], [int(v) for v in pr]]
    b = [[int(v) for v in bl], [int(v) for v in br]]

    # Use a power-of-two block from clean audio.
    N = 512
    for tag, seg in (("primary L @4096", p[0][4096:4096 + N]),
                     ("primary R @4096", p[1][4096:4096 + N]),
                     ("backup  L @4224", b[0][4224:4224 + N]),
                     ("backup  R @4224", b[1][4224:4224 + N])):
        peaks = dft_peaks(seg)
        print(tag, " ".join(f"{f:7.1f}Hz({m:6.0f})" for m, f in peaks))

    # Zero-crossing rate and dominant period via autocorrelation in blocks
    # across the gap, to spot a segment whose waveform character changes.
    def zcr(seg):
        return sum(1 for i in range(1, len(seg)) if (seg[i - 1] <= 0) != (seg[i] <= 0)) / len(seg)

    print("\nBlock (256-frame) ZCR and RMS for backup across gap, aligned coords:")
    print(" frame      zcrL    zcrR   rmsL    rmsR")
    for f in range(GAP_LO - 256, GAP_HI + 256, 128):
        bb = f + OFFSET
        L, R = b[0][bb:bb + 256], b[1][bb:bb + 256]
        rl = math.sqrt(sum(x * x for x in L) / len(L))
        rr = math.sqrt(sum(x * x for x in R) / len(R))
        print(f" {f:6d}  {zcr(L):.4f}  {zcr(R):.4f}  {rl:7.1f} {rr:7.1f}")

    # Direct value check: does the backup repeat earlier material inside the
    # gap? Cross-correlate each gap block against earlier backup blocks.
    print("\nSelf-similarity: best lag (frames, backup clock) for each gap block,")
    print("searching lags 512..4096, channel L, block 256:")
    W = 256
    for f in range(GAP_LO, GAP_HI, 256):
        bb = f + OFFSET
        seg = b[0][bb:bb + W]
        en = sum(x * x for x in seg)
        best = (-2, None)
        for lag in range(512, 4097, 16):
            ref = b[0][bb - lag:bb - lag + W]
            if len(ref) != W:
                continue
            num = sum(x * y for x, y in zip(seg, ref))
            den = math.sqrt(en * sum(x * x for x in ref))
            c = num / den if den else 0.0
            if c > best[0]:
                best = (c, lag)
        print(f"  p[{f:5d}) b[{bb:5d}) best lag {best[1]:5d} corr {best[0]:+.3f}")


if __name__ == "__main__":
    main()
