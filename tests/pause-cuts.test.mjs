import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseCut, searchWindow, PauseCuts, IDLE_FLUSH_MS } from '../dist/pause-cuts.mjs';
import { Round, DURATION } from '../dist/engine.mjs';

test('the closest sustained pause wins; fallback chooses the quietest three frames', () => {
  const p = Array(100).fill(.92);
  p.fill(.01,51,59);
  const window = searchWindow(1000,2000,0,60000);
  assert.deepEqual(chooseCut(p,window),{endMs:1760,reason:'pause'});
  p.fill(.61,51,54); p.fill(.99,54,59);
  assert.deepEqual(chooseCut(p,window),{endMs:1680,reason:'quietest'});
  assert.deepEqual(chooseCut(p,{low:1020,high:1040,center:1000}),{endMs:1020,reason:'short-window'});
});

test('an isolated click closes when its offline boundary becomes certain; the last clip stops at 60 seconds', () => {
  const cuts = new PauseCuts(60000), result = [], emit = c => result.push(c), p = Array(1875).fill(0);
  cuts.submit(1,1000);
  cuts.drain(p,16*(1000+IDLE_FLUSH_MS-1),false,emit);
  assert.equal(result.length,0);
  cuts.drain(p,16*(1000+IDLE_FLUSH_MS),false,emit);
  assert.deepEqual(result[0],{id:1,startFrame:0,endFrame:2200*16,reason:'idle'});
  cuts.submit(2,59970); cuts.submit(3,59988);
  cuts.drain(p,60000*16,true,emit);
  assert.equal(result[1].endFrame,60000*16);
  assert.equal(result[2].endFrame,result[2].startFrame);
  assert.equal(result[1].startFrame,result[0].endFrame);
});

test('adaptive pending speech leaves a spatial hit unresolved; idle time continuously reduces the confirmed score', () => {
  const round = new Round(true,0,{mode:'voice',sessionKind:'practice'},()=>7);
  const first = round.commitVoice(0,null,'mouse',false,100);
  assert.equal(first.correct,null); assert.equal(round.errors,0);
  const pending = round.commitVoice(0,null,'mouse',false,290);
  first.clipStartMs=0;first.clipEndMs=240;
  round.resolveVoice(first,{symbol:'7',audioActive:true,hasSpokenDigit:true});
  const at10=round.rateBounds(10000),at20=round.rateBounds(20000);
  assert.equal(at10.unknown,1);assert.equal(at20.high,at10.high/2);
  round.sampleThrough(20000);
  assert.equal(round.samples[10],round.samples[20]*2);
  pending.clipStartMs=240;pending.clipEndMs=1500;
  round.resolveVoice(pending,{symbol:'7',audioActive:true,hasSpokenDigit:true});
  const report=round.report();
  assert.equal(report.audioCutAlgorithm,'pause');
  assert.equal(report.settings.audioCutAlgorithm,'pause');
  assert.equal(report.audioCutDelayMs,undefined);
  assert.equal(report.t,DURATION/1000);assert.deepEqual([report.Sc,report.Si,report.pending],[2,0,0]);
});
