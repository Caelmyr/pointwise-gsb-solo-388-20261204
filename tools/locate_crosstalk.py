#!/usr/bin/env python3
"""Locate the backup crosstalk segment by comparing aligned primary/backup frames.

Crosstalk hypotheses tested per 32-frame block over the overlap:
  * in-phase (mid) level of each source;
  * side (L-R) level;
  * normalized L/R correlation between primary and aligned backup;
  * the result of the documented raised-cosine blend at the two seams.

Run with: python3 -I tools/locate_crosstalk.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128  # backupAnchor - primaryAnchor = 2528 - 2400


def load(path):
    with wave.open(path, "rb") as w:
        raw = w.readframes(w.getnframes())
        n = w.getnframes()
    mv = memoryview(raw).cast("h")
    return n, [mv[0::2], mv[1::2]]


def stats(a):
    n = len(a)
    mean = sum(a) / n
    var = sum((x - mean) ** 2 for x in a) / n
    return mean, math.sqrt(max(var, 0.0))


def corr(a, b):
    ma, sa = stats(a)
    mb, sb = stats(b)
    if sa < 1e-9 or sb < 1e-9:
        return float("nan")
    return sum((x - ma) * (y - mb) for x, y in zip(a, b)) / (len(a) * sa * sb)


def rms(a):
    return math.sqrt(sum(x * x for x in a) / len(a)) if a else 0.0


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    print(f"primary={pf} backup={bf} frames; aligned backup frame = primary + {OFFSET}")

    lo, hi, w = 4800, 7800, 32
    print(f"\nblock(primary)  pMid   pSide   bMid   bSide  corrL  corrR  "
          f"bL/bR energy ratio")
    for f in range(lo, hi, w):
        pL = [int(x) for x in pl[f:f + w]]
        pR = [int(x) for x in pr[f:f + w]]
        bL = [int(x) for x in bl[f + OFFSET:f + OFFSET + w]]
        bR = [int(x) for x in br[f + OFFSET:f + OFFSET + w]]
        pmid = rms([(l + r) / 2 for l, r in zip(pL, pR)])
        pside = rms([(l - r) / 2 for l, r in zip(pL, pR)])
        bmid = rms([(l + r) / 2 for l, r in zip(bL, bR)])
        bside = rms([(l - r) / 2 for l, r in zip(bL, bR)])
        ratio = (rms(bL) / max(rms(bR), 1e-9))
        print(f"[{f:5d},{f + w:5d}) {pmid:7.1f} {pside:7.1f} {bmid:7.1f} {bside:7.1f} "
              f"{corr(pL, bL):6.3f} {corr(pR, bR):6.3f}  {ratio:5.3f}")

    # Fine scan inside the gap (primary is zero there, so inspect backup alone
    # for abrupt channel-polarity flips: corr(L,R) jumps negative).
    print("\nFine scan over backup frames aligned to primary gap [5120,7488):")
    print("block(primary)  bMid   bSide  corr(L,R)  meanL  meanR  minL maxL minR maxR")
    for f in range(5120, 7488, 32):
        bL = [int(x) for x in bl[f + OFFSET:f + OFFSET + 32]]
        bR = [int(x) for x in br[f + OFFSET:f + OFFSET + 32]]
        bmid = rms([(l + r) / 2 for l, r in zip(bL, bR)])
        bside = rms([(l - r) / 2 for l, r in zip(bL, bR)])
        print(f"[{f:5d},{f + 32:5d}) {bmid:7.1f} {bside:7.1f} {corr(bL, bR):9.3f} "
              f"{stats(bL)[0]:6.1f} {stats(bR)[0]:6.1f} {min(bL):5d} {max(bL):5d} "
              f"{min(bR):5d} {max(bR):5d}")


if __name__ == "__main__":
    main()
