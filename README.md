# Gridpoint

Select the highlighted square and speak its digit to measure human input throughput. [Play the hosted game](https://gridpoint-science.nischal-1fb.workers.dev).

## One scored run per grader

1. Choose **Click + digits** and a hover growth setting. Leave **Experimental +400 ms audio tail** off. Use the same experiment settings for all three graders if comparing a single design.
2. Choose **Enable practice mic** for brief untimed familiarization. Say the whole digit while its tile is lit, then click its square. Say “zero” for 0. Each click reveals the next target immediately.
3. Start the 60-second run. The countdown waits for live microphone input. Record the final **bits/s**, **N**, **correct** (`Sc`) and **errors** (`Si`). Average the three graders’ final rates, one run per person.

## Launch

- `./run.sh` opens the hosted game. It works without an API key.
- For **local Click + digits**, set `GEMINI_API_KEY` in your shell and run `./run.sh --local` with Node.js 20 or newer. Open the printed localhost URL and allow microphone access. Gemini grading requires an internet connection. No npm packages are required.
- For **offline Click only**, run `./run.sh --click-only` with Python 3. On Windows with a Gemini key, run `node server/local.mjs`.

## Design and scoring

The 35 × 35 grid gives 1,225 spatial choices. Adding ten spoken digits yields 12,250 distinct pairs. Pointing and speaking can overlap while the player aims. Each net hit earns 13.58 bits, compared with 10.26 for click-only. An unbiased Web Crypto draw selects each pair independently with replacement.

The ring is half a cell wide. After 40 ms, the cell under it grows by the chosen width and height (20%, 60% or 80%). Only the held cell expands. Its outline shows the effective boundary, and every neighboring center remains selectable.

The selection log shows the intended and selected cell, expected digit, recognized digit and outcome for every click. Gemini receives each clip and the fixed response choices. A hit requires a matching cell and digit plus detectable speech. Silence and rejected input score a miss. An unavailable verdict after automatic retries is counted as a technical miss. Its original clip can be retried without replaying the run.

`B = log₂(N − 1) × max(Sc − Si, 0) / t`. The clock includes idle time and stops at 60 seconds. While digit verdicts are pending, the display updates at 10 Hz with the lowest and highest possible rate. It collapses to the exact rate when the verdicts arrive. Downloads preserve click times, target draws, settings and decisions.

On the public site, submitted audio goes to Gemini. Optional audio review stays in the player’s browser. Run `npm test` for the regression suite. The [assignment audit](AUDIT.md) documents the timing qualifications and hover checks.

To build the standalone Cloudflare Worker and downloadable game, run `python3 server/build.py`. The Worker entry point is `dist/server/index.js`. Configure `GEMINI_API_KEY` as a Worker secret and `PUBLIC_GAME=1` for the grader deployment.
