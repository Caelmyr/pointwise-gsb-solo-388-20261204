#!/usr/bin/env python3
"""Reconstruct what the backup *should* contain inside the gap from the
song's deterministic periodicity, then diff the actual backup against it.

Periods established empirically: L repeats every 832 frames, R every 2464.
The primary carries the same performance, so expected gap samples are built
from earlier primary/backup blocks; anomalous blocks mark the crosstalk
insert. Outputs per-32-frame residual levels and exact boundaries.

Run with: python3 -I tools/reconstruct_check.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128
LP, RP = 832, 2464
GAP_LO, GAP_HI = 5120, 7488
W = 32


def load(path):
    with wave.open(path, "rb") as w:
        raw = w.readframes(w.getnframes())
        n = w.getnframes()
    mv = memoryview(raw).cast("h")
    return n, [mv[0::2], mv[1::2]]


def rms(a):
    return math.sqrt(sum(x * x for x in a) / len(a)) if a else 0.0


def ncorr(a, c):
    sa = math.sqrt(sum(x * x for x in a))
    sc = math.sqrt(sum(x * x for x in c))
    if sa == 0 or sc == 0:
        return float("nan")
    return sum(x * y for x, y in zip(a, c)) / (sa * sc)


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    p = [[int(v) for v in pl], [int(v) for v in pr]]
    b = [[int(v) for v in bl], [int(v) for v in br]]

    # Validate reconstruction on clean frames: predict b from p one period
    # earlier using local least-squares gain on each channel.
    def gain_at(f, ch, period):
        # gain between backup and primary measured in a clean window ending
        # before the gap
        pseg = p[ch][f - period:f - period + W]
        bseg = b[ch][f - period + OFFSET:f - period + OFFSET + W]
        den = sum(x * x for x in pseg)
        return (sum(x * y for x, y in zip(pseg, bseg)) / den) if den else 0.0

    print("Validation on clean frames (actual backup vs period prediction):")
    for f in range(4200, 5100, 128):
        errs = []
        for ch, period in ((0, LP), (1, RP)):
            g = gain_at(f, ch, period)
            pred = [g * p[ch][f - period + i] for i in range(W)]
            actual = b[ch][f + OFFSET:f + OFFSET + W]
            errs.append(rms([a - q for a, q in zip(actual, pred)]))
        print(f"  p{f:5d} residL={errs[0]:7.1f} residR={errs[1]:7.1f}")

    print("\nGap reconstruction residuals (32-frame blocks):")
    print(" frame   residL  rmsL  ratioL   residR  rmsR  ratioR  flags")
    flagged = []
    for f in range(GAP_LO, GAP_HI, W):
        rec = []
        for ch, period in ((0, LP), (1, RP)):
            ref_f = f - period
            g = gain_at(f + period, ch, period) if f + period < GAP_HI else gain_at(GAP_LO, ch, period)
            # use a stable global gain instead (clean-overlap least squares)
            pseg = p[ch][3000:GAP_LO - 128]
            bseg = b[ch][3000 + OFFSET:GAP_LO - 128 + OFFSET]
            g = sum(x * y for x, y in zip(pseg, bseg)) / sum(x * x for x in pseg)
            pred = [g * p[ch][ref_f + i] for i in range(W)]
            actual = b[ch][f + OFFSET:f + OFFSET + W]
            res = rms([a - q for a, q in zip(actual, pred)])
            rec.append((res, rms(actual), ncorr(actual, pred)))
        notes = []
        if rec[0][2] < 0.6:
            notes.append("L-UNEXPLAINED")
        if rec[1][2] < 0.6:
            notes.append("R-UNEXPLAINED")
        if notes:
            flagged.append((f, notes))
        print(f" {f:5d}  {rec[0][0]:7.1f} {rec[0][1]:6.0f} {rec[0][2]:6.3f}  "
              f"{rec[1][0]:7.1f} {rec[1][1]:6.0f} {rec[1][2]:6.3f}  {' '.join(notes)}")

    print("\nFlagged runs:")
    if not flagged:
        print("  none — every gap block matches the periodic prediction")
    else:
        s = pv = flagged[0][0]
        for f, _ in flagged[1:]:
            if f - pv > W:
                print(f"  [{s},{pv+W})")
                s = f
            pv = f
        print(f"  [{s},{pv+W})")


if __name__ == "__main__":
    main()
