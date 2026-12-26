import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../bin/corpus-clone', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Prova', '-c', 'user.email=prova@example.invalid', ...args], { cwd, encoding: 'utf8' });

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'corpus-clone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'source');
  mkdirSync(join(source, 'runner/lib'), { recursive: true });
  mkdirSync(join(source, 'content'));
  mkdirSync(join(source, 'data'));
  // Al posto dello strumento vero: registra il comando, senza rete.
  writeFileSync(join(source, 'runner/lib/gcs-git.mjs'), "import { appendFileSync } from 'node:fs';\nappendFileSync(process.env.TRACE, process.argv.slice(2).join(' ') + '\\n');\n");
  writeFileSync(join(source, 'content/articolo.md'), 'testo\n');
  writeFileSync(join(source, 'data/uno.json'), '{}\n');
  git(source, 'init', '--quiet', '-b', 'main');
  git(source, 'add', '-A');
  git(source, 'commit', '--quiet', '-m', 'prova');
  const mirror = join(dir, 'mirror');
  mkdirSync(mirror);
  git(dir, 'clone', '--quiet', '--bare', source, join(mirror, 'origin.git'));
  const env = { ...process.env, CORPUS_MIRROR_DIR: mirror, CORPUS_NODE_MODULES: dir, TRACE: join(dir, 'trace') };
  return { dir, mirror, run: (...args) => spawnSync(SCRIPT, args, { env, encoding: 'utf8' }) };
}

const skip = process.platform === 'darwin' ? false : 'usa lockf e cp -c di macOS';

test('copia sparse dal mirror, coi percorsi chiesti in più', { skip }, (t) => {
  const { dir, run } = fixture(t);
  const target = join(dir, 'copia');
  const result = run(target, 'data');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.trim().endsWith('copia/repo'));
  assert.ok(existsSync(join(target, 'origin.git/HEAD')));
  assert.ok(existsSync(join(target, 'repo/runner/lib/gcs-git.mjs')));
  assert.ok(existsSync(join(target, 'repo/data/uno.json')));
  assert.ok(!existsSync(join(target, 'repo/content/articolo.md')));
  assert.equal(run(target).status, 73, 'non sovrascrive una copia esistente');
});

test('--full porta tutto; --sync tocca solo il mirror; senza mirror si ferma', { skip }, (t) => {
  const { dir, mirror, run } = fixture(t);
  assert.equal(run('--full', join(dir, 'intera')).status, 0);
  assert.ok(existsSync(join(dir, 'intera/repo/content/articolo.md')));
  assert.equal(run('--sync').status, 0);
  assert.equal(run().status, 64);
  rmSync(join(mirror, 'origin.git'), { recursive: true });
  const missing = run(join(dir, 'altra'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /manca .*origin\.git/u);
  assert.ok(!existsSync(join(dir, 'altra')));
});
