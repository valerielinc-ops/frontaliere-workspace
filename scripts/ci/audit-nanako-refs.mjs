#!/usr/bin/env node
// F0.3 / criterio §5.1 della migrazione del corpus: zero righe runtime/workflow
// che nominano l'account dismesso su origin/main di root, sito, corpus, operator.
//
//   node scripts/ci/audit-nanako-refs.mjs [--workspace-root <dir>]
//
// Sola lettura: legge i blob del commit origin/main (mai la working tree), non fa
// fetch e confronta il ref locale con la head remota tramite i coordinatori.
//
// Exit: 0 nessun finding; 1 finding; 2 uso errato o audit incompleto (checkout,
// ref, oggetto o coordinatore non disponibile, ref stale). 2 prevale su 1.
//
// Pattern (senza distinzione di maiuscole): `nanako` copre nanakokyobashi-rgb,
// GITHUB_PAT_NANAKO, gh-nanako e l'identita' del coordinatore; ARTICLES_REPO_PAT
// e' il vecchio nome del token del corpus. Si cercano nomi, mai valori.
//
// Inclusi: codice, script, workflow, fogli di stile e configurazione
// (CODE_EXTENSIONS, DATA_EXTENSIONS), i file .env e .env.* e i file senza
// estensione (bin/, hook, Dockerfile).
// Esclusi:
//   - test, fixture, snapshot (directory TEST_DIRS, *.test.*, *.spec.*);
//   - documentazione (docs/, e ogni estensione non inclusa: .md, .txt, .patch);
//   - storico: _orfani-*/ (root), ledger/ e briefs/ (operator),
//     scripts/ci/loop-sync-manifest.json (sito e corpus: note di cronologia);
//   - solo nel corpus, i file DATA_EXTENSIONS sotto content/ (contenuto degli
//     articoli) e dist/api/ (output generato). Ogni altro dato, anche sotto
//     data/ o public/, viene scansionato: puo' essere configurazione runtime;
//   - questo script, che deve contenere il pattern;
//   - righe riconosciute come commento (contate a parte). Un commento in coda a
//     codice resta un finding. Le righe `#` non vengono escluse: in Python,
//     shell e YAML possono apparire dentro stringhe multilinea o heredoc.
//     In JS/TS/Go una riga che inizia con "*" e' commento solo dentro un blocco
//     aperto da una riga che inizia con "/*"; altrimenti (es. metodo generatore)
//     resta un finding. Restano finding anche le righe dopo un backtick su una
//     riga non di commento o dopo una continuazione "\", tutto in
//     .js/.jsx/.tsx e tutto nei blob grandi letti in streaming.
// Non c'e' una allowlist delle costanti storiche (es. HISTORICAL_CORPUS_OWNERS):
// compaiono come finding. Si controlla il contenuto, non il nome dei file.
//
// Memoria: i blob regolari si leggono a lotti; quelli oltre il limite del buffer
// si leggono in streaming, senza tenere in memoria il file o le sue righe. Un
// blob incluso di dimensione ignota (assente in locale) fa fallire l'audit; il
// filtro di inclusione viene applicato prima.
//
// Output dei finding: repo:"path":line, con il path come stringa JSON. Non si
// stampano il contenuto delle righe ne' URL.

import { spawn, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CORPUS_FULL_NAME } from '../../bin/corpus-identity.mjs';

const PATTERN = /nanako|ARTICLES_REPO_PAT/i;
// Lunghezza dell'alternativa piu' lunga di PATTERN, meno uno: quanto basta
// conservare per trovare un nome spezzato fra due chunk.
const PATTERN_OVERLAP = 'ARTICLES_REPO_PAT'.length - 1;
const SELF = 'scripts/ci/audit-nanako-refs.mjs';
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin');

const REPOS = [
  { name: 'root', dir: '.', slug: 'valerielinc-ops/frontaliere-workspace' },
  { name: 'site', dir: 'frontaliere-si-o-no', slug: 'valerielinc-ops/frontaliere-si-o-no' },
  { name: 'corpus', dir: 'frontaliere-articles', slug: CORPUS_FULL_NAME },
  { name: 'operator', dir: 'frontaliere-operator', slug: 'valerielinc-ops/frontaliere-operator' },
];

const CODE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx',
  '.sh', '.bash', '.zsh', '.py', '.rb', '.go', '.rules', '.html', '.vue', '.svelte',
  '.css', '.scss', '.sass', '.less',
]);
const DATA_EXTENSIONS = new Set([
  '.json', '.jsonc', '.yml', '.yaml', '.toml', '.ini', '.conf', '.cfg', '.env', '.plist', '.xml',
]);
const TEST_DIRS = new Set([
  'test', 'tests', '__tests__', 'fixture', 'fixtures', '__fixtures__', 'snapshots', '__snapshots__',
]);
const CORPUS_DATA_PREFIXES = ['content/', 'dist/api/'];
const ENV_FILE = /^\.env(\.|$)/;
const SLASH_COMMENT_EXTENSIONS = /^\.([cm]?[jt]s|jsonc|go|rules)$/;
const MIB = 1024 * 1024;
// I blob regolari si leggono a lotti di circa BATCH_BYTES (uno piu' grande va da
// solo); oltre MAX_BUFFER si passa allo streaming.
const BATCH_BYTES = 16 * MIB;
const MAX_BUFFER = 32 * MIB;
const TREE_MAX_BUFFER = 128 * MIB;
// Margine per l'intestazione "oid blob size" di cat-file.
const HEADER_BYTES = 128;
// Limite cumulativo: un audit troppo rumoroso fallisce invece di accumulare un
// report senza limite, anche quando i finding sono distribuiti tra piu' blob.
const MAX_FINDINGS = 100_000;
const GIT_TIMEOUT_MS = 120_000;

function isIncluded(repo, path) {
  const parts = path.split('/');
  const file = parts.at(-1);
  const dirs = parts.slice(0, -1);
  const extension = extname(file).toLowerCase();

  const known = CODE_EXTENSIONS.has(extension) || DATA_EXTENSIONS.has(extension);
  if (extension && !known && !ENV_FILE.test(file)) return false;
  if (dirs.some((dir) => TEST_DIRS.has(dir) || dir === 'docs')) return false;
  if (/\.(test|spec)\./i.test(file)) return false;
  if (repo === 'corpus' && DATA_EXTENSIONS.has(extension)
    && CORPUS_DATA_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
  if (repo === 'root' && (dirs[0]?.startsWith('_orfani-') || path === SELF)) return false;
  if (repo === 'operator' && (dirs[0] === 'ledger' || dirs[0] === 'briefs')) return false;
  if ((repo === 'site' || repo === 'corpus') && path === 'scripts/ci/loop-sync-manifest.json') return false;
  return true;
}

// Riga tutta commento, purche' non si trovi dentro una stringa.
function isSlashComment(text) {
  // Questi separatori chiudono un commento "//" senza andare a capo con "\n".
  if (/[\r\p{Zl}\p{Zp}]/u.test(text)) return false;
  // "*/" puo' chiudere un blocco aperto prima e lasciare codice dopo.
  if (text.startsWith('//')) return !text.includes('*/');
  if (!text.startsWith('/*')) return false;
  const end = text.indexOf('*/', 2);
  return end === -1 || end === text.length - 2;
}

// Un booleano per riga. Non e' un parser: per JS/TS nel dubbio resta un finding.
function commentLines(path, lines) {
  const file = path.split('/').at(-1);
  const extension = extname(file).toLowerCase();
  const env = ENV_FILE.test(file);
  const nodeScript = extension === '' && /^#!.*\bnode\b/.test(lines[0]);

  // I bundler possono ammettere JSX anche nei file .js; senza parser JSX le
  // righe // potrebbero essere testo visibile, quindi non escluderle.
  if (extension === '.js') return lines.map(() => false);

  if (!env && (nodeScript || SLASH_COMMENT_EXTENSIONS.test(extension))) {
    // Dopo un backtick fuori dai commenti un template literal puo' essere aperto,
    // e "//" o "/*" farebbero parte della stringa: da li' non si esclude piu' nulla.
    let templateMayBeOpen = false;
    // Vero solo dopo una riga di commento che apre "/*" senza chiuderlo.
    let blockOpen = false;
    return lines.map((line, index) => {
      const text = line.trim();
      const continued = index > 0 && /\\\r?$/.test(lines[index - 1]);
      const trusted = !templateMayBeOpen && !continued;
      let comment = trusted && isSlashComment(text);
      if (trusted && blockOpen && text.startsWith('*')) {
        const end = text.indexOf('*/');
        comment = end === -1 || end === text.length - 2;
      }
      if (blockOpen && text.includes('*/')) blockOpen = false;
      else if (comment && text.startsWith('/*') && !text.includes('*/', 2)) blockOpen = true;
      if (!comment && text.includes('`')) templateMayBeOpen = true;
      return comment;
    });
  }

  // Per i commenti `#` servirebbe seguire stringhe Python, heredoc e scalar
  // block YAML. Nel dubbio non escludere righe: eventuali commenti diventano
  // candidati da verificare, mai un falso risultato pulito.
  return lines.map(() => false);
}

// Stringa JSON con escape anche di DEL, C1, separatori Unicode e caratteri di
// formato (bidi): un nome Git non puo' spezzare o falsare il report.
function encode(value) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => (
    char.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')
  ));
}

// I messaggi di git e dei wrapper possono contenere l'URL di origin.
function safeMessage(message) {
  return encode(message.replace(/(?:[a-z][a-z0-9+.-]*:\/\/|[\w.-]+@[\w.-]+:)[^\s'"]*/gi, '<url>'));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    maxBuffer: MAX_BUFFER,
    timeout: GIT_TIMEOUT_MS,
    ...options,
  });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = String(result.stderr || '').trim() || `exit ${result.status ?? result.signal}`;
    throw new Error(detail);
  }
  return result.stdout;
}

function gitEnv() {
  const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[key];
  return env;
}

// --no-lazy-fetch: su un clone parziale un blob assente fa fallire l'audit invece
// di scaricarlo (richiede git >= 2.45; un git piu' vecchio fallisce chiuso).
function gitArgs(cwd, args) {
  return ['--no-lazy-fetch', '-C', cwd, ...args];
}

function git(cwd, args, options = {}) {
  return run('git', gitArgs(cwd, args), { env: gitEnv(), ...options });
}

function localHead(cwd, slug) {
  const text = (args) => git(cwd, args).toString('utf8').trim();
  // Senza questo controllo una cartella figlia vuota risolverebbe al repo root.
  if (realpathSync(text(['rev-parse', '--show-toplevel'])) !== realpathSync(cwd)) {
    throw new Error('non e\' la radice di un checkout');
  }
  const origin = text(['config', '--get', 'remote.origin.url']);
  const actual = origin.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/i)?.[1];
  // L'URL non viene stampato: puo' contenere credenziali.
  if (actual?.toLowerCase() !== slug.toLowerCase()) throw new Error(`origin non punta a ${slug}`);
  return text(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']);
}

function remoteHead(repo, cwd) {
  const corpus = repo.name === 'corpus';
  const wrapper = join(BIN, corpus ? 'gh-consolato' : 'gh-frontaliere');
  const args = ['api', '-X', 'GET', `repos/${repo.slug}/git/ref/heads/main`, '--jq', '.object.sha'];
  // gh-frontaliere erediterebbe FRONTALIERE_GH_IDENTITY: l'identita' va fissata.
  const identity = corpus ? [] : ['--identity', 'default'];
  const sha = run(wrapper, [...identity, ...args], { cwd }).toString('utf8').trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('risposta senza SHA valido');
  return sha;
}

// Lotti formati sulle dimensioni dichiarate dall'albero. Nessun blob viene omesso.
function batchBySize(files) {
  const batches = [];
  let batch = [];
  let bytes = 0;
  for (const file of files) {
    const cost = file.size + HEADER_BYTES;
    if (batch.length > 0 && bytes + cost > BATCH_BYTES) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += cost;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

// Numeri delle righe che contengono PATTERN in un flusso di chunk. In memoria
// restano il chunk corrente e la coda della riga aperta, anche se il file e' una
// sola riga. latin1 conserva i byte e PATTERN e' ASCII.
function createLineMatcher(maxFindings) {
  const matches = [];
  let line = 1;
  let tail = '';
  let matched = false;
  let hasNul = false;
  return {
    push(chunk) {
      if (chunk.includes(0)) hasNul = true;
      const text = chunk.toString('latin1');
      let start = 0;
      while (start <= text.length) {
        const newline = text.indexOf('\n', start);
        const segment = tail + text.slice(start, newline === -1 ? text.length : newline);
        if (!matched && PATTERN.test(segment)) {
          if (matches.length >= maxFindings) throw new Error('limite cumulativo dei finding superato');
          matches.push(line);
          matched = true;
        }
        if (newline === -1) {
          tail = segment.slice(-PATTERN_OVERLAP);
          break;
        }
        line += 1;
        tail = '';
        matched = false;
        start = newline + 1;
      }
    },
    result: () => ({ matches, hasNul }),
  };
}

// Blob troppo grande per il buffer: streaming, senza esclusione dei commenti.
async function scanLargeBlob(cwd, file, maxFindings) {
  const child = spawn('git', gitArgs(cwd, ['cat-file', 'blob', file.oid]), {
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
  });
  let failure;
  let stderr = '';
  child.on('error', (error) => { failure = error; });
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4096); });
  const closed = new Promise((done) => child.on('close', (status, signal) => done({ status, signal })));

  const matcher = createLineMatcher(maxFindings);
  let bytes = 0;
  try {
    for await (const chunk of child.stdout) {
      bytes += chunk.length;
      matcher.push(chunk);
    }
  } catch (error) {
    child.kill();
    throw error;
  }
  const { status, signal } = await closed;
  if (failure || status !== 0 || bytes !== file.size) {
    const detail = failure?.message || stderr.trim() || `exit ${status ?? signal}, ${bytes}/${file.size} byte`;
    throw new Error(`blob non disponibile in locale: ${file.path}: ${detail}`);
  }
  return matcher.result();
}

async function scan(repo, cwd, sha, maxFindings) {
  const files = git(cwd, ['ls-tree', '-r', '-z', '-l', '--full-tree', sha], { maxBuffer: TREE_MAX_BUFFER })
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf('\t');
      // Con -l la dimensione e' allineata a destra con piu' spazi.
      const [, type, oid, size] = entry.slice(0, tab).split(/ +/);
      return { type, oid, size: /^\d+$/.test(size) ? Number(size) : NaN, path: entry.slice(tab + 1) };
    })
    .filter((file) => file.type === 'blob' && isIncluded(repo.name, file.path));
  if (files.length === 0) throw new Error('nessun file da scansionare: albero inatteso');

  // Dopo il filtro di inclusione: i blob assenti nei percorsi esclusi non contano.
  const unknown = files.find((file) => !Number.isSafeInteger(file.size));
  if (unknown) throw new Error(`blob di dimensione ignota: ${unknown.path}`);
  const isLarge = (file) => file.size + HEADER_BYTES > MAX_BUFFER;

  const findings = [];
  let comments = 0;
  const report = (file, line) => {
    if (findings.length >= maxFindings) throw new Error('limite cumulativo dei finding superato');
    findings.push(`${repo.name}:${encode(file.path)}:${line}`);
  };
  for (const file of files.filter(isLarge)) {
    const { matches, hasNul } = await scanLargeBlob(cwd, file, maxFindings - findings.length);
    // Binari senza estensione.
    if (!extname(file.path) && hasNul) continue;
    for (const line of matches) report(file, line);
  }
  for (const batch of batchBySize(files.filter((file) => !isLarge(file)))) {
    const output = git(cwd, ['cat-file', '--batch'], {
      input: batch.map((file) => `${file.oid}\n`).join(''),
    });
    let offset = 0;
    for (const file of batch) {
      const newline = output.indexOf(10, offset);
      const [oid, type, size] = output.subarray(offset, newline).toString('utf8').split(' ');
      const end = newline + 1 + file.size;
      if (newline < 0 || oid !== file.oid || type !== 'blob' || Number(size) !== file.size || output[end] !== 10) {
        throw new Error(`blob non disponibile in locale: ${file.path}`);
      }
      const content = output.subarray(newline + 1, end);
      offset = end + 1;
      // Binari senza estensione.
      if (!extname(file.path) && content.includes(0)) continue;
      const text = content.toString('utf8');
      if (!PATTERN.test(text)) continue;
      const lines = text.split('\n');
      const isComment = commentLines(file.path, lines);
      lines.forEach((line, index) => {
        if (!PATTERN.test(line)) return;
        if (isComment[index]) comments += 1;
        else report(file, index + 1);
      });
    }
  }
  return { files: files.length, findings, comments };
}

function parseWorkspaceRoot(argv) {
  if (argv.length === 0) return join(homedir(), 'Projects', 'frontaliere');
  if (argv.length === 2 && argv[0] === '--workspace-root' && argv[1]) return resolve(argv[1]);
  if (argv.length === 1 && argv[0].startsWith('--workspace-root=')) {
    const value = argv[0].slice('--workspace-root='.length);
    if (value) return resolve(value);
  }
  throw new Error(`uso: node ${SELF} [--workspace-root <dir>]`);
}

async function main() {
  const workspaceRoot = parseWorkspaceRoot(process.argv.slice(2));
  let total = 0;
  let incomplete = 0;

  for (const repo of REPOS) {
    const cwd = resolve(workspaceRoot, repo.dir);
    let step = 'checkout/ref locale';
    try {
      const local = localHead(cwd, repo.slug);
      step = 'head remota tramite coordinatore';
      const remote = remoteHead(repo, cwd);
      if (local !== remote) {
        incomplete += 1;
        console.log(`✖ ${repo.name} (${repo.slug}): origin/main stale, locale ${local}, remoto ${remote}. Nessun fetch automatico.`);
        continue;
      }
      step = 'scansione';
      const result = await scan(repo, cwd, local, MAX_FINDINGS - total);
      total += result.findings.length;
      console.log(`${repo.name} (${repo.slug}) @ ${local}: ${result.findings.length} righe (${result.files} file, ${result.comments} righe di commento escluse)`);
      for (const finding of result.findings) console.log(finding);
    } catch (error) {
      incomplete += 1;
      console.log(`✖ ${repo.name} (${repo.slug}): ${step} non disponibile: ${safeMessage(error.message)}`);
    }
  }

  console.log(`Totale: ${total} righe; repository non verificati: ${incomplete}/${REPOS.length}`);
  process.exitCode = incomplete > 0 ? 2 : total > 0 ? 1 : 0;
}

try {
  await main();
} catch (error) {
  console.error(`✖ ${safeMessage(error.message)}`);
  process.exitCode = 2;
}
