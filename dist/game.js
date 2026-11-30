import { SIDE, DURATION, SETTLE_MS, DEFAULT_GROWTH, Aim, Round, cellAt, cellBounds, score, voiceRecognition } from './engine.mjs?v=10';
import { openMicrophone, DecoderQueue } from './voice.mjs?v=10';
import { initRecordings, newRecordingId, saveRecording, showRecordings } from './recording-ui.mjs?v=10';

const el = id => document.getElementById(id);
const field = el('field');
const lines = el('grid-lines');
const marks = el('marks');
const ink = marks.getContext('2d');
const aim = new Aim();
const options = { cursor: 'ring', growthFactor: DEFAULT_GROWTH, mode: 'voice', saveAudio: true, audioTail:false };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const historyKey = 'gridpoint.runs.v1';
const timeNow = () => performance.now();
let phase = 'practice';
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
let history = [];
let mic = null, micRequest = null, micError = '', practiceIdle = 0;
const inactiveMic = 'Microphone is inactive. Check your input and retry.';
let queue = new DecoderQueue();
let failedClips = new Map();
let lastVoiceFeedback = -1;
const attemptRows = new Map();
const audioCaptures = new WeakMap();
const reviewableAudio = new WeakSet();
let lastPracticeClip = null;
const deviceRecordings = document.body.dataset.recordings === 'device';
options.saveAudio = !deviceRecordings;
try {
  const preference = localStorage.getItem('gridpoint.save-audio');
  if (preference !== null) options.saveAudio = preference === 'on';
} catch {}
if (deviceRecordings) el('storage-detail').textContent = 'Keep a copy of submitted clips in this browser. Gemini receives the clips for grading.';
el('save-audio').checked=options.saveAudio;
try {
  const saved = JSON.parse(localStorage.getItem(historyKey));
  if (Array.isArray(saved)) history = saved.filter(r => r?.format === 'gridpoint-1' && (Number.isFinite(r.bps) || r.ungraded > 0) && r.settings && Array.isArray(r.attempts)).slice(0, 8);
} catch { /* Storage can be unavailable in private browsing. */ }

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
function playable() { return (phase === 'practice' || phase === 'running') && (!round.voice || micReady()); }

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
  el('mode-field').disabled = busy;
  el('save-audio').disabled = busy;
  el('audio-tail').disabled = busy;
  el('growth-field').disabled = busy;
  el('help-open').disabled = el('history-open').disabled = busy;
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
  const rate = unknown && high !== low ? low.toFixed(2) + '–' + high.toFixed(2) : low.toFixed(2);
  el('rate').dataset.range = String(unknown > 0 && high !== low);
  el('metric-label').textContent = unknown ? 'Possible bit rate' : phase === 'finished' ? 'Final bit rate' : isScored ? 'Live bit rate' : 'Bit rate';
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
    const clip = attempt.clipEndMs > attempt.clipStartMs ? mic.cut(attempt.clipEndMs) : null;
    if (clip) audioCaptures.get(owner)?.set(attempt.id,clip);
    gradeClip(owner,attempt,clip);
    updateAttempt(attempt);
    setFeedback('#' + (attempt.id+1) + (attempt.chosenCell === attempt.targetCell ? ' · cell hit' : ' · cell missed') + ' · checking digit');
    if (owner.timed) updateReadout(owner.elapsed(now));
    if (phase === 'practice') resetPracticeIdle();
    updateAim(now); voiceStatus(); schedulePaint();
    return;
  }
  const hit = round.submit(cell, point, inputType, aim.locked, now);
  if (hit === null) return;
  flash = { cell, hit };
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flash = null; schedulePaint(); }, 140);
  const inPractice = phase === 'practice';
  if (hit) setFeedback(inPractice ? 'Hit · ' + round.correct + ' in practice' : 'Hit · next tile', 'correct');
  else setFeedback(inPractice ? 'Miss in practice · try again' : 'Miss · try the same tile', 'miss');
  if (!inPractice) updateReadout(round.elapsed(now));
  updateTargetDescription();
  updateAim(now);
  schedulePaint();
}

function practice() {
  resetDecoding();
  round = new Round(false, timeNow(), options);
  if (round.voice && micReady()) { mic.begin(); resetPracticeIdle(); }
  flash = null;
  clearAim();
  setPhase('practice');
  updateReadout(0);
  setFeedback(round.voice ? 'Say the digit as you aim, then click.' : 'Select the lime tile to practice.');
  schedulePaint();
}

async function start() {
  if (!['practice', 'finished'].includes(phase) || openingMic()) return;
  if (options.mode === 'voice') {
    const originalRound = round;
    if (!micReady() && !await acquireMic()) return;
    if (round !== originalRound || options.mode !== 'voice') return;
    if (!micReady()) { stopVoice(inactiveMic, true); return; }
  }
  resetDecoding();
  clearTimeout(practiceIdle);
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
    round = new Round(true, now, options);
    if (round.voice) mic.begin(DURATION);
    if (round.voice && round.options.saveAudio) {
      round.recordingId = newRecordingId(round.startedAt);
      audioCaptures.set(round,new Map());
      el('recording-status').textContent='';
    }
    setPhase('running');
    setFeedback(round.voice ? 'Say the digit as you aim, then click.' : 'Select the lime tile.');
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
  el('result-title').textContent = waiting ? 'Finishing voice score' : round.interruption ? 'Microphone interrupted' : incomplete ? 'Score with technical misses' : 'Run complete';
  el('final-rate').textContent = waiting ? el('rate').textContent : score(round.correct,round.errors,DURATION,round.N).toFixed(2);
  el('final-correct').textContent = round.correct;
  el('final-errors').textContent = round.errors;
  el('final-n').textContent = round.N.toLocaleString('en-US');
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
  el('review-last').hidden = !reviewableAudio.has(round);
}

async function archiveRound(owner) {
  const captures=audioCaptures.get(owner);
  if (!captures) return;
  const blobs=new Map();
  await Promise.all(Array.from(captures,async ([id,clip])=>{
    try { blobs.set(id,await clip); } catch { /* A capture failure has no WAV to save. */ }
  }));
  if(blobs.size) reviewableAudio.add(owner);
  const notice=text=>{ if(round===owner) {
    el('recording-status').textContent=text;
    el('review-last').hidden=!reviewableAudio.has(owner);
  } };
  try { await saveRecording(owner.report(),blobs,'timed',notice); }
  catch { notice('Could not prepare the audio recording.'); }
}

function finishReport() {
  latest = round.report();
  history = [latest,...history.filter(r=>r.startedAt !== latest.startedAt)].slice(0,8);
  try { localStorage.setItem(historyKey, JSON.stringify(history)); } catch { /* Keep records in memory for this page. */ }
  setPhase('finished');
  showResult();
  void archiveRound(round);
  setFeedback(round.ungraded ? '60 seconds complete · some clips need grading.' : '60 seconds complete.');
  schedulePaint();
}

function voiceStatus() {
  const visible = options.mode === 'voice';
  const live = micReady(), opening = openingMic();
  const idle = phase === 'practice' || phase === 'finished';
  const needsMic = visible && idle && !live;
  const gate = needsMic && phase === 'practice';
  const startButton = el('start');
  const slot = el(gate ? 'gate-actions' : 'run-controls');
  if (startButton.parentElement !== slot) slot.append(startButton);
  startButton.disabled = !idle || opening;
  startButton.setAttribute('aria-busy',String(opening));
  if (gate) startButton.setAttribute('aria-describedby','mic-detail');
  else startButton.removeAttribute('aria-describedby');
  const startLabel = { practice: 'Start 60s run', countdown: 'Get ready', running: 'Run in progress', settling: 'Decoding clips', finished: 'Run again' }[phase];
  el('start-text').textContent = needsMic ? (opening ? 'Checking microphone…' : micError ? 'Retry mic & start' : 'Enable mic & start') : startLabel;
  el('phase-text').textContent = { practice: gate ? 'Setup' : 'Practice', countdown: 'Ready', running: 'Live', settling:'Decoding', finished: 'Finished' }[phase];
  const interrupted = phase === 'running' && Boolean(round.interruption);
  el('mic-gate').hidden = !gate && !interrupted;
  if (interrupted) {
    el('mic-gate').dataset.state = 'blocked';
    el('mic-title').textContent = 'Microphone interrupted';
    el('mic-detail').textContent = 'Your selections are saved. The run ends at 60 seconds.';
  }
  if (gate) {
    el('mic-gate').dataset.state = opening ? 'checking' : micError ? 'blocked' : 'required';
    el('mic-title').textContent = opening ? 'Checking microphone' : micError ? 'Microphone unavailable' : 'Microphone required';
    const detail = opening ? 'Allow microphone access if your browser asks.' : micError || 'Enable your mic to start the three-second countdown.';
    if (el('mic-detail').textContent !== detail) el('mic-detail').textContent = detail;
  }
  const canPlay = playable();
  field.dataset.masked = String(!canPlay);
  field.tabIndex = canPlay ? 0 : -1;
  el('veil').hidden = canPlay;
  el('practice-again').disabled = el('retry-clips').disabled = opening;
  updateTargetDescription();
  el('voice-bar').hidden = el('voice-note').hidden = !visible;
  el('audio-setting').hidden = !visible;
  el('tail-setting').hidden = !visible;
  el('voice-note').textContent = options.audioTail ? 'Experimental timing shifts each speech boundary 400 ms after its click.' : 'Say the whole digit while its tile is lit, then click. The next tile appears immediately.';
  el('save-practice-audio').hidden = !visible || !options.saveAudio || phase !== 'practice' || !lastPracticeClip;
  if (!visible) return;
  const control = el('mic-control');
  control.hidden = interrupted || phase === 'settling' || phase === 'finished';
  control.disabled = opening;
  control.textContent = live ? 'Stop mic' : 'Enable practice mic';
  const parts = [opening ? 'Waiting for microphone' : live ? 'Mic live' : micError ? 'Mic unavailable' : gate ? 'Mic required' : 'Mic off'];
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
  lastPracticeClip = null;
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
  if (!owner.timed && options.saveAudio && blob && (!lastPracticeClip || attempt.id >= lastPracticeClip.attempt.id)) {
    lastPracticeClip={attempt,blob,owner};
  }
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
  clearTimeout(practiceIdle);
  if (current) void current.close(finishSubmitted);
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
  practice();
  setFeedback(message);
}

function resetPracticeIdle() {
  clearTimeout(practiceIdle);
  practiceIdle = setTimeout(()=>stopVoice('Practice mic stopped after 60 s without a click.'),60000);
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
    }, request.signal);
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
el('mic-control').addEventListener('click',async()=>{
  if (mic) { stopVoice('Mic stopped.'); return; }
  if (phase === 'practice' && await acquireMic()) practice();
});
el('mode-field').addEventListener('change',event=>{
  micError = '';
  releaseMic();
  options.mode = event.target.value;
  practice();
});
el('save-audio').addEventListener('change',event=>{
  options.saveAudio=event.target.checked;
  try {localStorage.setItem('gridpoint.save-audio',options.saveAudio?'on':'off');} catch {}
  lastPracticeClip=null; voiceStatus();
});
el('audio-tail').addEventListener('change',event=>{
  options.audioTail = event.target.checked;
  practice();
});
el('save-practice-audio').addEventListener('click',async()=>{
  if (!lastPracticeClip || !options.saveAudio) return;
  const {owner,attempt,blob}=lastPracticeClip;
  const startedAt=new Date(Date.parse(owner.startedAt)+attempt.clipStartMs).toISOString();
  const id=lastPracticeClip.recordingId ??= newRecordingId(startedAt);
  const report={format:'gridpoint-1',startedAt,recordingId:id,N:owner.N,
    audioCutDelayMs:owner.audioCutDelayMs,voiceRecognition:voiceRecognition([attempt]),
    settings:{...owner.options,saveAudio:true},attempts:[attempt],Sc:Number(attempt.correct===true),Si:Number(attempt.correct===false),
    t:blob.size>44?(blob.size-44)/32000:0,bps:null,pending:0,ungraded:Number(attempt.status==='ungraded')};
  await saveRecording(report,new Map([[attempt.id,blob]]),'practice',text=>{if(phase==='practice') setFeedback(text);});
});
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

el('growth-field').addEventListener('change', event => {
  options.growthFactor = Number(event.target.value);
  aim.clear();
  updateAim(timeNow());
  schedulePaint();
});
el('start').addEventListener('click', start);
el('practice-again').addEventListener('click', practice);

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
  link.download = 'gridpoint-' + run.startedAt.replace(/[:.]/g, '-') + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
el('download-last').addEventListener('click', () => download(latest));
el('review-last').addEventListener('click',()=>{if(round.recordingId) showRecordings(round.recordingId);});
el('recordings-open').addEventListener('click',()=>{
  if(phase==='practice' && mic) stopVoice('Microphone stopped for playback.');
  el('history').close(); showRecordings();
});

function showHistory() {
  const list = el('history-list');
  list.replaceChildren();
  if (!history.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'Complete a 60-second run to see it here.';
    list.append(empty);
  }
  for (const item of history) {
    const row = document.createElement('div');
    row.className = 'history-row';
    const info = document.createElement('div');
    const title = document.createElement('strong');
    const growth = item.settings.growthFactor ?? (item.settings.expansion ? item.growthFactor : 1);
    const label = growth > 1 ? '+' + Math.round((growth - 1) * 100) + '%' : 'off';
    title.textContent = (item.settings.mode === 'voice' ? 'Voice · ' : 'Click · ') + (item.settings.cursor === 'ring' ? 'ring' : 'arrow') + ' · ' + label;
    const date = document.createElement('small');
    date.textContent = new Date(item.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' · ' + item.Sc + ' correct, ' + item.Si + ' errors';
    const value = document.createElement('span');
    value.className = 'history-score';
    value.textContent = item.bps === null ? 'Incomplete' : item.bps.toFixed(2) + ' bps';
    const button = document.createElement('button');
    button.type = 'button';
    button.title = button.ariaLabel = 'Download run data';
    button.append(el('download-last').firstElementChild.cloneNode(true));
    button.addEventListener('click', () => download(item));
    info.append(title, date);
    row.append(info, value, button);
    list.append(row);
  }
  el('history').showModal();
}
el('history-open').addEventListener('click', showHistory);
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
options.growthFactor = Number(document.querySelector('input[name="growth"]:checked').value);
options.mode = document.querySelector('input[name="experiment"]:checked').value;
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('mode') === 'click') {
  options.mode = 'click';
  document.querySelector('input[name="experiment"][value="click"]').checked = true;
}
initRecordings();
resize();
practice();
