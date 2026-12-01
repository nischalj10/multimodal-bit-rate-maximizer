import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('../run.sh', import.meta.url));

test('local grading accepts a key flag or the environment without printing the key', async t => {
  const bin = await mkdtemp(join(tmpdir(), 'gridspeak-launcher-'));
  t.after(() => rm(bin, {recursive:true, force:true}));
  // Check the environment and arguments at the point Node would start the backend.
  await writeFile(join(bin, 'node'), `#!/bin/sh
if [ "$1" = -e ]; then exit 0; fi
[ "$#" -eq 1 ] && [ "$1" = server/local.mjs ] && [ "$GEMINI_API_KEY" = "$EXPECTED_KEY" ]
`, {mode:0o755});
  const fallback = 'test-environment-key', override = 'test-flag-key';
  function launch(args, expected) {
    const result = spawnSync(launcher, args, {encoding:'utf8', env:{
      ...process.env, PATH:bin + ':' + process.env.PATH, GEMINI_API_KEY:fallback, EXPECTED_KEY:expected
    }});
    assert.ifError(result.error);
    assert.ok(![fallback,override].some(key => (result.stdout + result.stderr).includes(key)));
    return result.status;
  }
  assert.equal(launch(['--local'],fallback),0);
  assert.equal(launch(['--local','--gemini-api-key=' + override],override),0);
  assert.equal(launch(['--gemini-api-key',override,'--local'],override),0);
  assert.equal(launch(['--local','--gemini-api-key='],fallback),2);
  assert.equal(launch(['--hosted','--gemini-api-key=' + override],fallback),2);
});
