#!/usr/bin/env python3
"""Per-channel periodicity scan to locate where the backup breaks its normal
832-frame repeat structure (the crosstalk insertion), and test whether the
broken segment matches a different source offset, channel, or polarity.

Run with: python3 -I tools/channel_period.py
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
    p = [[int(v) for v in pl], [int(v) for v in pr]]

    # Baseline R periodicity in clean backup (outside gap).
    print("Clean backup R corr(t, t-832), 64-frame blocks:")
    base = []
    for f in range(2000, GAP_LO - 64, 64):
        bb = f + OFFSET
        c = ncorr(b[1][bb:bb + 64], b[1][bb - PERIOD:bb - PERIOD + 64])
        base.append(c)
    print(f"  min={min(base):+.3f} median={sorted(base)[len(base)//2]:+.3f} max={max(base):+.3f}")

    W = 32
    print(f"\nGap scan W={W}: corr(t,t-832) per channel, plus best alternative lag:")
    print(" frame    cL832   cR832  bestRlag bestRcorr  note")
    anomalies = []
    for f in range(GAP_LO, GAP_HI, W):
        bb = f + OFFSET
        L, R = b[0][bb:bb + W], b[1][bb:bb + W]
        cL = ncorr(L, b[0][bb - PERIOD:bb - PERIOD + W])
        cR832 = ncorr(R, b[1][bb - PERIOD:bb - PERIOD + W])
        best = (-3, None)
        for lag in range(128, 3000, 16):
            ref = b[1][bb - lag:bb - lag + W]
            if len(ref) != W:
                continue
            c = ncorr(R, ref)
            if c > best[0]:
                best = (c, lag)
        note = ""
        if cR832 < 0.4:
            note = "<< R breaks 832-period"
            anomalies.append(f)
        print(f" {f:5d}  {cL:+.3f}  {cR832:+.3f}  lag {best[1]:5d} {best[0]:+.3f}  {note}")

    if anomalies:
        # merge contiguous
        runs = []
        s = pv = anomalies[0]
        for f in anomalies[1:]:
            if f - pv <= W:
                pv = f
            else:
                runs.append((s, pv + W))
                s = pv = f
        runs.append((s, pv + W))
        print("\nR-period anomaly runs (primary coords):")
        for a, z in runs:
            print(f"  [{a},{z}) backup [{a+OFFSET},{z+OFFSET}) len={z-a}")

    # For any anomaly run, test all 8 routing/polarity hypotheses against the
    # expected (periodic) L and R references.
    if anomalies:
        a = runs[0][0]
        z = runs[0][1]
        bb0, bb1 = a + OFFSET, z + OFFSET
        L = b[0][bb0:bb1]
        R = b[1][bb0:bb1]
        Lref = b[0][bb0 - PERIOD:bb1 - PERIOD]
        Rref = b[1][bb0 - PERIOD:bb1 - PERIOD]
        print(f"\nHypothesis test on first run [{a},{z}):")
        hyps = {
            "L = +Lref": ncorr(L, Lref), "L = -Lref": ncorr(L, [-x for x in Lref]),
            "L = +Rref": ncorr(L, Rref), "L = -Rref": ncorr(L, [-x for x in Rref]),
            "R = +Rref": ncorr(R, Rref), "R = -Rref": ncorr(R, [-x for x in Rref]),
            "R = +Lref": ncorr(R, Lref), "R = -Lref": ncorr(R, [-x for x in Lref]),
        }
        for k, v in sorted(hyps.items(), key=lambda kv: -kv[1]):
            print(f"  {k:10s} {v:+.3f}")


if __name__ == "__main__":
    main()
