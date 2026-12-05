import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { stdinNotForwardedViolation } from '../bin/github-coordinator-client.mjs';

const ROOT = join(import.meta.dirname, '..');
const split = (line) => line.split(' ');

const REFUSED = [
  'secret set PROVA',
  'secret set PROVA --repo o/r',
  'secret set PROVA --no-store',
  'api repos/o/r/x --input -',
  'api repos/o/r/x --input=-',
  'pr create --title t --body-file -',
  'pr create --body-file=-',
  'pr create -F -',
  'issue comment 3 --body-file -',
  'issue edit 3 -F -',
  'release create v1 --notes-file -',
  'release create v1 -F -',
];

const ALLOWED = [
  'secret set PROVA --body x',
  'secret set PROVA -b x',
  'secret set PROVA --body-file /tmp/k',
  'secret set PROVA --env-file /tmp/env',
  'secret set -f /tmp/env',
  'secret list --repo o/r',
  'api -X GET repos/o/r/x -F x=1',
  'api -X POST repos/o/r/x -F read_only=false -f title=t',
  'api repos/o/r/x --input /tmp/body.json',
  'pr create --body-file /tmp/body.md',
  'pr create --body x',
  'pr list',
  'release create v1 --notes-file /tmp/n.md',
];

for (const line of REFUSED) {
  test(`rifiutato: gh ${line}`, () => {
    const message = stdinNotForwardedViolation(split(line));
    assert.match(message || '', /stdin non viene inoltrato/);
  });
}

for (const line of ALLOWED) {
  test(`ammesso: gh ${line}`, () => {
    assert.equal(stdinNotForwardedViolation(split(line)), null);
  });
}

test('il client esce con 2 prima di toccare il socket', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-refuse-stdin-'));
  try {
    const result = spawnSync(process.execPath, [join(ROOT, 'bin', 'gh-frontaliere'), 'secret', 'set', 'PROVA'], {
      input: 'valore',
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, FRONTALIERE_GH_STATE_DIR: dir },
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /--body-file \/percorso\/assoluto/);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
