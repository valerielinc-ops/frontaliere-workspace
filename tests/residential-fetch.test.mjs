import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'bin', 'residential-fetch');
const WRAPPER = join(ROOT, 'bin', 'alten-residential');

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

// Un "sito" finto: origin bare + clone con node_modules, un registro con due
// membri, fetcher finti e file pesanti che lo sparse deve lasciare fuori.
const FAKE_MEMBERS = [
  { member: 'alpha', fetcher: 'scripts/residential/alpha-snapshot.mjs', sparse: ['/services/', '/data/canton-url-slugs.json'] },
  { member: 'beta', fetcher: 'scripts/residential/beta-snapshot.mjs', sparse: ['/services/', '/functions/src/'] },
];

const FAKE_FETCHER = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "const member = path.basename(process.argv[1]).replace('-snapshot.mjs', '');",
  "fs.appendFileSync(process.env.FAKE_FETCHER_LOG, JSON.stringify({ member, args: process.argv.slice(2), cfg: process.env.CLOUDSDK_CONFIG || '', role: process.env.RESIDENTIAL_ROLE || '', host: process.env.RESIDENTIAL_HOST || '', envMember: process.env.RESIDENTIAL_MEMBER || '', budget: process.env.RESIDENTIAL_BUDGET_FILE ? JSON.parse(fs.readFileSync(process.env.RESIDENTIAL_BUDGET_FILE, 'utf8')) : null }) + '\\n');",
  "process.exitCode = Number(process.env['FAKE_EXIT_' + member] || process.env.FAKE_EXIT || 0);",
  '',
].join('\n');

// Stesso contratto CLI di scripts/residential/members.mjs del sito.
const FAKE_REGISTRY_CLI = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  "const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'members.json');",
  "const members = JSON.parse(fs.readFileSync(file, 'utf8'));",
  "if (!Array.isArray(members) || members.length === 0) { console.error('registro vuoto'); process.exit(1); }",
  "if (process.argv[2] === '--list') for (const m of members) console.log(m.member + '\\t' + m.fetcher);",
  "else if (process.argv[2] === '--sparse') for (const p of new Set(members.flatMap((m) => m.sparse))) console.log(p);",
  // --roles --host <h>: righe da FAKE_ROLES (`m:ruolo:ore` separati da virgola), host annotato in FAKE_ROLES_HOST_LOG,
  // FAKE_ROLES_EXIT simula un sito che non conosce --roles. Senza FAKE_ROLES non stampa nulla (nessuna preferenza).
  "else if (process.argv[2] === '--roles') {",
  "  if (process.env.FAKE_ROLES_EXIT) { console.error('uso: members.mjs --list | --sparse'); process.exit(Number(process.env.FAKE_ROLES_EXIT)); }",
  "  if (process.argv[3] !== '--host' || !process.argv[4]) process.exit(64);",
  "  if (process.env.FAKE_ROLES_HOST_LOG) fs.appendFileSync(process.env.FAKE_ROLES_HOST_LOG, process.argv[4] + '\\n');",
  "  for (const spec of (process.env.FAKE_ROLES || '').split(',').filter(Boolean)) console.log(spec.split(':').join('\\t'));",
  "}",
  '',
].join('\n');

function fixture() {
  const base = tempDir('residential-fetch-test-');
  const origin = join(base, 'origin.git');
  const seed = join(base, 'seed');
  const site = join(base, 'site');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  write(join(seed, 'package.json'), '{"type":"module"}\n');
  write(join(seed, 'scripts/residential/members.json'), `${JSON.stringify(FAKE_MEMBERS, null, 2)}\n`);
  write(join(seed, 'scripts/residential/members.mjs'), FAKE_REGISTRY_CLI);
  write(join(seed, 'scripts/residential/alpha-snapshot.mjs'), FAKE_FETCHER);
  write(join(seed, 'scripts/residential/beta-snapshot.mjs'), FAKE_FETCHER);
  write(join(seed, 'services/svc.mjs'), 'export {};\n');
  write(join(seed, 'functions/src/f.js'), 'module.exports = {};\n');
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
  const latestDir = join(base, 'latest');
  mkdirSync(latestDir);
  // gcloud finto: `storage cat gs://b/residential/<m>/latest.json` legge $FAKE_LATEST_DIR/<m>.json.
  write(join(bin, 'gcloud'), [
    '#!/bin/sh',
    'echo "$@" >>"$FAKE_GCLOUD_LOG"',
    'echo "cfg=$CLOUDSDK_CONFIG" >>"$FAKE_GCLOUD_LOG"',
    'if [ "$1" = storage ] && [ "$2" = cat ]; then',
    '  m=$(printf "%s" "$3" | sed -e "s#.*/residential/##" -e "s#/latest.json##")',
    '  [ -f "$FAKE_LATEST_DIR/$m.json" ] && cat "$FAKE_LATEST_DIR/$m.json" && exit 0',
    '  exit 1',
    'fi',
    'exit 0',
    '',
  ].join('\n'), 0o755);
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
    RESIDENTIAL_HOST: 'testhost',
    FAKE_FETCHER_LOG: join(base, 'fetcher.log'),
    FAKE_GCLOUD_LOG: join(base, 'gcloud.log'),
    FAKE_LAUNCHCTL_LOG: join(base, 'launchctl.log'),
    FAKE_LATEST_DIR: latestDir,
  };
  delete env.RESIDENTIAL_FETCH_ROLE;
  delete env.AR_SECONDARY_FRESH_H;
  return { base, home, site, env, latestDir };
}

function run(env, ...args) {
  return spawnSync('/bin/bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
}

function fetcherCalls(fx) {
  if (!existsSync(fx.env.FAKE_FETCHER_LOG)) return [];
  return readFileSync(fx.env.FAKE_FETCHER_LOG, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function cleanup(fx) {
  rmSync(fx.base, { recursive: true, force: true });
}

function latest(fx, member, hoursAgo, extra = {}) {
  const fetchedAt = new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  write(join(fx.latestDir, `${member}.json`), `${JSON.stringify({ schema: 1, run: 'runs/20261216T000000Z/', fetchedAt, pages: 3, host: 'otherhost', role: 'primary', ...extra })}\n`);
}

function logText(fx) {
  return readFileSync(join(fx.home, 'logs', 'residential-fetch.log'), 'utf8');
}

function gcloudReadsOf(fx) {
  if (!existsSync(fx.env.FAKE_GCLOUD_LOG)) return [];
  return readFileSync(fx.env.FAKE_GCLOUD_LOG, 'utf8').split('\n').filter((line) => line.startsWith('storage cat'));
}

function plistOf(path) {
  const parsed = spawnSync('python3', ['-I', '-c', [
    'import json, plistlib, sys',
    'print(json.dumps(plistlib.load(open(sys.argv[1], "rb"))))',
  ].join('\n'), path], { encoding: 'utf8' });
  assert.equal(parsed.status, 0, parsed.stderr);
  return JSON.parse(parsed.stdout);
}

test('primary dry-run: sparse worktree = base + union of the members sparse, every member fetched without upload', () => {
  const fx = fixture();
  try {
    const result = run(fx.env, 'run', '--dry-run', '--role', 'primary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const wt = join(fx.home, 'runner', 'site');
    assert.ok(existsSync(join(wt, 'scripts/residential/members.json')));
    assert.ok(existsSync(join(wt, 'services/svc.mjs')), 'sparse of a member');
    assert.ok(existsSync(join(wt, 'functions/src/f.js')), 'sparse of another member');
    assert.ok(existsSync(join(wt, 'data/canton-url-slugs.json')));
    assert.ok(!existsSync(join(wt, 'data/related-search-candidates.json')), 'big top-level data files stay out');
    assert.ok(!existsSync(join(wt, 'data/jobs')), 'data/jobs must stay out of the sparse worktree');
    assert.ok(!existsSync(join(wt, 'public/images')), 'public/images must stay out of the sparse worktree');
    assert.ok(lstatSync(join(wt, 'node_modules')).isSymbolicLink());
    assert.equal(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'worktree must be detached');
    assert.equal(git(wt, 'rev-parse', 'HEAD'), git(fx.site, 'rev-parse', 'origin/main'));
    const calls = fetcherCalls(fx);
    assert.deepEqual(calls.map((call) => call.member), ['alpha', 'beta']);
    assert.deepEqual(calls[0].args, ['--dry-run', '--out', join(fx.home, 'runner', 'dry-run', 'alpha')]);
    assert.deepEqual(calls[1].args, ['--dry-run', '--out', join(fx.home, 'runner', 'dry-run', 'beta')]);
    assert.equal(calls[0].cfg, join(fx.home, 'gcloud-cfg'));
    assert.equal(calls[0].role, 'primary');
    assert.equal(calls[0].host, 'testhost');
    assert.match(logText(fx), /\[alpha\] giro riuscito/);
    assert.match(logText(fx), /riepilogo \(primary\): 2 scaricati, 0 saltati, 0 falliti su 2/);
    assert.equal(gcloudReadsOf(fx).length, 0, 'the primary never reads GCS before fetching');
  } finally {
    cleanup(fx);
  }
});

test('the role defaults to primary and RESIDENTIAL_FETCH_ROLE sets it; an unknown role is refused', () => {
  const fx = fixture();
  try {
    assert.equal(run(fx.env, 'run', '--dry-run').status, 0);
    assert.equal(fetcherCalls(fx)[0].role, 'primary');
    rmSync(fx.env.FAKE_FETCHER_LOG);
    assert.equal(run({ ...fx.env, RESIDENTIAL_FETCH_ROLE: 'secondary' }, 'run', '--dry-run').status, 0);
    assert.equal(fetcherCalls(fx)[0].role, 'secondary');
    rmSync(fx.env.FAKE_FETCHER_LOG);
    const bad = run(fx.env, 'run', '--dry-run', '--role', 'boss');
    assert.equal(bad.status, 64);
    assert.equal(fetcherCalls(fx).length, 0);
  } finally {
    cleanup(fx);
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
    cleanup(fx);
  }
});

test('adding a member to the site registry needs no change to the launcher', () => {
  const fx = fixture();
  try {
    assert.equal(run(fx.env, 'run', '--dry-run').status, 0);
    const other = join(fx.base, 'other');
    git(fx.base, 'clone', '-q', join(fx.base, 'origin.git'), other);
    write(join(other, 'scripts/residential/members.json'), `${JSON.stringify([...FAKE_MEMBERS, { member: 'gamma', fetcher: 'scripts/residential/gamma-snapshot.mjs', sparse: ['/data/gamma-extra.json'] }])}\n`);
    write(join(other, 'scripts/residential/gamma-snapshot.mjs'), FAKE_FETCHER);
    write(join(other, 'data/gamma-extra.json'), '{}\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'add gamma');
    git(other, 'push', '-q', 'origin', 'main');
    rmSync(fx.env.FAKE_FETCHER_LOG);
    assert.equal(run(fx.env, 'run', '--dry-run').status, 0);
    assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['alpha', 'beta', 'gamma']);
    assert.ok(existsSync(join(fx.home, 'runner', 'site', 'data/gamma-extra.json')), 'the new member sparse is applied');
  } finally {
    cleanup(fx);
  }
});

test('a real run without the isolated gcloud config asks for install and runs nothing', () => {
  const fx = fixture();
  try {
    const result = run(fx.env, 'run');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /residential-fetch install --role primary/);
    assert.equal(fetcherCalls(fx).length, 0);
  } finally {
    cleanup(fx);
  }
});

test('challenge (3) and incomplete copy (4) are not retried; a generic failure is retried once', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    for (const [code, expectedCalls] of [[3, 1], [4, 1], [1, 2], [5, 2]]) {
      rmSync(fx.env.FAKE_FETCHER_LOG, { force: true });
      const result = run({ ...fx.env, FAKE_EXIT_alpha: String(code) }, 'run', '--member', 'alpha');
      assert.equal(result.status, code, `exit ${code}: ${result.stdout}${result.stderr}`);
      assert.equal(fetcherCalls(fx).length, expectedCalls, `exit ${code}`);
      assert.deepEqual(fetcherCalls(fx)[0].args, [], 'a real run passes no flags to the fetcher');
    }
  } finally {
    cleanup(fx);
  }
});

test('a failing member does not stop the others and decides the exit code', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    const result = run({ ...fx.env, FAKE_EXIT_alpha: '3' }, 'run');
    assert.equal(result.status, 3, result.stdout + result.stderr);
    assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['alpha', 'beta']);
    assert.match(logText(fx), /riepilogo \(primary\): 1 scaricati, 0 saltati, 1 falliti su 2/);
    const reversed = run({ ...fx.env, FAKE_EXIT_beta: '4' }, 'run');
    assert.equal(reversed.status, 4);
  } finally {
    cleanup(fx);
  }
});

test('--member limits the run and an unknown member is an error', () => {
  const fx = fixture();
  try {
    assert.equal(run(fx.env, 'run', '--dry-run', '--member', 'beta').status, 0);
    assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['beta']);
    rmSync(fx.env.FAKE_FETCHER_LOG);
    const none = run(fx.env, 'run', '--dry-run', '--member', 'nope');
    assert.equal(none.status, 1);
    assert.equal(fetcherCalls(fx).length, 0);
  } finally {
    cleanup(fx);
  }
});

test('every fetcher gets its member and the budget file of the giro, which is removed at the end', () => {
  const fx = fixture();
  try {
    const result = run(fx.env, 'run', '--dry-run');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const calls = fetcherCalls(fx);
    assert.deepEqual(calls.map((call) => call.envMember), ['alpha', 'beta']);
    assert.deepEqual(calls[0].budget, { limit: 3000, used: 0 });
    assert.ok(!existsSync(join(fx.home, 'runner', 'giro-budget.json')), 'the counter must not outlive the giro');
    assert.match(logText(fx), /tetto 3000/);
  } finally {
    cleanup(fx);
  }
});

test('AR_GIRO_MAX_REQUESTS sets the limit of the giro; zero or non numeric values are refused before any fetch', () => {
  const fx = fixture();
  try {
    const custom = run({ ...fx.env, AR_GIRO_MAX_REQUESTS: '150' }, 'run', '--dry-run');
    assert.equal(custom.status, 0, custom.stdout + custom.stderr);
    assert.deepEqual(fetcherCalls(fx)[0].budget, { limit: 150, used: 0 });
    for (const bad of ['0', 'abc', '-5']) {
      const refused = run({ ...fx.env, AR_GIRO_MAX_REQUESTS: bad }, 'run', '--dry-run');
      assert.equal(refused.status, 64, `value ${bad}`);
    }
    assert.equal(fetcherCalls(fx).length, 2, 'refused runs fetch nothing');
  } finally {
    cleanup(fx);
  }
});

test('a lock younger than 4 hours is respected, an older one is taken over (a Workday giro can last hours)', () => {
  const fx = fixture();
  try {
    const lock = join(fx.home, 'runner', 'run.lock');
    mkdirSync(lock, { recursive: true });
    const ago = (minutes) => new Date(Date.now() - minutes * 60_000);
    utimesSync(lock, ago(100), ago(100));
    assert.equal(run(fx.env, 'run', '--dry-run').status, 75, 'a 100 minute old lock is still a running giro');
    assert.equal(fetcherCalls(fx).length, 0);
    utimesSync(lock, ago(300), ago(300));
    const taken = run(fx.env, 'run', '--dry-run');
    assert.equal(taken.status, 0, taken.stdout + taken.stderr);
    assert.equal(fetcherCalls(fx).length, 2);
  } finally {
    cleanup(fx);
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
    cleanup(fx);
  }
});

test('run stops when the registry is not on the site ref yet, or is invalid', () => {
  const fx = fixture();
  try {
    const missing = run({ ...fx.env, AR_SITE_REF: 'origin/does-not-exist' }, 'run', '--dry-run');
    assert.equal(missing.status, 1);
    assert.equal(fetcherCalls(fx).length, 0);
    const other = join(fx.base, 'other');
    git(fx.base, 'clone', '-q', join(fx.base, 'origin.git'), other);
    write(join(other, 'scripts/residential/members.json'), '[]\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'empty registry');
    git(other, 'push', '-q', 'origin', 'main');
    const invalid = run(fx.env, 'run', '--dry-run');
    assert.equal(invalid.status, 1);
    assert.match(invalid.stdout, /registro vuoto/);
    assert.equal(fetcherCalls(fx).length, 0);
  } finally {
    cleanup(fx);
  }
});

test('secondary skips every member whose copy on GCS is fresher than 8 h, without running the fetcher', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    latest(fx, 'alpha', 1);
    latest(fx, 'beta', 7.5);
    const result = run(fx.env, 'run', '--role', 'secondary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(fetcherCalls(fx).length, 0);
    assert.match(logText(fx), /\[alpha\] salto \(secondary\): copia di 1\.0 h \(host otherhost, ruolo primary\), entro il limite di 8 h/);
    assert.match(logText(fx), /\[beta\] salto \(secondary\)/);
    assert.match(logText(fx), /riepilogo \(secondary\): 0 scaricati, 2 saltati, 0 falliti su 2/);
    assert.equal(gcloudReadsOf(fx).length, 2);
    assert.ok(readFileSync(fx.env.FAKE_GCLOUD_LOG, 'utf8').includes(`cfg=${fx.env.AR_GCLOUD_CONFIG}`));
  } finally {
    cleanup(fx);
  }
});

test('secondary downloads a member whose copy is stale, missing, unreadable, invalid or in the future, and says why', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    latest(fx, 'alpha', 20);
    // beta: nessuna copia
    assert.equal(run(fx.env, 'run', '--role', 'secondary').status, 0);
    assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['alpha', 'beta']);
    assert.match(logText(fx), /\[alpha\] scarico \(secondary\): copia di 20\.0 h .* oltre il limite di 8 h/);
    assert.match(logText(fx), /\[beta\] scarico \(secondary\): latest\.json assente o illeggibile/);
    assert.equal(fetcherCalls(fx)[0].role, 'secondary');
    for (const [content, reason] of [['not json', /fetchedAt non valido/], [JSON.stringify({ schema: 1, fetchedAt: 'ieri' }), /fetchedAt non valido/], [JSON.stringify({ schema: 1, fetchedAt: new Date(Date.now() + 3 * 3600e3).toISOString() }), /nel futuro/]]) {
      rmSync(fx.env.FAKE_FETCHER_LOG);
      write(join(fx.latestDir, 'alpha.json'), content);
      latest(fx, 'beta', 1);
      assert.equal(run(fx.env, 'run', '--role', 'secondary').status, 0);
      assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['alpha'], content);
      assert.match(logText(fx), reason);
    }
  } finally {
    cleanup(fx);
  }
});

test('family roles: on a primary machine a family member can be secondary with its own freshness limit', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    latest(fx, 'alpha', 10);
    latest(fx, 'beta', 10);
    const hostLog = join(fx.base, 'roles-host.log');
    const env = { ...fx.env, RESIDENTIAL_HOST: 'mac-agenti', FAKE_ROLES: 'alpha:-:-,beta:secondary:26', FAKE_ROLES_HOST_LOG: hostLog };
    const result = run(env, 'run', '--role', 'primary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(readFileSync(hostLog, 'utf8').trim(), 'mac-agenti');
    assert.deepEqual(fetcherCalls(fx).map((call) => [call.member, call.role]), [['alpha', 'primary']]);
    assert.match(logText(fx), /\[alpha\] scarico \(primary: sempre\)/);
    assert.match(logText(fx), /\[beta\] salto \(secondary per famiglia\): copia di 10\.0 h .* entro il limite di 26 h/);
    assert.match(logText(fx), /riepilogo \(primary\): 1 scaricati, 1 saltati, 0 falliti su 2/);
    // la stessa copia oltre il limite della famiglia si riscarica, col ruolo secondary
    rmSync(fx.env.FAKE_FETCHER_LOG, { force: true });
    latest(fx, 'beta', 30);
    assert.equal(run(env, 'run', '--role', 'primary').status, 0);
    assert.deepEqual(fetcherCalls(fx).map((call) => [call.member, call.role]), [['alpha', 'primary'], ['beta', 'secondary']]);
    assert.match(logText(fx), /\[beta\] scarico \(secondary per famiglia\): copia di 30\.0 h .* oltre il limite di 26 h/);
  } finally {
    cleanup(fx);
  }
});

test('family roles: on a secondary machine the family primary downloads even with a fresh copy', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    latest(fx, 'alpha', 1);
    latest(fx, 'beta', 1);
    const env = { ...fx.env, RESIDENTIAL_HOST: 'mac-principale', FAKE_ROLES: 'alpha:-:-,beta:primary:-' };
    const result = run(env, 'run', '--role', 'secondary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(fetcherCalls(fx).map((call) => [call.member, call.role, call.host]), [['beta', 'primary', 'mac-principale']]);
    assert.match(logText(fx), /\[alpha\] salto \(secondary\): copia di 1\.0 h .* entro il limite di 8 h/);
    assert.match(logText(fx), /\[beta\] scarico \(primary per famiglia: sempre\)/);
    assert.equal(gcloudReadsOf(fx).length, 1);
  } finally {
    cleanup(fx);
  }
});

test('family roles: a site without --roles falls back to the machine role for every member and says so', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    latest(fx, 'alpha', 1);
    latest(fx, 'beta', 1);
    const result = run({ ...fx.env, FAKE_ROLES_EXIT: '64', FAKE_ROLES: 'beta:primary:-' }, 'run', '--role', 'secondary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(fetcherCalls(fx).length, 0);
    assert.match(logText(fx), /ruoli per famiglia non disponibili \(host testhost\), uso il ruolo secondary per tutti/);
    assert.match(logText(fx), /riepilogo \(secondary\): 0 scaricati, 2 saltati, 0 falliti su 2/);
  } finally {
    cleanup(fx);
  }
});

test('AR_SECONDARY_FRESH_H moves the limit; a non numeric value is refused', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    latest(fx, 'alpha', 20);
    latest(fx, 'beta', 20);
    assert.equal(run({ ...fx.env, AR_SECONDARY_FRESH_H: '48' }, 'run', '--role', 'secondary').status, 0);
    assert.equal(fetcherCalls(fx).length, 0);
    const bad = run({ ...fx.env, AR_SECONDARY_FRESH_H: 'otto' }, 'run', '--role', 'secondary');
    assert.equal(bad.status, 64);
  } finally {
    cleanup(fx);
  }
});

test('secondary mixes skip and download per member and keeps going after a failure', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    latest(fx, 'alpha', 30);
    latest(fx, 'beta', 2);
    const result = run({ ...fx.env, FAKE_EXIT_alpha: '3' }, 'run', '--role', 'secondary');
    assert.equal(result.status, 3);
    assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['alpha']);
    assert.match(logText(fx), /riepilogo \(secondary\): 0 scaricati, 1 saltati, 1 falliti su 2/);
  } finally {
    cleanup(fx);
  }
});

test('secondary dry-run without the gcloud config cannot read the copy and downloads', () => {
  const fx = fixture();
  try {
    const result = run(fx.env, 'run', '--dry-run', '--role', 'secondary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['alpha', 'beta']);
    assert.match(logText(fx), /configurazione gcloud assente/);
  } finally {
    cleanup(fx);
  }
});

test('install (primary) writes an isolated gcloud config, a 07:00/19:00 plist with the right PATH and never prints the key', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'install', '--role', 'primary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const gcloudLog = readFileSync(fx.env.FAKE_GCLOUD_LOG, 'utf8');
    assert.match(gcloudLog, /auth activate-service-account --key-file=.*sa\.json/);
    assert.match(gcloudLog, /config set project frontaliere-ticino/);
    assert.ok(gcloudLog.includes(`cfg=${fx.env.AR_GCLOUD_CONFIG}`), 'gcloud must run with the isolated CLOUDSDK_CONFIG');
    assert.ok(!(result.stdout + result.stderr).includes('key-material-must-never-be-printed'));
    const plistPath = join(fx.home, 'agents', 'ch.frontaliere.residential-fetch.plist');
    assert.ok(existsSync(plistPath));
    const plist = plistOf(plistPath);
    assert.equal(plist.Label, 'ch.frontaliere.residential-fetch');
    assert.deepEqual(plist.ProgramArguments, ['/bin/bash', join(ROOT, 'bin', 'residential-fetch'), 'run', '--role', 'primary']);
    assert.deepEqual(plist.StartCalendarInterval, [{ Hour: 7, Minute: 0 }, { Hour: 19, Minute: 0 }]);
    assert.equal(plist.RunAtLoad, false);
    assert.equal(plist.WorkingDirectory, fx.home);
    const pathDirs = plist.EnvironmentVariables.PATH.split(':');
    assert.equal(pathDirs[0], join(fx.home, '.local', 'bin'), '~/.local/bin comes first');
    assert.equal(pathDirs[1], join(fx.home, '.local', 'node', 'bin'));
    assert.ok(pathDirs.includes('/usr/bin'));
    assert.ok(!readFileSync(plistPath, 'utf8').includes('key-material-must-never-be-printed'));
    assert.match(plist.StandardOutPath, /residential-fetch\.launchd\.out\.log$/);
    assert.equal(existsSync(fx.env.FAKE_LAUNCHCTL_LOG), false, 'AR_NO_LAUNCHCTL must not touch launchctl');
  } finally {
    cleanup(fx);
  }
});

test('install --host writes a neutral machine label into the plist; an invalid label is refused', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'install', '--role', 'primary', '--host', 'mac-agenti');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const plist = plistOf(join(fx.home, 'agents', 'ch.frontaliere.residential-fetch.plist'));
    assert.equal(plist.EnvironmentVariables.RESIDENTIAL_HOST, 'mac-agenti');
    const without = fixture();
    try {
      assert.equal(run({ ...without.env, AR_NO_LAUNCHCTL: '1' }, 'install').status, 0);
      assert.equal(plistOf(join(without.home, 'agents', 'ch.frontaliere.residential-fetch.plist')).EnvironmentVariables.RESIDENTIAL_HOST, undefined);
    } finally {
      cleanup(without);
    }
    for (const bad of ['bad host', '-x', 'a;b', 'x'.repeat(64)]) {
      const refused = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'install', '--host', bad);
      assert.equal(refused.status, 64, bad);
    }
  } finally {
    cleanup(fx);
  }
});

test('install (secondary) schedules 07:45/19:45 and an unknown role is refused before touching anything', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'install', '--role', 'secondary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const plist = plistOf(join(fx.home, 'agents', 'ch.frontaliere.residential-fetch.plist'));
    assert.deepEqual(plist.ProgramArguments.slice(2), ['run', '--role', 'secondary']);
    assert.deepEqual(plist.StartCalendarInterval, [{ Hour: 7, Minute: 45 }, { Hour: 19, Minute: 45 }]);
    const fx2 = fixture();
    try {
      const bad = run({ ...fx2.env, AR_NO_LAUNCHCTL: '1' }, 'install', '--role', 'boss');
      assert.equal(bad.status, 64);
      assert.equal(existsSync(join(fx2.home, 'agents')), false);
      assert.equal(existsSync(fx2.env.FAKE_GCLOUD_LOG), false);
    } finally {
      cleanup(fx2);
    }
  } finally {
    cleanup(fx);
  }
});

test('install migrates the old alten-residential agent: bootout and plist moved to disabled-<date>', () => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.home, 'agents'), { recursive: true });
    const oldPlist = join(fx.home, 'agents', 'ch.frontaliere.alten-residential.plist');
    writeFileSync(oldPlist, '<plist/>\n');
    const result = run(fx.env, 'install', '--role', 'secondary');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(!existsSync(oldPlist), 'the old plist is gone from LaunchAgents');
    const disabled = readdirSync(join(fx.home, 'agents')).filter((name) => /^disabled-\d{8}$/.test(name));
    assert.equal(disabled.length, 1);
    assert.ok(existsSync(join(fx.home, 'agents', disabled[0], 'ch.frontaliere.alten-residential.plist')));
    const calls = readFileSync(fx.env.FAKE_LAUNCHCTL_LOG, 'utf8');
    assert.match(calls, /bootout gui\/\d+\/ch\.frontaliere\.alten-residential\n/);
    assert.match(calls, /bootstrap gui\/\d+ .*ch\.frontaliere\.residential-fetch\.plist/);
    assert.ok(calls.indexOf('alten-residential') < calls.indexOf('bootstrap'), 'old agent is booted out first');
  } finally {
    cleanup(fx);
  }
});

test('install loads the agent with launchctl bootstrap and uninstall boots it out', () => {
  const fx = fixture();
  try {
    const installed = run(fx.env, 'install', '--role', 'primary');
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    const calls = readFileSync(fx.env.FAKE_LAUNCHCTL_LOG, 'utf8');
    assert.match(calls, /bootout gui\/\d+\/ch\.frontaliere\.residential-fetch/);
    assert.match(calls, /bootstrap gui\/\d+ .*ch\.frontaliere\.residential-fetch\.plist/);
    const removed = run(fx.env, 'uninstall');
    assert.equal(removed.status, 0);
    assert.ok(!existsSync(join(fx.home, 'agents', 'ch.frontaliere.residential-fetch.plist')));
    assert.match(readFileSync(fx.env.FAKE_LAUNCHCTL_LOG, 'utf8'), /bootout gui\/\d+\/ch\.frontaliere\.residential-fetch\n$/);
  } finally {
    cleanup(fx);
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
    cleanup(fx);
  }
});

test('status works with nothing installed and does not fail', () => {
  const fx = fixture();
  try {
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'status');
    assert.equal(result.status, 0);
    assert.match(result.stdout, /ch\.frontaliere\.residential-fetch non caricato/);
    assert.match(result.stdout, /worktree dedicato: assente/);
  } finally {
    cleanup(fx);
  }
});

test('status lists the latest copy of every member once the runner exists', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.env.AR_GCLOUD_CONFIG, { recursive: true });
    assert.equal(run(fx.env, 'run', '--dry-run').status, 0);
    latest(fx, 'alpha', 1);
    const result = run({ ...fx.env, AR_NO_LAUNCHCTL: '1' }, 'status');
    assert.equal(result.status, 0);
    assert.match(result.stdout, /\[alpha\] ultima copia su GCS: \{"schema":1/);
    assert.match(result.stdout, /\[beta\] ultima copia su GCS: nessuna/);
  } finally {
    cleanup(fx);
  }
});

test('bin/alten-residential is a compatibility wrapper that runs residential-fetch with the same arguments', () => {
  const fx = fixture();
  try {
    const result = spawnSync('/bin/bash', [WRAPPER, 'run', '--dry-run'], { env: fx.env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(fetcherCalls(fx).map((call) => call.member), ['alpha', 'beta']);
    assert.equal(fetcherCalls(fx)[0].role, 'primary');
    assert.match(logText(fx), /giro avviato/);
  } finally {
    cleanup(fx);
  }
});
