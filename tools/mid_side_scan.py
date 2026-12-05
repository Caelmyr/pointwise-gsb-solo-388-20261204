#!/usr/bin/env python3
"""Mid/side (in-phase speech vs stereo difference) trajectory comparison.

The bench acceptance watches L-R difference (side / stereo space) and the
in-phase (mid) speech level. Compare those two quantities frame-by-frame
between the primary (where available) and aligned backup, then continue the
same metrics through the gap to locate the crosstalk section whose mid/side
balance departs from the surrounding performance.

Run with: python3 -I tools/mid_side_scan.py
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


def rms(a):
    return math.sqrt(sum(x * x for x in a) / len(a)) if a else 0.0


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    p = [[int(v) for v in pl], [int(v) for v in pr]]
    b = [[int(v) for v in bl], [int(v) for v in br]]

    W = 64
    print(" frame   pMid   pSide |  bMid  bSide  bSide/bMid  (aligned coords)")
    rows = []
    for f in range(GAP_LO - 512, GAP_HI + 512, W):
        bb = f + OFFSET
        bL, bR = b[0][bb:bb + W], b[1][bb:bb + W]
        bmid = rms([(x + y) / 2 for x, y in zip(bL, bR)])
        bside = rms([(x - y) / 2 for x, y in zip(bL, bR)])
        if f < GAP_LO or f >= GAP_HI:
            pL, pR = p[0][f:f + W], p[1][f:f + W]
            pmid = rms([(x + y) / 2 for x, y in zip(pL, pR)])
            pside = rms([(x - y) / 2 for x, y in zip(pL, pR)])
        else:
            pmid = pside = 0.0
        ratio = bside / max(bmid, 1e-9)
        rows.append((f, pmid, pside, bmid, bside, ratio))
        tag = ""
        if GAP_LO <= f < GAP_HI:
            # compare with ratio stats outside gap
            pass
        print(f" {f:5d}  {pmid:6.0f} {pside:6.0f} | {bmid:6.0f} {bside:6.0f}  {ratio:6.3f}")

    outside = [r[5] for r in rows if not (GAP_LO <= r[0] < GAP_HI)]
    inside = [r[5] for r in rows if GAP_LO <= r[0] < GAP_HI]
    print(f"\noutside-gap bSide/bMid: mean={sum(outside)/len(outside):.3f} "
          f"min={min(outside):.3f} max={max(outside):.3f}")
    print(f"inside-gap  bSide/bMid: mean={sum(inside)/len(inside):.3f} "
          f"min={min(inside):.3f} max={max(inside):.3f}")

    # L/R balance metric (pan pull): signed energy difference normalised.
    print("\n frame   bPan=(ER-EL)/(ER+EL)   pPan")
    for f in range(GAP_LO - 256, GAP_HI + 256, W):
        bb = f + OFFSET
        bL, bR = b[0][bb:bb + W], b[1][bb:bb + W]
        el, er = sum(x * x for x in bL), sum(x * x for x in bR)
        bpan = (er - el) / (er + el)
        if f < GAP_LO or f >= GAP_HI:
            pL, pR = p[0][f:f + W], p[1][f:f + W]
            pel, per = sum(x * x for x in pL), sum(x * x for x in pR)
            ppan = (per - pel) / (per + pel)
        else:
            ppan = float("nan")
        print(f" {f:5d}  {bpan:+.3f}   {ppan:+.3f}")


if __name__ == "__main__":
    main()
