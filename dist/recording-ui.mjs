import { makeRecording, newRecordingId } from './recording-file.mjs?v=11';

export { newRecordingId };

const pending = new Map();
let database;
let uploads = Promise.resolve();

// A local-only run must stay in its original outbox when a localhost port is reused.
function outbox(action, mode = 'readonly') {
  database ??= new Promise((resolve, reject) => {
    const databaseName = document.body.dataset.hostedRelay === 'true'
      ? 'gridspeak-hosted-relay-uploads-v1' : 'gridspeak-pending-uploads-v1';
    const open = indexedDB.open(databaseName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('uploads', {keyPath:'key'});
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  return database.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('uploads', mode);
    const request = action(tx.objectStore('uploads'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  }));
}

function upload(entry, notify) {
  pending.set(entry.key, entry);
  const job = uploads.then(async () => {
    if (!pending.has(entry.key)) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const reply = await fetch('./api/session-audio/' + entry.id, {
          method:'POST', headers:{'Content-Type':'audio/wav'}, body:entry.blob,
          cache:'no-store', signal:AbortSignal.timeout(25000)
        });
        if (!reply.ok) throw Error('Audio upload failed');
        pending.delete(entry.key);
        await outbox(s => s.delete(entry.key),'readwrite').catch(() => {});
        notify?.('Audio saved privately.');
        return;
      } catch {
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1200 * (attempt + 1)));
      }
    }
    notify?.('Audio upload is pending. Reconnect to finish saving.');
  });
  uploads = job.catch(() => {});
  return job;
}

export async function saveRecording(report, blobs, kind, notify) {
  if (!blobs.size) { notify?.('No submitted audio.'); return; }
  const id = report.recordingId;
  const entry = {key:[id,report.pending,report.ungraded].join('/'), id, blob:makeRecording(report,blobs,kind)};
  notify?.('Saving audio…');
  await outbox(s => s.put(entry), 'readwrite').catch(() => {});
  return upload(entry,notify);
}

export function initRecordings() {
  const resume = async () => {
    const saved = await outbox(s => s.getAll()).catch(() => []);
    for (const entry of saved) if (!pending.has(entry.key)) pending.set(entry.key,entry);
    for (const entry of pending.values()) void upload(entry);
  };
  void resume();
  window.addEventListener('online',resume);
}
