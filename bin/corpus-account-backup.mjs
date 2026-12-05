#!/usr/bin/env node

// Backup dell'account che ospita il corpus: un mirror bare completo di ogni
// repo dell'inventario + l'esportazione giornaliera delle impostazioni, per
// poter ricreare l'account con bin/corpus-account-bootstrap anche se quello
// attuale venisse sospeso (come nanakokyobashi-rgb il 2026-11-29, quando la
// migrazione perse 933 commit di storia perche' un mirror completo non c'era).
//
//   corpus-account-backup run [--dry-run] [--only repo,repo] ...   un giro (lo lancia launchd ogni giorno)
//   corpus-account-backup install [--no-load]                      scrive e carica il launch agent
//   corpus-account-backup uninstall                                lo scarica e lo rimuove
//   corpus-account-backup status                                   launch agent, ultimo giro, dimensioni
//
// Mirror:      ~/.local/share/frontaliere/corpus-account-mirror/<repo>.git
// Impostazioni: ~/.local/share/frontaliere/corpus-account-mirror/settings/<YYYYMMDD>/<repo>.json
//
// Letture pubbliche con l'identita' default; gli endpoint da owner (Pages,
// permessi Actions, variabili, nomi dei secret, webhook, collaboratori, chiavi
// di deploy) con `bin/gh-frontaliere --identity <owner>`: 8 chiamate per repo,
// la quota dell'owner e' condivisa con la CI. Mai valori di secret, mai il
// secret dei webhook.
//
// Codici d'uscita: 0 ok; 1 almeno un repo/una sezione non riusciti;
// 2 sintassi errata; 3 prerequisiti mancanti (git, identita', mirror root);
// 4 nessun repo leggibile (account sospeso o cancellato: i mirror gia' presenti
// restano intatti); 75 un altro giro e' in corso.

import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIONS_POLICY_HEADERS, DEFAULT_MIRROR_ROOT, EXIT, IDENTITY_FILE, WORKSPACE_ROOT, createGhClient, dateStamp,
  formatBytes, formatDuration, inventory, readIdentity, run, selectRepos,
} from './corpus-account-lib.mjs';

export const LABEL = 'ch.frontaliere.corpus-account-backup';
export const KEEP_EXPORTS = 14;
const LOCK_STALE_MS = 6 * 60 * 60 * 1000;
const DEFAULT_URL_TEMPLATE = 'https://github.com/{owner}/{repo}.git';

const HELP = `Uso: corpus-account-backup <run|install|uninstall|status> [opzioni]

  run          mirror + impostazioni (opzioni sotto)
  install      scrive il launch agent giornaliero e lo carica (--no-load: solo il plist)
  uninstall    scarica e rimuove il launch agent
  status       stato del launch agent e dell'ultimo giro

Opzioni di run:
  --dry-run               stampa il piano, non scrive nulla e non chiama la rete
  --only a,b              solo questi repo dell'inventario
  --owner <login>         owner dell'account (default: config/corpus-identity.json)
  --identity-file <path>  file di identita' alternativo
  --mirror-root <dir>     radice dei mirror (default ~/.local/share/frontaliere/corpus-account-mirror)
  --skip-mirror           solo impostazioni
  --skip-settings         solo mirror
  --timeout-min <n>       tempo massimo per un clone/aggiornamento (default 60)
  --keep <n>              esportazioni da conservare (default ${KEEP_EXPORTS})
  --gh <bin>              \`gh\` default (default: gh)
  --owner-gh <bin>        comando owner (default: bin/gh-frontaliere --identity <owner>)
  --git <bin>             git (default: git)
  --url-template <t>      URL dei repo, con {owner} e {repo} (default ${DEFAULT_URL_TEMPLATE})
`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = {
    command: null, dryRun: false, only: [], owner: null, identityFile: IDENTITY_FILE,
    mirrorRoot: process.env.CORPUS_MIRROR_ROOT || DEFAULT_MIRROR_ROOT,
    skipMirror: false, skipSettings: false, timeoutMin: 60, keep: KEEP_EXPORTS,
    gh: 'gh', ownerGh: null, git: 'git', urlTemplate: DEFAULT_URL_TEMPLATE, noLoad: false,
    help: false,
  };
  const args = [...argv];
  const take = (flag) => {
    const value = args.shift();
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} richiede un valore`);
    return value;
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--only') options.only = take(arg).split(',').map((name) => name.trim()).filter(Boolean);
    else if (arg === '--owner') options.owner = take(arg);
    else if (arg === '--identity-file') options.identityFile = resolve(take(arg));
    else if (arg === '--mirror-root') options.mirrorRoot = resolve(take(arg));
    else if (arg === '--skip-mirror') options.skipMirror = true;
    else if (arg === '--skip-settings') options.skipSettings = true;
    else if (arg === '--timeout-min') options.timeoutMin = positiveInt(take(arg), arg);
    else if (arg === '--keep') options.keep = positiveInt(take(arg), arg);
    else if (arg === '--gh') options.gh = take(arg);
    else if (arg === '--owner-gh') options.ownerGh = take(arg);
    else if (arg === '--git') options.git = take(arg);
    else if (arg === '--url-template') options.urlTemplate = take(arg);
    else if (arg === '--no-load') options.noLoad = true;
    else if (!options.command && !arg.startsWith('-')) options.command = arg;
    else throw new UsageError(`argomento sconosciuto: ${arg}`);
  }
  if (!options.help && !['run', 'install', 'uninstall', 'status'].includes(options.command)) {
    throw new UsageError(options.command ? `comando sconosciuto: ${options.command}` : 'manca il comando (run|install|uninstall|status)');
  }
  return options;
}

function positiveInt(value, flag) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new UsageError(`${flag} richiede un intero positivo`);
  return number;
}

// --- mirror ---------------------------------------------------------------

function repoUrl(template, owner, repo) {
  return template.replaceAll('{owner}', owner).replaceAll('{repo}', repo);
}

function gitConfigArgs(repo) {
  const base = [
    '-c', 'gc.auto=0', '-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=180',
    '-c', 'core.askPass=', '-c', 'credential.helper=',
  ];
  // Il repo privato si legge con l'helper di `gh` (shim del coordinatore,
  // identita' default): nessun token in argv ne' nel config del mirror.
  if (repo.private) base.push('-c', 'credential.helper=!gh auth git-credential');
  return base;
}

function directorySizeBytes(dir) {
  const result = run('du', ['-sk', dir]);
  const kib = Number.parseInt(result.stdout, 10);
  return Number.isFinite(kib) ? kib * 1024 : null;
}

export function mirrorRepo({ repo, owner, options, log }) {
  const mirrorPath = join(options.mirrorRoot, `${repo.name}.git`);
  const url = repoUrl(options.urlTemplate, owner, repo.name);
  const env = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', LC_ALL: 'C' };
  const timeoutMs = options.timeoutMin * 60_000;
  const started = Date.now();
  let action;
  if (existsSync(join(mirrorPath, 'HEAD'))) {
    action = 'update';
    const result = run(options.git, [...gitConfigArgs(repo), '-C', mirrorPath, 'remote', 'update', '--prune'], { env, timeoutMs });
    if (result.status !== 0) return failure('update', result);
  } else {
    action = 'clone';
    const partial = `${mirrorPath}.partial`;
    rmSync(partial, { recursive: true, force: true });
    const result = run(options.git, [...gitConfigArgs(repo), 'clone', '--mirror', url, partial], { env, timeoutMs });
    if (result.status !== 0) {
      rmSync(partial, { recursive: true, force: true });
      return failure('clone', result);
    }
    renameSync(partial, mirrorPath);
  }
  const refs = run(options.git, ['-C', mirrorPath, 'for-each-ref', '--format=%(refname) %(objectname)'], { env });
  const lines = refs.stdout.split('\n').filter(Boolean);
  const heads = lines.filter((line) => line.startsWith('refs/heads/'));
  const tags = lines.filter((line) => line.startsWith('refs/tags/'));
  if (!heads.length) {
    return { ok: false, action, error: 'il mirror non ha nessun branch dopo l\'aggiornamento', durationMs: Date.now() - started };
  }
  const headRef = run(options.git, ['-C', mirrorPath, 'symbolic-ref', '-q', 'HEAD'], { env }).stdout.trim();
  const headSha = headRef
    ? run(options.git, ['-C', mirrorPath, 'rev-parse', '-q', '--verify', headRef], { env }).stdout.trim()
    : '';
  const result = {
    ok: true, action, path: mirrorPath, refs: lines.length, branches: heads.length, tags: tags.length,
    defaultBranch: headRef.replace(/^refs\/heads\//, ''), defaultBranchSha: headSha,
    bytes: directorySizeBytes(mirrorPath), durationMs: Date.now() - started,
  };
  log(`  mirror ${action}: ${result.branches} branch, ${result.tags} tag, ${formatBytes(result.bytes)}, ${formatDuration(result.durationMs)}`);
  return result;

  function failure(step, outcome) {
    const reason = outcome.timedOut
      ? `timeout dopo ${options.timeoutMin} minuti`
      : (outcome.stderr.trim().split('\n').filter(Boolean).slice(-2).join(' | ') || `exit ${outcome.status}`);
    return { ok: false, action: step, error: reason, durationMs: Date.now() - started, authFailure: /\b403\b|\b404\b|not found|suspended|does not appear to be a git repository/i.test(outcome.stderr) };
  }
}

// --- impostazioni ---------------------------------------------------------

function pick(object, fields) {
  const out = {};
  for (const field of fields) if (object && object[field] !== undefined) out[field] = object[field];
  return out;
}

const REPOSITORY_FIELDS = [
  'full_name', 'private', 'visibility', 'description', 'homepage', 'default_branch', 'topics', 'archived',
  'has_issues', 'has_projects', 'has_wiki', 'has_discussions', 'allow_auto_merge', 'delete_branch_on_merge',
  'allow_squash_merge', 'allow_merge_commit', 'allow_rebase_merge', 'allow_update_branch',
  'squash_merge_commit_title', 'squash_merge_commit_message', 'merge_commit_title', 'merge_commit_message',
  'web_commit_signoff_required', 'size', 'pushed_at',
];

export const SANITIZERS = {
  repository: (data) => pick(data, REPOSITORY_FIELDS),
  pages: (data) => (data ? pick(data, ['build_type', 'source', 'cname', 'https_enforced', 'public', 'status', 'html_url']) : null),
  actionsPermissions: (data) => pick(data, ['enabled', 'allowed_actions', 'sha_pinning_required']),
  workflowPermissions: (data) => pick(data, ['default_workflow_permissions', 'can_approve_pull_request_reviews']),
  variable: (item) => pick(item, ['name', 'value']),
  secretName: (item) => ({ name: item.name }),
  label: (item) => pick(item, ['name', 'color', 'description']),
  // Il secret del webhook non e' leggibile e `config.secret` non viene mai copiato.
  hook: (item) => ({
    name: item.name, active: item.active, events: item.events,
    url: item.config?.url, content_type: item.config?.content_type, insecure_ssl: item.config?.insecure_ssl,
  }),
  ruleset: (item) => pick(item, ['name', 'target', 'enforcement', 'conditions', 'rules', 'bypass_actors']),
  collaborator: (item) => ({ login: item.login, role_name: item.role_name, permissions: item.permissions }),
  deployKey: (item) => pick(item, ['title', 'read_only', 'key', 'verified', 'created_at']),
  policy: (item) => pick(item, ['name', 'target', 'enforcement', 'conditions', 'rules']),
  workflow: (item) => pick(item, ['path', 'name', 'state']),
};

/**
 * Esporta le impostazioni di un repo. `publicClient` = identita' default,
 * `ownerClient` = identita' owner (puo' mancare). Ogni sezione fallita finisce
 * in `errors` senza fermare le altre.
 */
export function exportSettings({ repo, owner, publicClient, ownerClient, ownerState }) {
  const base = `repos/${owner}/${repo.name}`;
  const errors = [];
  const record = (section, response, { missingOk = false, planLimited = false } = {}) => {
    if (response.ok) return true;
    if (missingOk && response.status === 404) return false;
    // I ruleset dei repo privati richiedono un piano a pagamento: non e' un errore del backup.
    if (planLimited && (response.status === 404 || (response.status === 403 && /upgrade|plan/i.test(response.message)))) return false;
    errors.push({ section, status: response.status, message: response.message });
    return false;
  };
  const ownerGet = (section, path, options = {}) => {
    if (!ownerClient || ownerState.disabled) {
      errors.push({ section, status: null, message: 'identita owner non disponibile' });
      return null;
    }
    const response = options.all ? ownerClient.getAll(path, options.key, { headers: options.headers }) : ownerClient.get(path, { headers: options.headers });
    if (!response.ok && (response.status === null || response.status === 429 || /rate limit/i.test(response.message))) {
      ownerState.failures += 1;
      if (ownerState.failures >= 3) ownerState.disabled = true;
    } else if (response.ok) {
      ownerState.failures = 0;
    }
    return response;
  };

  const repository = publicClient.get(base);
  if (!record('repository', repository)) {
    return { ok: false, unreachable: repository.status === 403 || repository.status === 404, errors, data: null };
  }
  const labelsResponse = publicClient.getAll(`${base}/labels`);
  record('labels', labelsResponse);
  const rulesetsResponse = publicClient.getAll(`${base}/rulesets`);
  const rulesets = [];
  if (record('rulesets', rulesetsResponse, { planLimited: true })) {
    for (const summary of rulesetsResponse.data) {
      const detail = publicClient.get(`${base}/rulesets/${summary.id}`);
      if (record(`ruleset:${summary.name}`, detail)) rulesets.push(SANITIZERS.ruleset(detail.data));
    }
  }

  const pagesResponse = ownerGet('pages', `${base}/pages`);
  const permissionsResponse = ownerGet('actions.permissions', `${base}/actions/permissions`);
  const workflowPermissionsResponse = ownerGet('actions.workflowPermissions', `${base}/actions/permissions/workflow`);
  const variablesResponse = ownerGet('variables', `${base}/actions/variables`, { all: true, key: 'variables' });
  const secretsResponse = ownerGet('secrets', `${base}/actions/secrets`, { all: true, key: 'secrets' });
  const hooksResponse = ownerGet('hooks', `${base}/hooks`, { all: true });
  const collaboratorsResponse = ownerGet('collaborators', `${base}/collaborators?affiliation=all`, { all: true });
  const keysResponse = ownerGet('deployKeys', `${base}/keys`, { all: true });
  const workflowsResponse = ownerGet('workflows', `${base}/actions/workflows`, { all: true, key: 'workflows' });
  // Policy Actions (2026-03-10): elenco, poi dettaglio (conditions e rules stanno solo nel dettaglio).
  const policiesResponse = ownerGet('actions.policies', `${base}/actions/policies`, { all: true, key: 'policies', headers: ACTIONS_POLICY_HEADERS });
  const policies = [];
  if (policiesResponse && record('actions.policies', policiesResponse, { missingOk: true })) {
    for (const summary of policiesResponse.data) {
      const detail = ownerGet(`actions.policy:${summary.name}`, `${base}/actions/policies/${summary.id}`, { headers: ACTIONS_POLICY_HEADERS });
      if (detail && record(`actions.policy:${summary.name}`, detail)) policies.push(SANITIZERS.policy(detail.data));
    }
  }

  const take = (section, response, mapper, options = {}) => {
    if (!response) return null;
    if (!record(section, response, options)) return null;
    return mapper(response.data);
  };

  const data = {
    schemaVersion: 1,
    owner,
    repo: repo.name,
    kind: repo.kind,
    repository: SANITIZERS.repository(repository.data),
    pages: take('pages', pagesResponse, SANITIZERS.pages, { missingOk: true }),
    actions: {
      permissions: take('actions.permissions', permissionsResponse, SANITIZERS.actionsPermissions),
      workflowPermissions: take('actions.workflowPermissions', workflowPermissionsResponse, SANITIZERS.workflowPermissions),
      policies: policiesResponse && policiesResponse.ok ? policies : null,
    },
    workflows: take('workflows', workflowsResponse, (items) => items.map(SANITIZERS.workflow)),
    variables: take('variables', variablesResponse, (items) => items.map(SANITIZERS.variable)),
    secretNames: take('secrets', secretsResponse, (items) => items.map(SANITIZERS.secretName)),
    labels: labelsResponse.ok ? labelsResponse.data.map(SANITIZERS.label) : null,
    hooks: take('hooks', hooksResponse, (items) => items.map(SANITIZERS.hook)),
    rulesets: rulesetsResponse.ok ? rulesets : (repo.private ? [] : null),
    collaborators: take('collaborators', collaboratorsResponse, (items) => items.map(SANITIZERS.collaborator)),
    deployKeys: take('deployKeys', keysResponse, (items) => items.map(SANITIZERS.deployKey)),
    errors,
  };
  return { ok: errors.length === 0, errors, data };
}

export function pruneExports(settingsRoot, keep) {
  if (!existsSync(settingsRoot)) return [];
  const days = readdirSync(settingsRoot).filter((name) => /^\d{8}$/.test(name)).sort();
  const removed = [];
  for (const day of days.slice(0, Math.max(0, days.length - keep))) {
    rmSync(join(settingsRoot, day), { recursive: true, force: true });
    removed.push(day);
  }
  return removed;
}

// --- lock -----------------------------------------------------------------

function acquireLock(file) {
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(file, 'wx', 0o600);
    writeFileSync(fd, `${process.pid}\n`);
    closeSync(fd);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let alive = false;
    try {
      const pid = Number.parseInt(readFileSync(file, 'utf8'), 10);
      if (Number.isInteger(pid) && pid > 0) { process.kill(pid, 0); alive = true; }
    } catch { alive = false; }
    const age = Date.now() - statSync(file).mtimeMs;
    if (alive && age < LOCK_STALE_MS) return false;
    unlinkSync(file);
    return acquireLock(file);
  }
}

// --- run ------------------------------------------------------------------

export function resolveOwner(options) {
  if (options.owner) return { owner: options.owner, corpusRepo: 'frontaliere-articles', identity: null };
  const identity = readIdentity(options.identityFile);
  if (!identity) return null;
  return { owner: identity.owner, corpusRepo: identity.repo, identity };
}

export function runBackup(options, { log = (line) => process.stdout.write(`${line}\n`), now = new Date() } = {}) {
  const resolved = resolveOwner(options);
  if (!resolved) {
    log(`✖ ${options.identityFile} non esiste e --owner non e' stato dato: owner del corpus sconosciuto.`);
    return { exitCode: EXIT.PREREQUISITE };
  }
  const { owner, corpusRepo } = resolved;
  let repos;
  try { repos = selectRepos(inventory({ owner, corpusRepo }), options.only); } catch (error) {
    log(`✖ ${error.message}`);
    return { exitCode: EXIT.USAGE };
  }
  const stamp = dateStamp(now);
  const settingsDir = join(options.mirrorRoot, 'settings', stamp);

  if (options.dryRun) {
    log(`corpus-account-backup (dry-run): owner ${owner}, ${repos.length} repo`);
    log(`  mirror root:  ${options.mirrorRoot}`);
    log(`  impostazioni: ${settingsDir}/<repo>.json (ultime ${options.keep} esportazioni)`);
    for (const repo of repos) {
      const exists = existsSync(join(options.mirrorRoot, `${repo.name}.git`, 'HEAD'));
      log(`  ${repo.name} [${repo.kind}${repo.private ? ', privato' : ''}]: ${options.skipMirror ? '' : (exists ? 'git remote update --prune' : `git clone --mirror ${repoUrl(options.urlTemplate, owner, repo.name)}`)}${options.skipSettings ? '' : ' + impostazioni (3 letture default + 8 da owner)'}`);
    }
    return { exitCode: EXIT.OK, dryRun: true };
  }

  if (run(options.git, ['--version']).status !== 0) {
    log(`✖ git non eseguibile (${options.git})`);
    return { exitCode: EXIT.PREREQUISITE };
  }
  mkdirSync(options.mirrorRoot, { recursive: true, mode: 0o700 });
  const lockFile = join(options.mirrorRoot, '.lock');
  if (!acquireLock(lockFile)) {
    log('un altro giro di corpus-account-backup e\' in corso: esco');
    return { exitCode: EXIT.BUSY };
  }
  const started = Date.now();
  try {
    const publicClient = createGhClient({ bin: options.gh });
    const ownerClient = options.ownerGh
      ? createGhClient({ bin: options.ownerGh })
      : createGhClient({ bin: join(WORKSPACE_ROOT, 'bin', 'gh-frontaliere'), prefixArgs: ['--identity', owner] });
    const ownerState = { failures: 0, disabled: false };
    if (!options.skipSettings) mkdirSync(settingsDir, { recursive: true, mode: 0o700 });

    log(`corpus-account-backup: owner ${owner}, ${repos.length} repo, ${now.toISOString()}`);
    const summary = { schemaVersion: 1, startedAt: now.toISOString(), owner, repos: {} };
    let failed = 0;
    let unreachable = 0;
    for (const repo of repos) {
      log(`${repo.name}`);
      const entry = {};
      let settingsUnreachable = false;
      if (!options.skipMirror) {
        entry.mirror = mirrorRepo({ repo, owner, options, log });
        if (!entry.mirror.ok) { failed += 1; log(`  ✖ mirror ${entry.mirror.action}: ${entry.mirror.error}`); }
      }
      if (!options.skipSettings) {
        const exported = exportSettings({ repo, owner, publicClient, ownerClient, ownerState });
        if (exported.data) {
          writeFileSync(join(settingsDir, `${repo.name}.json`), `${JSON.stringify(exported.data, null, 2)}\n`, { mode: 0o600 });
        }
        entry.settings = { ok: exported.ok, errors: exported.errors };
        if (!exported.ok) {
          if (options.skipMirror || entry.mirror?.ok !== false) failed += 1;
          settingsUnreachable = Boolean(exported.unreachable);
          log(`  ✖ impostazioni: ${exported.errors.map((error) => `${error.section}${error.status ? ` (HTTP ${error.status})` : ''}: ${error.message}`).join('; ')}`);
        } else {
          log('  impostazioni esportate');
        }
      }
      const mirrorGone = options.skipMirror || (entry.mirror && !entry.mirror.ok && entry.mirror.authFailure);
      if (mirrorGone && (options.skipSettings || settingsUnreachable)) unreachable += 1;
      summary.repos[repo.name] = entry;
    }
    summary.durationMs = Date.now() - started;
    summary.failed = failed;
    if (!options.skipSettings) {
      writeFileSync(join(settingsDir, '_summary.json'), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
      if (failed === 0 || existsSync(join(settingsDir, `${repos[0].name}.json`))) {
        const removed = pruneExports(join(options.mirrorRoot, 'settings'), options.keep);
        if (removed.length) log(`esportazioni vecchie rimosse: ${removed.join(', ')}`);
      }
    }
    const total = repos.reduce((sum, repo) => sum + (summary.repos[repo.name].mirror?.bytes || 0), 0);
    log(`fatto in ${formatDuration(summary.durationMs)}: ${repos.length - failed}/${repos.length} repo ok, mirror ${formatBytes(total)}`);
    if (unreachable === repos.length) {
      log(`✖ nessun repo di ${owner} e' leggibile (account sospeso o cancellato?): i mirror esistenti restano intatti, vedi .agents/references/corpus-account-recreation.md`);
      return { exitCode: EXIT.OWNER_UNREACHABLE, summary };
    }
    return { exitCode: failed ? EXIT.PARTIAL : EXIT.OK, summary };
  } finally {
    try { unlinkSync(lockFile); } catch { /* gia' rimosso */ }
  }
}

// --- launch agent ----------------------------------------------------------

function xml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function launchdPath(home, nodeBin) {
  const seen = [];
  for (const entry of [join(home, '.local', 'bin'), nodeBin.replace(/\/[^/]+$/, ''), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (entry && !seen.includes(entry)) seen.push(entry);
  }
  return seen.join(':');
}

/** Workspace da scrivere nel plist: mai un worktree (il job deve sopravvivere alla sua rimozione). */
export function resolveWorkspace(from = WORKSPACE_ROOT) {
  if (process.env.FRONTALIERE_WORKSPACE_ROOT) return resolve(process.env.FRONTALIERE_WORKSPACE_ROOT);
  let candidate = from;
  for (;;) {
    if (existsSync(join(candidate, 'frontaliere-si-o-no')) && !candidate.includes(`${join('.claude', 'worktrees')}`)) return candidate;
    const parent = resolve(candidate, '..');
    if (parent === candidate) throw new Error(`non trovo la root del workspace risalendo da ${from}`);
    candidate = parent;
  }
}

export function renderPlist({ template, nodeBin, workspace, home, logDir }) {
  const values = {
    '@@NODE_BIN@@': nodeBin, '@@WORKSPACE@@': workspace, '@@HOME@@': home,
    '@@PATH@@': launchdPath(home, nodeBin), '@@LOG_DIR@@': logDir,
  };
  return Object.entries(values).reduce((text, [token, value]) => text.replaceAll(token, xml(value)), template);
}

function launchAgentsDir(home) {
  return process.env.FRONTALIERE_LAUNCH_AGENTS_DIR || join(home, 'Library', 'LaunchAgents');
}

export function installLaunchAgent(options, log = (line) => process.stdout.write(`${line}\n`)) {
  const home = process.env.HOME || homedir();
  const workspace = resolveWorkspace();
  const templatePath = join(WORKSPACE_ROOT, 'config', 'launchd', `${LABEL}.plist`);
  const logDir = join(home, 'Library', 'Logs', 'frontaliere');
  const contents = renderPlist({ template: readFileSync(templatePath, 'utf8'), nodeBin: process.execPath, workspace, home, logDir });
  const agentsDir = launchAgentsDir(home);
  const destination = join(agentsDir, `${LABEL}.plist`);
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  if (existsSync(destination) && lstatSync(destination).isSymbolicLink()) throw new Error(`il plist e' un link simbolico: ${destination}`);
  let changed = true;
  try { changed = readFileSync(destination, 'utf8') !== contents; } catch { /* non ancora installato */ }
  if (changed) {
    const temporary = `${destination}.${process.pid}.tmp`;
    writeFileSync(temporary, contents, { mode: 0o644 });
    renameSync(temporary, destination);
  }
  const lint = run('/usr/bin/plutil', ['-lint', '-s', destination]);
  if (lint.error === null && lint.status !== 0) throw new Error(`plist non valido: ${lint.stdout}${lint.stderr}`);
  log(changed ? `LaunchAgent scritto: ${destination}` : `LaunchAgent gia' aggiornato: ${destination}`);
  if (options.noLoad || process.env.FRONTALIERE_NO_LAUNCHCTL) return { destination, loaded: false };
  const domain = `gui/${process.getuid()}`;
  const loaded = run('/bin/launchctl', ['print', `${domain}/${LABEL}`]).status === 0;
  if (!changed && loaded) { log('LaunchAgent gia caricato'); return { destination, loaded: true }; }
  run('/bin/launchctl', ['bootout', `${domain}/${LABEL}`]);
  const boot = run('/bin/launchctl', ['bootstrap', domain, destination]);
  if (boot.status !== 0) throw new Error(`launchctl bootstrap fallito: ${(boot.stderr || boot.stdout).trim()}`);
  log('LaunchAgent caricato (giro giornaliero alle 04:10)');
  return { destination, loaded: true };
}

export function uninstallLaunchAgent(log = (line) => process.stdout.write(`${line}\n`)) {
  const home = process.env.HOME || homedir();
  const destination = join(launchAgentsDir(home), `${LABEL}.plist`);
  if (!process.env.FRONTALIERE_NO_LAUNCHCTL) run('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]);
  rmSync(destination, { force: true });
  log(`LaunchAgent rimosso: ${destination}`);
}

export function statusReport(options, log = (line) => process.stdout.write(`${line}\n`)) {
  const home = process.env.HOME || homedir();
  const destination = join(launchAgentsDir(home), `${LABEL}.plist`);
  log(`plist:  ${existsSync(destination) ? destination : 'non installato'}`);
  if (!process.env.FRONTALIERE_NO_LAUNCHCTL) {
    log(`launchd: ${run('/bin/launchctl', ['print', `gui/${process.getuid()}/${LABEL}`]).status === 0 ? 'caricato' : 'non caricato'}`);
  }
  log(`mirror root: ${options.mirrorRoot}`);
  const settingsRoot = join(options.mirrorRoot, 'settings');
  const days = existsSync(settingsRoot) ? readdirSync(settingsRoot).filter((name) => /^\d{8}$/.test(name)).sort() : [];
  if (!days.length) { log('nessuna esportazione'); return EXIT.PARTIAL; }
  const last = days[days.length - 1];
  log(`ultima esportazione: ${last} (${days.length} conservate)`);
  try {
    const summary = JSON.parse(readFileSync(join(settingsRoot, last, '_summary.json'), 'utf8'));
    log(`  giro del ${summary.startedAt}: ${formatDuration(summary.durationMs)}, ${summary.failed} repo con errori`);
    for (const [name, entry] of Object.entries(summary.repos)) {
      const mirror = entry.mirror;
      log(`  ${name}: ${mirror ? (mirror.ok ? `${mirror.branches} branch, ${mirror.tags} tag, ${formatBytes(mirror.bytes)}` : `ERRORE ${mirror.error}`) : 'solo impostazioni'}`);
    }
  } catch { log('  _summary.json illeggibile'); }
  return EXIT.OK;
}

export function main(argv = process.argv.slice(2)) {
  let options;
  try { options = parseArgs(argv); } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`corpus-account-backup: ${error.message}\n\n${HELP}`);
    return EXIT.USAGE;
  }
  if (options.help) { process.stdout.write(HELP); return EXIT.OK; }
  try {
    if (options.command === 'install') { installLaunchAgent(options); return EXIT.OK; }
    if (options.command === 'uninstall') { uninstallLaunchAgent(); return EXIT.OK; }
    if (options.command === 'status') return statusReport(options);
    return runBackup(options).exitCode;
  } catch (error) {
    process.stderr.write(`corpus-account-backup: ${error.message}\n`);
    return EXIT.PREREQUISITE;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
