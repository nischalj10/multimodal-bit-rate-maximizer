# GridSpeak

[Play GridSpeak](https://science.nisch.al). A mouse or touchscreen and a microphone are all you need.

## How to play

- Click **Next** through the three illustrated cards, then choose **Start 60s practice** or **Start scored run**. Allow microphone access before the countdown.
- Find the lime square. Say its digit **as you click or tap it**. When you see 0, say “zero.”
- The next target appears immediately. Repeat for 60 seconds. Each grader plays one scored round after practice. Average the three final bit rates.

## The design

A 35 × 35 grid and ten digits give 12,250 equally likely cell–digit pairs. Each pair is sampled independently with replacement, including consecutive repeats. Speaking while aiming lets the hands and voice work at the same time. A half-cell ring shows the selection. A 40 ms hover expands the cell by 20% in each dimension while keeping adjacent centers reachable.

A hit requires both the correct square and the correct digit. A click reveals the next target while the previous digit is being graded. Practice and scored runs use the same pause-based speech timing. Gemini receives the audio and fixed digit choices. The live score uses confirmed decisions and all elapsed playing time. Pending verdicts are marked and incorporated as they arrive.

Silero VAD runs in a browser worker on the continuous 16 kHz input. For successive clicks, it searches up to 320 ms around their midpoint plus 100 ms, clipping the search between the click anchors and at 1.2 seconds past the first click. It cuts at the middle of the nearest 96 ms or longer pause (speech probability below 0.35), or the lowest-probability 96 ms stretch. Short windows use the clamped midpoint. No displayed digit enters the boundary calculation. A slow or final click closes without requiring another click. Adjacent clips share a boundary. Each input sample belongs to at most one clip, and only audio from the 60-second session can count. Each private recording labels the algorithm and stores the actual clip boundaries.

The final result reports the number of choices, correct selections, errors and bit rate. Both clocks stop at 60 seconds. The achieved rate is `log₂(N − 1) × max(correct − errors, 0) / elapsed seconds`. In the hosted game, submitted digit clips from practice and scored runs are saved privately for the game owner.

## Launch

- Run `./run.sh` to open the hosted game.
- To run locally, set `GEMINI_API_KEY` in your shell and run `./run.sh --local` with Node.js 20 or newer. Open the printed localhost URL. Internet access is required for digit grading.
- For offline pointer-only testing, run `./run.sh --click-only` with Python 3.

Run `npm test` for the regression suite. Run `python3 server/build.py` to build the downloadable game and Worker. The public Worker uses the `GEMINI_API_KEY` secret, `PUBLIC_GAME=1` and a private `SESSION_AUDIO` Workers KV binding.

The hosted pause detector uses same-origin static assets at `/vad/v1/`. For a local run, the server obtains the pinned files in `server/vad-assets.json` on first use and checks their SHA-256 digests. The ONNX Runtime and Silero licenses are in `server/vendor-notices/`.
