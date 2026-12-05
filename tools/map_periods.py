#!/usr/bin/env python3
"""Map the dominant repetition lag of each channel across the whole backup
to expose the crosstalk insert: the music has channel-specific periods
(L=832, R=2464); a spliced crosstalk segment changes the local best lag or
the channel/polarity mapping.

Run with: python3 -I tools/map_periods.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128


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


LAGS = (416, 832, 1248, 1664, 2080, 2464, 2880, 3312)


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    b = [[int(v) for v in bl], [int(v) for v in br]]
    p = [[int(v) for v in pl], [int(v) for v in pr]]

    W = 64
    print("Whole-take dominant-lag map (backup clock shown; aligned primary = b-128)")
    print(" block   L:lag(corr)        R:lag(corr)        L@832   R@2464  flags")
    start = 3000 + OFFSET
    end = bf - max(LAGS) - W
    flags = []
    for bb in range(start, end, W):
        L, R = b[0][bb:bb + W], b[1][bb:bb + W]
        resL = max((ncorr(L, b[0][bb - g:bb - g + W]), g) for g in LAGS)
        resR = max((ncorr(R, b[1][bb - g:bb - g + W]), g) for g in LAGS)
        cL832 = ncorr(L, b[0][bb - 832:bb - 832 + W])
        cR2464 = ncorr(R, b[1][bb - 2464:bb - 2464 + W])
        note = []
        if resL[1] != 832 and resL[0] - cL832 > 0.15:
            note.append("L-lag!")
        if resR[1] != 2464 and resR[0] - cR2464 > 0.15:
            note.append("R-lag!")
        if cL832 < 0.5:
            note.append("L-break")
        if cR2464 < 0.5:
            note.append("R-break")
        if note:
            flags.append((bb - OFFSET, " ".join(note)))
        print(f" b{bb:6d} L:{resL[1]:4d}({resL[0]:.2f})  R:{resR[1]:4d}({resR[0]:.2f})  "
              f"{cL832:+.3f}  {cR2464:+.3f}  {' '.join(note)}")

    # Same map for the primary, to confirm the periods are properties of the
    # music and not of the backup recording.
    print("\nPrimary dominant-lag map (sample):")
    for f in range(3000, 5000, 256):
        L, R = p[0][f:f + W], p[1][f:f + W]
        resL = max((ncorr(L, p[0][f - g:f - g + W]), g) for g in LAGS if f - g >= 0)
        resR = max((ncorr(R, p[1][f - g:f - g + W]), g) for g in LAGS if f - g >= 0)
        print(f" p{f:6d} L:{resL[1]:4d}({resL[0]:.2f})  R:{resR[1]:4d}({resR[0]:.2f})")

    print("\nFlagged backup blocks (aligned primary coords):")
    for f, note in flags:
        print(f"  p{f:6d} {note}")


if __name__ == "__main__":
    main()
