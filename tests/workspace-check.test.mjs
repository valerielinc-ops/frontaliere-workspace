// bin/workspace-check.mjs: la suite della CI vive nello script, lo Stop hook
// la esegue sui file toccati. Qui si verifica che la selezione dei file e dei
// test sia quella attesa e che lo Stop hook blocchi solo nei linked worktree
// del repo root, smetta dopo MAX_ATTEMPTS e non ripeta controlli gia' verdi.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  MAX_ATTEMPTS,
  SLOW_TESTS,
  SUITE,
  changedFiles,
  relatedTests,
  runChecks,
  stopHook,
  suiteFiles,
  workspaceWorktree,
} from '../bin/workspace-check.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const WORKSPACE_ORIGIN = 'https://github.com/valerielinc-ops/frontaliere-workspace.git';

function git(cwd, ...args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function repo({ origin = WORKSPACE_ORIGIN } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-check-'));
  const main = join(dir, 'main');
  spawnSync('git', ['init', '-q', '-b', 'main', main]);
  git(main, 'config', 'user.email', 'test@example.invalid');
  git(main, 'config', 'user.name', 'test');
  git(main, 'remote', 'add', 'origin', origin);
  writeFileSync(join(main, 'README.md'), 'base\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'base');
  const base = git(main, 'rev-parse', 'HEAD');
  const worktree = join(dir, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'feat', worktree);
  return { dir, main, worktree, base, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function silentIo() {
  const io = { stdout: '', stderr: '' };
  io.out = (text) => { io.stdout += text; };
  io.err = (text) => { io.stderr += text; };
  return io;
}

test('la suite comprende ogni file di test che la CI eseguiva, senza doppioni', () => {
  const files = suiteFiles();
  assert.equal(new Set(files).size, files.length);
  for (const file of files) assert.ok(readFileSync(join(ROOT, file)), file);
  assert.ok(SUITE.some((group) => group.files.includes('tests/workspace-check.test.mjs')));
});

test('i test lenti appartengono alla suite', () => {
  const files = new Set(suiteFiles());
  for (const slow of SLOW_TESTS) assert.ok(files.has(slow), slow);
});

test('il workflow PR sanity esegue la suite tramite lo script, non con un elenco proprio', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/pr-sanity.yml'), 'utf8');
  assert.match(workflow, /node bin\/workspace-check\.mjs --all/);
  assert.doesNotMatch(workflow, /node --test /);
});

test('i test legati sono quelli che nominano il file cambiato', () => {
  const selected = relatedTests(ROOT, ['bin/git-safety-policy.mjs']);
  assert.ok(selected.includes('bin/git-safety-policy.test.mjs'));
  assert.ok(!selected.includes('tests/residential-fetch.test.mjs'));
  assert.ok(relatedTests(ROOT, ['.claude/settings.json']).includes('tests/hook-dispatch.test.mjs'));
  // Il nome si compone a runtime: scritto per intero comparirebbe in questo test.
  assert.deepEqual(relatedTests(ROOT, [['nessun', 'file', 'collegato.txt'].join('-')]), []);
});

test('changedFiles vede modifiche tracciate e file nuovi, non i file cancellati', () => {
  const r = repo();
  try {
    writeFileSync(join(r.worktree, 'README.md'), 'modificato\n');
    writeFileSync(join(r.worktree, 'nuovo.json'), '{}\n');
    const { files } = changedFiles(r.worktree, { base: r.base });
    assert.deepEqual(files, ['README.md', 'nuovo.json']);
  } finally {
    r.cleanup();
  }
});

test('runChecks segnala JSON non valido e ignora le fixture', () => {
  const r = repo();
  try {
    writeFileSync(join(r.worktree, 'rotto.json'), '{ "a": ');
    const result = runChecks(r.worktree, { files: ['rotto.json', 'tests/fixtures/rotto.json'], tests: [] });
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0].title, /JSON non valido: rotto\.json/);
  } finally {
    r.cleanup();
  }
});

test('lo Stop hook non interviene fuori dai linked worktree del repo root', () => {
  const other = repo({ origin: 'https://github.com/valerielinc-ops/frontaliere-si-o-no.git' });
  const root = repo();
  const state = mkdtempSync(join(tmpdir(), 'workspace-check-state-'));
  try {
    for (const target of [other.worktree, root.main]) {
      writeFileSync(join(target, 'rotto.json'), '{');
      const io = silentIo();
      const env = { WORKSPACE_CHECK_STATE_DIR: state, WORKSPACE_CHECK_BASE: root.base };
      assert.equal(stopHook(JSON.stringify({ session_id: 's', cwd: target }), env, io), 0, target);
      assert.equal(io.stdout, '');
    }
    assert.equal(workspaceWorktree(root.main), null);
    assert.equal(workspaceWorktree(root.worktree), git(root.worktree, 'rev-parse', '--show-toplevel'));
  } finally {
    other.cleanup();
    root.cleanup();
    rmSync(state, { recursive: true, force: true });
  }
});

test('lo Stop hook blocca con exit 2, poi smette dopo MAX_ATTEMPTS esiti rossi', () => {
  const r = repo();
  const state = mkdtempSync(join(tmpdir(), 'workspace-check-state-'));
  const env = { WORKSPACE_CHECK_STATE_DIR: state, WORKSPACE_CHECK_BASE: r.base };
  const input = JSON.stringify({ session_id: 'sessione-rossa', cwd: r.worktree });
  try {
    writeFileSync(join(r.worktree, 'rotto.json'), '{');
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const io = silentIo();
      assert.equal(stopHook(input, env, io), 2, `tentativo ${attempt}`);
      assert.match(io.stderr, /JSON non valido: rotto\.json/);
      assert.match(io.stderr, new RegExp(`tentativo ${attempt} di ${MAX_ATTEMPTS}`));
      assert.equal(JSON.parse(io.stdout).decision, 'block');
    }
    const giveUp = silentIo();
    assert.equal(stopHook(input, env, giveUp), 0);
    assert.match(JSON.parse(giveUp.stdout).systemMessage, /smetto di bloccare/);
    const after = silentIo();
    assert.equal(stopHook(input, env, after), 0);
    assert.equal(after.stdout, '', 'l avviso compare una volta sola');
  } finally {
    r.cleanup();
    rmSync(state, { recursive: true, force: true });
  }
});

test('lo Stop hook lascia fermare quando i controlli tornano verdi e non li ripete', () => {
  const r = repo();
  const state = mkdtempSync(join(tmpdir(), 'workspace-check-state-'));
  const env = { WORKSPACE_CHECK_STATE_DIR: state, WORKSPACE_CHECK_BASE: r.base };
  const input = JSON.stringify({ session_id: 'sessione-verde', cwd: r.worktree });
  try {
    writeFileSync(join(r.worktree, 'dati.json'), '{');
    assert.equal(stopHook(input, env, silentIo()), 2);
    writeFileSync(join(r.worktree, 'dati.json'), '{"ok": true}\n');
    assert.equal(stopHook(input, env, silentIo()), 0);
    const [stateFile] = spawnSync('ls', [state], { encoding: 'utf8' }).stdout.trim().split('\n');
    const saved = JSON.parse(readFileSync(join(state, stateFile), 'utf8'));
    assert.equal(saved.ok, true);
    assert.equal(saved.attempts, 0);
    assert.equal(stopHook(input, env, silentIo()), 0);
  } finally {
    r.cleanup();
    rmSync(state, { recursive: true, force: true });
  }
});

test('dopo la resa un verde azzera il conteggio e il rosso successivo blocca di nuovo', () => {
  const r = repo();
  const state = mkdtempSync(join(tmpdir(), 'workspace-check-state-'));
  const env = { WORKSPACE_CHECK_STATE_DIR: state, WORKSPACE_CHECK_BASE: r.base };
  const input = JSON.stringify({ session_id: 'sessione-resa', cwd: r.worktree });
  try {
    writeFileSync(join(r.worktree, 'rotto.json'), '{');
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) assert.equal(stopHook(input, env, silentIo()), 2);
    assert.equal(stopHook(input, env, silentIo()), 0, 'resa dopo MAX_ATTEMPTS');
    writeFileSync(join(r.worktree, 'rotto.json'), '{"ok": true}\n');
    assert.equal(stopHook(input, env, silentIo()), 0, 'verde');
    writeFileSync(join(r.worktree, 'altro.json'), '[');
    const io = silentIo();
    assert.equal(stopHook(input, env, io), 2, 'il conteggio riparte da capo');
    assert.match(io.stderr, /tentativo 1 di/);
  } finally {
    r.cleanup();
    rmSync(state, { recursive: true, force: true });
  }
});

test('un runner di test ucciso da un segnale e\' un fallimento, anche senza budget', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-check-signal-'));
  try {
    // SIGKILL perche' il runner di node --test intercetta SIGTERM ed esce con 1.
    writeFileSync(join(dir, 'kill.test.mjs'), "process.kill(process.ppid, 'SIGKILL');\n");
    const result = runChecks(dir, { files: [], tests: ['kill.test.mjs'] });
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0].output, /segnale SIGKILL/);
    assert.deepEqual(result.notes, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WORKSPACE_CHECK_STOP_HOOK=0 spegne lo Stop hook', () => {
  const r = repo();
  try {
    writeFileSync(join(r.worktree, 'rotto.json'), '{');
    const env = { WORKSPACE_CHECK_STOP_HOOK: '0', WORKSPACE_CHECK_BASE: r.base };
    assert.equal(stopHook(JSON.stringify({ cwd: r.worktree }), env, silentIo()), 0);
  } finally {
    r.cleanup();
  }
});
