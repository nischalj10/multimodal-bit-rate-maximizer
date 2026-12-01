import test from 'node:test';
import assert from 'node:assert/strict';
import { hostedGameAPI, hostedOrigin } from '../server/hosted-api.mjs';
import { recordingAPI } from '../server/recordings.mjs';
import { makeRecording, newRecordingId } from '../dist/recording-file.mjs';
import { toWave } from '../dist/voice.mjs';

const local = 'http://127.0.0.1:4173';
const headers = { origin:local, 'content-type':'audio/wav' };
const decode = '/api/voice/decode?vocabulary=digits';

test('localhost forwards the binary clip and digit vocabulary and preserves grading errors', async () => {
  const audio = toWave(new Int16Array([1,-2,3]),16000);
  const request = new Request(local + decode,{method:'POST',body:audio,
    headers:{...headers,authorization:'local-only',cookie:'local-only'}});
  const reply = await hostedGameAPI(request,async (url,init) => {
    assert.equal(url,hostedOrigin + decode);
    assert.equal(init.method,'POST');
    assert.deepEqual(Object.fromEntries(init.headers),{'content-type':'audio/wav',origin:hostedOrigin});
    assert.deepEqual(init.body,await audio.arrayBuffer());
    return Response.json({error:'Busy',retryable:true},{status:429,headers:{'retry-after':'5'}});
  });
  assert.equal(reply.status,429);
  assert.equal(reply.headers.get('retry-after'),'5');
  assert.deepEqual(await reply.json(),{error:'Busy',retryable:true});
});

test('a local session reaches the hosted recording handler with its original bytes', async () => {
  const startedAt = new Date().toISOString(), id = newRecordingId(startedAt);
  const report = {startedAt,recordingId:id,N:12250,t:60,Sc:1,Si:0,bps:Math.log2(12249)/60,pending:0,ungraded:0,
    settings:{mode:'voice',saveAudio:true,sessionKind:'timed'},audioCutAlgorithm:'pause',attempts:[{id:0,atMs:20,targetSymbol:'0',chosenCell:7,targetCell:7,correct:true}]};
  const clip = toWave(new Int16Array([10,-10,20]),16000);
  const archive = makeRecording(report,new Map([[0,clip]]),'timed');
  const saved = [];
  const request = new Request(local + '/api/session-audio/' + id,{method:'POST',headers,body:archive});
  const reply = await hostedGameAPI(request,(url,init) => recordingAPI(new Request(url,init),{
    PUBLIC_GAME:'1',SESSION_AUDIO:{put:async (key,bytes) => saved.push({key,bytes})}
  }));
  assert.equal(reply.status,201);
  assert.equal(saved.length,1);
  assert(saved[0].key.includes('/'+id+'/'));
  assert.deepEqual(saved[0].bytes,new Uint8Array(await archive.arrayBuffer()));
});

test('hosted mode exposes game endpoints and reports an unreachable service', async () => {
  const unexpected = () => assert.fail('Unexpected upstream request');
  for (const path of ['/mcp','/api/recordings','/api/session-audio/invalid']) {
    assert.equal((await hostedGameAPI(new Request(local+path),unexpected)).status,404);
  }
  const invalid = origin => new Request(local+decode,{method:'POST',headers:{...headers,origin},body:'x'});
  assert.equal((await hostedGameAPI(invalid('https://other.example'),unexpected)).status,403);
  assert.equal((await hostedGameAPI(invalid('null'),unexpected)).status,403);
  const status = new Request(local+'/api/voice/status');
  const reply = await hostedGameAPI(status,(url,init) => {
    assert.equal(url,hostedOrigin+'/api/voice/status');
    assert.equal(init.method,'GET');
    return Response.json({configured:true});
  });
  assert.deepEqual(await reply.json(),{configured:true});
  const offline = await hostedGameAPI(status,() => {throw new Error('offline');});
  assert.equal(offline.status,502);
  assert.equal((await offline.json()).retryable,true);
});
