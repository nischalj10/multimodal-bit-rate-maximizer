import { makeRecording, newRecordingId, recordingClip, unpackRecording } from './recording-file.mjs?v=4';

const $ = id => document.getElementById(id);
const api = './api/recordings';
const deviceOnly = () => document.body.dataset.recordings === 'device';
const pending = new Map();
let dbPromise, uploads = Promise.resolve();
let loaded, nextCursor, viewVersion = 0, selectedRun, clipURL, fullURL;

function outbox() {
  if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
    const open = indexedDB.open('gridpoint-voice-uploads', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('runs', { keyPath:'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  return dbPromise;
}
async function dbAction(mode, operation) {
  const tx = (await outbox()).transaction('runs', mode);
  const req = operation(tx.objectStore('runs'));
  return new Promise((resolve,reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}
async function response(url, options) {
  const result = await fetch(url, {cache:'no-store', ...options, signal:AbortSignal.timeout(25000)});
  if (!result.ok) throw Error((await result.json().catch(()=>({}))).error || 'Recording storage is unavailable.');
  return result;
}
function persist(entry, notify) {
  pending.set(entry.id,entry);
  const durable = dbAction('readwrite',s=>s.put(entry)).then(()=>true,()=>false);
  const job = uploads.then(async () => {
    const onDevice = await durable;
    if (pending.get(entry.id) !== entry) return;
    if (deviceOnly()) {
      notify?.(onDevice ? 'Audio saved in this browser.' : 'Download the WAV before closing this tab.');
      return;
    }
    try {
      await response(api+'/'+entry.id,{method:'PUT',headers:{'Content-Type':'audio/wav'},body:entry.blob});
      if (pending.get(entry.id) === entry) {
        pending.delete(entry.id);
        await dbAction('readwrite',s=>s.delete(entry.id)).catch(()=>{});
      }
      notify?.('Audio saved privately · '+entry.clips+' '+(entry.clips===1?'clip':'clips')+'.');
    } catch {
      notify?.(onDevice ? 'Audio saved on this device. Open Review audio to retry the upload.' : 'Upload failed. Download the WAV before closing this tab.');
    }
  });
  uploads = job.catch(()=>{});
  return job;
}
export function saveRecording(report, blobs, kind, notify) {
  if (!blobs.size) { notify?.('No microphone clips were captured.'); return; }
  const blob = makeRecording(report,blobs,kind);
  const entry = { id:report.recordingId, startedAt:report.startedAt, kind, clips:blobs.size, blob };
  notify?.('Saving '+blobs.size+' '+(blobs.size===1?'clip':'clips')+'…');
  return persist(entry,notify);
}
export { newRecordingId };

function resetPlayer() {
  const player = $('clip-player');
  player.pause(); player.removeAttribute('src'); player.load();
  if (clipURL) URL.revokeObjectURL(clipURL);
  clipURL = null;
}
function clearReview() {
  resetPlayer();
  if (fullURL) URL.revokeObjectURL(fullURL);
  fullURL = null; selectedRun = null; $('audio-review').hidden = true;
}
function selectClip() {
  if (!selectedRun) return;
  resetPlayer();
  const {id, manifest:m, bytes} = selectedRun;
  const number = Number($('recorded-click').value);
  const c = m.clips.find(clip=>clip.attempt===number);
  const a = m.report.attempts.find(attempt=>attempt.id===number-1);
  if (!c || !a) return;
  const heard = a.decoder ? (a.decoder.audioActive && a.decoder.hasSpokenDigit !== false ? a.decoder.symbol : 'no digit') : (a.status === 'pending' ? 'pending' : 'ungraded');
  const seconds = ms=>(ms/1000).toFixed(2);
  $('clip-details').textContent = 'Target '+a.targetSymbol+' · Gemini '+heard+' · Click at '+seconds(a.atMs)+' s · Audio '+seconds(a.clipStartMs)+'–'+seconds(a.clipEndMs ?? a.atMs)+' s';
  if (bytes) clipURL = URL.createObjectURL(recordingClip(bytes,c));
  $('clip-player').src = clipURL || api+'/'+id+'/clips/'+number+'.wav';
}
async function selectRun(id) {
  const version = ++viewVersion;
  clearReview();
  if (!id) return;
  try {
    const local = pending.get(id);
    const bytes = local && new Uint8Array(await local.blob.arrayBuffer());
    const manifest = bytes ? unpackRecording(bytes) : await (await response(api+'/'+id)).json();
    if (version !== viewVersion) return;
    selectedRun = {id,manifest,bytes};
    $('recorded-click').replaceChildren(...manifest.clips.map(c=>{
      const a = manifest.report.attempts.find(row=>row.id+1===c.attempt);
      return new Option('Click '+c.attempt+' · '+a.targetSymbol+' · '+(a.correct===true?'hit':a.correct===false?'miss':a.status),String(c.attempt));
    }));
    const firstMiss = manifest.clips.find(c=>manifest.report.attempts.find(a=>a.id+1===c.attempt)?.correct===false);
    if (firstMiss) $('recorded-click').value = String(firstMiss.attempt);
    $('audio-review').hidden=false;
    $('retry-audio-save').hidden=!local || deviceOnly();
    $('audio-message').textContent = deviceOnly() ? 'Stored in this browser.' : local ? 'Stored on this device. Upload to make it available to ChatGPT.' : 'Saved privately · '+manifest.clips.length+' of '+manifest.report.attempts.length+' clicks have audio.';
    if (local) fullURL=URL.createObjectURL(local.blob);
    $('download-recording').href=fullURL || api+'/'+id+'/audio.wav';
    $('download-recording').download='gridpoint-'+manifest.report.startedAt.replace(/[:.]/g,'-')+'.wav';
    selectClip();
  } catch(e) { if(version===viewVersion) $('audio-message').textContent=e.message; }
}
function displayList(preferred) {
  const list = new Map(loaded.map(r=>[r.id,r]));
  for (const r of pending.values()) list.set(r.id,r);
  const items=Array.from(list.values()).sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
  const picker=$('recorded-run');
  picker.replaceChildren(...items.map(r=>new Option(new Date(r.startedAt).toLocaleString()+' · '+(r.kind==='practice'?'Practice':'Timed')+' · '+r.clips+' clips',r.id)));
  if (preferred && !list.has(preferred)) picker.add(new Option('Selected recording',preferred));
  $('run-picker').hidden=!picker.length;
  $('more-recordings').hidden=!nextCursor;
  if(preferred) picker.value=preferred;
  if (picker.value) return selectRun(picker.value);
  if (!$('audio-message').textContent) $('audio-message').textContent='No saved recordings yet.';
}
export async function showRecordings(preferred) {
  const dialog=$('recordings');
  if(!dialog.open) dialog.showModal();
  const version=++viewVersion;
  clearReview(); loaded=[]; nextCursor=null;
  $('run-picker').hidden=$('more-recordings').hidden=true;
  $('audio-message').textContent='Loading recordings…';
  try {
    const page=deviceOnly() ? {runs:[],nextCursor:null} : await (await response(api)).json();
    if(version!==viewVersion) return;
    loaded=page.runs; nextCursor=page.nextCursor;
    $('audio-message').textContent='';
  } catch(e) { if(version!==viewVersion) return; $('audio-message').textContent=e.message; }
  await displayList(preferred);
}
export function initRecordings() {
  const restore = async () => {
    const entries=await dbAction('readonly',s=>s.getAll()).catch(()=>[]);
    for (const entry of entries) if (!pending.has(entry.id)) {
      if (deviceOnly()) pending.set(entry.id,entry); else persist(entry);
    }
  };
  void restore();
  if (!deviceOnly()) window.addEventListener('online',()=>{ for(const entry of pending.values()) persist(entry); });
  $('recorded-run').addEventListener('change',e=>selectRun(e.target.value));
  $('recorded-click').addEventListener('change',selectClip);
  $('recordings').addEventListener('close',()=>{ ++viewVersion; clearReview(); });
  $('more-recordings').addEventListener('click',async()=>{
    const id=selectedRun?.id;
    try { const page=await (await response(api+'?cursor='+encodeURIComponent(nextCursor))).json();
      loaded.push(...page.runs); nextCursor=page.nextCursor; await displayList(id);
    } catch(e){ $('audio-message').textContent=e.message; }
  });
  $('retry-audio-save').addEventListener('click',async()=>{
    const id=selectedRun?.id, entry=pending.get(id);
    if(entry){ await persist(entry,text=>{$('audio-message').textContent=text;}); if(!pending.has(id)) await showRecordings(id); }
  });
  $('delete-recording').addEventListener('click',async()=>{
    const id=selectedRun?.id;
    if(!id || !window.confirm('Delete this saved audio and its private review copy?')) return;
    try {
      await uploads;
      if (!deviceOnly()) await response(api+'/'+id,{method:'DELETE'});
      pending.delete(id); await dbAction('readwrite',s=>s.delete(id)).catch(()=>{});
      await showRecordings();
    } catch(e){ $('audio-message').textContent=e.message; }
  });
}
