import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DURATION, Round, SYMBOLS } from '../dist/engine.mjs';
import { openMicrophone } from '../dist/voice.mjs';

test('the legacy fixed cutter captures contiguous samples 400 ms after each click and drains precisely to the session deadline', async t => {
  const rate = 16000;
  let frames = 0, device, Processor;
  const track = { readyState:'live', enabled:true, muted:false, stopped:false, stop() { this.stopped = true; this.readyState = 'ended'; } };
  const worklet = {
    currentFrame:0, sampleRate:rate,
    registerProcessor(name, klass) { Processor = klass; },
    AudioWorkletProcessor:class {
      constructor() { this.port = {postMessage:data => device.reply(data)}; }
    }
  };
  runInNewContext(readFileSync(new URL('../dist/audio-worklet.js',import.meta.url),'utf8'), worklet);
  // Negative signed samples are exactly representable through both PCM conversions.
  const sampleAt = index => -(index%32000 + 1);
  function feedTo(end) {
    while (frames < end) {
      const count = Math.min(128,end-frames);
      const signal = Float32Array.from({length:count},(_, i) => sampleAt(frames+i)/32768);
      worklet.currentFrame = frames;
      device.processor.process([[signal]]);
      frames += count;
    }
  }
  class Node {
    constructor() {
      device = this;
      this.listeners = new Set();
      this.port = {
        postMessage:data => this.processor.port.onmessage({data}), close() {},
        addEventListener:(_, fn) => this.listeners.add(fn),
        removeEventListener:(_, fn) => this.listeners.delete(fn)
      };
      this.processor = new Processor();
      setImmediate(() => feedTo(137));
    }
    reply(data) {
      this.port.onmessage?.({data});
      for (const fn of this.listeners) fn({data});
    }
    connect(other) { return other; }
    disconnect() {}
  }
  class Context {
    state = 'running';
    sampleRate = rate;
    audioWorklet = {addModule: async () => {}};
    get currentTime() { return frames/rate; }
    async resume() {}
    async close() { this.state = 'closed'; }
    createGain() { return {gain:{},connect() {}}; }
    createMediaStreamSource() { return {connect:other => other}; }
  }
  for (const [key,value] of Object.entries({
    window:{AudioContext:Context}, AudioWorkletNode:Node,
    navigator:{mediaDevices:{getUserMedia:async () => ({getTracks:() => [track],getAudioTracks:() => [track]})}},
    fetch:async () => Response.json({configured:true})
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(() => original ? Object.defineProperty(globalThis,key,original) : delete globalThis[key]);
  }
  const mic = await openMicrophone(() => assert.fail('Unexpected disconnect'), undefined, 'fixed400');
  assert.equal(mic.isLive(),true);
  const origin = frames;
  mic.begin(DURATION);
  let draw = 0;
  const round = new Round(true,0,{mode:'voice',audioCutAlgorithm:'fixed400'},() => SYMBOLS.length * draw++);
  const click = at => {
    feedTo(origin + at*rate/1000);
    const attempt = round.commitVoice(round.target,null,'mouse',false,at);
    assert.equal(round.target,attempt.targetCell+1);
    return mic.cut(attempt.clipEndMs);
  };
  const first = click(100);
  const second = click(200);
  assert.equal(device.processor.cuts.length,2);
  feedTo(origin+500*16-1);
  assert.equal(device.processor.cuts.length,2);
  feedTo(origin+500*16);
  assert.equal(device.processor.cuts.length,1);
  feedTo(origin+600*16);
  assert.equal(device.processor.cuts.length,0);
  async function verify(blob, start, end) {
    const wav = Buffer.from(await (await blob).arrayBuffer());
    assert.equal(wav.readUInt32LE(40), (end-start)*2);
    for (let i=start; i<end; i++) assert.equal(wav.readInt16LE(44+(i-start)*2),sampleAt(origin+i));
  }
  await verify(first,0,500*16);
  await verify(second,500*16,600*16);
  const last = click(DURATION-12);
  feedTo(origin+DURATION*16-19);
  const done = mic.close(true);
  assert.equal(mic.isLive(),false);
  assert.equal(track.stopped,false);
  // The final hardware block also contains 109 samples beyond the deadline.
  feedTo(origin+DURATION*16+109);
  await verify(last,600*16,DURATION*16);
  await done;
  assert.equal(device.processor.end,origin+DURATION*16);
  assert.equal(track.stopped,true);
});
