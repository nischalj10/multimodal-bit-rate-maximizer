import { openPauseCutter } from './pause-client.mjs';
import { pcm16k } from './pcm.mjs';

export function toWave(pcm, fromRate) {
  const rate = 16000;
  const samples = pcm16k(pcm, fromRate);
  const length = Math.max(1, samples.length);
  const bytes = new ArrayBuffer(44 + length * 2), view = new DataView(bytes);
  const tag = (at, s) => Array.from(s).forEach((c,i) => view.setUint8(at+i,c.charCodeAt(0)));
  tag(0,'RIFF'); view.setUint32(4,bytes.byteLength-8,true); tag(8,'WAVE'); tag(12,'fmt ');
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate*2,true); view.setUint16(32,2,true);
  view.setUint16(34,16,true); tag(36,'data'); view.setUint32(40,length*2,true);
  for (let i=0;i<samples.length;i++) view.setInt16(44+i*2,samples[i],true);
  return new Blob([bytes], { type: 'audio/wav' });
}

export async function openMicrophone(onLost, signal, algorithm = 'fixed400') {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context || !navigator.mediaDevices?.getUserMedia) throw Error('Open the HTTPS game in a browser with microphone access.');
  const ctx = new Context({ latencyHint:'interactive' });
  let stream, track, node, startFrame, stopped = false, nextId = 0;
  let receivedFrames = false, rejectOpening, readyTimer;
  const pending = new Map();
  let cutter, sessionDuration;
  const isLive = () => Boolean(!stopped && (!cutter || cutter.isOpen()) && receivedFrames && track?.readyState === 'live' &&
    track.enabled && !track.muted && ctx.state === 'running');
  const cancelled = () => Error('Microphone setup was cancelled.');
  const cancel = () => { rejectOpening?.(cancelled()); void close(); };
  const close = async (finishSubmitted = false, stopMs = sessionDuration) => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener('abort',cancel);
    clearTimeout(readyTimer);
    ctx.onstatechange = null;
    if (node) node.onprocessorerror = null;
    const tracks = stream?.getTracks() ?? [];
    for (const track of tracks) {
      track.onended = track.onmute = track.onunmute = null;
      if (!finishSubmitted) track.stop();
    }
    if (node && (pending.size || (cutter && startFrame !== undefined && finishSubmitted))) {
      // A normal finish can arrive one render block before the final cut.
      // The worklet's session frame limit still applies while it drains.
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          node.port.removeEventListener('message',onMessage);
          resolve();
        };
        const onMessage = e => { if (e.data.type === 'stopped') done(); };
        const timer = setTimeout(() => {
          cutter?.close(Error('The last microphone frames did not arrive.'));
          done();
        }, 750);
        node.port.addEventListener('message',onMessage);
        const until = startFrame + Math.round(stopMs * ctx.sampleRate / 1000);
        // On device loss, drain the frames already captured. A normal round waits for the deadline.
        const interrupted = cutter && (ctx.state !== 'running' || stopMs < sessionDuration || track?.readyState !== 'live' || track?.muted);
        node.port.postMessage({type:finishSubmitted && !interrupted ? 'finish' : 'stop', until});
      });
    }
    if (finishSubmitted) for (const track of tracks) track.stop();
    for (const req of pending.values()) req.fail(Error('Microphone closed before the clip was captured.'));
    pending.clear();
    if (node) { node.port.close(); node.disconnect(); }
    if (ctx.state !== 'closed') await ctx.close().catch(()=>{});
    if (cutter && finishSubmitted && startFrame !== undefined) await cutter.finish();
    else cutter?.close();
  };
  try {
    if (signal?.aborted) throw cancelled();
    signal?.addEventListener('abort',cancel,{once:true});
    // Start both browser requests inside the player's button gesture.
    void ctx.resume().catch(() => {});
    const config = fetch('./api/voice/status',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);
    stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
    if (stopped) {
      for (const lateTrack of stream.getTracks()) lateTrack.stop();
      throw cancelled();
    }
    track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== 'live' || !track.enabled) throw Error('No active microphone. Select a connected input and retry.');
    if (!(await config)?.configured) throw Error('The voice decoder is unavailable. Retry or choose Click only.');
    if (stopped) throw cancelled();
    if (ctx.state !== 'running') void ctx.resume().catch(() => {});
    if (algorithm === 'pause') {
      cutter = openPauseCutter(message => { if (startFrame !== undefined && !stopped) onLost(message); });
      await cutter.ready;
      if (stopped) throw cancelled();
    }
    await ctx.audioWorklet.addModule('./audio-worklet.js?v=6');
    if (stopped) throw cancelled();
    node = new AudioWorkletNode(ctx,'gridpoint-recorder',{channelCount:1,channelCountMode:'explicit',numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
    const ready = new Promise((resolve,reject) => {
      rejectOpening = reject;
      const check = () => { if (isLive()) resolve(); };
      readyTimer = setTimeout(()=>reject(Error('No live audio input. Unmute or select a microphone, then retry.')),3500);
      track.onunmute = ctx.onstatechange = check;
      track.onended = () => reject(Error('Microphone disconnected. Reconnect it and retry.'));
      node.onprocessorerror = () => reject(Error('Audio capture failed. Retry the microphone.'));
      node.port.onmessage = ({data}) => {
        if (data.type === 'ready') { receivedFrames = true; check(); return; }
        if (data.type === 'pcm') { cutter?.write(data.buffer); return; }
        if (data.type === 'stream-error') { cutter?.close(Error('Microphone samples were interrupted.')); if (!stopped) onLost('Audio capture was interrupted.'); return; }
        const req = pending.get(data.id);
        if (!req) return;
        pending.delete(data.id);
        if (data.error) req.fail(Error(data.error)); else req.done(toWave(new Int16Array(data.buffer),ctx.sampleRate));
      };
    });
    const silent = ctx.createGain();
    silent.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(node).connect(silent).connect(ctx.destination);
    await ready;
    clearTimeout(readyTimer);
    rejectOpening = null;
    if (!isLive()) throw Error('Microphone is inactive. Check your input and retry.');
    track.onunmute = null;
    track.onended = () => onLost('Microphone disconnected. Reconnect it and retry.');
    track.onmute = () => { if (track.muted) onLost('Microphone muted. Unmute it and retry.'); };
    node.onprocessorerror = () => onLost('Audio capture stopped. Retry the microphone.');
    ctx.onstatechange = () => { if (ctx.state !== 'running') onLost('Audio input was interrupted. Retry the microphone.'); };
    const frame = () => Math.round(ctx.currentTime * ctx.sampleRate);
    return {
      isLive,
      begin(durationMs) {
        sessionDuration = durationMs;
        startFrame = frame();
        cutter?.begin(durationMs,ctx.sampleRate);
        const limit = durationMs === undefined ? Infinity : startFrame + Math.round(durationMs * ctx.sampleRate / 1000);
        node.port.postMessage({type:'begin',frame:startFrame,limit,streaming:Boolean(cutter)});
      },
      async cutForClick(atMs) {
        const data = await cutter.click(atMs);
        return {startMs:data.startFrame / 16, endMs:data.endFrame / 16, reason:data.reason,
          blob:data.endFrame > data.startFrame ? toWave(new Int16Array(data.buffer),16000) : null};
      },
      cut(endMs) {
        if (stopped) return Promise.reject(Error('Microphone is off.'));
        if (startFrame === undefined) return Promise.reject(Error('The microphone session has not started.'));
        const boundary = endMs === undefined ? frame() : startFrame + Math.round(endMs * ctx.sampleRate / 1000);
        const id = ++nextId;
        return new Promise((resolve,reject) => {
          const timer = setTimeout(()=>{ pending.delete(id); reject(Error('Audio capture timed out.')); },3000);
          pending.set(id,{ done: blob=>{clearTimeout(timer);resolve(blob);}, fail:e=>{clearTimeout(timer);reject(e);} });
          node.port.postMessage({type:'cut',frame:boundary,id});
        });
      },
      close
    };
  } catch(e) {
    await close();
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') throw Error('Allow microphone access in your browser’s site settings, then retry.');
    if (e.name === 'NotFoundError') throw Error('No microphone found. Connect one and retry.');
    if (e.name === 'NotReadableError') throw Error('Couldn’t open the microphone. Check the selected input and retry.');
    throw e;
  }
}

export class DecoderQueue {
  constructor(concurrency = 4) {
    this.concurrency = concurrency;
    this.active = 0;
    this.jobs = [];
    this.abort = new AbortController();
  }
  decode(blob) {
    return new Promise((resolve,reject) => {
      if (this.abort.signal.aborted) { reject(Error('Session ended.')); return; }
      this.jobs.push({blob,resolve,reject});
      this.pump();
    });
  }
  pump() {
    while (this.active < this.concurrency && this.jobs.length) {
      const job = this.jobs.shift();
      this.active++;
      this.request(job.blob).then(job.resolve,job.reject).finally(()=>{this.active--;this.pump();});
    }
  }
  async request(blob) {
    let lastError;
    for (let i=0;i<2;i++) {
      if (this.abort.signal.aborted) throw Error('Session ended.');
      const controller = new AbortController();
      const stop = () => controller.abort();
      this.abort.signal.addEventListener('abort',stop,{once:true});
      const timer = setTimeout(stop,16000);
      try {
        const r = await fetch('./api/voice/decode?vocabulary=digits',{method:'POST',headers:{'Content-Type':'audio/wav'},body:blob,signal:controller.signal,cache:'no-store'});
        const data = await r.json().catch(()=>({}));
        if (r.ok && typeof data.symbol === 'string' && /^[0-9]$/.test(data.symbol) &&
            data.probabilities && Object.keys(data.probabilities).length === 10 && typeof data.audioActive === 'boolean' &&
            typeof data.hasSpokenDigit === 'boolean') return data;
        lastError = Error(data.error || 'Decoder unavailable.');
        if (data.retryable === false || (r.status < 500 && r.status !== 429)) break;
      } catch(e) { lastError = e; }
      finally { clearTimeout(timer); this.abort.signal.removeEventListener('abort',stop); }
      if (i === 0 && !this.abort.signal.aborted) await new Promise(resolve=>setTimeout(resolve,800));
    }
    throw lastError || Error('Decoder unavailable.');
  }
  cancel() {
    this.abort.abort();
    for (const job of this.jobs.splice(0)) job.reject(Error('Session ended.'));
  }
}
