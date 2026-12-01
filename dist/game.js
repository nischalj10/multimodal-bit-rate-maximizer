import { SIDE, DURATION, SETTLE_MS, DEFAULT_GROWTH, Aim, Round, cellAt, cellBounds, score, voiceRecognition } from './engine.mjs?v=12';
import { openMicrophone, DecoderQueue } from './voice.mjs?v=12';
import { initRecordings, newRecordingId, saveRecording } from './recording-ui.mjs?v=12';

const el = id => document.getElementById(id);
const field = el('field');
const lines = el('grid-lines');
const marks = el('marks');
const ink = marks.getContext('2d');
const aim = new Aim();
const options = { cursor:'ring', growthFactor:DEFAULT_GROWTH, mode:'voice', saveAudio:true };
if (typeof location !== 'undefined' && ['127.0.0.1','localhost','[::1]'].includes(location.hostname) &&
    new URLSearchParams(location.search).get('mode') === 'click') {
  options.mode = 'click';
}
const timingName = mode => mode === 'pause' ? 'Pause-based' : 'Fixed · 400 ms';
const timingPicker = el('practice-timing');
timingPicker.value = typeof location !== 'undefined' && new URLSearchParams(location.search).get('practice') === 'pause' ? 'pause' : 'fixed400';
function timingGuide(mode) {
  const adaptive = mode === 'pause';
  el('walk-voice').textContent = el('help-voice').textContent = adaptive ? 'Say the digit as you click its square.' : 'Say the digit as soon as you see it.';
  el('walk-click').textContent = adaptive ? 'Move straight to the next square.' : 'Then click or tap the square. Repeat.';
  el('help-click').textContent = adaptive ? 'Move straight to the next square. Your digit is graded after the click.' : 'Then click or tap that square. The next target appears immediately.';
}
timingPicker.addEventListener('change', () => timingGuide(timingPicker.value));
timingGuide(timingPicker.value);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const timeNow = () => performance.now();
let phase = 'setup';
let selectedKind = 'timed';
let round = new Round(false, timeNow(), options);
let point = null;
let clientPoint = null;
let inputType = 'mouse';
let touchId = null;
let paintFrame = 0;
let hoverTimer = 0;
let flash = null;
let flashTimer = 0;
let countdownEnd = 0;
let tickId = 0;
let previousGraphLength = 0;
let width = 0;
let height = 0;
let focused = false;
let latest = null;
let mic = null, micRequest = null, micError = '';
const inactiveMic = 'Microphone is inactive. Check your input and retry.';
let queue = new DecoderQueue();
let failedClips = new Map();
let lastVoiceFeedback = -1;
const attemptRows = new Map();
const audioCaptures = new WeakMap();
for (const axis of document.querySelectorAll('.axis')) {
  const property = axis.classList.contains('axis-x') ? 'left' : 'top';
  for (const n of [1, 10, 20, 30, 35]) {
    const label = document.createElement('span');
    label.textContent = String(n).padStart(2, '0');
    label.style[property] = ((n - 0.5) / SIDE * 100) + '%';
    axis.append(label);
  }
}

function micReady() { return mic?.isLive() === true; }
function openingMic() { return micRequest !== null && mic === null; }
function playable() { return (phase === 'running' && !round.interruption) && (!round.voice || micReady()); }

function makeCursor(cellWidth, color) {
  const diameter = cellWidth / 2;
  const extent = Math.max(5, Math.ceil(diameter / 2) * 2 + 3);
  const center = Math.floor(extent / 2);
  const radius = Math.max(1, (diameter - 1.8) / 2);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + extent + '" height="' + extent + '"><g fill="none"><circle cx="' + center + '" cy="' + center + '" r="' + radius + '" stroke="#182a20" stroke-width="2.4"/><circle cx="' + center + '" cy="' + center + '" r="' + radius + '" stroke="' + color + '" stroke-width="1.15"/></g><circle cx="' + center + '" cy="' + center + '" r="' + Math.max(.65, Math.min(1.4, diameter * .10)) + '" fill="' + color + '"/></svg>';
  return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '") ' + center + ' ' + center + ', crosshair';
}

function geometry() {
  const rect = field.getBoundingClientRect();
  return { rect, dpr: window.devicePixelRatio || 1 };
}

function logGeometry(now) {
  if (phase !== 'running') return;
  const { rect, dpr } = geometry();
  round.resizes.push({ atMs: round.elapsed(now), width: rect.width, height: rect.height, dpr, viewportWidth: innerWidth, viewportHeight: innerHeight });
}

function resize() {
  const { rect, dpr } = geometry();
  if (rect.width <= 0 || rect.height <= 0) return;
  const pixelW = Math.max(1, Math.round(rect.width * dpr));
  const pixelH = Math.max(1, Math.round(rect.height * dpr));
  if (width === rect.width && height === rect.height && lines.width === pixelW && lines.height === pixelH) return;
  width = rect.width;
  height = rect.height;
  for (const canvas of [lines, marks]) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
  const grid = lines.getContext('2d');
  grid.fillStyle = '#101d19';
  grid.fillRect(0, 0, pixelW, pixelH);
  const thickness = Math.max(1, Math.round(dpr * .68));
  for (let i = 1; i < SIDE; i++) {
    grid.fillStyle = i % 5 === 0 ? '#35463b' : '#28392f';
    grid.fillRect(Math.round(i * pixelW / SIDE - thickness / 2), 0, thickness, pixelH);
    grid.fillRect(0, Math.round(i * pixelH / SIDE - thickness / 2), pixelW, thickness);
  }
  ink.setTransform(pixelW / width, 0, 0, pixelH / height, 0, 0);
  field.style.setProperty('--ring-cursor', makeCursor(width / SIDE, '#f2f7e7'));
  field.style.setProperty('--match-cursor', makeCursor(width / SIDE, '#64ff9b'));
  aim.clear();
  if (clientPoint) point = toPoint(clientPoint.x, clientPoint.y);
  const now = timeNow();
  if (round.expired(now) && phase === 'running') finish();
  else logGeometry(now);
  updateAim(now);
  schedulePaint();
}

function toPoint(x, y) {
  const rect = field.getBoundingClientRect();
  return { x: (x - rect.left) * SIDE / rect.width, y: (y - rect.top) * SIDE / rect.height };
}

function box(cell, factor = 1) {
  const b = cellBounds(cell, factor);
  const w = width / SIDE, h = height / SIDE;
  return { x: b.left * w, y: b.top * h, w: (b.right - b.left) * w, h: (b.bottom - b.top) * h };
}

function fillBox(b, color) {
  ink.fillStyle = color;
  ink.fillRect(b.x, b.y, b.w, b.h);
}

function frameBox(b, color, stroke) {
  ink.strokeStyle = color;
  ink.lineWidth = stroke;
  ink.strokeRect(b.x + stroke / 2, b.y + stroke / 2, b.w - stroke, b.h - stroke);
}

function paintHover(now) {
  if (aim.cell === null) return;
  const matching = aim.cell === round.target;
  const base = box(aim.cell);
  const outer = aim.locked ? box(aim.cell, options.growthFactor) : base;
  if (aim.locked) fillBox(outer, matching ? '#5d9c68' : '#465d4e');
  fillBox(base, matching ? '#c0ffa0' : '#2d4234');
  if (aim.locked) {
    frameBox(base, matching ? '#407849' : '#869e8c', 1);
    // The solid outer frame is clickable immediately. Only this inner outline moves.
    const progress = Math.max(0, (now - aim.since - SETTLE_MS) / 90);
    if (progress < 1 && !reducedMotion.matches) {
      const intermediate = 1 + (options.growthFactor - 1) * progress;
      frameBox(box(aim.cell, intermediate), matching ? '#bcf6b2' : '#adbfaf', 1);
      schedulePaint();
    }
  }
  const stroke = Math.min(2, Math.max(1, outer.w / 12));
  frameBox(outer, matching ? '#91ffb1' : '#d4e4d3', stroke);
}

function paint(now) {
  paintFrame = 0;
  ink.clearRect(0, 0, width, height);
  if (!playable() || !width) return;
  ink.save();
  ink.shadowColor = '#b5f24b77';
  ink.shadowBlur = Math.min(8, width / SIDE * .3);
  fillBox(box(round.target), '#d6fa6a');
  ink.restore();
  paintHover(now);
  if (round.voice) {
    const b = box(round.target);
    const size = Math.max(7, Math.floor(b.h * .85));
    ink.fillStyle = '#14231b';
    ink.font = 'bold ' + size + 'px ui-monospace, Menlo, Consolas, monospace';
    ink.textAlign = 'center'; ink.textBaseline = 'middle';
    ink.fillText(round.symbol, b.x+b.w/2,b.y+b.h*.53,b.w*.91);
  }
  if (flash?.cell != null && (!round.voice || flash.cell !== round.target)) {
    const b = box(flash.cell);
    ink.lineWidth = Math.max(1.2, Math.min(2, b.w / 7));
    ink.strokeStyle = flash.hit ? '#71ca8a' : '#ff9d86';
    ink.beginPath();
    if (flash.hit) {
      ink.moveTo(b.x + b.w * .22, b.y + b.h * .50);
      ink.lineTo(b.x + b.w * .44, b.y + b.h * .70);
      ink.lineTo(b.x + b.w * .80, b.y + b.h * .28);
    } else {
      ink.moveTo(b.x + b.w * .22, b.y + b.h * .22);
      ink.lineTo(b.x + b.w * .78, b.y + b.h * .78);
      ink.moveTo(b.x + b.w * .78, b.y + b.h * .22);
      ink.lineTo(b.x + b.w * .22, b.y + b.h * .78);
    }
    ink.stroke();
  }
  if (point && cellAt(point) !== null && (inputType === 'touch' || inputType === 'keyboard')) {
    const x = point.x * width / SIDE, y = point.y * height / SIDE;
    ink.lineWidth = 1;
    ink.strokeStyle = aim.cell === round.target ? '#147a44' : '#e5f5e1';
    ink.beginPath();
    ink.arc(x, y, width / SIDE / 4, 0, Math.PI * 2);
    ink.stroke();
    ink.fillStyle = ink.strokeStyle;
    ink.fillRect(x - .7, y - .7, 1.4, 1.4);
  }
}

function schedulePaint() { if (!paintFrame) paintFrame = requestAnimationFrame(paint); }

function updateAim(now) {
  clearTimeout(hoverTimer);
  const before = aim.cell, wasLocked = aim.locked;
  if (playable()) aim.update(point, now, options.growthFactor); else aim.clear();
  if (aim.cell !== null && options.growthFactor > 1 && !aim.locked) {
    hoverTimer = setTimeout(() => updateAim(timeNow()), Math.max(1, Math.ceil(aim.since + SETTLE_MS - now)));
  }
  field.dataset.match = String(aim.cell !== null && aim.cell === round.target && playable());
  if (before !== aim.cell || wasLocked !== aim.locked || inputType === 'touch' || inputType === 'keyboard') schedulePaint();
}

function clearAim() {
  clearTimeout(hoverTimer);
  point = clientPoint = null;
  aim.clear();
  field.dataset.match = 'false';
  schedulePaint();
}

function pointerAt(event, now) {
  inputType = event.pointerType || 'mouse';
  clientPoint = { x: event.clientX, y: event.clientY };
  point = toPoint(clientPoint.x, clientPoint.y);
  updateAim(now);
  if (phase === 'running' && !round.expired(now)) {
    const atMs = round.elapsed(now);
    const last = round.movement.at(-1);
    if (!last || atMs - last[0] >= 32) {
      round.movement.push([Math.round(atMs), Math.round(point.x * 100) / 100, Math.round(point.y * 100) / 100, aim.cell, aim.locked ? 1 : 0]);
    }
  }
}

function updateTargetDescription() {
  el('target-desc').textContent = playable() ? 'Target at row ' + (Math.floor(round.target / SIDE) + 1) + ', column ' + (round.target % SIDE + 1) + (round.voice ? '. Say ' + round.symbol : '') + '.' : '';
  el('say-cue').hidden = !round.voice || !playable();
  el('cue-symbol').textContent = round.voice ? round.symbol : '';
  el('choice-count').textContent = round.N.toLocaleString('en-US');
}

function setFeedback(text, kind = '') {
  el('feedback-text').textContent = text;
  el('field-feedback').dataset.kind = kind;
}

function setPhase(value) {
  phase = value;
  document.body.dataset.phase = phase;
  document.body.dataset.mode = options.mode;
  const busy = ['running','countdown','settling'].includes(value);
  el('help-open').disabled = busy;
  el('countdown').hidden = value !== 'countdown';
  el('result').hidden = !['finished','settling'].includes(value);
  voiceStatus();
}

function drawGraph(samples) {
  const scale = Math.max(12, ...samples) * 1.08;
  const coords = samples.map((v, n) => (4 * n) + ' ' + (45 - 40 * v / scale).toFixed(2));
  const line = 'M' + coords.join(' L');
  el('plot-line').setAttribute('d', line);
  el('plot-fill').setAttribute('d', line + ' L' + ((samples.length - 1) * 4) + ' 45 L0 45 Z');
}

function updateReadout(ms) {
  const isScored = ['running','settling','finished'].includes(phase);
  const correct = isScored ? round.correct : 0;
  const errors = isScored ? round.errors : 0;
  const {low, high, unknown} = isScored ? round.rateBounds(ms) : {low:0,high:0,unknown:0};
  const rate = score(correct, errors, ms, round.N).toFixed(2);
  el('metric-label').textContent = unknown ? 'Confirmed bit rate' : phase === 'finished' ? 'Final bit rate' : isScored ? 'Live bit rate' : 'Bit rate';
  el('pending-rate').hidden = !unknown;
  if (unknown) el('pending-rate').textContent = 'Possible rate after pending digits: ' + low.toFixed(2) + '–' + high.toFixed(2) + ' bits/s';
  const left = Math.ceil((DURATION - ms) / 1000);
  const clock = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
  el('rate').textContent = el('mini-rate').textContent = rate;
  el('time-left').textContent = el('mini-time').textContent = clock;
  el('correct').textContent = correct;
  el('errors').textContent = errors;
  if (isScored) round.sampleThrough(ms);
  const samples = isScored ? round.samples : [0];
  if (previousGraphLength !== samples.length) { drawGraph(samples); previousGraphLength = samples.length; }
}

function submit(now) {
  if (!playable()) return;
  if (phase === 'running' && round.expired(now)) { finish(); return; }
  const cell = aim.cell;
  if (round.voice) {
    const owner = round;
    const attempt = owner.commitVoice(cell,point,inputType,aim.locked,now);
    let clip;
    if (owner.audioCutAlgorithm === 'pause') {
      clip = mic.cutForClick(attempt.atMs).then(cut => {
        attempt.clipStartMs = cut.startMs; attempt.clipEndMs = cut.endMs; attempt.cutReason = cut.reason;
        return cut.blob;
      });
    } else if (attempt.clipEndMs > attempt.clipStartMs) {
      clip = mic.cut(attempt.clipEndMs);
    }
    if (clip) audioCaptures.get(owner)?.set(attempt.id,clip);
    gradeClip(owner,attempt,clip);
    updateAttempt(attempt);
    setFeedback('#' + (attempt.id+1) + (attempt.chosenCell === attempt.targetCell ? ' · cell hit' : ' · cell missed') + ' · checking digit');
    if (owner.timed) updateReadout(owner.elapsed(now));
    updateAim(now); voiceStatus(); schedulePaint();
    return;
  }
  const hit = round.submit(cell, point, inputType, aim.locked, now);
  if (hit === null) return;
  flash = { cell, hit };
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flash = null; schedulePaint(); }, 140);
  setFeedback(hit ? 'Hit · next tile' : 'Miss · try the same tile', hit ? 'correct' : 'miss');
  updateReadout(round.elapsed(now));
  updateTargetDescription();
  updateAim(now);
  schedulePaint();
}

function setup() {
  resetDecoding();
  round = new Round(false, timeNow(), options);
  flash = null;
  clearAim();
  setPhase('setup');
  updateReadout(0);
  setFeedback(round.voice ? 'Say the digit, then click its square.' : 'Select the lime tile.');
  schedulePaint();
}

async function start(kind) {
  if (!['setup','finished'].includes(phase) || openingMic()) return;
  selectedKind = kind;
  options.audioCutAlgorithm = kind === 'practice' && timingPicker.value === 'pause' ? 'pause' : 'fixed400';
  timingGuide(options.audioCutAlgorithm);
  if (options.mode === 'voice') {
    const originalRound = round;
    if (!micReady() && !await acquireMic()) return;
    if (round !== originalRound || options.mode !== 'voice') return;
    if (!micReady()) { stopVoice(inactiveMic, true); return; }
  }
  resetDecoding();
  clearAim();
  flash = null;
  setPhase('countdown');
  countdownEnd = timeNow() + 3000;
  el('count').textContent = '3';
  updateReadout(0);
  setFeedback('The first tile appears after the countdown.');
  field.focus({ preventScroll: true });
  if (matchMedia('(max-width: 760px)').matches && !focused) el('arena').scrollIntoView({ block: 'nearest', behavior: 'instant' });
  clearInterval(tickId);
  tickId = setInterval(tick, 100);
  schedulePaint();
}

function tick() {
  const now = timeNow();
  if (phase === 'countdown') {
    if (options.mode === 'voice' && !micReady()) { stopVoice(inactiveMic, true); return; }
    if (now < countdownEnd) { el('count').textContent = Math.ceil((countdownEnd - now) / 1000); return; }
    round = new Round(true, now, { ...options, sessionKind:selectedKind });
    if (round.voice) mic.begin(DURATION);
    if (round.voice && round.options.saveAudio) {
      round.recordingId = newRecordingId(round.startedAt);
      audioCaptures.set(round,new Map());
      el('recording-status').textContent='';
    }
    setPhase('running');
    setFeedback(round.voice ? (round.audioCutAlgorithm === 'pause' ? 'Say the digit as you click its square.' : 'Say the digit, then click its square.') : 'Select the lime tile.');
    logGeometry(now);
    updateAim(now);
    schedulePaint();
  }
  if (phase === 'running') {
    if (round.expired(now)) finish();
    else if (round.voice && !round.interruption && !micReady()) stopVoice(inactiveMic, true);
    else updateReadout(round.elapsed(now));
  }
}

function finish() {
  if (phase !== 'running') return;
  clearInterval(tickId);
  releaseMic(true);
  clearAim();
  if (round.pending) {
    setPhase('settling');
    showResult();
    void archiveRound(round);
    setFeedback('Time is up. Finishing submitted clips.');
    return;
  }
  finishReport();
}

function updateAttempt(a) {
  let row = attemptRows.get(a.id);
  if (!row) {
    row = document.createElement('li');
    el('attempt-list').prepend(row);
    attemptRows.set(a.id,row);
  }
  const coordinates = cell => cell == null ? 'outside' : (Math.floor(cell/SIDE)+1) + ',' + (cell%SIDE+1);
  const heard = a.status === 'pending' ? 'pending' : a.decoder ? (a.decoder.audioActive && a.decoder.hasSpokenDigit !== false ? a.decoder.symbol : 'no digit') : a.status === 'ungraded' ? 'decoder failed' : 'no digit';
  const outcome = a.correct === false ? 'Miss' : a.correct ? 'Hit' : 'Pending';
  row.textContent = '#' + (a.id+1) + ' ' + outcome + ' · cell ' + coordinates(a.chosenCell) + (a.chosenCell === a.targetCell ? ' ✓' : ' (wanted ' + coordinates(a.targetCell) + ')') + ' · wanted ' + a.targetSymbol + ', heard ' + heard;
  el('attempt-count').textContent = attemptRows.size;
  el('attempt-log').hidden = false;
}

function showResult() {
  updateReadout(DURATION);
  const waiting = phase === 'settling';
  const incomplete = round.ungraded > 0;
  el('result-title').textContent = waiting ? 'Finishing voice score' : round.interruption ? 'Microphone interrupted' : incomplete ? 'Score with technical misses' : round.options.sessionKind === 'practice' ? 'Practice complete' : 'Scored run complete';
  el('final-rate').textContent = waiting ? el('rate').textContent : score(round.correct,round.errors,DURATION,round.N).toFixed(2);
  el('final-correct').textContent = round.correct;
  el('final-errors').textContent = round.errors;
  el('final-n').textContent = round.N.toLocaleString('en-US');
  el('result-timing').hidden = !round.voice || round.options.sessionKind !== 'practice';
  el('result-timing').textContent = timingName(round.audioCutAlgorithm) + ' practice';
  el('other-timing').hidden = waiting || !round.voice || round.options.sessionKind !== 'practice';
  el('other-timing').textContent = 'Try ' + (round.audioCutAlgorithm === 'pause' ? 'fixed 400 ms' : 'pause-based') + ' practice';
  const recognition = el('voice-recognition');
  recognition.hidden = !round.voice || waiting;
  if (!recognition.hidden) {
    const { digits } = voiceRecognition(round.attempts);
    recognition.textContent = 'Spoken digits matched · ' + (digits.graded ? digits.matched + '/' + digits.graded : '—');
  }
  el('result-note').hidden = !waiting && !incomplete && !round.interruption;
  const why = round.attempts.find(a => a.status === 'ungraded')?.decodeError || '';
  const notices = [];
  if (round.interruption) notices.push('Mic stopped at ' + (round.interruption.atMs/1000).toFixed(1) + ' s. Submitted selections were kept.');
  if (incomplete) notices.push(round.ungraded + ' technical ' + (round.ungraded===1?'miss. ':'misses. ') + why);
  el('result-note').textContent = waiting ? round.pending + ' clips pending. The timer stopped at 60 s.' : notices.join(' ');
  el('retry-clips').hidden = waiting || !failedClips.size;
  el('download-last').hidden = el('practice-again').hidden = waiting;
  el('recording-status').hidden = !round.recordingId;
  el('result-start').hidden = waiting || round.options.sessionKind !== 'practice';
  el('practice-again').textContent = round.options.sessionKind === 'practice' ? 'Practice again' : 'Back to start';
}

async function archiveRound(owner) {
  const captures=audioCaptures.get(owner);
  if (!captures) return;
  const blobs=new Map();
  await Promise.all(Array.from(captures,async ([id,clip])=>{
    try { const blob = await clip; if (blob) blobs.set(id,blob); } catch { /* A capture failure has no WAV to save. */ }
  }));
  const notice=text=>{ if(round===owner) {
    el('recording-status').textContent=text;
  } };
  try { await saveRecording(owner.report(),blobs,owner.options.sessionKind,notice); }
  catch { notice('Could not prepare the audio recording.'); }
}

function finishReport() {
  latest = round.report();
  setPhase('finished');
  showResult();
  void archiveRound(round);
  setFeedback(round.ungraded ? '60 seconds complete · some clips need grading.' : '60 seconds complete.');
  schedulePaint();
}

function voiceStatus() {
  const visible = options.mode === 'voice';
  const live = micReady(), opening = openingMic();
  const gate = phase === 'setup';
  const interrupted = phase === 'running' && Boolean(round.interruption);
  el('phase-text').textContent = {setup:'Ready', countdown:'Get ready', running:selectedKind === 'practice' ? 'Practice' : 'Scored run', settling:'Grading', finished:'Finished'}[phase];
  el('mic-gate').hidden = !gate && !interrupted;
  el('timing-picker').hidden = !visible || !gate;
  timingPicker.disabled = opening || !gate;
  el('other-timing').disabled = opening;
  el('walkthrough').hidden = el('gate-actions').hidden = interrupted;
  el('start').disabled = el('practice-start').disabled = el('result-start').disabled = opening;
  if (gate || interrupted) {
    el('mic-gate').dataset.state = interrupted || micError ? 'blocked' : opening ? 'checking' : 'ready';
    el('mic-title').textContent = interrupted ? 'Microphone interrupted' : 'How to play';
    el('mic-detail').textContent = interrupted ? 'Your selections count. The timer stops at 60 seconds.' :
      micError || (opening ? (options.audioCutAlgorithm === 'pause' ? 'Preparing microphone and pause detection…' : 'Allow microphone access to start the countdown.') : 'Practice and scored runs each last 60 seconds.');
  }
  const canPlay = playable();
  field.dataset.masked = String(!canPlay);
  field.tabIndex = canPlay ? 0 : -1;
  el('veil').hidden = canPlay;
  el('practice-again').disabled = el('retry-clips').disabled = opening;
  updateTargetDescription();
  el('voice-bar').hidden = !visible;
  if (!visible) return;
  const control = el('mic-control');
  control.hidden = !live || phase !== 'running';
  const parts = [opening ? 'Waiting for microphone' : live ? 'Mic live' : micError ? 'Mic unavailable' : gate ? 'Mic required' : 'Mic off'];
  if (phase === 'running' && selectedKind === 'practice') parts.push(timingName(round.audioCutAlgorithm));
  if (round.pending) parts.push(round.pending + ' pending');
  if (round.ungraded) parts.push(round.ungraded + ' ungraded');
  const text = parts.join(' · ');
  if (el('voice-status').textContent !== text) el('voice-status').textContent = text;
}

function resetDecoding() {
  queue.cancel();
  queue = new DecoderQueue();
  failedClips = new Map();
  lastVoiceFeedback = -1;
  attemptRows.clear();
  el('attempt-list').replaceChildren();
  el('attempt-log').hidden = true;
}

async function gradeClip(owner, attempt, capture) {
  const decoder = queue;
  let blob, result, failure = '';
  try {
    blob = await capture;
    if (round !== owner || queue !== decoder) return;
    if (blob) result = await decoder.decode(blob);
    else failure = 'No audio between these cuts.';
  } catch (e) { failure = e.message || 'No decoder response.'; }
  if (round !== owner || queue !== decoder || !owner.resolveVoice(attempt,result,failure)) return;
  updateAttempt(attempt);
  attempt.gradedAtMs = Math.round(timeNow() - owner.start);
  if (attempt.status === 'ungraded' && blob && owner.timed) failedClips.set(attempt.id,blob);
  else failedClips.delete(attempt.id);
  previousGraphLength = 0;
  voiceStatus();
  if (phase === 'settling') {
    if (owner.pending === 0) finishReport(); else showResult();
  } else if (playable()) {
    if (attempt.id >= lastVoiceFeedback) {
      lastVoiceFeedback = attempt.id;
      const heard = result ? (result.audioActive && result.hasSpokenDigit !== false ? 'heard ' + result.symbol : 'no spoken digit') : failure;
      const verdict = attempt.status === 'ungraded' ? 'ungraded' : attempt.correct ? 'hit' : 'miss';
      setFeedback('#' + (attempt.id+1) + ' ' + verdict + ' · ' + heard,attempt.correct === true ? 'correct' : attempt.correct === false ? 'miss' : '');
    }
    if (owner.timed) updateReadout(owner.elapsed(timeNow()));
  }
}

function releaseMic(finishSubmitted = false) {
  const request = micRequest, current = mic;
  micRequest = null;
  mic = null;
  if (current) void current.close(finishSubmitted, round.interruption?.atMs ?? DURATION);
  else request?.abort();
  voiceStatus();
}

function stopVoice(message, interrupted = false) {
  micError = interrupted ? message : '';
  if (phase === 'running' && round.voice) {
    if (round.expired(timeNow())) { finish(); return; }
    if (round.interruption) return;
    round.interruption = {atMs:round.elapsed(timeNow()),reason:message};
    releaseMic(true);
    clearAim();
    setFeedback('Microphone stopped. Previous selections count toward the 60-second result.');
    return;
  }
  clearInterval(tickId);
  releaseMic();
  setup();
  setFeedback(message);
}

async function acquireMic() {
  if (micReady()) return true;
  if (openingMic()) return false;
  if (mic) releaseMic();
  const request = new AbortController();
  micRequest = request;
  micError = '';
  voiceStatus();
  try {
    const device = await openMicrophone(message => {
      if (micRequest !== request) return;
      if (phase === 'running' && round.expired(timeNow())) finish();
      else stopVoice(message, true);
    }, request.signal, options.audioCutAlgorithm);
    if (micRequest !== request) { await device.close(); return false; }
    if (!device.isLive()) { await device.close(); throw Error(inactiveMic); }
    mic = device;
    voiceStatus();
    return true;
  } catch (e) {
    if (micRequest === request) {
      micRequest = null;
      micError = e.message || inactiveMic;
      if (phase === 'finished') setFeedback(micError);
      voiceStatus();
    }
    return false;
  }
}

el('retry-clips').addEventListener('click',()=>{
  if (phase !== 'finished' || !failedClips.size) return;
  const jobs = Array.from(failedClips);
  failedClips.clear();
  setPhase('settling');
  for (const [id,blob] of jobs) {
    const attempt = round.attempts[id];
    if (round.retryVoice(attempt)) gradeClip(round,attempt,Promise.resolve(blob));
  }
  showResult(); voiceStatus();
});
el('mic-control').addEventListener('click', () => { if (mic) stopVoice('Microphone stopped.',true); });
window.addEventListener('pagehide', () => {
  if (options.mode === 'voice' && (micRequest || phase === 'countdown' || phase === 'running')) {
    stopVoice('Mic off. Start a fresh run when ready.');
  }
});

field.addEventListener('pointermove', event => {
  if (!event.isPrimary || (event.pointerType === 'touch' && event.pointerId !== touchId)) return;
  pointerAt(event, timeNow());
});
field.addEventListener('pointerenter', event => {
  if (event.isPrimary && event.pointerType !== 'touch') pointerAt(event, timeNow());
});
field.addEventListener('pointerleave', event => {
  if (event.isPrimary && (event.pointerType !== 'touch' || touchId === null)) clearAim();
});
field.addEventListener('pointerdown', event => {
  if (!playable() || !event.isPrimary || event.button !== 0 || event.target.closest('#veil')) return;
  event.preventDefault();
  field.focus({ preventScroll: true });
  const now = timeNow();
  pointerAt(event, now);
  if (event.pointerType === 'touch') {
    touchId = event.pointerId;
    field.setPointerCapture(touchId);
  } else submit(now);
});
field.addEventListener('pointerup', event => {
  if (event.pointerType !== 'touch' || event.pointerId !== touchId) return;
  const now = timeNow();
  pointerAt(event, now);
  submit(now);
  touchId = null;
  clearAim();
});
function cancelContact(event) {
  if (event.pointerId === touchId) { touchId = null; clearAim(); }
}
field.addEventListener('pointercancel', cancelContact);
field.addEventListener('lostpointercapture', cancelContact);
window.addEventListener('blur', () => { touchId = null; clearAim(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
field.addEventListener('keydown', event => {
  if (event.target !== field || !playable() || event.ctrlKey || event.altKey || event.metaKey) return;
  const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0,-1], ArrowDown: [0,1] };
  if (directions[event.key]) {
    event.preventDefault();
    const [dx, dy] = directions[event.key];
    const cell = aim.cell ?? Math.floor(SIDE * SIDE / 2);
    point = { x: Math.max(0, Math.min(SIDE - 1, cell % SIDE + dx)) + .5, y: Math.max(0, Math.min(SIDE - 1, Math.floor(cell / SIDE) + dy)) + .5 };
    inputType = 'keyboard';
    clientPoint = null;
    updateAim(timeNow());
  } else if (event.key === 'Enter' || (event.key === ' ' && !round.voice)) {
    event.preventDefault();
    if (!event.repeat && aim.cell !== null) { inputType = 'keyboard'; submit(timeNow()); }
  }
});

el('practice-start').addEventListener('click', () => start('practice'));
el('start').addEventListener('click', () => start('timed'));
el('result-start').addEventListener('click', () => start('timed'));
el('other-timing').addEventListener('click', () => {
  if (phase !== 'finished' || round.options.sessionKind !== 'practice') return;
  timingPicker.value = round.audioCutAlgorithm === 'pause' ? 'fixed400' : 'pause';
  return start('practice');
});
el('practice-again').addEventListener('click', () => {
  if (round.options.sessionKind === 'practice') return start('practice');
  micError = '';
  setup();
});

function setFocusMode(active) {
  focused = active;
  document.body.classList.toggle('focused', active);
  const name = active ? 'Exit expanded grid' : 'Expand grid';
  const control = el('focus-mode');
  control.title = name;
  control.setAttribute('aria-label', name);
  control.setAttribute('aria-pressed', String(active));
  el('focus-icon').setAttribute('href', active ? '#i-fold' : '#i-expand');
}
el('focus-mode').addEventListener('click', () => {
  if (focused) {
    setFocusMode(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } else {
    setFocusMode(true);
    if (document.fullscreenEnabled) document.documentElement.requestFullscreen().catch(() => {});
  }
});
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) setFocusMode(false); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && focused && !document.fullscreenElement) setFocusMode(false); });

function download(run) {
  if (!run) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(run)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'gridspeak-' + run.startedAt.replace(/[:.]/g, '-') + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
el('download-last').addEventListener('click', () => download(latest));
el('help-open').addEventListener('click', () => el('help').showModal());
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
}
new ResizeObserver(resize).observe(field);
window.addEventListener('resize', resize);
initRecordings();
resize();
setup();
