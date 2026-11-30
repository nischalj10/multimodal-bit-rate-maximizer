# Assignment audit

The evaluated configuration is **Click + digits**, ring cursor, and the default click-aligned speech window. The 400 ms tail is available for the earlier timing experiment. It can assign the next target’s speech to the preceding click and is excluded from the recommended grading configuration.

| Science Corporation requirement | Result |
|---|---|
| Independent uniform selections with replacement | Pass. Rejection sampling over 12,250 equally likely indices maps one-to-one onto 1,225 cells and ten digits. Consecutive repeats are valid. The speech decoder receives only the clip and fixed choices. |
| Unambiguous ground truth | Every selection logs its target cell and digit, selected cell, recognized digit and result. The location verdict is immediate. The joint verdict remains pending until Gemini returns. A literal requirement for immediate confirmation of both channels is conditional. |
| Running achieved bit rate | The display updates ten times per second over all elapsed playing time. With unresolved speech, it shows the mathematically possible range. The exact rate appears as soon as it is known. A literal requirement for a single exact number at every instant is conditional. |
| One 60-second evaluation and final B, N, Sc and Si | Pass for a completed evaluation. Play and audio stop at the deadline, and the final uses 60 seconds even if grading finishes later. Silence, a rejected digit, and technical misses have distinct records. A microphone interruption preserves completed selections and is flagged on the result. |
| Simple launcher and brief README | The launcher opens the hosted game. Local voice grading accepts a server-side Gemini key. The README covers launch, practice, scoring, input design and the three-person grading protocol. |

| Hover growth | Reach beyond each original side | Interior clickable area |
|---|---:|---:|
| 20% | 0.10 cell | 1.44× |
| 60% | 0.30 cell | 2.56× |
| 80% | 0.40 cell | 3.24× |

All three settings apply the same 40 ms hover rule to every cell. The outer frame identifies the held cell’s boundary. The geometry tests check every pair of a held cell and another cell’s center at all three settings, including board edges.

The joint task earns 13.5804 bits per net selection. Click-only earns 10.2574. Joint selection beats click-only when it retains more than 75.53% of the click-only net selection rate. The panel’s first-session mean and its best hover setting require three human evaluations.
