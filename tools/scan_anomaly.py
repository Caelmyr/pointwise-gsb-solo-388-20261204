#!/usr/bin/env python3
"""Characterise the normal primary/backup channel relationship and scan the
gap for a crosstalk segment (wrong channel routing, polarity flip, or an
alien segment) using gain-matched residual energy.

Run with: python3 -I tools/scan_anomaly.py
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

    # Global clean-overlap channel mapping energies (exclude gap and edges).
    clean = list(range(256, GAP_LO - 128)) + list(range(GAP_HI + 128, pf - 256))
    print("Clean-overlap channel energy ratios (backup/primary):")
    for pc in (0, 1):
        for bc in (0, 1):
            num = sum(b[bc][f + OFFSET] ** 2 for f in clean)
            den = sum(p[pc][f] ** 2 for f in clean)
            print(f"  primary ch{pc} -> backup ch{bc}: {math.sqrt(num/den):.4f}")

    # Scan every 64-frame block in clean overlap for the four routing residuals
    # after least-squares scalar fit: b_bc ~= g * p_pc.
    def fit_resid(pseg, bseg):
        sp2 = sum(x * x for x in pseg)
        if sp2 == 0:
            return float("inf"), 0.0
        g = sum(x * y for x, y in zip(pseg, bseg)) / sp2
        return rms([y - g * x for x, y in zip(pseg, bseg)]), g

    print("\nClean region residuals (rms), block 8192..8832:")
    for f in range(8192, 8832, 128):
        r00, g00 = fit_resid(p[0][f:f + 128], b[0][f + OFFSET:f + OFFSET + 128])
        r11, g11 = fit_resid(p[1][f:f + 128], b[1][f + OFFSET:f + OFFSET + 128])
        r01, _ = fit_resid(p[0][f:f + 128], b[1][f + OFFSET:f + OFFSET + 128])
        r10, _ = fit_resid(p[1][f:f + 128], b[0][f + OFFSET:f + OFFSET + 128])
        print(f"  p[{f},{f+128}) straight L {r00:7.1f}(g={g00:.3f}) R {r11:7.1f}(g={g11:.3f}) "
              f"cross L->R {r01:7.1f} R->L {r10:7.1f}")

    # Inside the gap there is no primary reference. Check backup self-
    # consistency: fit bR ~= g * bL per block and flag blocks where the local
    # relationship sign/coefficient differs from the global clean one.
    gl = []
    gr = []
    for f in clean[:4000]:
        gl.append((b[0][f + OFFSET], p[0][f]))
        gr.append((b[1][f + OFFSET], p[1][f]))
    gL = sum(x * y for x, y in gl) / sum(y * y for _, y in gl)
    gR = sum(x * y for x, y in gr) / sum(y * y for _, y in gr)
    print(f"\nGlobal fit gains: bL={gL:.4f}*pL  bR={gR:.4f}*pR")

    # Detect discontinuity: compare block-level spectral centroid & rms of the
    # backup across gap vs immediately outside, in both channels.
    def feats(seg):
        return rms(seg)

    print("\nBackup block RMS trajectory across gap (aligned coords), 64 frames:")
    prev = None
    for f in range(GAP_LO - 256, GAP_HI + 256, 64):
        bb = f + OFFSET
        L = b[0][bb:bb + 64]
        R = b[1][bb:bb + 64]
        line = f"  p[{f:5d},{f+64:5d}) L={feats(L):8.1f} R={feats(R):8.1f} L/R={feats(L)/max(feats(R),1e-9):.3f}"
        if prev is not None and f < GAP_HI:
            jumpL = abs(feats(L) - prev[0]) / max(prev[0], 1e-9)
            jumpR = abs(feats(R) - prev[1]) / max(prev[1], 1e-9)
            if jumpL > 0.45 or jumpR > 0.45:
                line += f"  << JUMP {jumpL:.2f}/{jumpR:.2f}"
        print(line)
        prev = (feats(L), feats(R))


if __name__ == "__main__":
    main()
