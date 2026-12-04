# SpliceMark

A local browser workbench for replacing a bad interval in a PCM WAV with samples from a synchronized backup take. It processes actual integer PCM samples and keeps the recording's original clock outside the repair.

Run `python3 -m http.server 21388 --bind 127.0.0.1` in this directory and open `http://127.0.0.1:21388/`. There are no runtime packages. Run `node --test` for the unit suite.

## Teaching pair

Load the teaching pair, then either **Search two drafts** or render the prefilled **manual repair**. These two original teaching WAVs are synthetic recordings at 8 kHz, stereo. The primary has a missing signal at frames `[5120, 7488)`. The shared cue starts at primary frame 2400 and backup frame 2528. The manual template spans `[4980, 7680)` with two 128-frame blends. The source ledger uses zero-based, half-open frame ranges. The same render supplies the audition, WAV and CSV.

## Searching a drop

The search form fixes the drop (`5120`–`7488`) and the two allowed window edges: start `4920`–`4992`, end `7616`–`7730`. Both seams keep the original 128-frame raise-cosine shape, and every window is rejected unless each blended seam finishes outside the drop, so all dropped frames are drawn wholly from the backup. Samples outside the window are always copied from the primary unchanged.

Two drafts are ranked and offered:

1. **Least healthy change** – minimises how many frames of the window were healthy primary audio (frames outside the drop). Tie-break: lower worst seam jump, then earliest start, then earliest end.
2. **Lowest seam jump** – minimises the worst adjacent-sample integer jump inside the two seams, computed per channel across the two 16-bit values. The step that crosses each window edge counts as part of that seam. Tie-break: fewer healthy frames, then earliest start, then earliest end.

If both rankings choose the same window, only one valid draft is shown. Each draft card names its window, how many frames it touches outside the drop, and the worst jump as side, source frame pair and channel. Either draft can be auditioned and downloaded independently.

## Approving and reopening

Select a draft, then **Approve selected draft**. The approved record stores the same WAV as a base64 payload together with the actual adopted frame window and both seam readings (left and right, per-channel). **Reopen approved draft** restores that WAV and its readings, and rejects any record whose source checksums no longer match.

Loading a different source, editing either form, or changing the search range clears the previous drafts and disables approval and download, so stale audio cannot be signed off. The manual repair remains available: **Render repair**, **Save order**, **Reopen saved order** work as before and coexist with an approved draft record.

The browser stores the frame settings, the approved WAV and the source checksums. The source files stay on your computer. A changed source or frame setting invalidates the previous output. Built-in samples share no external recording or asset.
