export function openPauseCutter(onError) {
  const worker = new Worker(new URL('./pause-worker.mjs?v=1', import.meta.url), {type:'module'});
  const pending = new Map();
  let nextId = 0, closed = false, readyResolve, readyReject, doneResolve, finishTimer;
  const ready = new Promise((resolve,reject) => { readyResolve = resolve; readyReject = reject; });
  const done = new Promise(resolve => { doneResolve = resolve; });
  const readyTimer = setTimeout(() => fail('The pause detector took too long to load. Retry practice.'), 45000);
  function close(error = Error('The pause detector closed before grading finished.')) {
    if (closed) return;
    closed = true; clearTimeout(readyTimer); clearTimeout(finishTimer);
    readyReject(error);
    for (const req of pending.values()) req.reject(error);
    pending.clear(); worker.terminate(); doneResolve();
  }
  function fail(message) {
    if (closed) return;
    close(Error(message)); onError(message);
  }
  worker.onerror = e => { e.preventDefault(); fail('The pause detector could not run. Retry practice.'); };
  worker.onmessage = ({data}) => {
    if (data.type === 'ready') { clearTimeout(readyTimer); readyResolve(); }
    if (data.type === 'failed') fail('The pause detector stopped. Retry practice.');
    if (data.type === 'done') close();
    if (data.type === 'clip') {
      const req = pending.get(data.id);
      if (!req) return;
      pending.delete(data.id); req.resolve(data);
    }
  };
  return {
    ready, close, isOpen:() => !closed,
    begin(duration,rate) { worker.postMessage({type:'begin', duration, rate}); },
    write(buffer) { if (!closed) worker.postMessage({type:'pcm', buffer}, [buffer]); },
    click(atMs) {
      if (closed) return Promise.reject(Error('The pause detector is offline.'));
      const id = ++nextId;
      return new Promise((resolve,reject) => {
        pending.set(id,{resolve,reject}); worker.postMessage({type:'click',id,atMs});
      });
    },
    finish() {
      if (!closed && !finishTimer) {
        finishTimer = setTimeout(() => fail('The pause detector could not finish grading.'), 15000);
        worker.postMessage({type:'finish'});
      }
      return done;
    }
  };
}
