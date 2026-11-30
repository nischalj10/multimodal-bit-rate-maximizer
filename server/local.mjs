import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { MAX_WAV_BYTES, voiceAPI } from './decision.mjs';
import { MAX_RECORDING_BYTES } from '../dist/recording-file.mjs';
import { recordingAPI, recordingMCP } from './recordings.mjs';
import { localRecordings } from './local-recordings.mjs';
import { resolve } from 'node:path';
const localEnv = { ...process.env, LOCAL_RECORDING_ACCESS: true, BUCKET: localRecordings(resolve('.gridpoint-recordings')) };

const types = { html:'text/html', css:'text/css', js:'text/javascript', mjs:'text/javascript', svg:'image/svg+xml', zip:'application/zip' };
const files = new Set(['index.html','style.css','game.js','engine.mjs','voice.mjs','recording-file.mjs','recording-ui.mjs','audio-worklet.js','mark.svg','gridspeak.zip']);
const server = createServer(async (req,res) => {
  try {
    const url = new URL(req.url,'http://' + req.headers.host);
    if (url.pathname.startsWith('/api/') || url.pathname === '/mcp') {
      if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) { res.writeHead(403).end(); return; }
      const recordings = url.pathname === '/api/recordings' || url.pathname.startsWith('/api/recordings/') || url.pathname.startsWith('/api/session-audio/');
      const limit = recordings ? MAX_RECORDING_BYTES : MAX_WAV_BYTES;
      const chunks = []; let n = 0;
      for await (const b of req) { n += b.length; if (n > limit) { res.writeHead(413).end(); return; } chunks.push(b); }
      const request = new Request(url,{ method:req.method, headers:req.headers, body:['POST','PUT'].includes(req.method) ? Buffer.concat(chunks) : undefined });
      const handler = recordings ? recordingAPI : url.pathname === '/mcp' ? recordingMCP : voiceAPI;
      const result = await handler(request,localEnv);
      res.writeHead(result.status,Object.fromEntries(result.headers)); res.end(Buffer.from(await result.arrayBuffer()));
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname === '/gridpoint.zip' ? 'gridspeak.zip' : url.pathname.slice(1);
    if (!files.has(name)) { res.writeHead(404).end(); return; }
    const bytes = await readFile(new URL('../dist/' + name,import.meta.url));
    res.writeHead(200,{'content-type':types[name.split('.').at(-1)],'cache-control':'no-cache'}); res.end(bytes);
  } catch { res.writeHead(500).end('Unable to serve this request.'); }
});
server.listen(Number(process.env.PORT || 0),'127.0.0.1',()=>console.log('Open http://127.0.0.1:' + server.address().port + '/ to play. Press Ctrl+C to stop.'));
