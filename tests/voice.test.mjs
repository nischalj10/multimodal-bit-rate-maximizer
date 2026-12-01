import assert from 'node:assert/strict';
import test from 'node:test';
import { DURATION, Round, SYMBOLS, TARGETS, score, voiceRecognition } from '../dist/engine.mjs';
import { DecoderQueue, toWave } from '../dist/voice.mjs';
import { signalActivity, voiceAPI } from '../server/decision.mjs';

test('a voice click advances immediately and its eventual decoder reply scores that click once', () => {
  const draws = [0, 0, 9, 10, 0, 0];
  const round = new Round(true, 0, { mode: 'voice', growthFactor: 1.6, audioCutAlgorithm: 'fixed400' }, count => {
    assert.equal(count, TARGETS * SYMBOLS.length);
    return draws.shift();
  });
  const click = (cell, at) => round.commitVoice(cell, null, 'mouse', false, at);
  const first = click(0, 800);
  const second = click(0, 1400);
  const third = click(0, 2100);
  const fourth = click(0, 2600);
  const fifth = click(0, 3000);
  assert.deepEqual([first, second, third, fourth, fifth].map(a => [a.targetCell, a.targetSymbol, a.atMs, a.clipStartMs, a.clipEndMs]), [
    [0, '0', 800, 0, 1200], [0, '0', 1400, 1200, 1800], [0, '9', 2100, 1800, 2500],
    [1, '0', 2600, 2500, 3000], [0, '0', 3000, 3000, 3400]
  ]);
  assert.equal(round.pending, 5);
  const heard = symbol => ({ symbol, audioActive: true, hasSpokenDigit:true });
  round.resolveVoice(fourth, heard('0')); // Wrong cell.
  round.resolveVoice(third, heard('6')); // Wrong digit.
  round.resolveVoice(second, { symbol: '0', audioActive: false }); // Silent clip.
  round.resolveVoice(first, heard('0'));
  assert.equal(round.resolveVoice(first, heard('0')), false);
  round.resolveVoice(fifth, null, 'Decoder unavailable');
  assert.equal(round.report().bps, 0);
  assert.equal(round.report().Si, 4);
  assert.equal(round.retryVoice(fifth), true);
  round.resolveVoice(fifth, heard('0'));
  assert.deepEqual([round.correct, round.errors, round.pending, round.ungraded], [2, 3, 0, 0]);
  assert.equal(round.report().bps, 0);
  assert.equal(round.report().bpsAtWholeSeconds[1], score(1, 0, 1000, 12250));
  assert.equal(click(0, DURATION), null);
});

test('all 12,250 target choices correspond to distinct cell and digit pairs', () => {
  let next = 0;
  const round = new Round(false,0,{mode:'voice'}, count => {
    assert.equal(count,12250);
    return next++;
  });
  assert.equal(round.report().symbols,'0123456789');
  assert.equal(round.report().N,12250);
  for (let id=0; id<12250; id++) {
    if (id) round.draw(0);
    assert.equal(round.target,Math.floor(id/10));
    assert.equal(round.symbol,String(id%10));
  }
  assert.equal(new Round(false,0,{mode:'click'},() => 0).N,1225);
});

test('the legacy 400 ms audio tail is clamped to the same deadline in both types of run', () => {
  const round = new Round(true, 0, {mode:'voice',audioCutAlgorithm:'fixed400'}, () => 0);
  const first = round.commitVoice(0, null, 'mouse', false, DURATION-600);
  const second = round.commitVoice(0, null, 'mouse', false, DURATION-150);
  const third = round.commitVoice(0, null, 'mouse', false, DURATION-50);
  assert.deepEqual([first,second,third].map(a=>[a.clipStartMs,a.clipEndMs]),
    [[0,59800],[59800,60000],[60000,60000]]);
  round.resolveVoice(third, null);
  assert.equal(third.status, 'empty-interval');
  assert.equal(round.errors, 1);
  assert.equal(round.retryVoice(third), false);
  assert.equal(round.commitVoice(0, null, 'mouse', false, DURATION), null);
  const practice = new Round(true, 0, {mode:'voice',sessionKind:'practice',audioCutAlgorithm:'fixed400'}, () => 0);
  assert.equal(practice.commitVoice(0, null, 'mouse', false, 59900).clipEndMs, 60000);
  assert.equal(practice.commitVoice(0, null, 'mouse', false, 60200), null);
});

test('recognition counts returned symbols by displayed character including spatial misses', () => {
  assert.deepEqual(voiceRecognition([
    {targetSymbol:'7', decoder:{symbol:'7'}, correct:false},
    {targetSymbol:'1', decoder:{symbol:'I'}},
    {targetSymbol:'I', decoder:{symbol:'I'}},
    {targetSymbol:'R', status:'ungraded'}
  ]), {digits:{matched:1,graded:2}, letters:{matched:1,graded:1}});
});

test('the browser sends audio for ten-choice decoding and the grader receives no target', async t => {
  const pcm = new Int16Array(1600);
  const encoded = async () => new Uint8Array(await toWave(pcm, 16000).arrayBuffer());
  assert.equal(signalActivity(await encoded()).audioActive, false);
  pcm[159] = 20000;
  assert.equal(signalActivity(await encoded()).audioActive, false);
  for (let i = 0; i < 480; i++) pcm[i] = i % 2 ? 50 : -50;
  const bytes = await encoded();
  assert.deepEqual(signalActivity(bytes), { audioActive: true, longestActiveMs: 30 });
  const probabilities = Object.fromEntries(Array.from(SYMBOLS, ch => [ch, ch === '7' ? 0.65 : 0.01]));
  const provider = async (url, options) => {
    const payload = JSON.parse(options.body);
    assert.deepEqual(Object.keys(payload).sort(), ['input', 'model', 'questions']);
    assert.deepEqual(Object.keys(payload.questions).sort(), ['speech','symbol']);
    assert.deepEqual(Object.keys(payload.questions.symbol.criteria).sort(), Array.from(SYMBOLS).sort());
    assert.deepEqual(payload.input, [{ type: 'audio', mime_type: 'audio/wav', data: Buffer.from(bytes).toString('base64') }]);
    return Response.json({ answers: { symbol: { choice: '2', probabilities }, speech:{probabilities:{...probabilities,none:0.01}} } });
  };
  t.mock.method(globalThis,'fetch',async (path,options) => {
    assert.equal(path,'./api/voice/decode?vocabulary=digits');
    const request=new Request(new URL(path,'https://example.test'),options);
    return voiceAPI(request,{GEMINI_API_KEY:'test-only'},provider);
  });
  const decision = await new DecoderQueue().decode(new Blob([bytes],{type:'audio/wav'}));
  assert.equal(decision.symbol, '7');
  assert.deepEqual(decision.probabilities, probabilities);
  assert.equal(decision.audioActive, true);
  assert.equal(decision.hasSpokenDigit, true);
});

test('a retired game cannot grade its old targets against a ten-digit response', async () => {
  for (const suffix of ['', '?vocabulary=spelling']) {
    const request = new Request('https://example.test/api/voice/decode'+suffix,{method:'POST'});
    const reply = await voiceAPI(request,{},() => assert.fail('Unexpected provider call'));
    assert.equal(reply.status,409);
    assert.equal((await reply.json()).retryable,false);
  }
});
