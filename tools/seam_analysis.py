#!/usr/bin/env python3
"""Seam-level blend analysis at single-frame resolution.

At every candidate head/tail seam inside the approved window, measure the
actual raised-cosine blend against the two local sources:
  * blend residual vs primary (the cost of moving away from the master),
  * primary-vs-backup disagreement at the seam frame (crosstalk risk:
    out-of-phase disagreement cancels speech and pulls the pan),
  * rendered mid (L+R) and side (L-R) levels at the seam versus the
    surrounding master.

Run with: python3 -I tools/seam_analysis.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128
GAP_LO, GAP_HI = 5120, 7488
WIN_LO, WIN_HI = 4980, 7680
FADE = 128


def load(path):
    with wave.open(path, "rb") as w:
        raw = w.readframes(w.getnframes())
        n = w.getnframes()
    mv = memoryview(raw).cast("h")
    return n, [mv[0::2], mv[1::2]]


def rms(a):
    return math.sqrt(sum(x * x for x in a) / len(a)) if a else 0.0


def weights(start, end, fade):
    out = {}
    for f in range(start, start + fade):
        edge = f - start
        out[f] = (1 - math.cos(math.pi * edge / (fade - 1))) / 2
    for f in range(end - fade, end):
        edge = end - 1 - f
        out[f] = (1 - math.cos(math.pi * edge / (fade - 1))) / 2
    return out


def disagreement(p, b, f):
    """Primary vs aligned backup per channel at frame f."""
    bf = f + OFFSET
    return p[0][f] - b[0][bf], p[1][f] - b[1][bf]


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    p = [[int(v) for v in pl], [int(v) for v in pr]]
    b = [[int(v) for v in bl], [int(v) for v in br]]

    # Local disagreement profile over the full head and tail seam windows.
    print("Head seam window: primary-vs-backup disagreement (rms over 16 frames)")
    print(" frame   dL     dR   agreeL(+/-)  agreeR(+/-)  pMid  pSide  bMid  bSide")
    for f in range(WIN_LO, GAP_LO, 16):
        dL = rms([p[0][i] - b[0][i + OFFSET] for i in range(f, f + 16)])
        dR = rms([p[1][i] - b[1][i + OFFSET] for i in range(f, f + 16)])
        sL = sum(1 for i in range(f, f + 16) if p[0][i] * b[0][i + OFFSET] >= 0)
        sR = sum(1 for i in range(f, f + 16) if p[1][i] * b[1][i + OFFSET] >= 0)
        pmid = rms([(p[0][i] + p[1][i]) / 2 for i in range(f, f + 16)])
        pside = rms([(p[0][i] - p[1][i]) / 2 for i in range(f, f + 16)])
        bmid = rms([(b[0][i + OFFSET] + b[1][i + OFFSET]) / 2 for i in range(f, f + 16)])
        bside = rms([(b[0][i + OFFSET] - b[1][i + OFFSET]) / 2 for i in range(f, f + 16)])
        print(f" {f:5d}  {dL:6.1f} {dR:6.1f}    {sL:2d}/16        {sR:2d}/16      "
              f"{pmid:5.0f} {pside:5.0f}  {bmid:5.0f} {bside:5.0f}")

    print("\nTail seam window:")
    print(" frame   dL     dR   agreeL  agreeR  pMid  pSide  bMid  bSide")
    for f in range(GAP_HI, WIN_HI, 16):
        dL = rms([p[0][i] - b[0][i + OFFSET] for i in range(f, f + 16)])
        dR = rms([p[1][i] - b[1][i + OFFSET] for i in range(f, f + 16)])
        sL = sum(1 for i in range(f, f + 16) if p[0][i] * b[0][i + OFFSET] >= 0)
        sR = sum(1 for i in range(f, f + 16) if p[1][i] * b[1][i + OFFSET] >= 0)
        pmid = rms([(p[0][i] + p[1][i]) / 2 for i in range(f, f + 16)])
        pside = rms([(p[0][i] - p[1][i]) / 2 for i in range(f, f + 16)])
        bmid = rms([(b[0][i + OFFSET] + b[1][i + OFFSET]) / 2 for i in range(f, f + 16)])
        bside = rms([(b[0][i + OFFSET] - b[1][i + OFFSET]) / 2 for i in range(f, f + 16)])
        print(f" {f:5d}  {dL:6.1f} {dR:6.1f}    {sL:2d}/16  {sR:2d}/16   "
              f"{pmid:5.0f} {pside:5.0f}  {bmid:5.0f} {bside:5.0f}")

    # For every legal (start,end) compute total blend-region deviation from
    # the master and minimum same-sign fraction (cancellation exposure).
    print("\nCandidate plans (fade=128): master deviation in blends + worst same-sign fraction")
    results = []
    for start in range(WIN_LO, GAP_LO, 8):
        for end in range(GAP_HI + 1, WIN_HI + 1, 16):
            wmap = weights(start, end, FADE)
            devL, devR = [], []
            worst = 16
            for f, w in wmap.items():
                bf = f + OFFSET
                devL.append(w * (b[0][bf] - p[0][f]))
                devR.append(w * (b[1][bf] - p[1][f]))
                lo = max(f - 8, start if f < GAP_LO else end - FADE)
                s = sum(1 for i in range(lo, min(lo + 16, end))
                        if p[0][i] * b[0][i + OFFSET] >= 0 and p[1][i] * b[1][i + OFFSET] >= 0)
                worst = min(worst, s)
            results.append((rms(devL) + rms(devR), start, end, worst))
    results.sort()
    for score, start, end, worst in results[:10]:
        print(f"  start={start:5d} end={end:5d} blendDev={score:8.1f} worstSameSign={worst:2d}/16")


if __name__ == "__main__":
    main()
