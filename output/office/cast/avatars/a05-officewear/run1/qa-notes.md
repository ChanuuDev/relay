# Motion review

Character: a05-officewear
Provider: codex; model: gpt-6.1-sol; reasoning: high.

The canonical sprite-gen extractor, compose-atlas, preview_animation and inspect were used.
The final application atlas uses build_cast.py to normalize row scale and reduce each body to its own 36-colour palette.
No poses were painted over or retimed. The application browser check is recorded separately in qa-current/browser-report.json.

| State | Frames | Contact-sheet review |
| --- | ---: | --- |
| down45_idle | 4 | PASS: full poses, stable outfit/hair, readable ordered motion |
| up45_idle | 4 | PASS: full poses, stable outfit/hair, readable ordered motion |
| down45_walk | 6 | PASS: full poses, stable outfit/hair, readable ordered motion |
| up45_walk | 6 | PASS: full poses, stable outfit/hair, readable ordered motion |
| up45_sit | 4 | PASS: full poses, stable outfit/hair, readable ordered motion |
| up45_type | 4 | PASS: full poses, stable outfit/hair, readable ordered motion |
| up45_seat | 4 | PASS: full poses, stable outfit/hair, readable ordered motion |
| down45_grab | 6 | PASS: full poses, stable outfit/hair, readable ordered motion |
| down45_lounge | 4 | PASS: full poses, stable outfit/hair, readable ordered motion |

Review: the walk rows alternate legs and arm swing; the last poses lead back to the first without a facing change. Sitting progresses from standing to bent knees and seated posture. Typing and seated loops preserve hand/body placement. Grab poses flail; lounge poses breathe and blink.
Automatic inspection: ok=True, errors=0, warnings=0.
