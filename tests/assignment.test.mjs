import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Aim, Round, SIDE, TARGETS, cellBounds, score } from '../dist/engine.mjs';
import { gameServer } from '../server/http.mjs';

for (const factor of [1.2,1.6,1.8]) {
  test('ring growth at ' + factor + ' preserves every other target center', () => {
    for (let cell=0; cell<TARGETS; cell++) {
      const bounds = cellBounds(cell,factor);
      const aim = new Aim();
      const center = {x:cell%SIDE+.5,y:Math.floor(cell/SIDE)+.5};
      aim.update(center,0,factor);
      aim.update(center,39,factor);
      assert.equal(aim.locked,false);
      aim.update(center,40,factor);
      assert.equal(aim.locked,true);
      for (let other=0; other<TARGETS; other++) {
        const x=other%SIDE+.5, y=Math.floor(other/SIDE)+.5;
        assert.equal(x>=bounds.left && x<bounds.right && y>=bounds.top && y<bounds.bottom, other===cell);
      }
      if (cell%SIDE < SIDE-1) {
        assert.equal(aim.update({x:bounds.right-.0001,y:center.y},41,factor),cell);
        assert.equal(aim.update({x:bounds.right,y:center.y},42,factor),cell+1);
      }
    }
  });
}

test('legacy fixed audio windows track fast target changes and pending score bounds contain all outcomes', () => {
  const round = new Round(true,0,{mode:'voice',audioCutAlgorithm:'fixed400'},() => 7);
  const take = (cell,time) => round.commitVoice(cell,null,'mouse',false,time);
  const first=take(0,1000), second=take(0,1300), wrongCell=take(1,59000), last=take(0,59990);
  assert.deepEqual(round.attempts.map(a=>[a.clipStartMs,a.clipEndMs]),[[0,1400],[1400,1700],[1700,59400],[59400,60000]]);
  assert.equal(round.errors,1);
  assert.deepEqual(round.rateBounds(60000),{low:0,high:score(3,1,60000,12250),unknown:3});
  const seven={symbol:'7',audioActive:true,hasSpokenDigit:true};
  round.resolveVoice(last,seven);
  round.resolveVoice(wrongCell,seven);
  round.resolveVoice(second,{...seven,hasSpokenDigit:false});
  round.resolveVoice(first,seven);
  assert.deepEqual([round.correct,round.errors,round.pending],[2,2,0]);
  assert.deepEqual(round.rateBounds(60000),{low:0,high:0,unknown:0});
  assert.equal(take(0,60000),null);
  assert.equal(round.report().audioCutDelayMs,400);
});

test('the public grader has a fixed setup, a short guide, practice, and no recording history', async () => {
  const forbidden = () => assert.fail('Private backend must not be reached');
  const data=readFileSync(new URL('../dist/index.html',import.meta.url),'utf8');
  const app=gameServer(forbidden,forbidden,forbidden,{'/index.html':{type:'text/html',data}});
  for (const path of ['/api/recordings','/api/recordings/example/audio.wav','/mcp']) {
    assert.equal((await app.fetch(new Request('https://example.com'+path),{PUBLIC_GAME:'1',BUCKET:{}})).status,404);
  }
  const markup=await (await app.fetch(new Request('https://example.com/'),{PUBLIC_GAME:'1'})).text();
  assert.match(markup,/<title>GridSpeak/);
  assert.match(markup,/Start 60s practice/);
  assert.match(markup,/Start scored run/);
  assert.match(markup,/Say <strong>“zero”<\/strong> out loud as you click or tap/);
  assert.match(markup,/The next target appears automatically/);
  for (const image of ['guide-find.png','guide-zero.png','guide-next.png']) assert.ok(markup.includes('src="./'+image+'"'));
  assert.match(markup,/<h2 id="monitor-title">Run monitor<\/h2>/);
  assert.doesNotMatch(markup,/id="recording-status"|audio saved privately/i);
  assert.doesNotMatch(markup,/class="play-tools"|id="say-cue"|id="cue-symbol"|id="voice-status"|stores the audio privately/);
  assert.doesNotMatch(markup,/History|Experimental|Input settings|audio-tail|practice-timing|other-timing|fixed400|name="growth"/);
});

test('an absent speech decision cannot earn a joint hit', () => {
  const round=new Round(true,0,{mode:'voice'},()=>7);
  const a=round.commitVoice(0,null,'mouse',false,250);
  round.resolveVoice(a,{audioActive:true,symbol:'7'});
  assert.equal(a.correct,false);
});
