// Libreria condivisa del kit di ricreazione dell'account del corpus
// (bin/corpus-account-backup.mjs e bin/corpus-account-bootstrap.mjs).
//
// Contiene: l'inventario dei repo dell'account, la lettura dell'identita'
// (config/corpus-identity.json), un client `gh api` minimale con redazione dei
// token, e il caricamento del PAT del nuovo owner da Remote Config (namespace
// firebase-server). Nessuna dipendenza fuori da Node.

import { createSign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIB_DIR = dirname(fileURLToPath(import.meta.url));
export const WORKSPACE_ROOT = resolve(LIB_DIR, '..');
export const IDENTITY_FILE = join(WORKSPACE_ROOT, 'config', 'corpus-identity.json');

export const EXIT = Object.freeze({
  OK: 0,
  PARTIAL: 1, // almeno un repo o una sezione non riusciti
  USAGE: 2, // sintassi CLI errata
  PREREQUISITE: 3, // git/gh/identita'/mirror/PAT mancanti
  OWNER_UNREACHABLE: 4, // nessun repo leggibile: account sospeso o cancellato
  BUSY: 75, // un altro giro e' in corso (EX_TEMPFAIL)
});

export const DEFAULT_MIRROR_ROOT = join(homedir(), '.local', 'share', 'frontaliere', 'corpus-account-mirror');
export const SITE_REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
export const DEFAULT_ACCESS_LOGIN = 'valerielinc-ops';
export const DEFAULT_WEBHOOK_URL = 'https://gh-default.frontaliereticino.ch/github/webhook';
export const DEFAULT_WEBHOOK_EVENTS = Object.freeze([
  'check_run', 'check_suite', 'issue_comment', 'issues', 'pull_request', 'pull_request_review',
  'pull_request_review_comment', 'push', 'status', 'workflow_run',
]);
export const WIF_POOL = 'projects/957502085858/locations/global/workloadIdentityPools/corpus-github-actions';
export const WIF_PROVIDER = `${WIF_POOL}/providers/github`;
export const WIF_SERVICE_ACCOUNTS = Object.freeze([
  'corpus-actions-ci@frontaliere-ticino.iam.gserviceaccount.com',
  'jobs-source-relay-ci@frontaliere-ticino.iam.gserviceaccount.com',
]);
export const RC_PROJECT = 'frontaliere-ticino';

// Policy Actions (dal 2026-12-02 GitHub blocca `pull_request_target` nei repo
// pubblici senza policy). Stato del corpus al 2026-12-05: policy id 24008.
export const ACTIONS_POLICY_HEADERS = Object.freeze({ 'X-GitHub-Api-Version': '2026-03-10' });
export const PULL_REQUEST_TARGET_POLICY = Object.freeze({
  name: 'allow-pull_request_target-automerge-retry',
  target: 'actions',
  enforcement: 'active',
  conditions: { workflow_path: { include: [
    '.github/workflows/enable-native-automerge.yml',
    '.github/workflows/retry-code-check-after-body-edit.yml',
  ], exclude: [] } },
  rules: [{ type: 'restrict_action_events', parameters: { allowed_events: [
    'pull_request_target', 'pull_request_review', 'workflow_run', 'workflow_call',
  ] } }],
});
// Workflow del corpus da lasciare spenti dopo la ricreazione: il daily brief e'
// bloccato dal proprietario dal 2026-10-25.
export const BLOCKED_WORKFLOWS = Object.freeze(['generate-daily-brief.yml']);
// Workflow che devono esserci su `main` e risultare registrati: `translate-pending.yml` e' `identical`
// (nasce nel sito e scende col trasporto) e al 2026-12-05 mancava, con la traduzione ferma.
export const REQUIRED_WORKFLOWS = Object.freeze(['translate-pending.yml']);

const SHARD_SECTIONS = ['articolifrontaliere', 'articolisvizzera'];
const SHARD_LOCALES = ['it', 'en', 'de', 'fr'];

/** Legge l'identita' del corpus; `null` se il file non c'e' (la PR della root non e' ancora su main). */
export function readIdentity(file = IDENTITY_FILE) {
  if (!existsSync(file)) return null;
  const identity = JSON.parse(readFileSync(file, 'utf8'));
  for (const field of ['owner', 'repo']) {
    if (typeof identity[field] !== 'string' || !identity[field]) {
      throw new Error(`corpus-identity: campo mancante: ${field}`);
    }
  }
  return identity;
}

/** Nome del secret del sito con la chiave di deploy dello shard (`SHARD_<SEZIONE>_<LINGUA>_DEPLOY_KEY`). */
export function deployKeySecretName(repoName) {
  const match = /^frontaliere-(articoli[a-z]+)-([a-z]{2})$/.exec(repoName);
  if (!match) return null;
  return `SHARD_${match[1].toUpperCase()}_${match[2].toUpperCase()}_DEPLOY_KEY`;
}

/**
 * Inventario dei repo dell'account. `access` e' il livello che l'identita'
 * default (valerielinc-ops) deve avere: il corpus lo scrive, gli
 * shard li legge (la scrittura passa dalla deploy key del sito).
 */
export function inventory({ owner, corpusRepo = 'frontaliere-articles' }) {
  const repos = [
    { name: corpusRepo, kind: 'corpus', owner, private: false, access: 'push' },
  ];
  for (const section of SHARD_SECTIONS) {
    for (const locale of SHARD_LOCALES) {
      const name = `frontaliere-${section}-${locale}`;
      repos.push({
        name, kind: 'shard', owner, private: false, access: 'pull', deployKeySecret: deployKeySecretName(name),
      });
    }
  }
  repos.push(
    { name: 'frontaliere-actions-parity', kind: 'support', owner, private: false, access: 'push' },
    { name: 'frontaliere-editorial-pages-staging', kind: 'support', owner, private: false, access: 'push' },
  );
  return repos;
}

/** Valida e applica `--only a,b` (nomi di repo o suffissi riconoscibili). */
export function selectRepos(repos, only) {
  if (!only || only.length === 0) return repos;
  const wanted = new Set(only);
  const picked = repos.filter((repo) => wanted.has(repo.name));
  const unknown = only.filter((name) => !repos.some((repo) => repo.name === name));
  if (unknown.length) throw new Error(`repo non nell'inventario: ${unknown.join(', ')}`);
  return picked;
}

export function envKeyForOwner(owner) {
  return `GITHUB_PAT_${String(owner).toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}

export function dateStamp(date = new Date()) {
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

/** Sostituisce ogni occorrenza dei valori segreti con `***`. */
export function redactor(secrets) {
  const values = secrets.filter((value) => typeof value === 'string' && value.length >= 6);
  return (text) => {
    let out = String(text ?? '');
    for (const value of values) out = out.split(value).join('***');
    return out;
  };
}

/** spawnSync con buffer largo e senza throw. */
export function run(bin, args, { env, input, cwd, timeoutMs, stdio } = {}) {
  const result = spawnSync(bin, args, {
    encoding: 'utf8',
    env: env ? { ...process.env, ...env } : process.env,
    input,
    cwd,
    timeout: timeoutMs,
    maxBuffer: 256 * 1024 * 1024,
    stdio,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ?? null,
    timedOut: result.error?.code === 'ETIMEDOUT',
  };
}

function parseJsonValue(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** Primo oggetto JSON che compare in `text` (anche preceduto da righe di testo). */
function parseJsonObject(text) {
  const start = String(text || '').indexOf('{');
  if (start < 0) return null;
  const parsed = parseJsonValue(text.slice(start).trim());
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

/**
 * Client `gh api`. `bin` + `prefixArgs` selezionano il canale (shim `gh`
 * dell'identita' default, `bin/gh-frontaliere --identity <owner>`, oppure il
 * `gh` reale con GH_TOKEN). Restituisce sempre `{ ok, status, data, message }`.
 */
export function createGhClient({ bin, prefixArgs = [], env = {}, redact = (text) => text, runner = run }) {
  function api(method, path, { body, headers } = {}) {
    const args = [...prefixArgs, 'api', '-X', method, path];
    for (const [name, value] of Object.entries(headers || {})) args.push('-H', `${name}: ${value}`);
    // Il body va in un file 0600 (`--input <file>`), mai dallo stdin: il coordinatore non lo
    // inoltra e `--input -` arriva vuoto (422 "data cannot be null"); dal 2026-12-05 il client lo rifiuta.
    let bodyDir = null;
    let result;
    try {
      if (body !== undefined) {
        bodyDir = mkdtempSync(join(tmpdir(), 'corpus-account-body-'));
        const bodyFile = join(bodyDir, 'body.json');
        writeFileSync(bodyFile, JSON.stringify(body), { mode: 0o600 });
        args.push('--input', bodyFile);
      }
      result = runner(bin, args, { env, timeoutMs: 120_000 });
    } finally {
      if (bodyDir) rmSync(bodyDir, { recursive: true, force: true });
    }
    if (result.error && !result.timedOut) {
      return { ok: false, status: null, data: null, message: redact(`${bin}: ${result.error.message}`) };
    }
    if (result.timedOut) return { ok: false, status: null, data: null, message: `${bin}: timeout` };
    const text = result.stdout.trim();
    if (result.status === 0) return { ok: true, status: text ? 200 : 204, data: text ? parseJsonValue(text) : null, message: '' };
    let data = parseJsonObject(text);
    // Il `gh` reale scrive il corpo dell'errore su stdout e `gh: ... (HTTP 404)` su stderr;
    // il coordinatore mette solo il JSON dell'errore (con `status`) su stderr.
    if (!data) data = parseJsonObject(result.stderr);
    const statusMatch = /HTTP (\d{3})/.exec(`${result.stderr}\n${result.stdout}`);
    const status = statusMatch ? Number(statusMatch[1]) : (Number.isInteger(Number(data?.status)) && Number(data?.status) > 0 ? Number(data.status) : null);
    const message = redact(String(data?.message || result.stderr || result.stdout || `exit ${result.status}`).trim().split('\n')[0]);
    return { ok: false, status, data, message };
  }
  return {
    api,
    get: (path, options = {}) => api('GET', path, options),
    /** Pagina `?per_page=100&page=N` finche' una pagina non e' corta. `key`: campo-array dell'oggetto di risposta. */
    getAll(path, key = null, options = {}) {
      const items = [];
      for (let page = 1; page <= 50; page += 1) {
        const separator = path.includes('?') ? '&' : '?';
        const response = api('GET', `${path}${separator}per_page=100&page=${page}`, options);
        if (!response.ok) return { ...response, data: items.length ? items : null };
        const batch = key ? response.data?.[key] : response.data;
        if (!Array.isArray(batch)) return { ok: false, status: response.status, data: null, message: 'risposta non e un array' };
        items.push(...batch);
        if (batch.length < 100) break;
      }
      return { ok: true, status: 200, data: items, message: '' };
    },
  };
}

/** Il `gh` reale (stessa risoluzione del coordinatore), per le chiamate con un PAT proprio. */
export function resolveRealGh({ env = process.env, exists = existsSync } = {}) {
  if (env.FRONTALIERE_REAL_GH && exists(env.FRONTALIERE_REAL_GH)) return env.FRONTALIERE_REAL_GH;
  for (const candidate of ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

/** Ultima cartella `settings/<YYYYMMDD>` dell'esportazione, o null. */
export function latestSettingsDir(mirrorRoot) {
  const base = join(mirrorRoot, 'settings');
  if (!existsSync(base)) return null;
  const days = readdirSync(base).filter((name) => /^\d{8}$/.test(name)).sort();
  return days.length ? join(base, days[days.length - 1]) : null;
}

export function readSettings(dir, repoName) {
  if (!dir) return null;
  const file = join(dir, `${repoName}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

/**
 * Legge un parametro dal namespace `firebase-server` di Remote Config con il
 * service account del workspace. Il valore non viene mai scritto su disco ne'
 * stampato: chi chiama lo tiene in memoria.
 */
export async function loadRemoteConfigServerValue(key, {
  credentialPath = process.env.GOOGLE_APPLICATION_CREDENTIALS || join(homedir(), '.config', 'frontaliere', 'sa-frontaliere-ticino.json'),
  fetchImpl = fetch,
} = {}) {
  const credentials = JSON.parse(readFileSync(credentialPath, 'utf8'));
  if (!credentials.project_id || !credentials.private_key || !credentials.client_email) {
    throw new Error('service account non valido');
  }
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: credentials.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.remoteconfig',
    aud: credentials.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3000,
  };
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(credentials.private_key, 'base64url');
  const tokenResponse = await fetchImpl(claims.aud, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!tokenResponse.ok) throw new Error(`token Google: HTTP ${tokenResponse.status}`);
  const accessToken = (await tokenResponse.json()).access_token;
  const project = `projects/${encodeURIComponent(credentials.project_id)}`;
  const endpoint = new URL(`https://firebaseremoteconfig.googleapis.com/v1/${project}/namespaces/firebase-server/remoteConfig`);
  endpoint.searchParams.set('project', project);
  const response = await fetchImpl(endpoint, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Remote Config server: HTTP ${response.status}`);
  const template = await response.json();
  const groups = [template, ...Object.values(template.parameterGroups || {})];
  const group = groups.find((candidate) => Object.hasOwn(candidate.parameters || {}, key));
  const value = group?.parameters[key]?.defaultValue?.value;
  if (typeof value !== 'string' || !value.trim()) throw new Error(`parametro ${key} assente nel namespace firebase-server`);
  return value.trim();
}

/** Estrae la parte pubblica "tipo base64" di una chiave SSH (ignora il commento). */
export function sshKeyMaterial(key) {
  return String(key || '').trim().split(/\s+/).slice(0, 2).join(' ');
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'n/d';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

export function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
}
