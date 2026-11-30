// A regular, playable PCM WAV. A trailing RIFF chunk carries the score and
// sample-accurate boundaries so a single download also works for diagnosis.
export const MAX_RECORDING_BYTES = 16 * 1024 * 1024;
export const recordingIdPattern = /^[0-9]{13}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function newRecordingId(startedAt) {
  const reverseTime = String(9999999999999 - Date.parse(startedAt)).padStart(13, '0');
  return reverseTime + '-' + crypto.randomUUID();
}
function waveHeader(pcmBytes, extraBytes = 0) {
  const bytes = new Uint8Array(44), h = new DataView(bytes.buffer);
  h.setUint32(0, 0x52494646); h.setUint32(4, 36 + pcmBytes + extraBytes, true);
  h.setUint32(8, 0x57415645); h.setUint32(12, 0x666d7420); h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, 16000, true);
  h.setUint32(28, 32000, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true);
  h.setUint32(36, 0x64617461); h.setUint32(40, pcmBytes, true);
  return bytes;
}
export function makeRecording(report, blobs, kind = 'timed') {
  const clips = [], parts = [];
  let frames = 0;
  for (const attempt of report.attempts) {
    const wav = blobs.get(attempt.id);
    if (!wav) continue;
    const count = (wav.size - 44) / 2;
    if (!Number.isInteger(count) || count < 1) throw Error('Invalid captured WAV.');
    clips.push({ attempt: attempt.id + 1, startFrame: frames, frames: count });
    parts.push(wav.slice(44));
    frames += count;
  }
  const manifest = { format: 'gridpoint-audio-1', kind, sampleRate: 16000, clips, report };
  const meta = new TextEncoder().encode(JSON.stringify(manifest));
  const chunk = new Uint8Array(8 + meta.length + (meta.length % 2));
  const h = new DataView(chunk.buffer);
  h.setUint32(0, 0x67706d64); // gpmd
  h.setUint32(4, meta.length, true);
  chunk.set(meta, 8);
  return new Blob([waveHeader(frames * 2, chunk.length), ...parts, chunk], { type: 'audio/wav' });
}
export function unpackRecording(bytes) {
  const invalid = () => { throw Error('Invalid GridSpeak recording.'); };
  if (bytes.length < 52 || bytes.length > MAX_RECORDING_BYTES) invalid();
  const h = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pcmBytes = h.getUint32(40, true), offset = 44 + pcmBytes;
  if (pcmBytes % 2 || offset + 8 > bytes.length) invalid();
  const header = waveHeader(pcmBytes, bytes.length - offset);
  if (!header.every((n, i) => n === bytes[i]) || h.getUint32(offset) !== 0x67706d64) invalid();
  const length = h.getUint32(offset + 4, true);
  if (offset + 8 + length + length % 2 !== bytes.length) invalid();
  const m = JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + length)));
  const r = m.report;
  if (m.format !== 'gridpoint-audio-1' || m.sampleRate !== 16000 || !['timed','practice'].includes(m.kind) ||
      r?.settings?.mode !== 'voice' || r.settings.saveAudio !== true || !recordingIdPattern.test(r.recordingId) ||
      !Number.isFinite(Date.parse(r.startedAt)) || !Array.isArray(r.attempts) || !Array.isArray(m.clips)) invalid();
  const ids = new Set(r.attempts.map(a => a.id + 1));
  if (ids.size !== r.attempts.length) invalid();
  let frame = 0, previous = 0;
  for (const c of m.clips) {
    if (!Number.isInteger(c.attempt) || c.attempt <= previous || !ids.has(c.attempt) || c.startFrame !== frame ||
        !Number.isSafeInteger(c.frames) || c.frames < 1) invalid();
    previous = c.attempt;
    frame += c.frames;
  }
  if (2 * frame !== pcmBytes || frame > 16000 * 62) invalid();
  return m;
}
export function recordingClip(bytes, clip) {
  const start = 44 + clip.startFrame * 2;
  return new Blob([waveHeader(clip.frames * 2), bytes.subarray(start, start + clip.frames * 2)], { type: 'audio/wav' });
}
