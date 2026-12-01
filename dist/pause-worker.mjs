import * as ort from './vad/v1/ort.wasm.min.mjs';
import { pcm16k } from './pcm.mjs';
import { PauseCuts } from './pause-cuts.mjs';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./vad/v1/', import.meta.url).href;
const session = await ort.InferenceSession.create(new URL('./vad/v1/silero_vad.onnx', import.meta.url).href, {executionProviders:['wasm']});
const rate = new ort.Tensor('int64', BigInt64Array.of(16000n), []);
let state = new ort.Tensor('float32', new Float32Array(256), [2,1,128]);
const context = new Float32Array(64);
const probabilities = [];
let cuts, nativeRate, samples, captured = 0, processed = 0;

async function analyze(final) {
  while (processed + 512 <= captured || (final && processed < captured)) {
    const frame = new Float32Array(576);
    frame.set(context);
    const count = Math.min(512, captured - processed);
    for (let i = 0; i < count; i++) frame[i + 64] = samples[processed+i] / 32768;
    const input = new ort.Tensor('float32', frame, [1,576]);
    const {output, stateN} = await session.run({input, state, sr:rate});
    probabilities.push(output.data[0]);
    input.dispose(); output.dispose(); state.dispose();
    state = stateN; context.set(frame.subarray(512)); processed += 512;
  }
}
function emit(clip) {
  const pcm = samples.slice(clip.startFrame, clip.endFrame);
  self.postMessage({type:'clip', ...clip, buffer:pcm.buffer}, [pcm.buffer]);
}
async function handle(data) {
  if (data.type === 'begin') {
    nativeRate = data.rate;
    cuts = new PauseCuts(data.duration);
    samples = new Int16Array(Math.ceil(data.duration * 16));
  } else if (data.type === 'click') {
    cuts.submit(data.id, data.atMs);
  } else if (data.type === 'pcm') {
    const next = pcm16k(new Int16Array(data.buffer), nativeRate);
    const count = Math.min(next.length, samples.length - captured);
    samples.set(next.subarray(0,count), captured); captured += count;
    await analyze(false);
  } else if (data.type === 'finish') {
    await analyze(true);
    cuts.drain(probabilities, captured, true, emit);
    self.postMessage({type:'done'});
    return;
  }
  cuts.drain(probabilities, captured, false, emit);
}
let queue = Promise.resolve(), failed = false;
self.onmessage = ({data}) => {
  queue = queue.then(() => failed ? undefined : handle(data)).catch(() => {
    failed = true; self.postMessage({type:'failed'});
  });
};
self.postMessage({type:'ready'});
