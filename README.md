# SpliceMark

A local browser workbench for replacing a bad interval in a PCM WAV with samples from a synchronized backup take. It processes actual integer PCM samples and keeps the recording's original clock outside the repair.

Run `python3 -m http.server 21388 --bind 127.0.0.1` in this directory and open `http://127.0.0.1:21388/`. There are no runtime packages. Run `node --test` for the unit and integration suites.

## Synchronization

Each row of the **Heard synchronization pairs** table is one clap or slate heard on both recorders, entered as the frame it lands on in the primary and the frame it lands on in the backup. Rows must stay in ascending primary order, primary frames may not repeat, and one backup frame cannot be assigned to two different primary frames; any of these is rejected with the offending row named.

Three clock methods are available, and you confirm which one stands before rendering:

- **Whole-take rate** fits one least-squares line through every pair. It is only accepted when the absolute residual at *every* pair is within the frame tolerance you set. If the fit cannot hold, the error names the worst pair and its miss distance.
- **Per-segment locks** fit a separate linear rate between each adjacent pair, so the map passes exactly through every heard pair. The analysis panel and the saved report name the segment whose rate changes the most.
- **Single sync point** is the original one-anchor method: a constant backup offset, unchanged from the first workbench.

Changing any anchor, the method, the tolerance, or the window invalidates the previous render; an anchor must be re-audited before a new output is published.

## Repair geometry

Inside the repair window one fractional backup coordinate is computed per primary frame, and that same coordinate drives every channel through linear interpolation, then the raised-cosine seam blend. The repair is refused up front if any coordinate would read before backup frame 0 or past the actual backup (a fractional coordinate equal to the last frame would over-read, so it is rejected; an integer coordinate on the last frame is still valid). Outside the window the primary stays byte-for-byte identical, integer frame for frame, and the audit reports the first changed frame if that ever breaks.

The same render supplies the audition, the WAV, and three CSV sheets: the frame source ledger (with fractional backup coordinates and the owning segment), the sync and rate report (anchor drops, per-segment rates, rate changes and the largest one), and a per-frame map of the actual backup coordinate and blend weight used.

## Teaching material

**Load teaching pair** opens the original synthetic 8 kHz stereo recordings. The primary has a missing signal at frames `[5120, 7488)`; the shared cue is primary frame 2400 / backup frame 2528. The default repair spans `[4980, 7680)` with two 128-frame blends, and the single sync point method is preselected.

**Load drifting-clock practice** opens the same primary against a second backup take, `data/teaching-backup-drift.wav`, whose clock drifts. It is built from the original backup by `tools/generate-drift-backup.mjs` (with a sidecar manifest): the five dictated anchor frames are copied back from the original take exactly, and every frame between neighboring anchors is linear interpolation at the anchor ratio. The five heard primary marks are 768, 2400, 6400, 10400 and 14000. With the default tolerance of two frames the whole-take line cannot hold (its worst residual is about 9.86 frames at the primary-6400 pair), so the per-segment method is the one that stands; the largest rate change sits across primary frame 2400. The same repair window and 128-frame blends apply.

## Saved orders

**Save order** stores the frame settings, the full anchor table, the method, the tolerance and both source checksums in the browser; the audio files stay on your computer. **Reopen saved order** restores the table only after the two loaded files match both checksums, and asks for a fresh audit and render. Original single-anchor orders (schema v1) still reopen and render through the legacy path. A changed source, anchor or frame setting invalidates the previous output.
