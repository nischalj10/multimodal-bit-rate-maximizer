// All times are relative to the start of the microphone session. No targets enter this module.
const FRAME_MS = 32;
const OFFSET_MS = 100;
const SEARCH_MS = 320;
const MAX_TAIL_MS = 1200;
const QUIET_THRESHOLD = .35;
export const IDLE_FLUSH_MS = 2 * (MAX_TAIL_MS + SEARCH_MS - OFFSET_MS);

export function searchWindow(click, nextClick, previousCut, duration) {
  const cap = Math.min(click + MAX_TAIL_MS, duration);
  const center = (click + nextClick) / 2 + OFFSET_MS;
  const low = Math.min(cap, Math.max(previousCut, click + OFFSET_MS, center - SEARCH_MS));
  const high = Math.max(low, Math.min(cap, nextClick + OFFSET_MS, center + SEARCH_MS));
  return {low, high, center};
}

export function chooseCut(probabilities, {low, high, center}) {
  const left = Math.ceil(low / FRAME_MS);
  const right = Math.min(Math.floor(high / FRAME_MS), probabilities.length);
  if (right - left < 3) return {endMs:Math.min(high, Math.max(low, center)), reason:'short-window'};
  let best, distance = Infinity, middleDistance = Infinity;
  let quietStart = left;
  for (let i = left; i <= right; i++) {
    if (i < right && probabilities[i] < QUIET_THRESHOLD) continue;
    if (i - quietStart >= 3) {
      const start = quietStart * FRAME_MS, end = i * FRAME_MS, middle = (start + end) / 2;
      const gapDistance = Math.max(start - center, center - end, 0);
      const fromMiddle = Math.abs(middle - center);
      if (gapDistance < distance || (gapDistance === distance && fromMiddle < middleDistance)) {
        best = middle; distance = gapDistance; middleDistance = fromMiddle;
      }
    }
    quietStart = i + 1;
  }
  if (best !== undefined) return {endMs:best, reason:'pause'};
  let lowest = Infinity;
  for (let i = left; i <= right - 3; i++) {
    const sum = probabilities[i] + probabilities[i+1] + probabilities[i+2];
    const middle = (i + 1.5) * FRAME_MS, fromMiddle = Math.abs(middle - center);
    if (sum < lowest || (sum === lowest && fromMiddle < middleDistance)) {
      best = middle; lowest = sum; middleDistance = fromMiddle;
    }
  }
  return {endMs:best, reason:'quietest'};
}

export class PauseCuts {
  constructor(durationMs) {
    this.duration = durationMs;
    this.pending = [];
    this.previousFrame = 0;
  }
  submit(id, atMs) { this.pending.push({id, atMs}); }
  drain(probabilities, capturedFrames, finished, emit) {
    const capturedMs = capturedFrames / 16;
    const duration = finished ? Math.min(this.duration, capturedMs) : this.duration;
    while (this.pending.length) {
      const [click, next] = this.pending;
      let cut;
      if (next) {
        const window = searchWindow(click.atMs, next.atMs, this.previousFrame / 16, duration);
        if (window.high > capturedMs || Math.floor(window.high / FRAME_MS) > probabilities.length) break;
        cut = chooseCut(probabilities, window);
      } else {
        // After this much silence between clicks any later click gives the same capped boundary.
        if (!finished && capturedMs < click.atMs + IDLE_FLUSH_MS) break;
        cut = {endMs:Math.min(click.atMs + MAX_TAIL_MS, duration), reason:finished ? 'final' : 'idle'};
      }
      const endFrame = Math.max(this.previousFrame, Math.min(capturedFrames, Math.round(16 * cut.endMs)));
      emit({id:click.id, startFrame:this.previousFrame, endFrame, reason:cut.reason});
      this.previousFrame = endFrame;
      this.pending.shift();
    }
  }
}
