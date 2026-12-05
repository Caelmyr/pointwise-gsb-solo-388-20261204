#!/usr/bin/env python3
"""Splice evaluation bench.

Simulates SpliceMark's exact integer-PCM raised-cosine splice for every
admissible seam position inside the approved window, and scores the result
with the acceptance quantities:
  * side level  rms(L - R)          -> stereo space width
  * mid level   rms((L + R) / 2)    -> in-phase speech amplitude
  * seam error: blend region difference vs the ideal local continuation
    (the periodic prediction), which reveals crosstalk-driven cancellation
    or pan pulls at each candidate seam.

Constraints enforced:
  * anchors stay at primary 2400 / backup 2528 (locked sync points);
  * only frames inside the approved repair window may change;
  * the whole primary gap [5120,7488) stays covered.

Run with: python3 -I tools/eval_splices.py
"""
import math
import os
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFSET = 128
GAP_LO, GAP_HI = 5120, 7488
# Approved repair window (default order [4980,7680) is inside it).
WIN_LO, WIN_HI = 4980, 7680
FADE = 128
LP, RP = 832, 2464


def load(path):
    with wave.open(path, "rb") as w:
        raw = w.readframes(w.getnframes())
        n = w.getnframes()
    mv = memoryview(raw).cast("h")
    return n, [mv[0::2], mv[1::2]]


def rms(a):
    return math.sqrt(sum(x * x for x in a) / len(a)) if a else 0.0


def weight(frame, start, end, fade):
    if frame < start or frame >= end:
        return 0.0
    if not fade:
        return 1.0
    edge = min(frame - start, end - 1 - frame)
    if edge >= fade - 1:
        return 1.0
    return (1 - math.cos(math.pi * edge / (fade - 1))) / 2


def render(p, b, start, end, fade):
    frames = len(p[0])
    out = [p[0][:], p[1][:]]
    for f in range(start, end):
        w = weight(f, start, end, fade)
        bf = f + OFFSET
        for ch in (0, 1):
            v = (1 - w) * p[ch][f] + w * b[ch][bf]
            out[ch][f] = max(-32768, min(32767, round(v)))
    return out


def main():
    pf, (pl, pr) = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    bf, (bl, br) = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    p = [[int(v) for v in pl], [int(v) for v in pr]]
    b = [[int(v) for v in bl], [int(v) for v in br]]

    # Clean-overlap per-channel least-squares gains (backup relative to primary).
    gains = []
    for ch in (0, 1):
        pseg = p[ch][3000:GAP_LO - 128]
        bseg = b[ch][3000 + OFFSET:GAP_LO - 128 + OFFSET]
        gains.append(sum(x * y for x, y in zip(pseg, bseg)) / sum(x * x for x in pseg))

    def ideal(ch, f):
        period = LP if ch == 0 else RP
        return gains[ch] * p[ch][f - period]

    # Reference: what the primary would say at gap frames if it continued,
    # validated earlier with corr > 0.98. Score candidates on head seam and
    # tail seam blend error against that ideal.
    def seam_score(start, end):
        errs = [[], []]
        for f in range(start, min(start + FADE, GAP_LO + 64)):
            w = weight(f, start, end, FADE)
            bf = f + OFFSET
            for ch in (0, 1):
                v = (1 - w) * p[ch][f] + w * b[ch][bf]
                if GAP_LO <= f < GAP_HI:
                    errs[ch].append(v - ideal(ch, f))
        for f in range(max(end - FADE, GAP_HI - 64), end):
            w = weight(f, start, end, FADE)
            bf = f + OFFSET
            for ch in (0, 1):
                v = (1 - w) * p[ch][f] + w * b[ch][bf]
                if GAP_LO <= f < GAP_HI:
                    errs[ch].append(v - ideal(ch, f))
        return rms(errs[0]), rms(errs[1])

    def acceptance(start, end):
        out = render(p, b, start, end, FADE)
        seg = range(GAP_LO, GAP_HI)
        L = [out[0][f] for f in seg]
        R = [out[1][f] for f in seg]
        mid = rms([(x + y) / 2 for x, y in zip(L, R)])
        side = rms([(x - y) / 2 for x, y in zip(L, R)])
        # ideal reference mid/side for the same interval
        iL = [ideal(0, f) for f in seg]
        iR = [ideal(1, f) for f in seg]
        imid = rms([(x + y) / 2 for x, y in zip(iL, iR)])
        iside = rms([(x - y) / 2 for x, y in zip(iL, iR)])
        return mid, side, imid, iside

    print("Scanning head seams 4980..5119 and tail seams 7489..7680 (fade=128)")
    print(" start  end   seamErrL seamErrR  mid   side  iMid  iSide  dMid%  dSide%")
    # Coarse scan first.
    rows = []
    for start in range(WIN_LO, GAP_LO, 16):
        for end in range(GAP_HI + 1, WIN_HI + 1, 32):
            eL, eR = seam_score(start, end)
            mid, side, imid, iside = acceptance(start, end)
            rows.append((start, end, eL, eR, mid, side, imid, iside))
    rows.sort(key=lambda r: r[2] + r[3])
    for r in rows[:12]:
        print(f" {r[0]:5d} {r[1]:5d}  {r[2]:7.1f} {r[3]:7.1f}  "
              f"{r[4]:6.0f} {r[5]:6.0f} {r[6]:6.0f} {r[7]:6.0f}  "
              f"{100*(r[4]-r[6])/r[6]:+5.1f} {100*(r[5]-r[7])/r[7]:+5.1f}")

    # Default plan for comparison.
    eL, eR = seam_score(4980, 7680)
    mid, side, imid, iside = acceptance(4980, 7680)
    print("\nDEFAULT [4980,7680):",
          f"seamErrL={eL:.1f} seamErrR={eR:.1f} mid={mid:.0f} side={side:.0f} "
          f"(ideal {imid:.0f}/{iside:.0f})")


if __name__ == "__main__":
    main()
