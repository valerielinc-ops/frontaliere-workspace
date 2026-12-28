#!/usr/bin/env node
// Controlli del repo root, uguali in locale e in CI.
//
//   node bin/workspace-check.mjs            controlli sui file cambiati rispetto
//                                           a origin/main (merge-base) e solo i
//                                           test della suite legati a quei file
//   node bin/workspace-check.mjs --all      tutta la suite, come la CI `PR sanity`
//   node bin/workspace-check.mjs --list     cosa controllerebbe, senza eseguire
//   --base <ref> [--head <ref>]             confronto esplicito (la CI passa gli SHA)
//   --stop-hook                             modalita' Stop hook (input JSON su stdin)
//
// Perche': la CI elencava i test a mano nel workflow, quindi in locale non
// c'era un comando unico per rifare gli stessi controlli. Ora la suite vive
// qui, il workflow chiama questo script e lo Stop hook lo esegue sui file
// toccati prima che l'agente dichiari finito.
//
// In modalita' Stop hook lo script gira solo in un linked worktree del repo
// root (non nel checkout condiviso, che contiene file di altri), salta se i
// file non sono cambiati dall'ultimo esito verde, lascia alla CI i test oltre
// il budget di tempo e smette di bloccare dopo MAX_ATTEMPTS esiti rossi
// consecutivi nella stessa sessione (continua a controllare, e un verde azzera
// il conteggio): un controllo che non passera' mai non deve tenere occupata la
// sessione. Codici: 0 = puo' fermarsi, 2 = deve correggere.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SUITE = [
  {
    name: 'Coordinator broker and daemon lifecycle',
    files: [
      'tests/install-git-maintenance-wrapper.test.mjs',
      'tests/site-hooks-refresh.test.mjs',
      'tests/git-maintenance-wrapper.test.mjs',
      'tests/git-shim.test.mjs',
      'tests/git-partial-compact.test.mjs',
      'tests/github-follow-latest-activity.test.mjs',
      'tests/github-event-lifecycle.test.mjs',
      'tests/github-event-sweep.test.mjs',
      'tests/github-coordinator-node-runtime.test.mjs',
      'tests/github-webhook-ingress-health.test.mjs',
      'tests/github-webhook-receiver-log.test.mjs',
      'tests/github-webhook-relay.test.mjs',
      'tests/github-coordinator-graphql.test.mjs',
      'tests/github-coordinator-mutation-deadline.test.mjs',
      'tests/github-coordinator-bounded-wire.test.mjs',
      'tests/github-coordinator-rc-cache.test.mjs',
      'tests/rc-env-loader-closure.test.mjs',
      '.codex/repo-pr-gate-dispatch.test.mjs',
      'bin/pr-gate-cache.test.mjs',
      'bin/where-to-fix-manifest-source.test.mjs',
      'bin/daily-brief-owner-policy.test.mjs',
    ],
  },
  {
    name: 'Corpus account recreation kit',
    files: ['tests/corpus-account-backup.test.mjs', 'tests/corpus-account-bootstrap.test.mjs'],
  },
  { name: 'Corpus clone locking', files: ['tests/corpus-clone-lock.test.mjs'] },
  { name: 'Residential fetch launcher', files: ['tests/residential-fetch.test.mjs'] },
  { name: 'Orphan reaper and disk sentinel', files: ['tests/disk-r2-reaper-sentinel.test.mjs'] },
  {
    name: 'Shared resource guard and hook lifecycle',
    files: [
      'bin/agent-resource-guard.test.mjs',
      'bin/agent-command-observer.test.mjs',
      'bin/git-safety-policy.test.mjs',
      'tests/hook-dispatch.test.mjs',
      'tests/session-env.test.mjs',
      'tests/resource-governor-config.test.mjs',
      'tests/agent-session-termination.test.mjs',
    ],
  },
  { name: 'Workspace check', files: ['tests/workspace-check.test.mjs'] },
];

// Oltre un minuto ciascuno in locale (misura del 2026-12-18 sul laptop
// principale: da 65 s a 403 s). Lo Stop hook non li esegue e li lascia alla CI;
// a mano si eseguono con `node bin/workspace-check.mjs` o `--all`.
export const SLOW_TESTS = new Set([
  'tests/corpus-account-bootstrap.test.mjs',
  'tests/corpus-account-backup.test.mjs',
  'tests/install-git-maintenance-wrapper.test.mjs',
  'tests/git-partial-compact.test.mjs',
  'tests/residential-fetch.test.mjs',
]);

export const MAX_ATTEMPTS = 3;
const DEFAULT_BUDGET_S = 120;
const OUTPUT_TAIL_LINES = 60;
const WORKSPACE_ORIGIN_RE = /[/:]valerielinc-ops\/frontaliere-workspace(?:\.git)?\/?$/;

function git(cwd, args, { allowFail = false } = {}) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(' ')}: ${(result.stderr || '').trim()}`);
  }
  return result.stdout;
}

function lines(text) {
  return (text || '').split('\n').map((line) => line.trim()).filter(Boolean);
}

/**
 * File cambiati e ancora presenti. Con `head` confronta due commit (CI);
 * senza, confronta l'albero di lavoro con il merge-base e aggiunge i file
 * non tracciati non ignorati.
 */
export function changedFiles(root, { base = 'origin/main', head = null } = {}) {
  let names;
  let anchor;
  if (head) {
    anchor = base;
    names = lines(git(root, ['diff', '--name-only', '--diff-filter=ACMR', base, head]));
  } else {
    anchor = git(root, ['merge-base', 'HEAD', base], { allowFail: true })?.trim() || base;
    names = [
      ...lines(git(root, ['diff', '--name-only', '--diff-filter=ACMR', anchor])),
      ...lines(git(root, ['ls-files', '--others', '--exclude-standard'])),
    ];
  }
  const files = [...new Set(names)].filter((name) => existsSync(join(root, name))).sort();
  return { anchor, files };
}

function isFixture(path) {
  return path.startsWith('tests/fixtures/') || path.includes('/fixtures/');
}

function shellShebang(root, path) {
  let head;
  try {
    head = readFileSync(join(root, path), 'utf8').split('\n', 1)[0];
  } catch {
    return false;
  }
  return /^#!.*(^|[\s/])(bash|sh|dash|zsh|ksh)(\s|$)/.test(head);
}

/** Controlli statici per file: plist, shell, JSON, sintassi JS. */
export function staticChecks(root, files) {
  const checks = [];
  for (const path of files) {
    if (isFixture(path)) continue;
    if (path.endsWith('.plist')) {
      checks.push({ kind: 'plist', path, cmd: 'python3', args: ['-c', 'import plistlib,sys; plistlib.load(open(sys.argv[1],"rb"))', path] });
    }
    if (shellShebang(root, path)) {
      checks.push({ kind: 'shellcheck', path, cmd: 'shellcheck', args: ['--severity=error', '--', path] });
    }
    if (path.endsWith('.json')) {
      checks.push({ kind: 'json', path });
    }
    if (/\.(mjs|cjs|js)$/.test(path)) {
      checks.push({ kind: 'node-check', path, cmd: process.execPath, args: ['--check', path] });
    }
  }
  return checks;
}

export function suiteFiles() {
  return SUITE.flatMap((group) => group.files);
}

/**
 * Test della suite legati ai file cambiati: il test stesso e' cambiato, oppure
 * il suo sorgente nomina il file cambiato (per nome con estensione, o senza
 * estensione per gli script in bin/ che non ne hanno).
 */
export function relatedTests(root, files) {
  const changed = new Set(files);
  const tokens = files.map((path) => basename(path)).filter((name) => name.length >= 6);
  return suiteFiles().filter((test) => {
    if (changed.has(test)) return true;
    let source;
    try {
      source = readFileSync(join(root, test), 'utf8');
    } catch {
      return false;
    }
    return tokens.some((token) => source.includes(token));
  });
}

function tail(text, count = OUTPUT_TAIL_LINES) {
  const all = (text || '').trimEnd().split('\n');
  return all.slice(-count).join('\n');
}

function runCommand(root, cmd, args, timeoutMs) {
  // NODE_TEST_CONTEXT arriva quando lo script gira dentro un runner di test e
  // farebbe eseguire al `node --test` annidato i file come figlio del runner.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...env, FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  if (result.error?.code === 'ENOENT') return { missing: true };
  // Solo il timeout che abbiamo chiesto noi e' un "oltre il budget". Un processo
  // ucciso da un segnale qualunque (runner, kill di gruppo) e' un fallimento.
  if (timeoutMs != null && result.error?.code === 'ETIMEDOUT') return { timedOut: true, output };
  if (result.signal) return { status: null, output: `${output}\n(terminato dal segnale ${result.signal})` };
  return { status: result.status, output };
}

/**
 * Esegue i controlli. Restituisce { failures, notes }: una failure blocca,
 * una nota no (strumento assente in locale, test oltre il budget).
 */
export function runChecks(root, { files, tests, budgetMs = null, groups = null, strictTools = false, log = () => {} }) {
  const failures = [];
  const notes = [];
  for (const check of staticChecks(root, files)) {
    if (check.kind === 'json') {
      try {
        JSON.parse(readFileSync(join(root, check.path), 'utf8'));
      } catch (error) {
        failures.push({ title: `JSON non valido: ${check.path}`, output: error.message });
      }
      continue;
    }
    const result = runCommand(root, check.cmd, check.args, 60_000);
    if (result.missing && strictTools) {
      failures.push({ title: `${check.kind}: ${check.path}`, output: `${check.cmd} non installato` });
    } else if (result.missing) {
      notes.push(`${check.cmd} non installato: ${check.kind} su ${check.path} resta alla CI`);
    } else if (result.timedOut || result.status !== 0) {
      failures.push({ title: `${check.kind}: ${check.path}`, output: tail(result.output) });
    }
  }

  const batches = groups
    ? groups.map((group) => ({ name: group.name, files: group.files }))
    : tests.length ? [{ name: 'Test legati ai file cambiati', files: tests }] : [];
  const started = Date.now();
  for (const batch of batches) {
    const remaining = budgetMs == null ? null : budgetMs - (Date.now() - started);
    if (remaining != null && remaining <= 5_000) {
      notes.push(`${batch.name}: oltre il budget di tempo, resta alla CI (${batch.files.join(' ')})`);
      continue;
    }
    log(batch.name);
    const result = runCommand(root, process.execPath, ['--test', ...batch.files], remaining);
    if (result.timedOut) {
      notes.push(`${batch.name}: oltre il budget di tempo, resta alla CI (${batch.files.join(' ')})`);
    } else if (result.status !== 0) {
      failures.push({ title: `node --test (${batch.name}): ${batch.files.join(' ')}`, output: tail(result.output) });
    }
  }
  return { failures, notes };
}

function report({ failures, notes }) {
  const parts = [];
  for (const failure of failures) parts.push(`✖ ${failure.title}\n${failure.output}`.trimEnd());
  for (const note of notes) parts.push(`• ${note}`);
  return parts.join('\n\n');
}

function parseArgs(argv) {
  const options = { all: false, list: false, stopHook: false, base: 'origin/main', head: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') options.all = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--stop-hook') options.stopHook = true;
    else if (arg === '--base') options.base = argv[++i];
    else if (arg === '--head') options.head = argv[++i];
    else throw new Error(`argomento sconosciuto: ${arg}`);
  }
  return options;
}

function cli(argv) {
  const options = parseArgs(argv);
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const { anchor, files } = changedFiles(root, options);
  const tests = options.all ? suiteFiles() : relatedTests(root, files);
  if (options.list) {
    process.stdout.write(`${JSON.stringify({ root, anchor, files, tests }, null, 2)}\n`);
    return 0;
  }
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  const log = (name) => process.stdout.write(inActions ? `::group::${name}\n::endgroup::\n` : `→ ${name}\n`);
  process.stdout.write(`workspace-check: ${files.length} file cambiati rispetto a ${anchor.slice(0, 12)}, ${tests.length} file di test\n`);
  // In CI uno strumento assente e' un fallimento: qui non c'e' una CI a cui lasciarlo.
  const strictTools = inActions || options.all;
  const result = runChecks(root, { files, tests, groups: options.all ? SUITE : null, strictTools, log });
  const text = report(result);
  if (text) process.stdout.write(`${text}\n`);
  if (result.failures.length) {
    process.stdout.write(`workspace-check: ${result.failures.length} controlli falliti\n`);
    return 1;
  }
  process.stdout.write('workspace-check: tutto verde\n');
  return 0;
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function statePath(sessionId, root, env) {
  const dir = env.WORKSPACE_CHECK_STATE_DIR || join(tmpdir(), 'frontaliere-workspace-check');
  mkdirSync(dir, { recursive: true });
  const key = createHash('sha1').update(`${sessionId || 'nosession'}\0${root}`).digest('hex').slice(0, 16);
  return join(dir, `${key}.json`);
}

function loadState(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { fingerprint: null, ok: null, attempts: 0, summary: '' };
  }
}

function fingerprint(root, anchor, files) {
  const hash = createHash('sha256').update(anchor);
  for (const path of files) {
    hash.update(`\0${path}\0`);
    try {
      hash.update(readFileSync(join(root, path)));
    } catch {
      hash.update('missing');
    }
  }
  return hash.digest('hex');
}

/** Il cwd e' un linked worktree del repo root? Il checkout condiviso no. */
export function workspaceWorktree(cwd) {
  const root = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true })?.trim();
  if (!root) return null;
  const origin = git(root, ['config', '--get', 'remote.origin.url'], { allowFail: true })?.trim() || '';
  if (!WORKSPACE_ORIGIN_RE.test(origin)) return null;
  const gitDir = git(root, ['rev-parse', '--absolute-git-dir'], { allowFail: true })?.trim();
  const commonDir = git(root, ['rev-parse', '--git-common-dir'], { allowFail: true })?.trim();
  if (!gitDir || !commonDir) return null;
  if (resolve(root, commonDir) === resolve(gitDir)) return null;
  return root;
}

const STDIO = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

export function stopHook(rawInput, env = process.env, io = STDIO) {
  // Stesso formato di pr-watch-gate: JSON su stdout per Codex, testo su stderr per Claude.
  const block = (reason) => {
    io.out(`${JSON.stringify({ decision: 'block', reason })}\n`);
    io.err(`${reason}\n`);
    return 2;
  };
  const notice = (message) => {
    io.out(`${JSON.stringify({ systemMessage: message })}\n`);
    return 0;
  };
  let payload = {};
  try {
    payload = rawInput ? JSON.parse(rawInput) : {};
  } catch {
    payload = {};
  }
  if (env.WORKSPACE_CHECK_STOP_HOOK === '0') return 0;
  const cwd = typeof payload.cwd === 'string' && existsSync(payload.cwd) ? payload.cwd : process.cwd();
  const root = workspaceWorktree(cwd);
  if (!root) return 0;

  const { anchor, files } = changedFiles(root, { base: env.WORKSPACE_CHECK_BASE || 'origin/main' });
  if (!files.length) return 0;

  const path = statePath(payload.session_id, root, env);
  const state = loadState(path);
  const print = fingerprint(root, anchor, files);
  if (state.fingerprint === print && (state.ok || state.gaveUp)) return 0;

  let result;
  if (state.fingerprint === print && state.ok === false) {
    result = { failures: [{ title: 'stesso esito del controllo precedente (file invariati)', output: state.summary }], notes: [] };
  } else {
    const budgetS = Number(env.WORKSPACE_CHECK_BUDGET_S) || DEFAULT_BUDGET_S;
    const related = relatedTests(root, files);
    const slow = related.filter((test) => SLOW_TESTS.has(test));
    result = runChecks(root, { files, tests: related.filter((test) => !SLOW_TESTS.has(test)), budgetMs: budgetS * 1000 });
    if (slow.length) result.notes.push(`test lenti lasciati alla CI: ${slow.join(' ')}`);
  }

  if (!result.failures.length) {
    writeFileSync(path, JSON.stringify({ fingerprint: print, ok: true, attempts: 0, gaveUp: false, summary: '' }));
    return result.notes.length ? notice(`workspace-check verde. ${result.notes.join(' ')}`) : 0;
  }
  const attempts = state.attempts + 1;
  const summary = report(result);
  // Dopo MAX_ATTEMPTS rossi consecutivi smette di bloccare, ma continua a
  // controllare quando i file cambiano: un verde azzera il conteggio.
  const gaveUp = attempts > MAX_ATTEMPTS;
  writeFileSync(path, JSON.stringify({ fingerprint: print, ok: false, attempts, gaveUp, summary }));
  if (gaveUp) {
    return state.gaveUp ? 0 : notice(`workspace-check: ${MAX_ATTEMPTS} esiti rossi consecutivi in questa sessione, smetto di bloccare finché non torna verde. Riesegui \`node bin/workspace-check.mjs\` prima del merge: la CI PR sanity resta il controllo vincolante.\n\n${summary}`);
  }
  return block([
    `workspace-check: ${result.failures.length} controlli falliti sui file cambiati in ${root} (tentativo ${attempts} di ${MAX_ATTEMPTS}).`,
    summary,
    'Correggi la causa e riprova. Se il rosso c\'e\' anche sulla base pulita, dimostralo con l\'elenco dei nomi prima di chiamarlo preesistente.',
  ].join('\n\n'));
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    if (process.argv.includes('--stop-hook')) {
      process.exitCode = stopHook(readStdin());
    } else {
      process.exitCode = cli(process.argv.slice(2));
    }
  } catch (error) {
    process.stderr.write(`workspace-check: ${error.message}\n`);
    // In modalita' Stop hook un errore dello script non deve trattenere la sessione.
    process.exitCode = process.argv.includes('--stop-hook') ? 0 : 1;
  }
}
