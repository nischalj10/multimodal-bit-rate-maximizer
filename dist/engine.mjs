export const SIDE = 35;
export const TARGETS = SIDE * SIDE;
export const SYMBOLS = '0123456789';
export const DURATION = 60_000;
export const VOICE_CUT_DELAY_MS = 400;
export const SETTLE_MS = 40;
export const DEFAULT_GROWTH = 1.2;
const word = new Uint32Array(1);

export function uniformCell(count = TARGETS) {
  const limit = 2 ** 32 - (2 ** 32 % count);
  do { crypto.getRandomValues(word); } while (word[0] >= limit);
  return word[0] % count;
}

export function score(correct, errors, elapsedMs, choices = TARGETS) {
  return elapsedMs > 0 ? Math.log2(choices - 1) * Math.max(correct - errors, 0) * 1000 / elapsedMs : 0;
}

export function voiceRecognition(attempts) {
  const counts = { digits: { matched: 0, graded: 0 } };
  for (const attempt of attempts) {
    const decoded = attempt.decoder?.symbol;
    if (!decoded) continue;
    const name = /^[0-9]$/.test(attempt.targetSymbol) ? 'digits' : 'letters';
    const group = counts[name] ??= { matched: 0, graded: 0 };
    group.graded++;
    if (decoded === attempt.targetSymbol && attempt.decoder.audioActive !== false && attempt.decoder.hasSpokenDigit !== false) group.matched++;
  }
  return counts;
}

export function cellAt(point) {
  if (!point || point.x < 0 || point.y < 0 || point.x >= SIDE || point.y >= SIDE) return null;
  return Math.floor(point.y) * SIDE + Math.floor(point.x);
}

// All edges use original cell widths. The right and bottom edges are exclusive.
export function cellBounds(cell, factor = 1) {
  const col = cell % SIDE;
  const row = Math.floor(cell / SIDE);
  const margin = (factor - 1) / 2;
  return {
    left: Math.max(0, col - margin), top: Math.max(0, row - margin),
    right: Math.min(SIDE, col + 1 + margin), bottom: Math.min(SIDE, row + 1 + margin)
  };
}

export class Aim {
  constructor() { this.clear(); }
  clear() {
    this.cell = null;
    this.locked = false;
    this.since = 0;
  }
  update(point, now, factor) {
    const raw = cellAt(point);
    if (raw === null) { this.clear(); return null; }
    if (this.locked && factor > 1) {
      const bounds = cellBounds(this.cell, factor);
      if (point.x >= bounds.left && point.x < bounds.right &&
          point.y >= bounds.top && point.y < bounds.bottom) {
        return this.cell;
      }
    }
    if (this.cell !== raw) {
      this.cell = raw;
      this.since = now;
    }
    this.locked = factor > 1 && now - this.since >= SETTLE_MS;
    return this.cell;
  }
}

export class Round {
  constructor(timed, now, options, pick = uniformCell) {
    this.timed = timed;
    this.start = now;
    this.startedAt = new Date().toISOString();
    this.options = { ...options };
    this.voice = options.mode === 'voice';
    this.audioCutAlgorithm = options.audioCutAlgorithm === 'fixed400' ? 'fixed400' : 'pause';
    if (this.voice) this.options.audioCutAlgorithm = this.audioCutAlgorithm;
    this.audioCutDelayMs = this.voice && this.audioCutAlgorithm === 'fixed400' ? VOICE_CUT_DELAY_MS : null;
    this.N = this.voice ? TARGETS * SYMBOLS.length : TARGETS;
    this.pending = 0;
    this.ungraded = 0;
    this.pick = pick;
    this.correct = 0;
    this.errors = 0;
    this.draws = [];
    this.attempts = [];
    this.movement = [];
    this.resizes = [];
    this.samples = [0];
    this.sampleIndex = 0;
    this.sampleHits = 0;
    this.sampleMisses = 0;
    this.draw(0);
  }
  draw(atMs) {
    const id = this.pick(this.N);
    this.target = this.voice ? Math.floor(id / SYMBOLS.length) : id;
    this.symbol = this.voice ? SYMBOLS[id % SYMBOLS.length] : null;
    if (this.timed) this.draws.push({ atMs, cell: this.target, symbol: this.symbol });
  }
  elapsed(now) { return Math.min(DURATION, Math.max(0, now - this.start)); }
  expired(now) { return this.timed && now - this.start >= DURATION; }
  submit(cell, point, input, locked, now) {
    if (this.expired(now)) return null;
    const atMs = this.elapsed(now);
    const hit = cell === this.target;
    if (this.timed) this.attempts.push({
      atMs, drawIndex: this.draws.length - 1, chosenCell: cell, rawCell: cellAt(point),
      x: point?.x ?? null, y: point?.y ?? null, expanded: locked, input, correct: hit
    });
    if (hit) { this.correct++; this.draw(atMs); } else { this.errors++; }
    return hit;
  }
  commitVoice(cell, point, input, locked, now) {
    if (!this.voice || this.expired(now)) return null;
    const atMs = Math.max(0, now - this.start);
    const fixed = this.audioCutAlgorithm === 'fixed400';
    const shiftedEnd = fixed ? atMs + this.audioCutDelayMs : null;
    const attempt = {
      id: this.attempts.length, atMs, clipStartMs: fixed ? (this.attempts.at(-1)?.clipEndMs ?? 0) : null,
      clipEndMs: fixed && this.timed ? Math.min(shiftedEnd, DURATION) : shiftedEnd,
      drawIndex: this.attempts.length, targetCell: this.target, targetSymbol: this.symbol,
      chosenCell: cell, rawCell: cellAt(point), x: point?.x ?? null, y: point?.y ?? null,
      input, expanded: locked, status: 'pending', correct: null
    };
    this.attempts.push(attempt);
    this.pending++;
    if (cell !== this.target || (fixed && attempt.clipStartMs === attempt.clipEndMs)) {
      attempt.correct = false;
      this.errors++;
    }
    this.draw(atMs);
    return attempt;
  }
  resolveVoice(attempt, decoded, failure = '') {
    if (!attempt || attempt.status !== 'pending' || this.attempts[attempt.id] !== attempt) return false;
    this.pending--;
    const knownMiss = attempt.correct === false;
    attempt.decodeError = failure;
    if (decoded) {
      attempt.status = 'decoded';
      attempt.decoder = decoded;
      attempt.correct = attempt.chosenCell === attempt.targetCell && attempt.clipEndMs > attempt.clipStartMs &&
        decoded.audioActive && decoded.hasSpokenDigit === true && decoded.symbol === attempt.targetSymbol;
    } else if (attempt.clipEndMs !== null && attempt.clipEndMs === attempt.clipStartMs) {
      attempt.status = 'empty-interval';
      attempt.correct = false;
    } else if (attempt.chosenCell !== attempt.targetCell) {
      attempt.status = 'position-miss';
      attempt.correct = false;
    } else {
      attempt.status = 'ungraded';
      attempt.correct = false;
      this.ungraded++;
    }
    if (attempt.correct === true) this.correct++;
    if (attempt.correct === false && !knownMiss) this.errors++;
    if (this.timed) {
      this.samples = [0];
      this.sampleIndex = this.sampleHits = this.sampleMisses = 0;
    }
    return true;
  }
  retryVoice(attempt) {
    if (attempt.status !== 'ungraded' || this.attempts[attempt.id] !== attempt) return false;
    attempt.status = 'pending';
    attempt.correct = null;
    this.errors--;
    this.ungraded--;
    this.pending++;
    return true;
  }
  rateBounds(elapsedMs) {
    const unknown = this.pending ? this.attempts.filter(a => a.status === 'pending' && a.correct === null).length : 0;
    return {low:score(this.correct,this.errors+unknown,elapsedMs,this.N),
      high:score(this.correct+unknown,this.errors,elapsedMs,this.N), unknown};
  }
  sampleThrough(elapsedMs) {
    const second = Math.min(60, Math.floor(elapsedMs / 1000));
    while (this.samples.length <= second) {
      const atMs = this.samples.length * 1000;
      while (this.sampleIndex < this.attempts.length && this.attempts[this.sampleIndex].atMs <= atMs) {
        const hit = this.attempts[this.sampleIndex].correct;
        if (hit === true) this.sampleHits++;
        if (hit === false) this.sampleMisses++;
        this.sampleIndex++;
      }
      this.samples.push(score(this.sampleHits, this.sampleMisses, atMs, this.N));
    }
  }
  report() {
    this.sampleThrough(DURATION);
    return {
      format: 'gridpoint-1', startedAt: this.startedAt, grid: [SIDE, SIDE], N: this.N,
      ...(this.recordingId ? {recordingId:this.recordingId} : {}),
      ...(this.interruption ? {interruption:this.interruption} : {}),
      Sc: this.correct, Si: this.errors, t: DURATION / 1000,
      bps: this.pending ? null : score(this.correct, this.errors, DURATION, this.N),
      ungraded: this.ungraded, pending: this.pending,
      settings: { ...this.options, expansion: this.options.growthFactor > 1 },
      settleMs: SETTLE_MS, growthFactor: this.options.growthFactor,
      ...(this.voice ? { decoder: 'gemini-decision-1', symbols: SYMBOLS, audioCutAlgorithm:this.audioCutAlgorithm,
        ...(this.audioCutDelayMs === null ? {} : {audioCutDelayMs:this.audioCutDelayMs}),
        voiceRecognition: voiceRecognition(this.attempts), audioGate: { frameMs:10, minConsecutiveFrames:3, minRmsPcm16:24 } } : {}),
      ringDiameterInCells: 0.5, draws: this.draws, attempts: this.attempts,
      movement: this.movement, geometry: this.resizes, bpsAtWholeSeconds: this.samples
    };
  }
}
