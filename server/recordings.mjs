import { MAX_RECORDING_BYTES, recordingIdPattern, recordingClip, unpackRecording } from '../dist/recording-file.mjs';
import { base64, json } from './decision.mjs';

const prefix = 'voice-runs/v1/';
const recKey = id => prefix + id + '.wav';
const audioHeaders = { 'content-type': 'audio/wav', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };

function mayReview(request, env) {
  if (env.LOCAL_RECORDING_ACCESS === true) return true;
  const email = request.headers.get('oai-authenticated-user-email');
  if (email) return Boolean(env.GRIDPOINT_RECORDING_OWNER && email.toLowerCase() === env.GRIDPOINT_RECORDING_OWNER.toLowerCase());
  const proof = request.headers.get('x-gridpoint-private-review');
  return Boolean(proof && env.GRIDPOINT_REVIEW_PROOF && proof === env.GRIDPOINT_REVIEW_PROOF);
}
export function recordingSummary(m) {
  return { id: m.report.recordingId, kind: m.kind, startedAt: m.report.startedAt,
    audioCutAlgorithm: m.report.audioCutAlgorithm ?? (m.report.audioCutDelayMs === 400 ? 'fixed400' : 'legacy'), clips: m.clips.length,
    attempts: m.report.attempts.length, pending: m.report.pending ?? 0, ungraded: m.report.ungraded ?? 0, bps: m.report.bps ?? null };
}
async function listRecordings(bucket, cursor) {
  const page = await bucket.list({ prefix, limit: 50, include: ['customMetadata'], ...(cursor ? {cursor} : {}) });
  return { runs: page.objects.map(o => JSON.parse(o.customMetadata.summary)), nextCursor: page.truncated ? page.cursor : null };
}
async function loadRecording(bucket, id) {
  if (!recordingIdPattern.test(id)) return null;
  const obj = await bucket.get(recKey(id));
  if (!obj) return null;
  const bytes = new Uint8Array(await obj.arrayBuffer());
  return { bytes, manifest: unpackRecording(bytes) };
}
async function putRecording(request, bucket, id, kv = null) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'audio/wav') return json({error:'Expected a GridSpeak WAV.'},415);
  if (Number(request.headers.get('content-length')) > MAX_RECORDING_BYTES) return json({error:'Recording too large.'},413);
  const reader = request.body?.getReader();
  if (!reader) return json({error:'No audio was submitted.'},400);
  const chunks = [];
  let size = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RECORDING_BYTES) { await reader.cancel(); return json({error:'Recording too large.'},413); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.byteLength; }
  let m;
  try { m = unpackRecording(bytes); } catch { return json({error:'The WAV or its embedded run data is invalid.'},400); }
  if (m.report.recordingId !== id || !m.clips.length) return json({error:'Recording ID or clip list is invalid.'},400);
  const info = recordingSummary(m), key = recKey(id);
  if (kv) {
    if (m.report.N !== 12250 || m.report.t !== 60 || !Number.isSafeInteger(info.pending) || info.pending < 0 ||
        !Number.isSafeInteger(info.ungraded) || info.ungraded < 0 || info.pending + info.ungraded > info.attempts)
      return json({error:'Invalid session results.'},400);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    const hash = Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
    const archiveKey = 'voice-runs/v1/' + id + '/' + hash + '.wav';
    await kv.put(archiveKey,bytes,{metadata:{...info,N:m.report.N,Sc:m.report.Sc,Si:m.report.Si}});
    return json({saved:true},201);
  }
  const existing = await bucket.head(key);
  if (existing) {
    const old = JSON.parse(existing.customMetadata.summary);
    if (old.startedAt !== info.startedAt || old.attempts !== info.attempts || old.clips !== info.clips) return json({error:'Recording ID is already in use.'},409);
    // A later retry may add missing decoder decisions. An older upload cannot erase them.
    if (old.pending < info.pending || (old.pending === info.pending && old.ungraded <= info.ungraded)) return json(old);
  }
  const onlyIf = new Headers(existing ? {'if-match': existing.httpEtag} : {'if-none-match': '*'});
  const stored = await bucket.put(key, bytes, { onlyIf, customMetadata: { summary: JSON.stringify(info) }, httpMetadata: {contentType:'audio/wav'} });
  return stored ? json(info, existing ? 200 : 201) : json({error:'A concurrent save is finishing. Retry the upload.'},409);
}
export async function recordingAPI(request, env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/session-audio/')) {
    const id = url.pathname.slice('/api/session-audio/'.length);
    if (request.method !== 'POST' || !recordingIdPattern.test(id)) return new Response(null,{status:404});
    if (request.headers.get('origin') !== url.origin) return json({error:'Submit audio from the game.'},403);
    if (env.PUBLIC_GAME === '1') {
      if (!env.SESSION_AUDIO) return json({error:'Recording storage is unavailable.'},503);
      if (env.ARCHIVE_LIMIT && !(await env.ARCHIVE_LIMIT.limit({key:request.headers.get('cf-connecting-ip') || 'unknown'})).success)
        return json({error:'Too many uploads. Retry shortly.'},429);
      return putRecording(request,null,id,env.SESSION_AUDIO);
    }
    if (!mayReview(request,env) || !env.BUCKET) return json({error:'Recording storage is unavailable.'},403);
    return putRecording(request,env.BUCKET,id);
  }
  if (!mayReview(request, env)) return json({error:'Sign in as the recording owner.'},403);
  if (!env.BUCKET) return json({error:'Recording storage is unavailable.'},503);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin && request.method !== 'GET') return json({error:'Use the game on its own site.'},403);
  const path = url.pathname.split('/').slice(3);
  const [id, part, click] = path;
  if (!id && request.method === 'GET') return json(await listRecordings(env.BUCKET, url.searchParams.get('cursor')));
  if (!recordingIdPattern.test(id) || path.length > 3) return json({error:'Unknown recording.'},404);
  if (request.method === 'PUT' && !part) return putRecording(request, env.BUCKET, id);
  if (request.method === 'DELETE' && !part) { await env.BUCKET.delete(recKey(id)); return new Response(null,{status:204,headers:{'cache-control':'no-store'}}); }
  if (request.method !== 'GET') return json({error:'Unsupported recording action.'},405);
  const data = await loadRecording(env.BUCKET, id);
  if (!data) return json({error:'Recording not found.'},404);
  if (!part) return json(data.manifest);
  if (part === 'audio.wav' && !click) return new Response(data.bytes,{headers:{...audioHeaders,'content-disposition':'attachment; filename="gridpoint-'+id+'.wav"'}});
  const clip = part === 'clips' && data.manifest.clips.find(c => c.attempt + '.wav' === click);
  if (!clip) return json({error:'No audio for this click.'},404);
  return new Response(recordingClip(data.bytes,clip),{headers:audioHeaders});
}
const recTools = [
  {name:'list_voice_recordings',description:'List private saved GridSpeak voice runs newest first. Use a recording ID for review.',inputSchema:{type:'object',properties:{cursor:{type:'string'}},additionalProperties:false}},
  {name:'get_voice_run',description:'Inspect targets, decoder answers, clip timing and score for a saved GridSpeak run. Click numbers start at 1.',inputSchema:{type:'object',properties:{recording_id:{type:'string'}},required:['recording_id'],additionalProperties:false}},
  {name:'get_voice_clip',description:'Listen to the original WAV that Gemini graded for one click in a saved GridSpeak run.',inputSchema:{type:'object',properties:{recording_id:{type:'string'},click:{type:'integer',minimum:1}},required:['recording_id','click'],additionalProperties:false}}
];
export async function recordingMCP(request, env) {
  if (request.method !== 'POST') return json({error:'POST required.'},405);
  let msg;
  try { msg = await request.json(); } catch { return json({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON'}},400); }
  const reply = value => json({jsonrpc:'2.0',id:msg?.id ?? null,...value});
  const textBlock = text => ({type:'text',text});
  const fail = message => reply({result:{isError:true,content:[textBlock(message)]}});
  const describe = {name:'gridpoint-recordings',version:'1.0.0'};
  if (msg?.method === 'server/discover') return reply({result:{supportedVersions:['2026-07-28'],capabilities:{tools:{}},serverInfo:describe}});
  if (msg?.method === 'initialize') return reply({result:{protocolVersion:msg.params?.protocolVersion ?? '2025-03-26',capabilities:{tools:{}},serverInfo:describe}});
  if (msg?.method === 'notifications/initialized') return new Response(null,{status:202});
  if (msg?.method === 'tools/list') return reply({result:{tools:recTools}});
  if (msg?.method !== 'tools/call') return reply({error:{code:-32601,message:'Unknown method'}});
  if (!mayReview(request,env) || !env.BUCKET) return fail('Private recording access is unavailable.');
  const name = msg.params?.name, args = msg.params?.arguments ?? {};
  const result = content => reply({result:{content}});
  if (name === 'list_voice_recordings') return result([textBlock(JSON.stringify(await listRecordings(env.BUCKET,args.cursor)))]);
  if (!recTools.some(tool => tool.name === name)) return fail('Unknown tool.');
  const data = await loadRecording(env.BUCKET,args.recording_id);
  if (!data) return fail('Recording not found.');
  const m = data.manifest;
  if (name === 'get_voice_run') {
    const captured = new Set(m.clips.map(c=>c.attempt));
    const clicks = m.report.attempts.map(a=>({click:a.id+1,clickMs:a.atMs,fromMs:a.clipStartMs,toMs:a.clipEndMs ?? a.atMs,target:a.targetSymbol,
      decoded:a.decoder?.symbol ?? null,winnerProbability:a.decoder?.probabilities?.[a.decoder.symbol] ?? null,
      audioActive:a.decoder?.audioActive ?? null,targetCell:a.targetCell,rawCell:a.rawCell,chosenCell:a.chosenCell,
      correct:a.correct,hasAudio:captured.has(a.id+1)}));
    return result([textBlock(JSON.stringify({...recordingSummary(m),Sc:m.report.Sc,Si:m.report.Si,N:m.report.N,t:m.report.t,growthFactor:m.report.growthFactor ?? m.report.settings?.growthFactor,
      ...(m.report.voiceTiming === 'preview' ? {voiceTiming:'preview',previewStats:m.report.previewStats,voiceTakes:m.report.voiceTakes} : (m.report.audioCutAlgorithm === 'pause' ? {audioCutAlgorithm:'pause'} : {audioCutDelayMs:m.report.audioCutDelayMs ?? 0})),
      voiceRecognition:m.report.voiceRecognition,clicks}))]);
  }
  const clip = m.clips.find(c=>c.attempt===args.click);
  if (!clip) return fail('No saved audio for that click.');
  const wav = new Uint8Array(await recordingClip(data.bytes,clip).arrayBuffer());
  return result([textBlock('Click '+clip.attempt+' · '+Math.round(clip.frames/16)+' ms'),{type:'audio',mimeType:'audio/wav',data:base64(wav)}]);
}
