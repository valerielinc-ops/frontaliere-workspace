import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { EXIT, envKeyForOwner, redactor, sshKeyMaterial } from '../bin/corpus-account-lib.mjs';
import { checklist, desiredState, parseArgs, runBootstrap, UsageError } from '../bin/corpus-account-bootstrap.mjs';
import { NEW_OWNER, OLD_OWNER, ROOT, cloneWorld, makeWorld } from './fixtures/corpus-account/world.mjs';

const BACKUP = join(ROOT, 'bin', 'corpus-account-backup');
const BOOTSTRAP = join(ROOT, 'bin', 'corpus-account-bootstrap');
const PAT = 'ghp_TESTPATSECRET0001';
const WEBHOOK_SECRET = 'whsec_TEST_SECRET_VALUE';

function takeBackup(world) {
  const result = spawnSync(BACKUP, [
    'run', '--owner', OLD_OWNER, '--mirror-root', world.mirrorRoot, '--url-template', world.urlTemplate,
    '--gh', world.defaultGh, '--owner-gh', world.ownerGh,
  ], { encoding: 'utf8', env: world.env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

function bootstrap(world, extra = [], env = {}) {
  return spawnSync(BOOTSTRAP, [
    '--owner', NEW_OWNER, '--mirror-root', world.mirrorRoot, '--url-template', world.urlTemplate,
    '--default-gh', world.defaultGh, '--owner-gh', world.newOwnerGh, '--identity-file', join(world.dir, 'identity.json'), ...extra,
  ], { encoding: 'utf8', env: { ...world.env, CORPUS_ACCOUNT_PAT: PAT, FRONTALIERE_GH_WEBHOOK_SECRET: WEBHOOK_SECRET, ...env } });
}

function writeIdentity(world, owner = OLD_OWNER) {
  writeFileSync(join(world.dir, 'identity.json'), JSON.stringify({ owner, repo: 'frontaliere-articles', fullName: `${owner}/frontaliere-articles` }));
}

function state(world) {
  return JSON.parse(readFileSync(world.statePath, 'utf8'));
}

function calls(world) {
  return existsSync(world.logPath) ? readFileSync(world.logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}

function mutations(list) {
  return list.filter((call) => call.method !== 'GET');
}

let template;
function prepared() {
  if (!template) {
    template = makeWorld();
    takeBackup(template);
  }
  const world = cloneWorld(template);
  writeIdentity(world);
  writeFileSync(world.logPath, '');
  return world;
}

test('parseArgs: --owner obbligatorio e valido', () => {
  assert.throws(() => parseArgs([]), UsageError);
  assert.throws(() => parseArgs(['--owner', '-x']), UsageError);
  assert.throws(() => parseArgs(['--owner', 'a', '--push-batch', '0']), UsageError);
  const options = parseArgs(['--owner', 'a', '--webhook-url', 'u1', '--webhook-url', 'u2']);
  assert.deepEqual(options.webhookUrls, ['u1', 'u2']);
  assert.equal(options.apply, false);
});

test('envKeyForOwner, redactor, sshKeyMaterial', () => {
  assert.equal(envKeyForOwner('consolatoliechtenstein-art'), 'GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART');
  assert.equal(redactor(['abcdef123'])('x abcdef123 y abcdef123'), 'x *** y ***');
  assert.equal(sshKeyMaterial('ssh-ed25519 AAAA commento'), 'ssh-ed25519 AAAA');
});

test('dry-run: piano completo e checklist, nessuna chiamata di rete, nessun PAT', () => {
  const world = prepared();
  const result = bootstrap(world, [], { CORPUS_ACCOUNT_PAT: '' });
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  const out = result.stdout;
  assert.match(out, /PIANO \(dry-run/);
  for (const name of ['frontaliere-articles', 'frontaliere-articolifrontaliere-it', 'frontaliere-articolisvizzera-fr', 'frontaliere-actions-parity', 'frontaliere-editorial-pages-staging']) {
    assert.match(out, new RegExp(`^${name}$`, 'm'));
  }
  assert.match(out, /crea new-owner\/frontaliere-articles \(pubblico\)/);
  assert.match(out, /2 branch \+ 1 tag \(1 ref/);
  assert.match(out, /Pages: workflow da main\//);
  assert.match(out, /Pages: legacy da main\//);
  assert.match(out, /webhook https:\/\/gh-default\.frontaliereticino\.ch\/github\/webhook \[check_run, check_suite, issue_comment, issues, pull_request/);
  assert.match(out, /invito a valerielinc-ops \(write\)/);
  assert.match(out, /invito a valerielinc-ops \(read\)/);
  assert.match(out, /secret CODEX_AUTH_JSON: workflow del sito codex-auth-rotate/);
  assert.match(out, /secret OTHER_SECRET: nessuna sorgente nota/);
  assert.match(out, /chiavi di deploy \(1\): site deploy/);
  // Checklist: una riga per ciascuna modifica di codice e passo del proprietario.
  for (const needle of [
    'config/corpus-identity.json della root', 'frontaliere-si-o-no/scripts/lib/corpus-identity.json', 'scripts/lib/corpus-repository.mjs',
    'CORPUS_PAGES_OWNER', 'functions/', 'kernel/config/corpus-identity.mjs', 'PAT classico senza scadenza',
    'GITHUB_PAT_NEW_OWNER', 'frontaliere-automation', 'APP_PRIVATE_KEY', 'workloadIdentityPools', 'corpus-actions-ci@', 'jobs-source-relay-ci@',
  ]) assert.ok(out.includes(needle), needle);
  assert.equal(calls(world).length, 0, 'nessuna chiamata gh');
  assert.ok(!out.includes(PAT));
});

test('dry-run senza mirror: piano non eseguibile, codice 3', () => {
  const world = cloneWorld(makeWorld());
  writeIdentity(world);
  const result = bootstrap(world, ['--only', 'frontaliere-articles']);
  assert.equal(result.status, EXIT.PREREQUISITE);
  assert.match(result.stdout, /mirror assente o vuoto/);
});

test('--only con un repo ignoto: codice 2', () => {
  const world = prepared();
  assert.equal(bootstrap(world, ['--only', 'altro']).status, EXIT.USAGE);
});

test('apply: ricrea tutto, senza refs/pull, Actions spento, nessun segreto in output', () => {
  const world = prepared();
  const result = bootstrap(world, ['--apply']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  const s = state(world);
  const repos = Object.keys(s.repos).filter((name) => name.startsWith(`${NEW_OWNER}/`));
  assert.equal(repos.length, 11);
  assert.equal(s.repos[`${NEW_OWNER}/frontaliere-articles`].private, false);
  for (const name of ['frontaliere-articles', 'frontaliere-articolisvizzera-de']) {
    const bare = join(world.remotes, NEW_OWNER, `${name}.git`);
    const refs = world.git(world.dir, '-C', bare, 'for-each-ref', '--format=%(refname)').split('\n');
    assert.deepEqual(refs.sort(), ['refs/heads/feature/x', 'refs/heads/main', 'refs/tags/v1'], name);
  }
  const corpus = s.repos[`${NEW_OWNER}/frontaliere-articles`];
  assert.equal(corpus.default_branch, 'main', 'il default branch passa a main');
  assert.equal(corpus.description, 'descrizione frontaliere-articles');
  assert.equal(corpus.allow_auto_merge, true);
  assert.equal(corpus.delete_branch_on_merge, true);
  assert.equal(corpus.allow_merge_commit, false);
  assert.deepEqual(corpus.topics, ['corpus']);
  assert.equal(corpus.pages.build_type, 'workflow');
  assert.equal(corpus.pages.https_enforced, true);
  assert.equal(s.repos[`${NEW_OWNER}/frontaliere-articolifrontaliere-it`].pages.build_type, 'legacy');
  assert.deepEqual(corpus.variables, [{ name: 'CHAIN_ARMED', value: 'false' }, { name: 'CANTON_DAILY_BUDGET_CAP', value: '12' }]);
  assert.deepEqual(corpus.labels.map((label) => label.name).sort(), ['bug', 'sibling-debt']);
  assert.equal(corpus.hooks.length, 1);
  assert.equal(corpus.hooks[0].config.secret, WEBHOOK_SECRET, 'il secret arriva dall\'ambiente');
  assert.ok(corpus.hooks[0].events.includes('push') && corpus.hooks[0].events.includes('issues') && corpus.hooks[0].events.includes('check_run') && corpus.hooks[0].events.includes('status'));
  assert.equal(corpus.rulesets[0].name, 'main-protect');
  assert.equal(corpus.collaborators['valerielinc-ops'], 'write');
  assert.equal(s.repos[`${NEW_OWNER}/frontaliere-articolifrontaliere-it`].collaborators['valerielinc-ops'], 'read');
  assert.equal(s.invitations.length, 0, 'inviti accettati con l\'identita\' default');
  assert.equal(s.repos[`${NEW_OWNER}/frontaliere-articolisvizzera-fr`].keys.length, 1);
  assert.equal(corpus.actions.permissions.enabled, false, 'Actions resta spento sui repo creati');
  assert.match(result.stdout, /Actions e' rimasto spento/);
  assert.match(result.stdout, /secret.*mancanti: CODEX_AUTH_JSON <- workflow del sito codex-auth-rotate/);
  assert.ok(!result.stdout.includes(PAT) && !result.stderr.includes(PAT));
  assert.ok(!result.stdout.includes(WEBHOOK_SECRET) && !result.stderr.includes(WEBHOOK_SECRET));
  assert.ok(!existsSync(join(world.mirrorRoot, 'pat')));
  // Le chiamate da owner portano il token; quelle default no.
  const list = calls(world);
  assert.ok(list.filter((call) => call.login === NEW_OWNER).every((call) => call.hasToken));
  assert.ok(list.some((call) => call.login === 'valerielinc-ops' && call.method === 'PATCH' && call.path.startsWith('user/repository_invitations/')));
  assert.ok(!JSON.stringify(list.filter((call) => call.login === 'valerielinc-ops')).includes(WEBHOOK_SECRET));
});

test('apply e idempotente: il secondo giro non muta nulla', () => {
  const world = prepared();
  assert.equal(bootstrap(world, ['--apply']).status, EXIT.OK);
  const afterFirst = JSON.stringify(state(world));
  writeFileSync(world.logPath, '');
  const second = bootstrap(world, ['--apply']);
  assert.equal(second.status, EXIT.OK, second.stdout + second.stderr);
  assert.deepEqual(mutations(calls(world)), [], 'nessuna POST/PUT/PATCH al secondo giro');
  assert.equal(JSON.stringify(state(world)), afterFirst);
  assert.ok(!/\+ /.test(second.stdout.split('riepilogo')[0].replace(/\+ [^\n]*hold/g, '')), 'nessuna creazione');
});

test('un repo ricreato a meta\' riprende: push gia\' fatto non si ripete', () => {
  const world = prepared();
  assert.equal(bootstrap(world, ['--apply', '--only', 'frontaliere-articles']).status, EXIT.OK);
  const bare = join(world.remotes, NEW_OWNER, 'frontaliere-articles.git');
  world.git(world.dir, '-C', bare, 'update-ref', '-d', 'refs/heads/feature/x');
  const result = bootstrap(world, ['--apply', '--only', 'frontaliere-articles']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  assert.match(result.stdout, /push: created \(1 branch, 0 tag\)/);
});

test('--enable-actions accende Actions come nell\'esportazione e imposta i permessi dei workflow', () => {
  const world = prepared();
  assert.equal(bootstrap(world, ['--apply', '--only', 'frontaliere-articles']).status, EXIT.OK);
  const result = bootstrap(world, ['--apply', '--only', 'frontaliere-articles', '--enable-actions']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  const corpus = state(world).repos[`${NEW_OWNER}/frontaliere-articles`];
  assert.equal(corpus.actions.permissions.enabled, true);
  assert.equal(corpus.actions.workflow.default_workflow_permissions, 'write');
});

test('--dispatch-codex-auth-rotate avvia il workflow del sito col target nuovo', () => {
  const world = prepared();
  const result = bootstrap(world, ['--apply', '--only', 'frontaliere-articles', '--dispatch-codex-auth-rotate']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  const dispatch = calls(world).find((call) => call.path.endsWith('/dispatches'));
  assert.ok(dispatch.path.includes('valerielinc-ops/frontaliere-si-o-no/actions/workflows/codex-auth-rotate.yml'));
  assert.equal(dispatch.body.inputs.targets, `valerielinc-ops/frontaliere-si-o-no ${NEW_OWNER}/frontaliere-articles`);
  assert.equal(dispatch.login, 'valerielinc-ops');
});

test('senza FRONTALIERE_GH_WEBHOOK_SECRET il webhook non si crea e lo dice', () => {
  const world = prepared();
  const result = bootstrap(world, ['--apply', '--only', 'frontaliere-articles'], { FRONTALIERE_GH_WEBHOOK_SECRET: '' });
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  assert.match(result.stdout, /webhook: skipped.*FRONTALIERE_GH_WEBHOOK_SECRET non impostata/);
  assert.equal(state(world).repos[`${NEW_OWNER}/frontaliere-articles`].hooks.length, 0);
});

test('chiave di deploy gia\' in uso: il passo fallisce con l\'istruzione, il resto procede, codice 1', () => {
  const world = prepared();
  const s = state(world);
  s.keysGlobalUnique = true;
  writeFileSync(world.statePath, JSON.stringify(s));
  const result = bootstrap(world, ['--apply', '--only', 'frontaliere-articolifrontaliere-it,frontaliere-articles']);
  assert.equal(result.status, EXIT.PARTIAL, result.stdout + result.stderr);
  assert.match(result.stdout, /chiavi-deploy: failed.*gia' in uso/);
  assert.equal(state(world).repos[`${NEW_OWNER}/frontaliere-articles`].default_branch, 'main');
});

test('https non ancora accettato da Pages: avviso, non errore', () => {
  const world = prepared();
  const s = state(world);
  s.httpsNotReady = true;
  writeFileSync(world.statePath, JSON.stringify(s));
  const result = bootstrap(world, ['--apply', '--only', 'frontaliere-articles']);
  assert.equal(result.status, EXIT.OK, result.stdout + result.stderr);
  assert.match(result.stdout, /pages: created|pages: skipped/);
});

test('rifiuta --apply sull\'owner gia\' in uso, salvo --allow-existing-owner', () => {
  const world = prepared();
  writeIdentity(world, NEW_OWNER);
  const result = bootstrap(world, ['--apply']);
  assert.equal(result.status, EXIT.PREREQUISITE);
  assert.match(result.stdout, /gia' l'owner in uso/);
  assert.equal(calls(world).length, 0);
});

test('PAT di un altro account: codice 3, nessuna scrittura', () => {
  const world = prepared();
  const result = spawnSync(BOOTSTRAP, [
    '--owner', NEW_OWNER, '--apply', '--mirror-root', world.mirrorRoot, '--url-template', world.urlTemplate,
    '--default-gh', world.defaultGh, '--owner-gh', world.ownerGh, '--identity-file', join(world.dir, 'identity.json'),
  ], { encoding: 'utf8', env: { ...world.env, CORPUS_ACCOUNT_PAT: PAT } });
  assert.equal(result.status, EXIT.PREREQUISITE);
  assert.match(result.stdout, /appartiene a old-owner/);
  assert.deepEqual(mutations(calls(world)), []);
});

test('PAT da Remote Config con la chiave derivata dall\'owner; se manca, codice 3', async () => {
  const world = prepared();
  const lines = [];
  const asked = [];
  const options = parseArgs(['--owner', NEW_OWNER, '--apply', '--mirror-root', world.mirrorRoot, '--identity-file', join(world.dir, 'identity.json'), '--only', 'frontaliere-actions-parity']);
  const outcome = await runBootstrap(options, {
    log: (line) => lines.push(line),
    env: {},
    loadRcValue: async (key) => { asked.push(key); throw new Error('parametro assente'); },
  });
  assert.equal(outcome.exitCode, EXIT.PREREQUISITE);
  assert.deepEqual(asked, ['GITHUB_PAT_NEW_OWNER']);
  assert.match(lines.join('\n'), /chiave GITHUB_PAT_NEW_OWNER/);
  const custom = parseArgs(['--owner', NEW_OWNER, '--apply', '--pat-key', 'MIA_CHIAVE', '--mirror-root', world.mirrorRoot, '--identity-file', join(world.dir, 'identity.json'), '--only', 'frontaliere-actions-parity']);
  await runBootstrap(custom, { log: () => {}, env: {}, loadRcValue: async (key) => { asked.push(key); throw new Error('x'); } });
  assert.equal(asked[1], 'MIA_CHIAVE');
});

test('desiredState: webhook del corpus = default + eventi esportati; override con --webhook-url', () => {
  const repo = { name: 'frontaliere-articles', kind: 'corpus', access: 'push', private: false };
  const settings = { hooks: [{ url: 'https://a.example/h', events: ['release'], content_type: 'json', active: true }] };
  const base = parseArgs(['--owner', 'x']);
  const plain = desiredState({ repo, settings, options: base });
  assert.equal(plain.hooks[0].url, 'https://a.example/h');
  assert.ok(plain.hooks[0].events.includes('release') && plain.hooks[0].events.includes('push'));
  const override = desiredState({ repo, settings, options: parseArgs(['--owner', 'x', '--webhook-url', 'https://b.example/h']) });
  assert.deepEqual(override.hooks.map((hook) => hook.url), ['https://b.example/h']);
  const bare = desiredState({ repo, settings: null, options: base });
  assert.equal(bare.hooks[0].url, 'https://gh-default.frontaliereticino.ch/github/webhook');
  assert.equal(bare.pages.build_type, 'workflow');
});

test('checklist: owner e chiave compaiono nei comandi', () => {
  const lists = checklist({ owner: 'nuovo-owner', patKey: 'GITHUB_PAT_NUOVO_OWNER' });
  assert.ok(lists.code.length >= 6 && lists.owner.length >= 6);
  assert.ok(lists.wif.some((line) => line.includes('attribute.repository/nuovo-owner/frontaliere-articles')));
  assert.ok(lists.owner.some((line) => line.includes('CODEX_SECRET_WRITER_TOKEN_NUOVO_OWNER')));
});

test('apply: la policy Actions di pull_request_target si ricrea con l\'header di versione, una volta sola', () => {
  const world = prepared();
  assert.equal(bootstrap(world, ['--apply', '--only', 'frontaliere-articles']).status, EXIT.OK);
  const corpus = state(world).repos[`${NEW_OWNER}/frontaliere-articles`];
  assert.equal(corpus.policies.length, 1);
  assert.equal(corpus.policies[0].name, 'allow-pull_request_target-automerge-retry');
  assert.equal(corpus.policies[0].enforcement, 'active');
  assert.deepEqual(corpus.policies[0].rules[0].parameters.allowed_events, ['pull_request_target']);
  const posts = calls(world).filter((call) => call.method === 'POST' && call.path.endsWith('/actions/policies'));
  assert.equal(posts.length, 1);
  assert.equal(corpus.default_branch, 'main');
});

test('--enable-actions: segnala i workflow non registrati e spegne il daily brief, senza ripetere', () => {
  const world = prepared();
  assert.equal(bootstrap(world, ['--apply', '--only', 'frontaliere-articles']).status, EXIT.OK);
  // GitHub registra i workflow dei file di main quando Actions e' acceso: qui due su tre (publish-api.yml no).
  const seeded = state(world);
  seeded.repos[`${NEW_OWNER}/frontaliere-articles`].workflows = [
    { path: '.github/workflows/enable-native-automerge.yml', name: 'a', state: 'active' },
    { path: '.github/workflows/generate-daily-brief.yml', name: 'b', state: 'active' },
  ];
  writeFileSync(world.statePath, JSON.stringify(seeded));
  const first = bootstrap(world, ['--apply', '--only', 'frontaliere-articles', '--enable-actions']);
  assert.equal(first.status, EXIT.OK, first.stdout + first.stderr);
  assert.match(first.stdout, /workflow: skipped \(NON registrati 1\/3: publish-api\.yml/);
  const corpus = state(world).repos[`${NEW_OWNER}/frontaliere-articles`];
  assert.equal(corpus.workflows.find((workflow) => workflow.path.endsWith('generate-daily-brief.yml')).state, 'disabled_manually');
  assert.equal(corpus.workflows.find((workflow) => workflow.path.endsWith('enable-native-automerge.yml')).state, 'active');
  writeFileSync(world.logPath, '');
  assert.equal(bootstrap(world, ['--apply', '--only', 'frontaliere-articles', '--enable-actions']).status, EXIT.OK);
  assert.ok(!calls(world).some((call) => call.path.endsWith('/disable')), 'il daily brief non si spegne due volte');
});

test('senza --enable-actions il passo workflow aspetta', () => {
  const world = prepared();
  const result = bootstrap(world, ['--apply', '--only', 'frontaliere-articles']);
  assert.match(result.stdout, /workflow: skipped:dopo --enable-actions/);
});

test('checklist: App, deploy key dello shard, webhook e riga dei workflow', () => {
  const lists = checklist({ owner: 'nuovo-owner', patKey: 'K' });
  const text = lists.owner.join('\n');
  for (const needle of ['4131376', 'APP_ID', '.pem', 'SHARD_<SEZIONE>_<LINGUA>_DEPLOY_KEY', 'generate-daily-brief.yml', 'github-event-routing.json', 'CORPUS_PAGES_OWNER']) {
    assert.ok(text.includes(needle), needle);
  }
});
