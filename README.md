# SpliceMark

A local browser workbench for replacing a bad interval in a PCM WAV with samples from a synchronized backup take. It processes actual integer PCM samples and keeps the recording's original clock outside the repair.

Run `python3 -m http.server 21388 --bind 127.0.0.1` in this directory and open `http://127.0.0.1:21388/`. There are no runtime packages. Run `node --test` for the unit suite.

Load the teaching pair, then render the prefilled repair. These two original teaching WAVs are synthetic recordings at 8 kHz, stereo. The primary has a missing signal at frames `[5120, 7488)`. The shared cue starts at primary frame 2400 and backup frame 2528. The default repair spans `[4980, 7680)`, with two 128-frame blends. The source ledger uses zero-based, half-open frame ranges. The same render supplies the audition, WAV and CSV.

To reopen an order, load the same two source files, then choose **Reopen saved order**. The browser stores the five frame settings and source checksums. The source files stay on your computer. A changed source or frame setting invalidates the previous output. Built-in samples share no external recording or asset.
