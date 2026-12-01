import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
let instance = 0;

class Control {
  dataset = {};
  listeners = new Map();
  attributes = new Map();
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  send(type, extra = {}) { return this.listeners.get(type)?.({target:this, ...extra}); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  append(child) { child.parentElement = this; }
  prepend(child) { child.parentElement = this; }
  replaceChildren() {}
  getBoundingClientRect() { return {width:0, height:0}; }
  getContext() { return {}; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.send('close'); }
}

// Drive the shipped start button, game clock and recorder with a controllable input device.
async function loadGame(t, completeGuide = true) {
  const controls = new Map(Array.from(html.matchAll(/ id="([^"]+)"/g), m => [m[1], new Control()]));
  const el = id => controls.get(id);
  el('gate-actions').append(el('start'));
  const body = new Control();
  const document = Object.assign(new Control(), {
    body, getElementById:el, querySelectorAll:() => [],
    querySelector:selector => ({value: selector.includes('experiment') ? 'voice' : selector.includes('growth') ? '1.6' : 'ring'})
  });
  let now = 0, interval, port, currentContext;
  const requests = [], messages = [], timeouts = new Map();
  class Context {
    state = 'running';
    sampleRate = 16000;
    audioWorklet = {addModule:async () => {}};
    constructor() { currentContext = this; }
    get currentTime() { return now / 1000; }
    async resume() {}
    async close() { this.state = 'closed'; }
    createGain() { return {gain:{}, connect() {}}; }
    createMediaStreamSource() { return {connect:node => node}; }
  }
  class Worklet {
    constructor() {
      const listeners = new Set();
      this.port = port = {
        postMessage(data) {
          messages.push(data);
          if (data.type === 'stop' || data.type === 'finish')
            queueMicrotask(() => { for (const fn of listeners) fn({data:{type:'stopped'}}); });
        },
        addEventListener:(_,fn) => listeners.add(fn), removeEventListener:(_,fn) => listeners.delete(fn), close() {}
      };
    }
    connect(node) { return node; }
    disconnect() {}
  }
  class PauseWorker {
    constructor() { queueMicrotask(() => this.onmessage({data:{type:'ready'}})); }
    postMessage(data) {
      if (data.type === 'finish') queueMicrotask(() => this.onmessage({data:{type:'done'}}));
    }
    terminate() {}
  }
  const globals = {
    Worker:PauseWorker,
    document, window:Object.assign(new Control(),{AudioContext:Context}), AudioWorkletNode:Worklet,
    navigator:{mediaDevices:{getUserMedia:() => new Promise((resolve,reject) => requests.push({resolve,reject}))}},
    fetch:async () => ({ok:true,json:async () => ({configured:true})}),
    localStorage:{getItem:key => key === 'gridpoint.save-audio' ? 'off' : null, setItem() {}},
    performance:{now:() => now}, matchMedia:() => ({matches:false}),
    requestAnimationFrame:() => 1, ResizeObserver:class { observe() {} }, innerWidth:800, innerHeight:600,
    setInterval:fn => { interval = fn; return 1; }, clearInterval:() => { interval = undefined; },
    setTimeout:(fn,delay) => { timeouts.set(fn,delay); return fn; }, clearTimeout:id => timeouts.delete(id)
  };
  for (const [key,value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(() => original ? Object.defineProperty(globalThis,key,original) : delete globalThis[key]);
  }
  await import('../dist/game.js?mic-start-test=' + ++instance);
  if (completeGuide) {
    for (let i = 0; i < 3; i++) el('guide-next').send('click');
  }
  return {
    el, body, requests, messages, get context() { return currentContext; },
    start:() => el('start').send('click'),
    practice:() => el('practice-start').send('click'),
    leave:() => globals.window.send('pagehide'),
    advance(ms) { now += ms; interval?.(); },
    timeout(ms) { for (const [fn,delay] of [...timeouts]) if (delay === ms) fn(); },
    frames() { port.onmessage({data:{type:'ready'}}); },
    async grant(overrides = {}) {
      const track = {readyState:'live', enabled:true, muted:false, stop() { this.readyState = 'ended'; }, ...overrides};
      requests.at(-1).resolve({getAudioTracks:() => [track],getTracks:() => [track]});
      await flush();
      return track;
    }
  };
}

function assertWaiting(app) {
  assert.equal(app.body.dataset.phase,'setup');
  assert.equal(app.el('mic-gate').hidden,false);
  assert.equal(app.el('countdown').hidden,true);
  assert.equal(app.el('target-desc').textContent,'');
  assert.equal(app.el('mic-control').hidden,true);
  assert.equal(app.el('field').dataset.masked,'true');
  assert.equal(app.el('time-left').textContent,'1:00');
}

test('all three guide cards precede every first start, including direct scored play', async t => {
  const app = await loadGame(t,false);
  const {el} = app;
  assert.equal(el('help').open,true);
  assert.equal(el('guide-close').hidden,true);
  assert.equal(el('mic-gate').hidden,true);
  for (const id of ['start','practice-start','result-start']) {
    assert.equal(el(id).disabled,true);
    await el(id).send('click');
  }
  let prevented = false;
  el('help').send('cancel',{preventDefault:() => { prevented = true; }});
  assert.equal(prevented,true);
  el('guide-next').send('click');
  assert.equal(el('guide-zero').hidden,false);
  el('guide-back').send('click');
  assert.equal(el('guide-find').hidden,false);
  el('guide-next').send('click');
  el('guide-next').send('click');
  assert.equal(el('guide-repeat').hidden,false);
  await app.practice();
  assert.equal(el('mic-gate').hidden,true);
  assert.equal(app.requests.length,0);
  el('guide-next').send('click');
  assert.equal(el('help').open,false);
  assertWaiting(app);
  assert.equal(el('start').disabled,false);
  el('help-open').send('click');
  assert.equal(el('guide-close').hidden,false);
  await app.start();
  assert.equal(app.requests.length,0);
  el('guide-close').send('click');
  assert.equal(el('start').disabled,false);
});

test('voice start waits for browser permission, capture frames and a live track, then runs the full countdown', async t => {
  const app = await loadGame(t);
  assertWaiting(app);
  const started = app.start();
  await app.start();
  assert.equal(app.requests.length,1);
  app.advance(9000);
  assertWaiting(app);
  assert.equal(app.el('start').disabled,true);
  const track = await app.grant({muted:true});
  app.frames();
  await flush();
  assertWaiting(app);
  track.muted = false;
  track.onunmute();
  await started;
  assert.equal(app.body.dataset.phase,'countdown');
  assert.equal(app.el('count').textContent,'3');
  app.advance(2999);
  assert.equal(app.body.dataset.phase,'countdown');
  assert.equal(app.messages.length,0);
  app.advance(1);
  assert.equal(app.body.dataset.phase,'running');
  assert.match(app.el('target-desc').textContent,/row \d+, column \d+\. Digit \d\./);
  assert.equal(app.el('mic-control').hidden,false);
  assert.equal(app.messages[0].type,'begin');
  app.advance(1000);
  assert.equal(app.el('time-left').textContent,'0:59');
  track.muted = true;
  track.onmute();
  assert.equal(app.body.dataset.phase,'running');
  assert.equal(app.el('field').dataset.masked,'true');
  assert.equal(app.el('mic-title').textContent,'Microphone interrupted');
  app.advance(59000);
  assert.equal(app.body.dataset.phase,'finished');
  assert.match(app.el('result-note').textContent,/1.0 s/);
});

test('permission denial and a recorder without frames keep the timer idle and allow a clean retry', async t => {
  const app = await loadGame(t);
  const denied = app.start();
  app.requests[0].reject(new DOMException('blocked','NotAllowedError'));
  await denied;
  assertWaiting(app);
  assert.match(app.el('mic-detail').textContent,/site settings/);
  assert.equal(app.el('practice-start').disabled,false);
  const silentDevice = app.start();
  const stalled = await app.grant();
  app.timeout(3500);
  await silentDevice;
  assertWaiting(app);
  assert.equal(stalled.readyState,'ended');
  const retry = app.start();
  const track = await app.grant();
  app.frames();
  await retry;
  assert.equal(app.body.dataset.phase,'countdown');
  track.enabled = false; // A disabled track need not deliver a mute event.
  app.advance(3000);
  assertWaiting(app);
  assert.equal(app.messages.length,0);
});

test('leaving during a permission prompt releases a late microphone grant', async t => {
  const app = await loadGame(t);
  const pending = app.practice();
  app.leave();
  const track = await app.grant();
  await pending;
  assert.equal(track.readyState,'ended');
  assertWaiting(app);
});

test('practice and evaluation each require a live mic and have independent 60-second clocks', async t => {
  const app = await loadGame(t);
  const practice = app.practice();
  await app.start();
  assert.equal(app.requests.length,1);
  const practiceTrack = await app.grant();
  app.frames();
  await practice;
  app.advance(3000);
  assert.equal(app.el('metric-label').textContent,'Practice bit rate');
  app.advance(59999);
  assert.equal(app.body.dataset.phase,'running');
  app.advance(1);
  assert.equal(app.body.dataset.phase,'finished');
  assert.equal(app.el('result-title').textContent,'Practice complete');
  assert.equal(app.el('result-start').hidden,false);
  assert.equal(app.messages.filter(m => m.type === 'begin')[0].streaming,true);
  await flush();
  assert.equal(practiceTrack.readyState,'ended');

  const denied = app.el('result-start').send('click');
  app.requests.at(-1).reject(new DOMException('blocked','NotAllowedError'));
  await denied;
  assert.equal(app.body.dataset.phase,'finished');
  assert.match(app.el('restart-status').textContent,/site settings/);

  const scored = app.el('result-start').send('click');
  assert.equal(app.requests.length,3);
  const scoredTrack = await app.grant();
  app.frames();
  await scored;
  assert.equal(app.el('restart-status').textContent,'');
  app.advance(3000);
  assert.equal(app.el('metric-label').textContent,'Live bit rate');
  assert.equal(app.el('time-left').textContent,'1:00');
  assert.equal(app.el('correct').textContent,0);
  assert.equal(app.el('errors').textContent,0);
  app.advance(60000);
  assert.equal(app.el('result-title').textContent,'Scored run complete');
  assert.equal(app.messages.filter(m => m.type === 'begin')[1].streaming,true);
  await flush();
  assert.equal(scoredTrack.readyState,'ended');
  assert.equal(app.el('result-start').hidden,true);
});

test('an interrupted audio context cancels the countdown even while the track is still live', async t => {
  const app = await loadGame(t);
  const starting = app.start();
  await app.grant();
  app.frames();
  await starting;
  app.context.state = 'suspended';
  app.context.onstatechange();
  app.advance(3000);
  assertWaiting(app);
  assert.match(app.el('mic-detail').textContent,/interrupted/);
  assert.equal(app.messages.length,0);
});
