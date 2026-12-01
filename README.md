# GridSpeak

Find the lime square. If it shows **0**, say **“zero”** as you click or tap it. The next target appears immediately. Practice and scored runs each last 60 seconds. [Play GridSpeak](https://science.nisch.al)

## Why use hand and voice together?

Your hand picks one of 1,225 squares on a 35 × 35 grid. While you aim, your voice adds one of ten digits. Together they identify one of **12,250 equally likely targets**, sampled independently with replacement. Both the square and the digit must match. Gemini grades each speech clip in the background.

The final score is `log₂(N − 1) × max(hits − errors, 0) / 60` bits/s. Pointing alone earns **10.26 bits per net hit**. With speech, that rises to **13.58**. In one minute, **46 net hits** using both inputs beat **60 net hits** with pointing alone.

## Run it

- `./run.sh` opens the hosted game.
- `./run.sh --local` runs it locally with Node.js 20+ and a `GEMINI_API_KEY`.
- `./run.sh --click-only` runs the pointing-only version offline with Python 3.
- `npm test` runs the regression tests.
