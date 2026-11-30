import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { toWave } from '../dist/voice.mjs';
import { makeRecording, newRecordingId, unpackRecording, recordingClip } from '../dist/recording-file.mjs';
import { recordingAPI, recordingMCP } from '../server/recordings.mjs';
import { localRecordings } from '../server/local-recordings.mjs';

test('saved runs preserve exact WAV bytes, decisions, retries and private assistant access', async t => {
  const directory=await mkdtemp(join(process.cwd(),'.audio-test-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const owner='owner@example.test', origin='https://gridpoint.example';
  const env={BUCKET:localRecordings(directory), GRIDPOINT_RECORDING_OWNER:owner, GRIDPOINT_REVIEW_PROOF:'test-proof'};
  const startedAt=new Date().toISOString(), id=newRecordingId(startedAt);
  const one=toWave(new Int16Array([-32417,0,8,9,32000]),16000);
  const three=toWave(new Int16Array([332,78,-332,-78,129,8]),16000);
  const attempts=[0,1,2].map((id,i)=>({id,targetSymbol:['A','2','B'][i],targetCell:i,chosenCell:i,
    clipStartMs:i*500,atMs:(i+1)*500,status:'decoded',correct:true,decoder:{symbol:['A','2','B'][i],audioActive:true}}));
  const report={startedAt,recordingId:id,settings:{mode:'voice',saveAudio:true},N:44100,attempts,Sc:2,Si:0,t:60,bps:0.5,ungraded:0,pending:0};
  const wav=makeRecording(report,new Map([[2,three],[0,one]]));
  const bytes=new Uint8Array(await wav.arrayBuffer()), m=unpackRecording(bytes);
  assert.deepEqual(m.clips,[{attempt:1,startFrame:0,frames:5},{attempt:3,startFrame:5,frames:6}]);
  assert.deepEqual(await recordingClip(bytes,m.clips[1]).arrayBuffer(),await three.arrayBuffer());
  const path='/api/recordings/'+id;
  const req=(path,method='GET',body,headers={})=>new Request(origin+path,{method,headers:{'oai-authenticated-user-email':owner,...headers},body});
  const put=blob=>recordingAPI(req(path,'PUT',blob,{'content-type':'audio/wav'}),env);
  const provisional=makeRecording({...report,bps:null,pending:1},new Map([[0,one],[2,three]]));
  assert.equal((await put(provisional)).status,201);
  assert.equal((await put(wav)).status,200);
  assert.equal((await put(provisional)).status,200);
  assert.equal((await (await recordingAPI(req(path),env)).json()).report.pending,0);
  assert.equal((await recordingAPI(req(path+'/clips/2.wav'),env)).status,404);
  assert.deepEqual(await (await recordingAPI(req(path+'/clips/1.wav'),env)).arrayBuffer(),await one.arrayBuffer());
  assert.deepEqual(await (await recordingAPI(req(path+'/audio.wav'),env)).arrayBuffer(),await wav.arrayBuffer());
  for (const headers of [{}, {'oai-authenticated-user-email':'other@example.test'}]) {
    assert.equal((await recordingAPI(new Request(origin+path,{headers}),env)).status,403);
  }
  assert.equal((await recordingAPI(req(path,'DELETE',undefined,{origin:'https://unrelated.example'}),env)).status,403);
  assert.equal((await put(new Blob(['invalid']))).status,400);
  const mcp=async(name,args,headers={'x-gridpoint-private-review':'test-proof'})=>(await recordingMCP(
    new Request(origin+'/mcp',{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),env)).json();
  const list=await mcp('list_voice_recordings',{});
  assert.equal(JSON.parse(list.result.content[0].text).runs[0].id,id);
  assert.equal((await mcp('list_voice_recordings',{},{})).result.isError,true);
  const agentRun=JSON.parse((await mcp('get_voice_run',{recording_id:id})).result.content[0].text);
  assert.deepEqual(agentRun.clicks.map(c=>c.hasAudio),[true,false,true]);
  assert.equal(agentRun.audioCutDelayMs,0);
  assert.deepEqual(agentRun.clicks.map(c=>[c.clickMs,c.toMs]),[[500,500],[1000,1000],[1500,1500]]);
  const audio=(await mcp('get_voice_clip',{recording_id:id,click:3})).result.content.find(c=>c.type==='audio');
  assert.deepEqual(Buffer.from(audio.data,'base64'),Buffer.from(await three.arrayBuffer()));
  assert.equal((await recordingAPI(req(path,'DELETE'),env)).status,204);
  assert.equal((await recordingAPI(req(path),env)).status,404);
});

test('practice and scored audio are privately archived through the public write-only endpoint', async t => {
  const {gameServer} = await import('../server/http.mjs');
  const {saveRecording} = await import('../dist/recording-ui.mjs');
  const values = new Map();
  const env = {PUBLIC_GAME:'1',SESSION_AUDIO:{
    async put(key,bytes,{metadata}) { values.set(key,{bytes,metadata}); }
  }};
  const origin = 'https://science.example';
  const app = gameServer(() => assert.fail(),recordingAPI,recordingMCP,{});
  t.mock.method(globalThis,'fetch',(url,options) => {
    const request = new Request(new URL(url,origin),options);
    request.headers.set('origin',origin);
    return app.fetch(request,env);
  });
  const wav = toWave(new Int16Array([-1500,0,700,2500]),16000);
  for (const kind of ['practice','timed']) {
    const startedAt = new Date().toISOString(), id = newRecordingId(startedAt);
    const report = {startedAt,recordingId:id,settings:{mode:'voice',saveAudio:true,sessionKind:kind},
      N:12250,t:60,Sc:1,Si:0,bps:Math.log2(12249)/60,pending:0,ungraded:0,
      attempts:[{id:0,targetSymbol:'7',targetCell:99,chosenCell:99,atMs:900,clipStartMs:0,clipEndMs:1300,correct:true}]};
    const notices = [];
    await saveRecording(report,new Map([[0,wav]]),kind,text=>notices.push(text));
    assert.equal(notices.at(-1),'Audio saved privately.');
    const entries = [...values.entries()].filter(([key])=>key.includes(id));
    assert.equal(entries.length,1);
    const {bytes,metadata} = entries[0][1];
    const manifest = unpackRecording(bytes);
    assert.equal(manifest.kind,kind);
    assert.equal(metadata.kind,kind);
    assert.deepEqual(await recordingClip(bytes,manifest.clips[0]).arrayBuffer(),await wav.arrayBuffer());
    const upload = origin+'/api/session-audio/'+id;
    for (const method of ['GET','HEAD','DELETE']) {
      assert.equal((await app.fetch(new Request(upload,{method}),env)).status,404);
    }
    const forged = new Request(upload,{method:'POST',headers:{origin:'https://elsewhere.example','Content-Type':'audio/wav'},body:bytes});
    assert.equal((await app.fetch(forged,env)).status,403);
    assert.equal((await app.fetch(new Request(origin+'/api/recordings/'+id+'/audio.wav'),env)).status,404);
  }
  assert.equal(values.size,2);
});
