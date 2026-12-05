#!/usr/bin/env python3
"""Pin down the exact crosstalk interval in the backup take.

Strategy: outside the primary gap the two takes are the same performance
(per-channel correlation ~1), so the normal stereo polarisation is known.
Scan the gap-aligned backup frames at single-frame resolution for the
polarity rule L ~= +R (normal, in-phase speech) vs L ~= -R (crosstalk,
out-of-phase) and find contiguous runs.

Run with: python3 -I tools/pin_crosstalk.py
"""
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


def block_corr(x, y):
    n = len(x)
    mx = sum(x) / n
    my = sum(y) / n
    vx = sum((v - mx) ** 2 for v in x)
    vy = sum((v - my) ** 2 for v in y)
    if vx == 0 or vy == 0:
        return 0.0
    return sum((a - mx) * (b - my) for a, b in zip(x, y)) / (vx * vy) ** 0.5


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))

    # 1) What does normal stereo polarisation look like outside the gap?
    print("Normal-take L/R correlation (primary, 64-frame blocks):")
    norm = []
    for f in range(0, pf, 64):
        if 5120 <= f < 7488 or f + 64 > pf:
            continue
        x = [int(v) for v in pl[f:f + 64]]
        y = [int(v) for v in pr[f:f + 64]]
        norm.append(block_corr(x, y))
    print(f"  min={min(norm):.3f} median~={sorted(norm)[len(norm)//2]:.3f} max={max(norm):.3f}")

    # 2) Same metric on the backup, whole file at 64-frame granularity; find runs
    #    of strongly negative correlation (the crosstalk signature).
    flags = []
    W = 16
    for f in range(0, bf - W + 1, W):
        x = [int(v) for v in bl[f:f + W]]
        y = [int(v) for v in br[f:f + W]]
        c = block_corr(x, y)
        flags.append((f, c))
    bad = [f for f, c in flags if c < -0.5]
    if bad:
        print(f"\nNegative-polarity backup blocks (W={W}): first={bad[0]} last={bad[-1]} "
              f"count={len(bad)}")
        # contiguous runs allowing small gaps
        runs = []
        start = prev = bad[0]
        for f in bad[1:]:
            if f - prev <= 2 * W:
                prev = f
            else:
                runs.append((start, prev + W))
                start = prev = f
        runs.append((start, prev + W))
        for a, b in runs:
            print(f"  run backup [{a},{b})  -> aligned primary [{a-OFFSET},{b-OFFSET})")
    else:
        print("No negative-polarity runs found.")

    # 3) Per-frame edge refinement around the first and last bad blocks:
    #    use a rolling 8-frame L/R correlation.
    def rolling_corr(lo, hi):
        out = []
        for f in range(lo, hi):
            x = [int(v) for v in bl[f:f + 8]]
            y = [int(v) for v in br[f:f + 8]]
            out.append((f, block_corr(x, y)))
        return out

    if bad:
        for edge, name in ((bad[0] - 64, "entry"), (bad[-1] - 64, "exit")):
            print(f"\nRolling 8-frame L/R corr around {name}:")
            for f, c in rolling_corr(edge, edge + 160):
                tag = "X" if c < -0.5 else ("." if c > 0.5 else "?")
                print(f"  b{f:6d} (p{f-OFFSET:6d}) {c:+.3f} {tag}")


if __name__ == "__main__":
    main()
