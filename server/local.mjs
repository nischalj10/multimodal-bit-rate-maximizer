import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { MAX_WAV_BYTES, voiceAPI } from './decision.mjs';
import { MAX_RECORDING_BYTES } from '../dist/recording-file.mjs';
import { recordingAPI, recordingMCP } from './recordings.mjs';
import { localRecordings } from './local-recordings.mjs';
import { resolve } from 'node:path';
import { hostedGameAPI, hostedOrigin } from './hosted-api.mjs';
const hostedBackend = process.argv.includes('--hosted-backend');
const localEnv = hostedBackend ? null : { ...process.env, LOCAL_RECORDING_ACCESS: true, BUCKET: localRecordings(resolve('.gridpoint-recordings')) };

const vendor = JSON.parse(await readFile(new URL('./vad-assets.json',import.meta.url),'utf8'));
const vendorCache = new Map();
async function getVendor(name) {
  let bytes;
  try { bytes = await readFile(new URL('../dist/vad/v1/'+name,import.meta.url)); }
  catch {
    const source = hostedBackend ? hostedOrigin + '/vad/v1/' + name : vendor[name].url;
    const response = await fetch(source,{signal:AbortSignal.timeout(45000)});
    if (!response.ok) throw Error('Unable to load the pause detector.');
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== vendor[name].sha256) throw Error('Invalid pause detector file.');
  return bytes;
}
const types = { wasm:'application/wasm', onnx:'application/octet-stream', html:'text/html', css:'text/css', js:'text/javascript', mjs:'text/javascript', svg:'image/svg+xml', png:'image/png', zip:'application/zip' };
const files = new Set(['index.html','style.css','game.js','engine.mjs','voice.mjs','recording-file.mjs','recording-ui.mjs','audio-worklet.js','pcm.mjs','pause-cuts.mjs','pause-client.mjs','pause-worker.mjs','mark.svg','guide-find.png','guide-zero.png','guide-next.png','gridspeak.zip']);
const server = createServer(async (req,res) => {
  try {
    const origin = new URL('http://' + req.headers.host);
    const url = new URL(req.url,origin);
    if (url.pathname.startsWith('/api/') || url.pathname === '/mcp') {
      if (url.origin !== origin.origin || !['localhost','127.0.0.1','[::1]'].includes(origin.hostname)) { res.writeHead(403).end(); return; }
      const recordings = url.pathname === '/api/recordings' || url.pathname.startsWith('/api/recordings/') || url.pathname.startsWith('/api/session-audio/');
      const limit = recordings ? MAX_RECORDING_BYTES : MAX_WAV_BYTES;
      const chunks = []; let n = 0;
      for await (const b of req) { n += b.length; if (n > limit) { res.writeHead(413).end(); return; } chunks.push(b); }
      const request = new Request(url,{ method:req.method, headers:req.headers, body:['POST','PUT'].includes(req.method) ? Buffer.concat(chunks) : undefined });
      const handler = recordings ? recordingAPI : url.pathname === '/mcp' ? recordingMCP : voiceAPI;
      const result = hostedBackend ? await hostedGameAPI(request) : await handler(request,localEnv);
      const reply = Buffer.from(await result.arrayBuffer());
      res.writeHead(result.status,Object.fromEntries(result.headers)); res.end(reply);
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname === '/gridpoint.zip' ? 'gridspeak.zip' : url.pathname.slice(1);
    if (name.startsWith('vad/v1/') && Object.hasOwn(vendor,name.slice(7))) {
      const key = name.slice(7);
      if (!vendorCache.has(key)) vendorCache.set(key,getVendor(key).catch(e=>{vendorCache.delete(key);throw e;}));
      const bytes = await vendorCache.get(key);
      res.writeHead(200,{'content-type':types[key.split('.').at(-1)], 'cache-control':'public, max-age=31536000, immutable'});
      res.end(bytes); return;
    }
    if (hostedBackend && name === 'gridspeak.zip') {
      res.writeHead(302,{location:hostedOrigin+'/gridspeak.zip','cache-control':'no-store'}).end();
      return;
    }
    if (!files.has(name)) { res.writeHead(404).end(); return; }
    const bytes = await readFile(new URL('../dist/' + name,import.meta.url));
    const content = hostedBackend && name === 'index.html'
      ? bytes.toString('utf8').replace('<body ', '<body data-hosted-relay="true" ')
      : bytes;
    res.writeHead(200,{'content-type':types[name.split('.').at(-1)],'cache-control':'no-cache'}); res.end(content);
  } catch { res.writeHead(500).end('Unable to serve this request.'); }
});
server.listen(Number(process.env.PORT || 0),'127.0.0.1',() => {
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  console.log('Open ' + url + ' to play. Press Ctrl+C to stop.');
  if (hostedBackend) {
    const opener = {darwin:'open',win32:'explorer.exe'}[process.platform] || 'xdg-open';
    const browser = spawn(opener,[url],{stdio:'ignore',detached:true});
    browser.on('error',() => {}); // Headless systems can use the printed URL.
    browser.unref();
  }
});
