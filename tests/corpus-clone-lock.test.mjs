import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const wrapper = fileURLToPath(new URL('../bin/corpus-clone', import.meta.url));
const helper = fileURLToPath(new URL('../bin/corpus-clone-lock.py', import.meta.url));
const nativeLockf = existsSync('/usr/bin/lockf');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'corpus-clone-lock-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

async function waitForFile(path) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (statSync(path, { throwIfNoEntry: false })?.size > 0) return;
    await delay(20);
  }
  assert.fail(`file sentinella assente: ${path}`);
}

test('timeout, interoperabilità e lock ereditato dopo la fine del genitore', async (t) => {
  const dir = fixture(t);
  const lock = join(dir, '.lock');
  const ready = join(dir, 'ready');
  const sentinel = join(dir, 'entered');
  const contender = ['-c', 'touch "$1"', 'sh', sentinel];
  const owner = spawn('python3', [helper, '0', lock, '/bin/sh', '-c',
    'sleep 30 & child=$!; echo "$child" > "$1"; wait "$child"', 'sh', ready],
  { stdio: 'ignore' });
  const ownerExit = new Promise((resolve, reject) => {
    owner.once('exit', (code, signal) => resolve({ code, signal }));
    owner.once('error', reject);
  });
  t.after(() => owner.kill('SIGKILL'));
  await waitForFile(ready);
  const child = Number(readFileSync(ready, 'utf8').trim());
  assert.ok(Number.isInteger(child) && child > 1);
  let childRunning = true;
  t.after(() => {
    if (childRunning) process.kill(child, 'SIGKILL');
  });
  const inode = statSync(lock).ino;

  owner.kill('SIGTERM');
  assert.deepEqual(await ownerExit, { code: null, signal: 'SIGTERM' });
  await assert.rejects(
    run('python3', [helper, '1', lock, '/bin/sh', ...contender], { timeout: 5000 }),
    { code: 75, stderr: /lock occupato/ },
  );

  if (process.platform === 'darwin') {
    // Apple's lockf(1) opens the named file using O_EXLOCK.
    await run('python3', ['-c', `
import os, sys
try:
    os.open(sys.argv[1], os.O_RDONLY | os.O_EXLOCK | os.O_NONBLOCK)
except BlockingIOError:
    sys.exit(0)
sys.exit("O_EXLOCK unexpectedly succeeded")
`, lock]);
  }

  assert.equal(existsSync(sentinel), false);
  process.kill(child, 'SIGTERM');
  childRunning = false;
  await run('python3', [helper, '2', lock, '/bin/sh', ...contender]);
  assert.equal(existsSync(sentinel), true);
  assert.equal(statSync(lock).ino, inode);
});

test('un comando mancante libera il lock senza cambiare inode', async (t) => {
  const dir = fixture(t);
  const lock = join(dir, '.lock');
  await assert.rejects(run('python3', [helper, '0', lock, join(dir, 'missing')]), { code: 1 });
  const inode = statSync(lock).ino;
  const result = await run('python3', [helper, '0', lock, '/bin/echo', 'sentinella']);
  assert.equal(result.stdout.trim(), 'sentinella');
  assert.equal(statSync(lock).ino, inode);
});

test('il wrapper prende il lock e rifiuta un percorso .lock non utilizzabile', (t) => {
  const dir = fixture(t);
  const lock = join(dir, '.lock');
  const env = { ...process.env, CORPUS_MIRROR_DIR: dir, HOME: dir };
  delete env.GOOGLE_APPLICATION_CREDENTIALS;
  delete env.CORPUS_CLONE_LOCKED;
  const invoke = () => spawnSync('/bin/bash', [wrapper, '--sync'], { env, encoding: 'utf8', timeout: 5000 });

  const acquired = invoke();
  assert.equal(acquired.status, 1);
  assert.match(acquired.stderr, /manca .*origin\.git/);
  assert.equal(statSync(lock).isFile(), true);

  rmSync(lock);
  symlinkSync(join(dir, 'absent', 'lock'), lock);
  const refused = invoke();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /\.lock/);
  assert.doesNotMatch(refused.stderr, /manca .*origin\.git/);
});

test('il wrapper si ferma se mancano sia lockf sia python3', { skip: nativeLockf }, (t) => {
  const dir = fixture(t);
  for (const tool of ['dirname', 'mkdir', 'chmod']) {
    const path = ['/bin', '/usr/bin'].map((base) => join(base, tool)).find(existsSync);
    symlinkSync(path, join(dir, tool));
  }
  const result = spawnSync('/bin/bash', [wrapper, '--sync'], {
    env: { PATH: dir, HOME: dir, CORPUS_MIRROR_DIR: join(dir, 'fixture') },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 69);
  assert.match(result.stderr, /serve python3/);
  assert.doesNotMatch(result.stderr, /manca .*origin\.git/);
});
