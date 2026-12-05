#!/usr/bin/env python3
"""Find the crosstalk segment using the take's 832-frame periodicity.

For each aligned block inside the gap, compare the backup block against the
backup one period (832 frames) earlier under four hypotheses and pick the
best-fitting one:
  LL  same channel, same polarity   (normal)
  RR  same channel, same polarity
  LR  cross-channel (L replaced by R material)
  -L  same channel, inverted polarity
The normal music repeats with correlation >0.97 under LL/RR; a crosstalk
segment switches best hypothesis.

Run with: python3 -I tools/find_crosstalk.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128
PERIOD = 832
GAP_LO, GAP_HI = 5120, 7488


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


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    b = [[int(v) for v in bl], [int(v) for v in br]]

    # Sanity: verify period behaviour on clean primary too.
    p = [[int(v) for v in pl], [int(v) for v in pr]]
    print("Clean primary periodicity check (corr with 832 frames earlier):")
    for f in range(3000, 4800, 256):
        print(f"  p[{f}) L={ncorr(p[0][f:f+256], p[0][f-PERIOD:f-PERIOD+256]):+.3f} "
              f"R={ncorr(p[1][f:f+256], p[1][f-PERIOD:f-PERIOD+256]):+.3f}")

    W = 64
    print(f"\nGap scan, block {W} frames (aligned primary coords):")
    print(" frame    cLL    cRR   cL<-R  cL<-(-R)  best")
    runs = {}
    prev_best = None
    run_start = None
    details = []
    for f in range(GAP_LO, GAP_HI, W):
        bb = f + OFFSET
        L = b[0][bb:bb + W]
        R = b[1][bb:bb + W]
        Lp = b[0][bb - PERIOD:bb - PERIOD + W]
        Rp = b[1][bb - PERIOD:bb - PERIOD + W]
        c = {
            "LL+": ncorr(L, Lp),
            "RR+": ncorr(R, Rp),
            "L<-R+": ncorr(L, Rp),
            "R<-L+": ncorr(R, Lp),
            "LL-": ncorr(L, [-x for x in Lp]),
            "RR-": ncorr(R, [-x for x in Rp]),
        }
        normal = (c["LL+"] + c["RR+"]) / 2
        swap = (c["L<-R+"] + c["R<-L+"]) / 2
        invert = (c["LL-"] + c["RR-"]) / 2
        best = max((normal, "normal"), (swap, "SWAP"), (invert, "INVERT"))[1]
        details.append((f, normal, swap, invert, best))
        if best != prev_best:
            if prev_best is not None:
                runs.setdefault(prev_best, []).append((run_start, f))
            run_start = f
            prev_best = best
    runs.setdefault(prev_best, []).append((run_start, GAP_HI))
    for f, normal, swap, invert, best in details:
        mark = "" if best == "normal" else f"  <<< {best}"
        print(f" {f:5d}  {normal:+.3f} {swap:+.3f} {invert:+.3f}{mark}")
    print("\nContiguous hypothesis runs (primary coords):")
    for k, v in runs.items():
        for a, z in v:
            print(f"  {k:7s} [{a},{z})  backup [{a+OFFSET},{z+OFFSET})  len={z-a}")


if __name__ == "__main__":
    main()
