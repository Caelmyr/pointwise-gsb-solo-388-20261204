# SpliceMark

A local browser workbench for replacing a bad interval in a PCM WAV with samples from a synchronized backup take. It processes actual integer PCM samples and keeps the recording's original clock outside the repair.

Run `python3 -m http.server 21388 --bind 127.0.0.1` in this directory and open `http://127.0.0.1:21388/`. There are no runtime packages. Run `node --test` for the unit suite.

Load the teaching pair, then render the prefilled repair. These two original teaching WAVs are synthetic recordings at 8 kHz, stereo. The primary has a missing signal at frames `[5120, 7488)`. The shared cue starts at primary frame 2400 and backup frame 2528. The default repair spans `[4980, 7680)`, with two 128-frame blends. The source ledger uses zero-based, half-open frame ranges. The same render supplies the audition, WAV and CSV.

To reopen an order, load the same two source files, then choose **Reopen saved order**. The browser stores the five frame settings and source checksums. The source files stay on your computer. A changed source or frame setting invalidates the previous output. Built-in samples share no external recording or asset.

## Take-away review packages

After rendering, the workbench can write two portable JSON packages so an off-site reviewer can check the repair on an ordinary bench without receiving the whole backup take. Each package contains the delivered full-length WAV, the clock and blend parameters, the two source SHA-256 values, and only the backup PCM the tier allows.

- **Tight package** — discloses only backup frames with a non-zero contribution: frames whose rounded, clamped integer output differs from the primary in at least one channel. Frames whose blend weight rounds to no change, and the zero-weight seam frames, are named in the manifest but carry no backup sample.
- **Edge-evidence package** — the tight set plus exactly one original backup reference frame at each end of the repair span, mapped to primary frames just outside the window, so the synchronization offset can be adjudicated at both seams. No other extra frame is included.

The reviewer loads the original primary and the two source SHA-256 values obtained out of band, then runs **Verify package**. Verification has three levels: every frame outside the window is checked integer-by-integer against the primary; every window sample is rebuilt from the primary, the disclosed backup PCM and the recorded parameters and compared sample-by-sample with the delivered WAV; edge packages additionally check the witness-to-primary offset mapping. Digests embedded in the package are reported, but only the reviewer's held digests and the independent recomputation carry authority — a package whose own digests were recomputed after tampering is still refused when either disagrees with the held values or the recomputation. Changes are reported against the exact bucket: delivered WAV outside-window integer, delivered WAV window sample, disclosed backup sample, or edge witness.

The whole backup take is never part of a package. The recorded backup SHA cannot establish the take's origin or the offset's provenance, so every package and report keeps an explicit `pending-original` open question for the original backup take or a confirmation photograph. If the original backup later becomes available, the same verification additionally checks every disclosed fragment and both witness values against it.

Imported packages are stored under a separate browser key and never overwrite a saved order's source provenance. The teaching-pair artifacts, including two tampered packages with recomputed embedded digests and their verification reports, are in `demo/review-packages/`. The bench can still render a temporary repair and download its WAV on its own.
