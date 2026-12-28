import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  // Riproduce il controllo entrypoint e il JSON del CLI senza accedere a GCS.
  writeFileSync(join(source, 'runner/lib/gcs-git.mjs'), `
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, gitDir] = process.argv.slice(2);
  assert.equal(command, 'sync');
  assert.equal(gitDir, process.env.CORPUS_MIRROR_DIR + '/origin.git');
  const sha = execFileSync('git', ['--git-dir=' + gitDir, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  const result = { repo: 'corpus', sha, advanced: false, fetched: 0 };
  switch (process.env.SYNC_FIXTURE) {
    case 'silent': break;
    case 'malformed': console.log('sync ok'); break;
    case 'wrong-sha': console.log(JSON.stringify({ ...result, sha: '0'.repeat(40) })); break;
    default: console.log(JSON.stringify(result));
  }
}
`);
  writeFileSync(join(source, 'content/articolo.md'), 'testo\n');
  writeFileSync(join(source, 'data/uno.json'), '{}\n');
  git(source, 'init', '--quiet', '-b', 'main');
  git(source, 'add', '-A');
  git(source, 'commit', '--quiet', '-m', 'prova');
  const mirror = join(dir, 'mirror');
  mkdirSync(mirror);
  git(dir, 'clone', '--quiet', '--bare', source, join(mirror, 'origin.git'));
  const toolTmp = join(dir, 'tmp');
  const toolAlias = join(dir, 'tmp-alias');
  mkdirSync(toolTmp);
  symlinkSync(toolTmp, toolAlias);
  return {
    dir,
    mirror,
    run: (...args) => runSync('up-to-date', ...args),
    runSync,
  };

  function runSync(mode, ...args) {
    const env = {
      ...process.env,
      TMPDIR: toolAlias,
      CORPUS_MIRROR_DIR: mirror,
      CORPUS_NODE_MODULES: dir,
      GOOGLE_APPLICATION_CREDENTIALS: join(dir, 'unused'),
      SYNC_FIXTURE: mode,
    };
    return spawnSync(SCRIPT, args, { env, encoding: 'utf8' });
  }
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
  const sync = run('--sync');
  assert.equal(sync.status, 0, sync.stderr);
  assert.equal(sync.stdout, '');
  assert.equal(JSON.parse(sync.stderr).advanced, false);
  assert.equal(run().status, 64);
  rmSync(join(mirror, 'origin.git'), { recursive: true });
  const missing = run(join(dir, 'altra'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /manca .*origin\.git/u);
  assert.ok(!existsSync(join(dir, 'altra')));
});

test('un falso successo di sync ferma anche la creazione del clone', (t) => {
  const { dir, runSync } = fixture(t);
  const target = join(dir, 'copia');
  for (const mode of ['silent', 'malformed', 'wrong-sha']) {
    const result = runSync(mode, target);
    assert.equal(result.status, 1, mode);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /sync del mirror senza un risultato valido per main/u);
    assert.ok(!existsSync(target), mode);
  }
});
