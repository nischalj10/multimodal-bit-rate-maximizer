// Box-average to 16 kHz with the same quantization for both clipping algorithms.
export function pcm16k(pcm, fromRate) {
  if (fromRate === 16000) return pcm;
  const length = Math.round(pcm.length * 16000 / fromRate);
  const out = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const begin = Math.floor(i * fromRate / 16000);
    const end = Math.min(pcm.length, Math.max(begin + 1, Math.floor((i + 1) * fromRate / 16000)));
    let sum = 0;
    for (let j = begin; j < end; j++) sum += pcm[j];
    out[i] = end > begin ? Math.round(sum / (end - begin)) : 0;
  }
  return out;
}
