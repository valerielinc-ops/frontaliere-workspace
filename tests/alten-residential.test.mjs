import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'bin', 'alten-residential');

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(cwd, ...args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(path, content, mode) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  if (mode) chmodSync(path, mode);
}

// Un "sito" finto: origin bare + clone con node_modules, il fetcher e file
// pesanti che lo sparse deve lasciare fuori.
function fixture() {
  const base = tempDir('alten-residential-test-');
  const origin = join(base, 'origin.git');
  const seed = join(base, 'seed');
  const site = join(base, 'site');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  write(join(seed, 'package.json'), '{"type":"module"}\n');
  write(join(seed, 'scripts/residential/alten-snapshot.mjs'), [
    "import fs from 'node:fs';",
    "const log = process.env.FAKE_FETCHER_LOG;",
    "fs.appendFileSync(log, JSON.stringify({ args: process.argv.slice(2), cfg: process.env.CLOUDSDK_CONFIG || '', cwd: process.cwd() }) + '\\n');",
    "process.exitCode = Number(process.env.FAKE_EXIT || 0);",
    '',
  ].join('\n'));
  write(join(seed, 'data/canton-url-slugs.json'), '{}\n');
  write(join(seed, 'data/related-search-candidates.json'), '[]\n');
  write(join(seed, 'data/jobs/big.json'), '[]\n');
  write(join(seed, 'public/images/photo.txt'), 'x\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'seed');
  git(base, 'clone', '-q', '--bare', seed, origin);
  git(base, 'clone', '-q', origin, site);
  mkdirSync(join(site, 'node_modules'));
  const home = join(base, 'home');
  mkdirSync(home);
  const bin = join(base, 'bin');
  write(join(bin, 'gcloud'), '#!/bin/sh\necho "$@" >>"$FAKE_GCLOUD_LOG"\necho "cfg=$CLOUDSDK_CONFIG" >>"$FAKE_GCLOUD_LOG"\nexit 0\n', 0o755);
  write(join(bin, 'launchctl'), '#!/bin/sh\necho "$@" >>"$FAKE_LAUNCHCTL_LOG"\nexit 0\n', 0o755);
  write(join(bin, 'plutil'), '#!/bin/sh\nexit 0\n', 0o755);
  write(join(base, 'sa.json'), '{"fake":"key-material-must-never-be-printed"}\n');
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    AR_WORKSPACE: ROOT,
    AR_SITE_REPO: site,
    AR_RUNNER_DIR: join(home, 'runner'),
    AR_GCLOUD_CONFIG: join(home, 'gcloud-cfg'),
    AR_SA_KEY: join(base, 'sa.json'),
    AR_LOG_DIR: join(home, 'logs'),
    AR_LAUNCH_AGENTS_DIR: join(home, 'agents'),
    AR_LAUNCHCTL_BIN: join(bin, 'launchctl'),
    AR_PLUTIL_BIN: join(bin, 'plutil'),
    AR_RETRY_DELAY_S: '0',
    FAKE_FETCHER_LOG: join(base, 'fetcher.log'),
    FAKE_GCLOUD_LOG: join(base, 'gcloud.log'),
    FAKE_LAUNCHCTL_LOG: join(base, 'launchctl.log'),
  };
  return { base, home, site, env };
}

function run(env, ...args) {
  return spawnSync('/bin/bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
}

function fetcherCalls(fx) {
  if (!existsSync(fx.env.FAKE_FETCHER_LOG)) return [];
  return readFileSync(fx.env.FAKE_FETCHER_LOG, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('run --dry-run builds a sparse detached worktree and runs the fetcher without upload', () => {
  const fx = fixture();
  try {
    const result = run(fx.env, 'run', '--dry-run');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const wt = join(fx.home, 'runner', 'site');
    assert.ok(existsSync(join(wt, 'scripts/residential/alten-snapshot.mjs')));
    assert.ok(existsSync(join(wt, 'data/canton-url-slugs.json')));
    assert.ok(!existsSync(join(wt, 'data/related-search-candidates.json')), 'big top-level data files stay out');
    assert.ok(!existsSync(join(wt, 'data/jobs')), 'data/jobs must stay out of the sparse worktree');
    assert.ok(!existsSync(join(wt, 'public/images')), 'public/images must stay out of the sparse worktree');
    assert.ok(lstatSync(join(wt, 'node_modules')).isSymbolicLink());
    assert.equal(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'worktree must be detached');
    assert.equal(git(wt, 'rev-parse', 'HEAD'), git(fx.site, 'rev-parse', 'origin/main'));
    const calls = fetcherCalls(fx);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ['--dry-run', '--out', join(fx.home, 'runner', 'dry-run')]);
    assert.equal(calls[0].cfg, join(fx.home, 'gcloud-cfg'));
    assert.match(readFileSync(join(fx.home, 'logs', 'alten-residential.log'), 'utf8'), /giro riuscito/);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('a second run moves the worktree to the new origin/main and keeps it sparse', () => {
  const fx = fixture();
  try {
    assert.equal(run(fx.env, 'run', '--dry-run').status, 0);
    const other = join(fx.base, 'other');
    git(fx.base, 'clone', '-q', join(fx.base, 'origin.git'), other);
    write(join(other, 'scripts/new.mjs'), 'export {};\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'second');
    git(other, 'push', '-q', 'origin', 'main');
    assert.equal(run(fx.env, 'run', '--dry-run').status, 0);
    const wt = join(fx.home, 'runner', 'site');
    assert.ok(existsSync(join(wt, 'scripts/new.mjs')));
    assert.ok(!existsSync(join(wt, 'public/images')));
    assert.equal(git(wt, 'rev-parse', 'HEAD'), git(other, 'rev-parse', 'HEAD'));
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('a real run without the isolated gcloud config asks for install and runs nothing', () => {
  const fx = fixture();
  try {
    const result = run(fx.env, 'run');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /alten-residential install/);
    assert.equal(fetcherCalls(fx).length, 0);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('challenge (3) and incomplete copy (4) are not retried; a generic failure is retried once', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    for (const [code, expectedCalls] of [[3, 1], [4, 1], [1, 2], [5, 2]]) {
      rmSync(fx.env.FAKE_FETCHER_LOG, { force: true });
      const result = run({ ...fx.env, FAKE_EXIT: String(code) }, 'run');
      assert.equal(result.status, code, `exit ${code}: ${result.stdout}${result.stderr}`);
      assert.equal(fetcherCalls(fx).length, expectedCalls, `exit ${code}`);
      assert.deepEqual(fetcherCalls(fx)[0].args, [], 'a real run passes no flags to the fetcher');
    }
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('a held lock makes a second run exit 75 without touching anything', () => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.home, 'runner', 'run.lock'), { recursive: true });
    const result = run(fx.env, 'run', '--dry-run');
    assert.equal(result.status, 75);
    assert.equal(fetcherCalls(fx).length, 0);
    assert.ok(existsSync(join(fx.home, 'runner', 'run.lock')), 'a lock held by someone else is not removed');
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('run stops when the fetcher is not on the site ref yet', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_SITE_REF: 'origin/does-not-exist' }, 'run', '--dry-run');
    assert.equal(result.status, 1);
    assert.equal(fetcherCalls(fx).length, 0);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('install writes an isolated gcloud config, a 07:30/19:30 plist and never prints the key', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'install');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const gcloudLog = readFileSync(fx.env.FAKE_GCLOUD_LOG, 'utf8');
    assert.match(gcloudLog, /auth activate-service-account --key-file=.*sa\.json/);
    assert.match(gcloudLog, /config set project frontaliere-ticino/);
    assert.ok(gcloudLog.includes(`cfg=${fx.env.AR_GCLOUD_CONFIG}`), 'gcloud must run with the isolated CLOUDSDK_CONFIG');
    assert.ok(!(result.stdout + result.stderr).includes('key-material-must-never-be-printed'));
    const plistPath = join(fx.home, 'agents', 'ch.frontaliere.alten-residential.plist');
    assert.ok(existsSync(plistPath));
    const parsed = spawnSync('python3', ['-I', '-c', [
      'import json, plistlib, sys',
      'print(json.dumps(plistlib.load(open(sys.argv[1], "rb"))))',
    ].join('\n'), plistPath], { encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
    const plist = JSON.parse(parsed.stdout);
    assert.equal(plist.Label, 'ch.frontaliere.alten-residential');
    assert.deepEqual(plist.ProgramArguments, ['/bin/bash', join(ROOT, 'bin', 'alten-residential'), 'run']);
    assert.deepEqual(plist.StartCalendarInterval, [{ Hour: 7, Minute: 30 }, { Hour: 19, Minute: 30 }]);
    assert.equal(plist.RunAtLoad, false);
    assert.equal(plist.WorkingDirectory, fx.home);
    assert.ok(plist.EnvironmentVariables.PATH.split(':').includes('/usr/bin'));
    assert.ok(!readFileSync(plistPath, 'utf8').includes('key-material-must-never-be-printed'));
    assert.equal(existsSync(fx.env.FAKE_LAUNCHCTL_LOG), false, 'AR_NO_LAUNCHCTL must not touch launchctl');
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('install loads the agent with launchctl bootstrap and uninstall boots it out', () => {
  const fx = fixture();
  try {
    const installed = run(fx.env, 'install');
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    const calls = readFileSync(fx.env.FAKE_LAUNCHCTL_LOG, 'utf8');
    assert.match(calls, /bootout gui\/\d+\/ch\.frontaliere\.alten-residential/);
    assert.match(calls, /bootstrap gui\/\d+ .*ch\.frontaliere\.alten-residential\.plist/);
    const removed = run(fx.env, 'uninstall');
    assert.equal(removed.status, 0);
    assert.ok(!existsSync(join(fx.home, 'agents', 'ch.frontaliere.alten-residential.plist')));
    assert.match(readFileSync(fx.env.FAKE_LAUNCHCTL_LOG, 'utf8'), /bootout gui\/\d+\/ch\.frontaliere\.alten-residential\n$/);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('install refuses a workspace under a TCC-protected folder', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1', AR_WORKSPACE: join(fx.home, 'Documents', 'ws') }, 'install');
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /TCC/);
    assert.equal(existsSync(join(fx.home, 'agents')), false);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});

test('status works with nothing installed and does not fail', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'status');
    assert.equal(result.status, 0);
    assert.match(result.stdout, /non caricato/);
    assert.match(result.stdout, /worktree dedicato: assente/);
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});
