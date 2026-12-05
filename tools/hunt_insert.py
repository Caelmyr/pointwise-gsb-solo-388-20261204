#!/usr/bin/env python3
"""High-resolution hunt for an inserted crosstalk section inside the backup's
gap-aligned interval [5248,7616).

Tests per 16-frame block, each channel independently:
  * best matching lag over a dense lag grid (the synthetic music is periodic,
    so a foreign insert changes the best lag or drops the score);
  * polarity sign of the best match (+1 / -1);
  * block RMS and first-difference RMS (a splice boundary shows a transient).

Run with: python3 -I tools/hunt_insert.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128
GAP_LO, GAP_HI = 5120, 7488
W = 16


def load(path):
    with wave.open(path, "rb") as w:
        raw = w.readframes(w.getnframes())
        n = w.getnframes()
    mv = memoryview(raw).cast("h")
    return n, [mv[0::2], mv[1::2]]


def ncorr(a, c):
    sa = math.sqrt(sum(x * x for x in a))
    sc = math.sqrt(sum(x * x for x in c))
    if sa == 0 or sc == 0:
        return float("nan")
    return sum(x * y for x, y in zip(a, c)) / (sa * sc)


def rms(a):
    return math.sqrt(sum(x * x for x in a) / len(a))


def main():
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    b = [[int(v) for v in bl], [int(v) for v in br]]

    # dense lag grid around the known periods
    lags = sorted(set(list(range(200, 3400, 8))))
    print(" block(p)  ch bestlag  corr  sign   rms  dRMS")
    summary = []
    for f in range(GAP_LO, GAP_HI, W):
        bb = f + OFFSET
        line = [f"p{f:5d}"]
        rec = {}
        for ch, period in ((0, 832), (1, 2464)):
            seg = b[ch][bb:bb + W]
            best = (-3, None, 1)
            for g in lags:
                ref = b[ch][bb - g:bb - g + W]
                if len(ref) != W:
                    continue
                cp = ncorr(seg, ref)
                cm = -cp
                if cp > best[0]:
                    best = (cp, g, +1)
                if cm > best[0]:
                    best = (cm, g, -1)
            dr = rms([b[ch][bb + i + 1] - b[ch][bb + i] for i in range(W - 1)])
            rec[ch] = (best[1], best[0], best[2], rms(seg), dr)
            line.append(f"  ch{ch} {best[1]:5d} {best[0]:+.3f} {'+' if best[2]>0 else '-'} "
                        f"{rms(seg):7.1f} {dr:7.1f}")
        summary.append((f, rec))
        print("".join(line))

    print("\nBlocks whose best lag departs from the channel period:")
    for f, rec in summary:
        notes = []
        for ch, period in ((0, 832), (1, 2464)):
            lag, c, sign, _, _ = rec[ch]
            if abs(lag - period) > 64 or sign < 0 or c < 0.85:
                notes.append(f"ch{ch}:lag{lag}/c{c:.2f}/s{sign}")
        if notes:
            print(f"  p{f:5d} " + " ".join(notes))


if __name__ == "__main__":
    main()
