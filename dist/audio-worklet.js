// Indexed PCM blocks make adjacent clips contiguous even if UI messages arrive late.
class GridpointRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blocks = [];
    this.next = null;
    this.cuts = [];
    this.end = 0;
    this.ready = false;
    this.limit = Infinity;
    this.finishing = false;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'begin') {
        for (const cut of this.cuts) this.port.postMessage({ id:cut.id, error:'The microphone session restarted.' });
        this.cuts = [];
        this.next = data.frame;
        this.streaming = data.streaming === true;
        this.origin = data.frame;
        this.packet = 1;
        this.limit = data.limit ?? Infinity;
        this.blocks = this.blocks.filter(b => b.at + b.pcm.length > this.next);
      } else if (data.type === 'cut') {
        this.cuts.push({ id:data.id, frame:Math.min(data.frame,this.limit) });
        this.flush(false);
      } else if (data.type === 'stop' || data.type === 'finish') {
        this.finishing = true;
        if (this.streaming && Number.isFinite(data.until)) this.limit = Math.min(this.limit, data.until);
        this.flush(data.type === 'stop');
      }
    };
  }
  flush(force) {
    if (this.streaming) {
      // 160 ms is five Silero frames and maps to whole samples at 44.1 and 48 kHz.
      while (this.next < Math.min(this.end, this.limit)) {
        const scheduled = this.origin + Math.round(this.packet * sampleRate * .16);
        const boundary = Math.min(scheduled, this.limit, force ? this.end : Infinity);
        if (boundary > this.end) break;
        const pcm = this.take(boundary);
        if (!pcm) { this.port.postMessage({type:'stream-error'}); break; }
        this.port.postMessage({type:'pcm', buffer:pcm.buffer}, [pcm.buffer]);
        this.packet++;
      }
      if (!force && this.finishing && this.next < this.limit) return;
    }
    while (this.cuts.length && (force || this.cuts[0].frame <= this.end)) {
      const { id, frame } = this.cuts.shift();
      const pcm = this.take(frame);
      if (pcm) this.port.postMessage({ id, buffer:pcm.buffer },[pcm.buffer]);
      else this.port.postMessage({ id, error:'Microphone samples were interrupted.' });
    }
    if (this.finishing && !this.cuts.length && !this.stopped) {
      this.stopped = true;
      this.blocks = [];
      this.port.postMessage({ type: 'stopped' });
    }
  }
  take(frame) {
    const start = this.next ?? frame, length = frame - start;
    this.next = frame;
    if (length < 0 || length > 61 * sampleRate) return null;
    const pcm = new Int16Array(length);
    let covered = 0;
    for (const b of this.blocks) {
      const a = Math.max(start,b.at), z = Math.min(frame,b.at+b.pcm.length);
      if (z > a) { pcm.set(b.pcm.subarray(a-b.at,z-b.at),a-start); covered += z-a; }
    }
    this.blocks = this.blocks.filter(b => b.at + b.pcm.length > frame);
    return covered === length ? pcm : null;
  }
  process(inputs) {
    if (this.stopped) return false;
    const channel = inputs[0]?.[0];
    const available = Math.min(channel?.length ?? 0, this.limit - currentFrame);
    if (available > 0) {
      const samples = available === channel.length ? channel : channel.subarray(0, available);
      const pcm = Int16Array.from(samples, x => x < 0 ? Math.max(-1,x)*32768 : Math.min(1,x)*32767);
      this.blocks.push({ at: currentFrame, pcm });
      this.end = currentFrame + pcm.length;
      if (this.next === null && this.blocks.length > 12) this.blocks.shift();
      if (this.next !== null && this.blocks.length && this.end - this.blocks[0].at > 62 * sampleRate) {
        // A practice microphone left idle cannot grow memory without bound.
        this.blocks = this.blocks.filter(b => b.at >= this.end - 61 * sampleRate);
      }
      if (!this.ready) { this.ready = true; this.port.postMessage({ type: 'ready' }); }
      this.flush(false);
    }
    return !this.stopped;
  }
}
registerProcessor('gridpoint-recorder', GridpointRecorder);
