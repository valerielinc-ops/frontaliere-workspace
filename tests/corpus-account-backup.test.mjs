import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { EXIT, inventory, deployKeySecretName } from '../bin/corpus-account-lib.mjs';
import { parseArgs, pruneExports, renderPlist, UsageError } from '../bin/corpus-account-backup.mjs';
import { HOOK_SECRET_OLD, OLD_OWNER, ROOT, cloneWorld, makeWorld } from './fixtures/corpus-account/world.mjs';

let template;
function newWorld() {
  template ||= makeWorld();
  return cloneWorld(template);
}

const SCRIPT = join(ROOT, 'bin', 'corpus-account-backup');

function backup(world, extra = [], env = {}) {
  return spawnSync(SCRIPT, [
    'run', '--owner', OLD_OWNER, '--mirror-root', world.mirrorRoot, '--url-template', world.urlTemplate,
    '--gh', world.defaultGh, '--owner-gh', world.ownerGh, ...extra,
  ], { encoding: 'utf8', env: { ...world.env, ...env } });
}

function today() {
  return new Date().toISOString().slice(0, 10).replaceAll('-', '');
}

test('l\'inventario ha 11 repo con shard in sola lettura', () => {
  const repos = inventory({ owner: 'x' });
  assert.deepEqual(repos.map((repo) => repo.name), [
    'frontaliere-articles',
    'frontaliere-articolifrontaliere-it',
    'frontaliere-articolifrontaliere-en',
    'frontaliere-articolifrontaliere-de',
    'frontaliere-articolifrontaliere-fr',
    'frontaliere-articolisvizzera-it',
    'frontaliere-articolisvizzera-en',
    'frontaliere-articolisvizzera-de',
    'frontaliere-articolisvizzera-fr',
    'frontaliere-actions-parity',
    'frontaliere-editorial-pages-staging',
  ]);
  assert.equal(repos.filter((repo) => repo.kind === 'shard').length, 8);
  assert.ok(repos.filter((repo) => repo.kind === 'shard').every((repo) => repo.access === 'pull'));
  assert.equal(repos.filter((repo) => repo.private).length, 0);
  assert.equal(deployKeySecretName('frontaliere-articolisvizzera-de'), 'SHARD_ARTICOLISVIZZERA_DE_DEPLOY_KEY');
  assert.equal(deployKeySecretName('frontaliere-articles'), null);
});

test('parseArgs rifiuta comandi e opzioni sbagliati', () => {
  assert.throws(() => parseArgs([]), UsageError);
  assert.throws(() => parseArgs(['run', '--wat']), UsageError);
  assert.throws(() => parseArgs(['run', '--keep', '0']), UsageError);
  assert.equal(parseArgs(['run', '--dry-run', '--only', 'a,b']).only.length, 2);
});

test('primo giro: mirror completi (anche refs/pull), impostazioni senza segreti, codice 0', () => {
  const world = newWorld();
  const result = backup(world);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  for (const repo of inventory({ owner: OLD_OWNER })) {
    const mirror = join(world.mirrorRoot, `${repo.name}.git`);
    const refs = world.git(world.dir, '-C', mirror, 'for-each-ref', '--format=%(refname)').split('\n');
    assert.ok(refs.includes('refs/heads/main') && refs.includes('refs/heads/feature/x') && refs.includes('refs/tags/v1'), repo.name);
    assert.ok(refs.includes('refs/pull/1/head'), 'il mirror e\' completo, pull inclusi');
  }
  const settingsDir = join(world.mirrorRoot, 'settings', today());
  assert.equal(readdirSync(settingsDir).filter((name) => name.endsWith('.json') && !name.startsWith('_')).length, 11);
  const corpus = JSON.parse(readFileSync(join(settingsDir, 'frontaliere-articles.json'), 'utf8'));
  assert.equal(corpus.repository.default_branch, 'codex-branch');
  assert.equal(corpus.pages.build_type, 'workflow');
  assert.deepEqual(corpus.variables.map((variable) => variable.name), ['CHAIN_ARMED', 'CANTON_DAILY_BUDGET_CAP']);
  assert.deepEqual(corpus.secretNames.map((secret) => secret.name), ['CODEX_AUTH_JSON', 'APP_ID', 'OTHER_SECRET']);
  assert.equal(corpus.repository.default_branch, 'codex-branch');
  assert.equal(corpus.actions.policies[0].name, 'allow-pull_request_target-automerge-retry');
  assert.deepEqual(corpus.actions.policies[0].rules[0].parameters.allowed_events, ['pull_request_target']);
  assert.deepEqual(corpus.workflows.map((workflow) => workflow.state), ['active', 'active', 'active']);
  assert.ok(corpus.labels.some((label) => label.name === 'sibling-debt'));
  assert.equal(corpus.hooks[0].url, 'https://gh-default.frontaliereticino.ch/github/webhook');
  assert.equal(corpus.rulesets[0].name, 'main-protect');
  assert.equal(corpus.collaborators[0].login, 'valerielinc-ops');
  const shard = JSON.parse(readFileSync(join(settingsDir, 'frontaliere-articolifrontaliere-it.json'), 'utf8'));
  assert.equal(shard.deployKeys[0].title, 'site deploy');
  assert.ok(shard.deployKeys[0].key.startsWith('ssh-ed25519'));
  // Nessun valore di secret e nessun secret dei webhook, in nessun file.
  for (const name of readdirSync(settingsDir)) {
    const text = readFileSync(join(settingsDir, name), 'utf8');
    assert.ok(!text.includes(HOOK_SECRET_OLD), name);
    assert.ok(!/"secret"/.test(text), name);
  }
  const summary = JSON.parse(readFileSync(join(settingsDir, '_summary.json'), 'utf8'));
  assert.equal(summary.failed, 0);
  assert.ok(summary.repos['frontaliere-articles'].mirror.bytes > 0);
});

test('il mirror di un repo uscito dall\'inventario non viene toccato dal backup', () => {
  const world = newWorld();
  const orphan = join(world.mirrorRoot, 'legacy-removed-repo.git');
  mkdirSync(orphan, { recursive: true });
  writeFileSync(join(orphan, 'HEAD'), 'ref: refs/heads/main\n');
  const result = backup(world, ['--only', 'frontaliere-articles']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  assert.equal(readFileSync(join(orphan, 'HEAD'), 'utf8'), 'ref: refs/heads/main\n');
});

test('secondo giro: aggiorna con --prune (branch nuovo si, branch cancellato no)', () => {
  const world = newWorld();
  assert.equal(backup(world, ['--only', 'frontaliere-articles']).status, EXIT.OK);
  const bare = join(world.remotes, OLD_OWNER, 'frontaliere-articles.git');
  world.git(world.work, 'push', '-q', bare, 'main:refs/heads/nuovo');
  world.git(bare, 'update-ref', '-d', 'refs/heads/feature/x');
  const result = backup(world, ['--only', 'frontaliere-articles']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  const refs = world.git(world.dir, '-C', join(world.mirrorRoot, 'frontaliere-articles.git'), 'for-each-ref', '--format=%(refname)').split('\n');
  assert.ok(refs.includes('refs/heads/nuovo'));
  assert.ok(!refs.includes('refs/heads/feature/x'), 'prune');
  assert.match(result.stdout, /mirror update/);
});

test('dry-run non scrive nulla e non chiama gh', () => {
  const world = newWorld();
  const result = backup(world, ['--dry-run']);
  assert.equal(result.status, EXIT.OK);
  assert.match(result.stdout, /git clone --mirror/);
  assert.equal(existsSync(world.mirrorRoot), false);
  assert.equal(existsSync(world.logPath), false);
});

test('conserva le ultime 14 esportazioni', () => {
  const world = newWorld();
  const settings = join(world.mirrorRoot, 'settings');
  for (let day = 1; day <= 16; day += 1) mkdirSync(join(settings, `202611${String(day).padStart(2, '0')}`), { recursive: true });
  mkdirSync(join(settings, 'note'), { recursive: true });
  const result = backup(world, ['--only', 'frontaliere-articles', '--skip-mirror']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  const days = readdirSync(settings).filter((name) => /^\d{8}$/.test(name));
  assert.equal(days.length, 14);
  assert.ok(days.includes(today()));
  assert.ok(!days.includes('20261101'));
  assert.ok(existsSync(join(settings, 'note')), 'non tocca cartelle estranee');
  assert.deepEqual(pruneExports(join(world.dir, 'nessuna'), 14), []);
});

test('un altro giro in corso esce con 75', () => {
  const world = newWorld();
  mkdirSync(world.mirrorRoot, { recursive: true });
  writeFileSync(join(world.mirrorRoot, '.lock'), `${process.pid}\n`);
  const result = backup(world);
  assert.equal(result.status, EXIT.BUSY);
  assert.ok(existsSync(join(world.mirrorRoot, '.lock')), 'il lock altrui non si tocca');
});

test('un lock di un processo morto si rompe', () => {
  const world = newWorld();
  mkdirSync(world.mirrorRoot, { recursive: true });
  writeFileSync(join(world.mirrorRoot, '.lock'), '999999\n');
  assert.equal(backup(world, ['--only', 'frontaliere-articles', '--skip-settings']).status, EXIT.OK);
});

test('account sospeso: codice 4 e i mirror e le esportazioni esistenti restano intatti', () => {
  const world = newWorld();
  assert.equal(backup(world).status, EXIT.OK);
  const mirror = join(world.mirrorRoot, 'frontaliere-articles.git');
  const before = world.git(world.dir, '-C', mirror, 'for-each-ref');
  const exportsBefore = readdirSync(join(world.mirrorRoot, 'settings'));
  const state = JSON.parse(readFileSync(world.statePath, 'utf8'));
  state.suspended = true;
  writeFileSync(world.statePath, JSON.stringify(state));
  // Solo le API sospese, git ancora raggiungibile: giro parziale, non "account perso".
  assert.equal(backup(world).status, EXIT.PARTIAL);
  // Anche git non raggiunge piu' l'origine (gli URL salvati nei mirror non rispondono).
  rmSync(world.remotes, { recursive: true, force: true });
  const broken = backup(world);
  assert.equal(broken.status, EXIT.OWNER_UNREACHABLE, broken.stdout + broken.stderr);
  assert.match(broken.stdout, /account sospeso o cancellato/);
  assert.equal(world.git(world.dir, '-C', mirror, 'for-each-ref'), before);
  assert.deepEqual(readdirSync(join(world.mirrorRoot, 'settings')), exportsBefore);
  assert.ok(!existsSync(`${mirror}.partial`));
});

test('senza identita\' owner sul canale owner: mirror fatti, impostazioni parziali, codice 1', () => {
  const world = newWorld();
  const result = backup(world, ['--only', 'frontaliere-articles', '--owner-gh', join(world.dir, 'non-esiste')]);
  assert.equal(result.status, EXIT.PARTIAL, result.stdout + result.stderr);
  assert.ok(existsSync(join(world.mirrorRoot, 'frontaliere-articles.git', 'HEAD')));
  const corpus = JSON.parse(readFileSync(join(world.mirrorRoot, 'settings', today(), 'frontaliere-articles.json'), 'utf8'));
  assert.ok(corpus.errors.length > 0);
  assert.equal(corpus.pages, null);
  assert.equal(corpus.labels.length, 2, 'le letture pubbliche restano');
});

test('senza owner ne\' file di identita\': codice 3', () => {
  const world = newWorld();
  const result = spawnSync(SCRIPT, ['run', '--identity-file', join(world.dir, 'manca.json'), '--mirror-root', world.mirrorRoot], { encoding: 'utf8', env: world.env });
  assert.equal(result.status, EXIT.PREREQUISITE);
});

test('legge l\'owner da config/corpus-identity.json-compatibile', () => {
  const world = newWorld();
  const identityFile = join(world.dir, 'identity.json');
  writeFileSync(identityFile, JSON.stringify({ owner: OLD_OWNER, repo: 'frontaliere-articles', fullName: `${OLD_OWNER}/frontaliere-articles` }));
  const result = spawnSync(SCRIPT, [
    'run', '--identity-file', identityFile, '--mirror-root', world.mirrorRoot, '--url-template', world.urlTemplate,
    '--gh', world.defaultGh, '--owner-gh', world.ownerGh, '--only', 'frontaliere-articles',
  ], { encoding: 'utf8', env: world.env });
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`owner ${OLD_OWNER}`));
});

test('install --no-load scrive un plist valido, idempotente; uninstall lo toglie', () => {
  const home = mkdtempSync(join(tmpdir(), 'corpus-backup-home-'));
  const agents = join(home, 'agents');
  const env = { ...process.env, HOME: home, FRONTALIERE_LAUNCH_AGENTS_DIR: agents, FRONTALIERE_NO_LAUNCHCTL: '1', FRONTALIERE_WORKSPACE_ROOT: '/ws/frontaliere' };
  const first = spawnSync(SCRIPT, ['install', '--no-load'], { encoding: 'utf8', env });
  assert.equal(first.status, 0, first.stderr);
  const plist = join(agents, 'ch.frontaliere.corpus-account-backup.plist');
  const text = readFileSync(plist, 'utf8');
  assert.match(text, /<string>\/ws\/frontaliere\/bin\/corpus-account-backup\.mjs<\/string>/);
  assert.match(text, /<key>ProcessType<\/key>\s*<string>Background<\/string>/);
  assert.match(text, /<key>LowPriorityIO<\/key>\s*<true\/>/);
  assert.ok(!text.includes('@@'));
  if (existsSync('/usr/bin/plutil')) assert.equal(spawnSync('/usr/bin/plutil', ['-lint', '-s', plist]).status, 0);
  const second = spawnSync(SCRIPT, ['install', '--no-load'], { encoding: 'utf8', env });
  assert.match(second.stdout, /gia' aggiornato/);
  assert.equal(spawnSync(SCRIPT, ['uninstall'], { encoding: 'utf8', env }).status, 0);
  assert.equal(existsSync(plist), false);
});

test('renderPlist esegue l\'escape XML dei valori', () => {
  const text = renderPlist({ template: '<a>@@WORKSPACE@@</a>', nodeBin: '/usr/bin/node', workspace: '/w&x<y>', home: '/h', logDir: '/l' });
  assert.equal(text, '<a>/w&amp;x&lt;y&gt;</a>');
});

test('status senza esportazioni segnala e non fallisce male', () => {
  const home = mkdtempSync(join(tmpdir(), 'corpus-backup-status-'));
  const result = spawnSync(SCRIPT, ['status', '--mirror-root', join(home, 'm')], {
    encoding: 'utf8', env: { ...process.env, HOME: home, FRONTALIERE_LAUNCH_AGENTS_DIR: join(home, 'a'), FRONTALIERE_NO_LAUNCHCTL: '1' },
  });
  assert.equal(result.status, EXIT.PARTIAL);
  assert.match(result.stdout, /nessuna esportazione/);
});

test('il client gh capisce gli errori del coordinatore (JSON con status su stderr) e del gh reale', async () => {
  const { createGhClient } = await import('../bin/corpus-account-lib.mjs');
  const make = (result) => createGhClient({ bin: 'x', runner: () => ({ error: null, timedOut: false, ...result }) });
  const coordinator = make({ status: 1, stdout: '', stderr: '{"message":"Not Found","status":"404"}\n' }).get('repos/a/b/pages');
  assert.deepEqual([coordinator.ok, coordinator.status, coordinator.message], [false, 404, 'Not Found']);
  const real = make({ status: 1, stdout: '{"message":"Bad credentials"}', stderr: 'gh: Bad credentials (HTTP 401)\n' }).get('user');
  assert.deepEqual([real.status, real.message], [401, 'Bad credentials']);
  const list = make({ status: 0, stdout: '[{"a":1}]', stderr: '' }).get('x');
  assert.deepEqual(list.data, [{ a: 1 }]);
  const empty = make({ status: 0, stdout: '', stderr: '' }).api('PUT', 'x', { body: {} });
  assert.deepEqual([empty.ok, empty.status], [true, 204]);
  const secret = createGhClient({ bin: 'x', redact: (text) => text.replaceAll('TOPSECRET', '***'), runner: () => ({ status: 1, stdout: '', stderr: 'gh: TOPSECRET rejected\n', error: null }) }).get('x');
  assert.equal(secret.message, 'gh: *** rejected');
});
