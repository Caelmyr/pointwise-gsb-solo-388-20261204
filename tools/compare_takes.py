#!/usr/bin/env python3
"""Frame-level primary-vs-aligned-backup comparison and continuity analysis.

Where the primary has sound the takes are the same performance; compare the
aligned samples directly (gain ratio, residual after gain match) to learn the
normal relationship. Then scan the backup across the gap alignment for
structural anomalies (channel inversion, discontinuities).

Run with: python3 -I tools/compare_takes.py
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
    piL, piR = [int(x) for x in pl], [int(x) for x in pr]
    biL, biR = [int(x) for x in bl], [int(x) for x in br]

    # Normal relationship over a clean overlap block before the gap.
    for lo, hi in ((4096, 5120), (7488, 8704)):
        pL, pR = piL[lo:hi], piR[lo:hi]
        bL = biL[lo + OFFSET:hi + OFFSET]
        bR = biR[lo + OFFSET:hi + OFFSET]
        for name, p, b in (("L", pL, bL), ("R", pR, bR)):
            sp = math.sqrt(sum(x * x for x in p))
            sb = math.sqrt(sum(x * x for x in b))
            g = sb / sp
            resid = rms([y - g * x for x, y in zip(p, b)])
            print(f"[{lo},{hi}) ch{name}: gain b/p={g:.4f} residual rms={resid:8.2f} "
                  f"p rms={rms(p):8.1f} b rms={rms(b):8.1f}")

    # Backup continuity at the gap-aligned boundaries using frame-to-frame
    # delta energy in 8-frame windows.
    print("\nBackup delta-energy around gap boundaries (aligned primary coords):")
    for center in (GAP_LO, GAP_HI):
        for f in range(center - 40, center + 40, 8):
            b = f + OFFSET
            dL = rms([biL[b + i + 1] - biL[b + i] for i in range(8)])
            dR = rms([biR[b + i + 1] - biR[b + i] for i in range(8)])
            print(f"  p{f:6d} b{b:6d} dL={dL:8.1f} dR={dR:8.1f}")
        print()

    # Search inside gap-aligned backup for frames where one channel equals the
    # NEGATIVE of the other channel's value (anti-phase crosstalk signature),
    # and where the two channels are near-identical (mono collapse).
    print("Per-32-frame anti-phase / mono-collapse scan inside gap:")
    for f in range(GAP_LO, GAP_HI, 32):
        b = f + OFFSET
        L = biL[b:b + 32]
        R = biR[b:b + 32]
        anti = sum(1 for x, y in zip(L, R) if x == -y and x != 0)
        mono = sum(1 for x, y in zip(L, R) if x == y and x != 0)
        # cross-correlation of L with -R and +R at zero lag, normalized
        def ncorr(a, c):
            sa = math.sqrt(sum(x * x for x in a))
            sc = math.sqrt(sum(x * x for x in c))
            if sa == 0 or sc == 0:
                return float("nan")
            return sum(x * y for x, y in zip(a, c)) / (sa * sc)
        cp, cm = ncorr(L, R), ncorr(L, [-y for y in R])
        flag = ""
        if anti:
            flag += f" ANTI x{anti}"
        if mono:
            flag += f" MONO x{mono}"
        if cm > 0.8:
            flag += " <<L~=-R"
        if cp > 0.95:
            flag += " <<L~=+R"
        if flag:
            print(f"  p[{f:5d},{f+32:5d}) b[{b:5d},{b+32:5d}) corr(+ )={cp:+.3f} "
                  f"corr(-)={cm:+.3f}{flag}")


if __name__ == "__main__":
    main()
