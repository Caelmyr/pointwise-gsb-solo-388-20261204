# SpliceMark · Public-broadcast teaching repair

Seam plan: zero-based, half-open primary frames; 8 kHz stereo PCM.

- Repair interval: primary frames [4980, 7680)
- Default fade: 64 frames; outer exit fade: 128 frames
- Frame-by-frame verification of the delivered WAV: **PASS**
- Authorization violations: 0; replay mismatches: 0; outside-primary exact: true

## Current authorization bans

- `ban-b1-5120-name-a` **backup1** [5120, 6400) — Audience name spot A near main frame 5120: Backup 1 only is outside the authorization boundary.
- `ban-b1-6900-name-b` **backup1** [6900, 7248) — Audience name spot B: Backup 1 pronunciation is not cleared for public broadcast.
- `ban-b2-6900-name-b` **backup2** [6900, 7248) — Audience name spot B: Backup 2 did not capture the complete cleared pronunciation.

## Real seams (audition order)

| # | Primary interval | Source | Provider interval | Kind / seam | Attestation |
|---:|---|---|---|---|---|
| 1 | [0, 4980) | Primary | [0, 4980) | pure | primary-verbatim |
| 2 | [4980, 5044) | Primary → Backup 1 | [5108, 5172) | fade primary→backup1 @4980 (right, 64f) | blend:primary->backup1 |
| 3 | [5044, 5056) | Backup 1 | [5172, 5184) | pure | replacement:backup1 |
| 4 | [5056, 5120) | Backup 1 → Backup 2 | [5184, 5248) | fade backup1→backup2 @5120 (left, 64f) | blend:backup1->backup2 |
| 5 | [5120, 6400) | Backup 2 | [5056, 6336) | pure | replacement:backup2 |
| 6 | [6400, 6464) | Backup 2 → Backup 1 | [6528, 6592) | fade backup2→backup1 @6400 (right, 64f) | blend:backup2->backup1 |
| 7 | [6464, 6836) | Backup 1 | [6592, 6964) | pure | replacement:backup1 |
| 8 | [6836, 6900) | Backup 1 → Room tone | [6964, 7028) | fade backup1→room @6900 (left, 64f) | blend:backup1->room |
| 9 | [6900, 7248) | Room tone | [6900, 7248) | pure | replacement:room |
| 10 | [7248, 7312) | Room tone → Backup 1 | [7376, 7440) | fade room→backup1 @7248 (right, 64f) | blend:room->backup1 |
| 11 | [7312, 7552) | Backup 1 | [7440, 7680) | pure | replacement:backup1 |
| 12 | [7552, 7680) | Backup 1 → Primary | [7680, 7808) | fade backup1→primary @7680 (left, 128f) | blend:backup1->primary |
| 13 | [7680, 16000) | Primary | [7680, 16000) | pure | primary-verbatim |

## Listening and re-verifying

Serve /workspace with `python3 -m http.server 21388 --bind 127.0.0.1` and open the
SpliceMark bench. In the broadcast panel load the scenario, render, and click a ledger
row to audition from that seam. Re-run `node tools/verify-delivery.mjs` to re-check the
WAV on disk against the current sources and authorization policy.
