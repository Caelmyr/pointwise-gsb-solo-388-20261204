#!/usr/bin/env python3
"""Inspect the SpliceMark teaching WAVs: stereo width, in-phase (mid) speech,
and the location/nature of the backup crosstalk segment.

Run with: python3 -I tools/inspect_signals.py
Paths are passed explicitly; no imports from the data directory.
"""
import math
import os
import sys
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(path):
    with wave.open(path, "rb") as w:
        params = w.getparams()
        raw = w.readframes(w.getnframes())
    assert params.nchannels == 2 and params.sampwidth == 2
    frames = params.nframes
    # little-endian signed 16-bit interleaved
    out = [memoryview(raw).cast("h")[i::2] for i in (0, 1)]
    return params, frames, out[0], out[1]


def rms(seq):
    if not seq:
        return 0.0
    return math.sqrt(sum(int(x) * int(x) for x in seq) / len(seq))


def block_report(name, frames, left, right, lo, hi, width=64):
    print(f"\n== {name} frames [{lo},{hi}) ==")
    for a in range(lo, hi, width):
        b = min(hi, a + width)
        l, r = left[a:b], right[a:b]
        mid = [(int(x) + int(y)) / 2 for x, y in zip(l, r)]
        side = [(int(x) - int(y)) / 2 for x, y in zip(l, r)]
        lr = rms(l)
        rr = rms(r)
        mr = rms(mid)
        sr = rms(side)
        nz_l = sum(1 for x in l if x != 0)
        nz_r = sum(1 for x in r if x != 0)
        peak = max(max(abs(int(x)) for x in l), max(abs(int(x)) for x in r))
        print(f"  [{a:5d},{b:5d}) L rms {lr:8.1f} R rms {rr:8.1f} "
              f"mid {mr:8.1f} side {sr:8.1f} peak {peak:6d} nz(L,R)={nz_l:3d},{nz_r:3d}")


def main():
    _, pf, pl, pr = load(os.path.join(ROOT, "data", "teaching-primary.wav"))
    _, bf, bl, br = load(os.path.join(ROOT, "data", "teaching-backup.wav"))
    print(f"primary frames={pf} backup frames={bf} offset backup-primary=128")

    # Whole-file overview in 256-frame blocks.
    block_report("PRIMARY", pf, pl, pr, 0, pf, 256)
    block_report("BACKUP", bf, bl, br, 0, bf, 256)

    # The documented primary gap [5120,7488), aligned backup [5248,7616).
    block_report("PRIMARY gap region", pf, pl, pr, 4864, 7744, 128)
    block_report("BACKUP aligned region", bf, bl, br, 4992, 7872, 128)


if __name__ == "__main__":
    sys.exit(main())
