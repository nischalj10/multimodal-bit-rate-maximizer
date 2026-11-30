import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpackRecording } from '../dist/recording-file.mjs';
import { recordingSummary } from './recordings.mjs';

export function localRecordings(directory) {
  const file = key => join(directory,key.split('/').at(-1));
  function object(key) {
    if (!existsSync(file(key))) return null;
    const bytes = readFileSync(file(key));
    const etag = createHash('sha256').update(bytes).digest('hex');
    const summary = recordingSummary(unpackRecording(bytes));
    return { key, httpEtag:'"'+etag+'"', customMetadata:{summary:JSON.stringify(summary)},
      arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) };
  }
  return {
    get:object, head:object,
    async list({prefix,limit,cursor}) {
      const names = existsSync(directory) ? readdirSync(directory).filter(n=>n.endsWith('.wav') && (!cursor || n>cursor)).sort() : [];
      const page = names.slice(0,limit);
      return {objects:page.map(n=>object(prefix+n)),truncated:names.length>page.length,cursor:page.at(-1)};
    },
    async put(key,bytes,{onlyIf}) {
      mkdirSync(directory,{recursive:true,mode:0o700});
      const path=file(key), tmp=join(directory,randomUUID()+'.tmp');
      const previous=object(key);
      if (onlyIf.get('if-match') && onlyIf.get('if-match') !== previous?.httpEtag) return null;
      if (onlyIf.has('if-none-match') && previous) return null;
      writeFileSync(tmp,bytes,{mode:0o600});
      try {
        if (previous) renameSync(tmp,path); else linkSync(tmp,path);
      } catch (e) { if (e.code==='EEXIST') return null; throw e; }
      finally { rmSync(tmp,{force:true}); }
      return object(key);
    },
    async delete(key) { rmSync(file(key),{force:true}); }
  };
}
