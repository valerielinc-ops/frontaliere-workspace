#!/usr/bin/env node

// Ricrea l'account del corpus su un owner nuovo a partire dai mirror e dalle
// esportazioni di bin/corpus-account-backup. Dry-run di default: stampa il
// piano completo (nessuna chiamata di rete, nessuna scrittura); con --apply
// esegue, in modo idempotente (un secondo giro non duplica nulla).
//
//   corpus-account-bootstrap --owner <nuovo>                 piano
//   corpus-account-bootstrap --owner <nuovo> --apply         esegue
//
// Il PAT del nuovo owner (classico, senza scadenza: repo, workflow,
// admin:repo_hook, delete_repo) si legge dal namespace `firebase-server` di
// Remote Config con la chiave di --pat-key (default
// GITHUB_PAT_<OWNER_MAIUSCOLO>); resta in memoria, passa solo come GH_TOKEN al
// `gh` reale e come header via ambiente a git, e viene rimosso da ogni riga di
// output. CORPUS_ACCOUNT_PAT nell'ambiente lo sostituisce (recupero offline).
//
// Per default Actions resta SPENTO sui repo creati: i cron del corpus
// partirebbero prima di PAT, App e secret e produrrebbero una raffica di rossi
// (lezione della registrazione a scaglioni). Si accende alla fine, a mano
// dell'owner, con --enable-actions quando la checklist e' completa.
//
// Codici d'uscita: 0 ok; 1 almeno un passo non riuscito; 2 sintassi errata;
// 3 prerequisito mancante (PAT, mirror, owner inesistente, gh); 75 non usato.

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIONS_POLICY_HEADERS, BLOCKED_WORKFLOWS, PULL_REQUEST_TARGET_POLICY, REQUIRED_WORKFLOWS, DEFAULT_ACCESS_LOGIN, DEFAULT_MIRROR_ROOT, DEFAULT_WEBHOOK_EVENTS, DEFAULT_WEBHOOK_URL, EXIT, IDENTITY_FILE,
  RC_PROJECT, SITE_REPOSITORY, WIF_POOL, WIF_SERVICE_ACCOUNTS, createGhClient, envKeyForOwner,
  inventory, latestSettingsDir, loadRemoteConfigServerValue, readIdentity, readSettings, redactor, resolveRealGh,
  run, selectRepos, sshKeyMaterial,
} from './corpus-account-lib.mjs';

const DEFAULT_URL_TEMPLATE = 'https://github.com/{owner}/{repo}.git';
const MAIN = 'main';

const HELP = `Uso: corpus-account-bootstrap --owner <nuovo-owner> [--apply] [opzioni]

  --owner <login>          owner del nuovo account (obbligatorio)
  --apply                  esegue (senza: piano, nessuna rete, nessuna scrittura)
  --pat-key <KEY>          chiave del PAT in Remote Config firebase-server (default GITHUB_PAT_<OWNER>)
  --settings-dir <dir>     esportazione da usare (default: l'ultima in <mirror-root>/settings/)
  --mirror-root <dir>      mirror (default ${DEFAULT_MIRROR_ROOT})
  --only a,b               solo questi repo
  --webhook-url <url>      URL webhook del corpus (ripetibile; default: gli URL esportati, o ${DEFAULT_WEBHOOK_URL})
  --enable-actions         accende Actions come nell'esportazione (default: spento sui repo creati)
  --dispatch-codex-auth-rotate   avvia il workflow del sito che riscrive CODEX_AUTH_JSON sul corpus
  --access-login <login>   identita' invitata (default ${DEFAULT_ACCESS_LOGIN})
  --identity-file <path>   identita' attuale del corpus (default config/corpus-identity.json)
  --allow-existing-owner   consente --apply sull'owner gia' in uso (di norma e' un errore)
  --org                    il nuovo owner e' un'organizzazione (default: rilevato)
  --min-quota <n>          con --apply: si ferma (3) se al PAT restano meno di n richieste REST nell'ora (default 500)
  --push-batch <n>         ref per push (default 100)
  --push-timeout-min <n>   tempo massimo di un push (default 90)
  --default-gh <bin>       gh con l'identita' default (default: gh)
  --owner-gh <bin>         gh con il PAT del nuovo owner (default: gh reale)
  --git <bin>              git (default: git)
  --url-template <t>       URL di push, con {owner} e {repo} (default ${DEFAULT_URL_TEMPLATE})
`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = {
    owner: null, apply: false, patKey: null, settingsDir: null, mirrorRoot: process.env.CORPUS_MIRROR_ROOT || DEFAULT_MIRROR_ROOT,
    only: [], webhookUrls: [], enableActions: false, dispatchCodexAuthRotate: false, accessLogin: DEFAULT_ACCESS_LOGIN,
    identityFile: IDENTITY_FILE, allowExistingOwner: false, org: false, minQuota: 500, pushBatch: 100, pushTimeoutMin: 90,
    defaultGh: 'gh', ownerGh: null, git: 'git', urlTemplate: DEFAULT_URL_TEMPLATE, help: false,
  };
  const args = [...argv];
  const take = (flag) => {
    const value = args.shift();
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} richiede un valore`);
    return value;
  };
  const integer = (flag) => {
    const number = Number(take(flag));
    if (!Number.isInteger(number) || number < 1) throw new UsageError(`${flag} richiede un intero positivo`);
    return number;
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--owner') options.owner = take(arg);
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--pat-key') options.patKey = take(arg);
    else if (arg === '--settings-dir') options.settingsDir = resolve(take(arg));
    else if (arg === '--mirror-root') options.mirrorRoot = resolve(take(arg));
    else if (arg === '--only') options.only = take(arg).split(',').map((name) => name.trim()).filter(Boolean);
    else if (arg === '--webhook-url') options.webhookUrls.push(take(arg));
    else if (arg === '--enable-actions') options.enableActions = true;
    else if (arg === '--dispatch-codex-auth-rotate') options.dispatchCodexAuthRotate = true;
    else if (arg === '--access-login') options.accessLogin = take(arg);
    else if (arg === '--identity-file') options.identityFile = resolve(take(arg));
    else if (arg === '--allow-existing-owner') options.allowExistingOwner = true;
    else if (arg === '--org') options.org = true;
    else if (arg === '--min-quota') options.minQuota = integer(arg);
    else if (arg === '--push-batch') options.pushBatch = integer(arg);
    else if (arg === '--push-timeout-min') options.pushTimeoutMin = integer(arg);
    else if (arg === '--default-gh') options.defaultGh = take(arg);
    else if (arg === '--owner-gh') options.ownerGh = take(arg);
    else if (arg === '--git') options.git = take(arg);
    else if (arg === '--url-template') options.urlTemplate = take(arg);
    else throw new UsageError(`argomento sconosciuto: ${arg}`);
  }
  if (!options.help) {
    if (!options.owner) throw new UsageError('--owner e\' obbligatorio');
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(options.owner)) throw new UsageError(`owner non valido: ${options.owner}`);
  }
  return options;
}

// --- stato desiderato -------------------------------------------------------

const KNOWN_SECRET_SOURCES = {
  CODEX_AUTH_JSON: 'workflow del sito codex-auth-rotate (--dispatch-codex-auth-rotate): lo riscrive dal login Codex del sito, mai letto qui',
  APP_ID: 'installazione dell\'App frontaliere-automation sul nuovo account (passo del proprietario)',
  APP_PRIVATE_KEY: 'installazione dell\'App frontaliere-automation sul nuovo account (passo del proprietario)',
};

function unionEvents(...lists) {
  return [...new Set(lists.flat().filter(Boolean))].sort();
}

export function desiredState({ repo, settings, options }) {
  const exported = settings || {};
  const repository = exported.repository || {};
  const pages = exported.pages ?? defaultPages(repo);
  const repoPatch = { default_branch: MAIN };
  for (const field of [
    'description', 'homepage', 'has_issues', 'has_projects', 'has_wiki', 'allow_auto_merge', 'delete_branch_on_merge',
    'allow_squash_merge', 'allow_merge_commit', 'allow_rebase_merge', 'squash_merge_commit_title',
    'squash_merge_commit_message', 'merge_commit_title', 'merge_commit_message',
  ]) {
    if (repository[field] !== undefined && repository[field] !== null) repoPatch[field] = repository[field];
  }
  let hooks = (exported.hooks || []).filter((hook) => hook.url);
  if (repo.kind === 'corpus') {
    const urls = options.webhookUrls.length ? options.webhookUrls : (hooks.length ? hooks.map((hook) => hook.url) : [DEFAULT_WEBHOOK_URL]);
    const events = unionEvents(DEFAULT_WEBHOOK_EVENTS, ...hooks.map((hook) => hook.events || []));
    hooks = urls.map((url) => ({ url, events, content_type: 'json', active: true }));
  } else {
    hooks = hooks.map((hook) => ({ ...hook, content_type: hook.content_type || 'json', active: hook.active !== false }));
  }
  return {
    repoPatch,
    topics: repository.topics || [],
    pages: pages ? { ...pages } : null,
    actions: {
      permissions: exported.actions?.permissions || { enabled: true, allowed_actions: 'all' },
      workflowPermissions: exported.actions?.workflowPermissions || null,
    },
    // Policy Actions: l'esportazione se c'e'; per il corpus, ripiego sulla policy di pull_request_target.
    policies: Array.isArray(exported.actions?.policies) && exported.actions.policies.length
      ? exported.actions.policies
      : (repo.kind === 'corpus' ? [PULL_REQUEST_TARGET_POLICY] : []),
    // Workflow da spegnere dopo la registrazione (daily brief bloccato dal proprietario + quelli spenti a mano nell'esportazione).
    disabledWorkflows: repo.kind === 'corpus'
      ? [...new Set([...BLOCKED_WORKFLOWS, ...(exported.workflows || []).filter((workflow) => workflow.state === 'disabled_manually').map((workflow) => String(workflow.path).split('/').pop())])]
      : [],
    variables: exported.variables || [],
    labels: exported.labels || [],
    hooks,
    rulesets: exported.rulesets || [],
    deployKeys: exported.deployKeys || [],
    secretNames: (exported.secretNames || []).map((secret) => secret.name),
    access: repo.access,
    hasExport: Boolean(settings),
  };
}

function defaultPages(repo) {
  if (repo.kind === 'corpus') return { build_type: 'workflow', source: { branch: MAIN, path: '/' }, cname: null, https_enforced: true };
  if (repo.kind === 'shard') return { build_type: 'legacy', source: { branch: MAIN, path: '/' }, cname: null, https_enforced: true };
  return null;
}

function mirrorInfo(options, repoName) {
  const path = join(options.mirrorRoot, `${repoName}.git`);
  if (!existsSync(join(path, 'HEAD'))) return { ok: false, path };
  const refs = run(options.git, ['-C', path, 'for-each-ref', '--format=%(refname) %(objectname)']);
  if (refs.status !== 0) return { ok: false, path, error: refs.stderr.trim() };
  const entries = refs.stdout.split('\n').filter(Boolean).map((line) => line.split(' '));
  const heads = entries.filter(([name]) => name.startsWith('refs/heads/'));
  const tags = entries.filter(([name]) => name.startsWith('refs/tags/'));
  const excluded = entries.length - heads.length - tags.length;
  return { ok: heads.length > 0, path, heads, tags, excluded, hasMain: heads.some(([name]) => name === `refs/heads/${MAIN}`) };
}

// --- workflow del mirror: policy PRT, workflow richiesti, owner citato -----------

/**
 * Eventi dichiarati nel blocco `on:` di un workflow (parser a righe, senza
 * dipendenze: copre `on: push`, `on: [a, b]`, la mappa e l'elenco a trattini).
 */
export function workflowTriggers(text) {
  const lines = String(text).split('\n');
  const start = lines.findIndex((line) => /^(?:on|"on"|'on')\s*:/.test(line));
  if (start < 0) return [];
  const head = lines[start].replace(/^(?:on|"on"|'on')\s*:/, '').replace(/\s+#.*$/, '').trim();
  if (head) return head.replace(/^\[|\]$/g, '').split(',').map((name) => name.trim()).filter(Boolean);
  const events = [];
  let baseIndent = null;
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break;
    if (baseIndent === null) baseIndent = indent;
    if (indent !== baseIndent) continue;
    const key = /^\s*(?:-\s*)?([a-z_]+)\s*:?/.exec(line);
    if (key) events.push(key[1]);
  }
  return events;
}

/** File di `.github/workflows` di `main` del mirror, con il testo (`git show`). */
function mirrorWorkflows(options, mirror) {
  if (!mirror.ok) return [];
  const tree = run(options.git, ['-C', mirror.path, 'ls-tree', '--name-only', `refs/heads/${MAIN}`, '.github/workflows/']);
  if (tree.status !== 0) return [];
  return tree.stdout.split('\n').filter((line) => /\.ya?ml$/.test(line)).map((file) => {
    const shown = run(options.git, ['-C', mirror.path, 'show', `refs/heads/${MAIN}:${file}`]);
    return { file, text: shown.status === 0 ? shown.stdout : '' };
  });
}

/**
 * Controlli di sola lettura sul mirror (nessuna rete):
 *  - ogni workflow `pull_request_target` deve stare in una policy Actions, e ogni suo evento
 *    deve essere tra quelli consentiti (la policy e' una allowlist: l'evento non elencato
 *    smette di partire, `startup_failure` senza job);
 *  - i workflow richiesti (`translate-pending.yml`) devono esistere su `main`;
 *  - i file che citano ancora il vecchio owner (guardie `github.repository == '<owner>/...'`).
 */
export function inspectWorkflows({ workflows, policies = [], oldOwner = null, required = REQUIRED_WORKFLOWS }) {
  const allowedByPath = new Map();
  for (const policy of policies) {
    const events = policy.rules?.filter((rule) => rule.type === 'restrict_action_events').flatMap((rule) => rule.parameters?.allowed_events || []) || [];
    for (const path of policy.conditions?.workflow_path?.include || []) {
      allowedByPath.set(path, new Set([...(allowedByPath.get(path) || []), ...events]));
    }
  }
  const uncoveredPullRequestTarget = [];
  const blockedEvents = [];
  const ownerReferences = [];
  for (const { file, text } of workflows) {
    const triggers = workflowTriggers(text);
    const allowed = allowedByPath.get(file);
    if (triggers.includes('pull_request_target') && !allowed) uncoveredPullRequestTarget.push(file);
    if (allowed) {
      const blocked = triggers.filter((event) => !allowed.has(event));
      if (blocked.length) blockedEvents.push({ file, events: blocked });
    }
    if (oldOwner && text.toLowerCase().includes(`${oldOwner.toLowerCase()}/`)) ownerReferences.push(file);
  }
  const present = new Set(workflows.map(({ file }) => file.split('/').pop()));
  const requiredMissing = required.filter((name) => !present.has(name));
  return { uncoveredPullRequestTarget, blockedEvents, ownerReferences, requiredMissing, files: workflows.length };
}

function workflowFindingLines(findings) {
  const lines = [];
  for (const file of findings.uncoveredPullRequestTarget) lines.push(`✖ ${file} usa pull_request_target senza una policy Actions: partirebbe in startup_failure (aggiungere il path alla policy, PULL_REQUEST_TARGET_POLICY in bin/corpus-account-lib.mjs, e rilanciare)`);
  for (const { file, events } of findings.blockedEvents) lines.push(`✖ ${file}: la policy non consente ${events.join(', ')} (e' una allowlist: quegli eventi smetterebbero di partire; aggiungerli alla policy)`);
  for (const name of findings.requiredMissing) lines.push(`✖ ${name} manca da .github/workflows di main nel mirror (il trasporto dal sito non e' arrivato: il workflow non si registra)`);
  if (findings.ownerReferences.length) lines.push(`${findings.ownerReferences.length} workflow citano ancora il vecchio owner (${findings.ownerReferences.slice(0, 5).map((file) => file.split('/').pop()).join(', ')}${findings.ownerReferences.length > 5 ? ', ...' : ''}): guardie \`github.repository == '<owner>/...'\` da sostituire nella PR del corpus, altrimenti quei job saltano in silenzio`);
  return lines;
}

// --- piano -----------------------------------------------------------------

export function planLines({ repo, desired, mirror, owner, options, findings = null }) {
  const lines = [];
  lines.push(`crea ${owner}/${repo.name} (${repo.private ? 'privato' : 'pubblico'}) se non esiste${options.enableActions ? '' : '; Actions spento finche\' non si usa --enable-actions'}`);
  if (mirror.ok) {
    lines.push(`push da ${mirror.path}: ${mirror.heads.length} branch + ${mirror.tags.length} tag (${mirror.excluded} ref \`refs/pull/*\` e altre escluse), a lotti di ${options.pushBatch}, senza --force${mirror.hasMain ? '' : '; ATTENZIONE: il mirror non ha refs/heads/main'}`);
  } else {
    lines.push(`✖ mirror assente o vuoto: ${mirror.path}`);
  }
  lines.push(`impostazioni: default branch ${MAIN}, ${Object.keys(desired.repoPatch).filter((key) => key !== 'default_branch').join(', ') || 'nessun altro campo'}${desired.hasExport ? '' : ' (nessuna esportazione: solo il default branch)'}; topic: ${desired.topics.join(', ') || 'nessuno'}`);
  if (desired.pages) {
    lines.push(`Pages: ${desired.pages.build_type}${desired.pages.source ? ` da ${desired.pages.source.branch}${desired.pages.source.path}` : ''}${desired.pages.cname ? `, cname ${desired.pages.cname}` : ''}${desired.pages.https_enforced ? ', https obbligatorio' : ''}`);
  }
  for (const policy of desired.policies) lines.push(`policy Actions "${policy.name}" (${policy.enforcement}) per ${(policy.conditions?.workflow_path?.include || []).map((path) => path.split('/').pop()).join(', ') || 'tutti i workflow'}: creata se manca (POST actions/policies, X-GitHub-Api-Version ${ACTIONS_POLICY_HEADERS['X-GitHub-Api-Version']})`);
  if (findings) for (const line of workflowFindingLines(findings)) lines.push(line);
  if (repo.kind === 'corpus' || repo.kind === 'shard') lines.push('secret scanning: rilevazione abilitata se spenta (security_and_analysis.secret_scanning); la push protection NON si tocca (puo\' respingere i push degli shard)');
  if (desired.variables.length) lines.push(`variabili (${desired.variables.length}): ${desired.variables.map((variable) => variable.name).join(', ')}`);
  if (desired.labels.length) lines.push(`label (${desired.labels.length})`);
  for (const hook of desired.hooks) lines.push(`webhook ${hook.url} [${hook.events.join(', ')}], secret da FRONTALIERE_GH_WEBHOOK_SECRET`);
  if (desired.rulesets.length) lines.push(`ruleset (${desired.rulesets.length}): ${desired.rulesets.map((ruleset) => ruleset.name).join(', ')}`);
  lines.push(`invito a ${options.accessLogin} (${desired.access === 'push' ? 'write' : 'read'}) e accettazione con l'identita' default`);
  if (desired.deployKeys.length) lines.push(`chiavi di deploy (${desired.deployKeys.length}): ${desired.deployKeys.map((key) => `${key.title}${key.read_only ? ' (ro)' : ''}`).join(', ')}`);
  for (const name of desired.secretNames) lines.push(`secret ${name}: ${KNOWN_SECRET_SOURCES[name] || 'nessuna sorgente nota: da reinserire a mano (il valore non e\' mai stato esportato)'}`);
  if (desired.disabledWorkflows.length) lines.push(`workflow: con --enable-actions verifica che ogni file di .github/workflows di main sia registrato e spegne ${desired.disabledWorkflows.join(', ')}`);
  if (options.enableActions) lines.push(`Actions: ${desired.actions.permissions.enabled === false ? 'spento' : 'acceso'} (${desired.actions.permissions.allowed_actions || 'all'}) come nell'esportazione`);
  return lines;
}

export function checklist({ owner, patKey, corpusRepo = 'frontaliere-articles' }) {
  const ownerEnv = owner.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return {
    code: [
      `config/corpus-identity.json della root: owner, fullName, pagesBase, articleShardOwner = ${owner}; patRemoteConfig.key = ${patKey}`,
      `frontaliere-si-o-no/scripts/lib/corpus-identity.json (stessi campi) e section-shard-owners.json per gli shard articoli*; poi \`node scripts/ci/audit-corpus-identity-refs.mjs\``,
      `frontaliere-articles/scripts/lib/corpus-repository.mjs: ripiego di GITHUB_REPOSITORY (owner ${owner})`,
      `infra/cloudflare-worker/locale-router.js: costante CORPUS_PAGES_OWNER = ${owner} (con i test del Worker)`,
      `frontaliere-si-o-no/functions/: costanti col nome del repo corpus (es. loopClockTable.js) e il loro test di parita' col JSON del sito`,
      `frontaliere-articles/.github/workflows: le guardie \`github.repository == '<owner>/frontaliere-articles'\` (15 file al 2026-12-06: auto-merge-enroll-sweep, issue-fix, followup-drainer, ...) citano l'owner in chiaro: senza sostituirle quei job saltano in silenzio; il piano le conta (passo verifica-workflow). File \`identical\` si correggono nel sito (bin/where-to-fix)`,
      `frontaliere-operator/kernel/config/corpus-identity.mjs: owner e URL Pages`,
      `frontaliere-si-o-no/.github/workflows/codex-auth-rotate.yml: target di default e variabile d'ambiente CODEX_SECRET_WRITER_TOKEN_${ownerEnv} nei due step che le elencano`,
      `coordinatore GitHub locale: identita' ${owner} (launchd ch.frontaliere.github-coordinator-${owner}), poi bin/github-coordinator-release deploy`,
    ],
    owner: [
      `creare l'account GitHub ${owner} e il PAT classico senza scadenza (scope repo, workflow, admin:repo_hook, delete_repo)`,
      `salvare il PAT in Remote Config, namespace firebase-server, chiave ${patKey} (mai in un file o nella chat)`,
      `GitHub App frontaliere-automation (id 4131376, owner valerielinc-ops, pubblica): (1) installarla su ${owner} (github.com/apps/frontaliere-automation, "Install", solo i repo del corpus) e ACCETTARE la richiesta di permessi dell'installazione (github.com/settings/installations > Configure: contents, pull requests, workflows, actions in scrittura; un'installazione con permessi in attesa conia token senza \`workflows: write\`); (2) dalla pagina dell'App generare UNA chiave privata (.pem) e impostare i secret APP_ID (4131376) e APP_PRIVATE_KEY su ${owner}/${corpusRepo} SOLO con \`gh secret set APP_PRIVATE_KEY --repo ${owner}/${corpusRepo} --body-file <percorso assoluto di chiave.pem, 0600>\` (mai \`< file\`: il coordinatore non inoltra lo stdin e il secret resta vuoto senza errore); (3) verifica: \`gh workflow run auto-merge-enroll-sweep.yml --repo ${owner}/${corpusRepo}\` e nel log \`APP_PRIVATE_KEY: ***\` e \`mint-app-token: minted installation token for ${owner}/${corpusRepo} (workflows=write; actions=write; data-refresh=write)\` (un \`::warning::\` su workflows o data-refresh = permessi non accettati); (4) SOLO ADESSO cancellare il .pem con \`rm -P\`. La chiave non entra mai in un job che esegue codice delle PR (da li' si coniano token per ogni installazione); lo sweep e il post-review sono job separati. Verifica nomi: \`gh api repos/${owner}/${corpusRepo}/actions/secrets --jq '.secrets[].name'\` elenca APP_ID e APP_PRIVATE_KEY`,
      `chiavi di deploy degli shard (8 repo frontaliere-articoli{frontaliere,svizzera}-{it,en,de,fr}; il secret del sito SHARD_<SEZIONE>_<LINGUA>_DEPLOY_KEY e' la parte privata; per gli shard uri/vaud/vallese, SHARD_{URI,VAUD,VALLESE}_*, l'environment del sito e' shard-secrets-overflow): GitHub accetta la stessa chiave pubblica su un solo repo (422 "key is already in use"), quindi su un account nuovo si genera una coppia per shard (ssh-keygen -t ed25519 -N '' in una cartella 0700), si aggiunge la pubblica allo shard e si aggiorna il secret con \`gh secret set NAME --repo ${SITE_REPOSITORY} --body-file <percorso assoluto, 0600>\` (con \`--env shard-secrets-overflow\` per uri/vaud/vallese; mai \`< file\`: stdin non inoltrato, secret vuoto). Verifica PRIMA di cancellare le chiavi sorgente: nel log di una deploy-publish del sito ogni nome deve comparire come \`NAME: ***\` (una riga \`NAME: \` vuota = secret vuoto); poi \`rm -P\`. Anche \`gh api repos/${owner}/<shard>/keys\` deve avere la chiave`,
      `Worker Cloudflare: CORPUS_PAGES_OWNER = ${owner} (sessione SEO, con i test di parita'); sito, operator e root: vedi le righe di codice sopra`,
      `creare in ${SITE_REPOSITORY} il secret dell'environment codex-auth-rotation CODEX_SECRET_WRITER_TOKEN_${ownerEnv} (fine-grained, Secrets: read/write sul solo ${corpusRepo}), poi rilanciare con --dispatch-codex-auth-rotate`,
      `aggiornare la condizione del provider WIF (comandi sotto), poi provare un workflow del corpus: nessun errore di federazione`,
      `secret scanning: lo abilita il bootstrap (solo la rilevazione) su ${corpusRepo} e sugli 8 shard; la push protection resta spenta perche' puo' respingere i push degli shard. Verifica: \`gh api repos/${owner}/<repo> --jq .security_and_analysis.secret_scanning.status\` = enabled, poi il workflow secret-scanning-sweep del sito (la prima sweep puo' mostrare alert storici aperti)`,
      `quota: il PAT dell'owner ha 5.000 richieste REST l'ora, la stessa quota della CI del corpus (anche bin/gh-consolato la consuma). Con dei 403: \`gh api rate_limit\` (gratuito) prima di pensare a sospensione o token rotto; remaining=0 e' quota esaurita. Un consumo costante sopra 100 richieste al minuto e' quasi sempre un ciclo di attesa moltiplicato per la concorrenza (nel 2026-12 un watcher con \`gh run view\` ogni 2 s): cercalo nei workflow prima di spostare identita'`,
      `Pages: se https_enforced non e' stato accettato subito, rilanciare questo comando tra qualche minuto`,
      `a checklist completa: rilanciare con --apply --enable-actions: accende Actions, verifica che tutti i file di .github/workflows di main siano registrati (se ne mancano: nuovo push che li tocca, poi rilanciare) e spegne generate-daily-brief.yml (daily brief bloccato dal proprietario dal 2026-10-25; non riattivarlo)`,
      `webhook: il corpus punta a ${DEFAULT_WEBHOOK_URL} con lo stesso secret e gli stessi eventi del sito (lo crea il bootstrap se FRONTALIERE_GH_WEBHOOK_SECRET e' nell'ambiente: \`source bin/rc-env.sh\`); aggiungere route e identita' del nuovo owner in config/github-event-routing.json; verifica: consegne 2xx in settings/hooks e webhookEvents del coordinatore > 0`,
    ],
    wif: [
      `gcloud iam workload-identity-pools providers describe github --project=957502085858 --location=global --workload-identity-pool=corpus-github-actions --format='value(attributeCondition,attributeMapping)'`,
      `gcloud iam workload-identity-pools providers update-oidc github --project=957502085858 --location=global --workload-identity-pool=corpus-github-actions --attribute-condition='<CONDIZIONE ATTUALE con il vecchio owner sostituito da "${owner}">'   # provider ${WIF_POOL}/providers/github`,
      `gcloud projects get-iam-policy ${RC_PROJECT} --flatten=bindings --filter='bindings.members:corpus-actions-ci@' --format='value(bindings.role)'   # verifica: roles/datastore.user e operatorRemoteConfigReader (stanno sul service account e sopravvivono alla ricreazione; se mancano, il proprietario li concede)`,
      ...WIF_SERVICE_ACCOUNTS.map((account) => `gcloud iam service-accounts add-iam-policy-binding ${account} --project=${RC_PROJECT} --role=roles/iam.workloadIdentityUser --member='principalSet://iam.googleapis.com/${WIF_POOL}/attribute.repository/${owner}/${corpusRepo}'   # se l'attributo mappato e' diverso, adatta`),
    ],
  };
}

export function printChecklist(log, args) {
  const sections = checklist(args);
  log('Modifiche di codice (una per riga):');
  for (const line of sections.code) log(`  [ ] ${line}`);
  log('Passi del proprietario:');
  for (const line of sections.owner) log(`  [ ] ${line}`);
  log('Provider WIF (la condizione attuale non e\' leggibile con le credenziali del workspace: leggerla con describe e adattare):');
  for (const line of sections.wif) log(`  $ ${line}`);
}

// --- esecuzione --------------------------------------------------------------

function sameSet(a, b) {
  const left = [...(a || [])].sort();
  const right = [...(b || [])].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function encodeName(name) {
  return encodeURIComponent(name);
}

function createContext({ options, pat, log }) {
  const redact = redactor([pat, Buffer.from(`x-access-token:${pat}`).toString('base64')]);
  const realGh = options.ownerGh || resolveRealGh();
  return {
    options, owner: options.owner, redact,
    log: (line) => log(redact(line)),
    pat,
    realGh,
    ownerClient: realGh ? createGhClient({
      bin: realGh,
      env: { GH_TOKEN: pat, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
      redact,
    }) : null,
    defaultClient: createGhClient({ bin: options.defaultGh, redact }),
    results: [],
  };
}

function record(ctx, repo, step, outcome, detail = '') {
  const status = outcome.split(':')[0];
  ctx.results.push({ repo, step, status, detail });
  const marker = { created: '+', updated: '~', unchanged: '=', skipped: '-', failed: '✖' }[status] || '?';
  ctx.log(`  ${marker} ${step}: ${outcome}${detail ? ` ${detail}` : ''}`);
}

function guard(ctx, repo, step, fn) {
  try {
    const outcome = fn();
    if (typeof outcome === 'string') record(ctx, repo, step, outcome);
    else record(ctx, repo, step, outcome.status, outcome.detail);
    return outcome;
  } catch (error) {
    const hint = /rate limit/i.test(error.message) ? ' (quota REST del PAT esaurita: leggere `gh api rate_limit` (gratuito) e rilanciare dopo il reset; il giro riprende da dove si e\' fermato)' : '';
    record(ctx, repo, step, 'failed', ctx.redact(error.message) + hint);
    return 'failed';
  }
}

function must(response, what) {
  if (!response.ok) throw new Error(`${what}: ${response.status ? `HTTP ${response.status} ` : ''}${response.message}`);
  return response;
}

function ensureRepo(ctx, repo) {
  const base = `repos/${ctx.owner}/${repo.name}`;
  const existing = ctx.ownerClient.get(base);
  if (existing.ok) {
    if (Boolean(existing.data.private) !== repo.private) {
      return { status: 'unchanged', detail: `(visibilita' attuale ${existing.data.private ? 'privata' : 'pubblica'}, attesa ${repo.private ? 'privata' : 'pubblica'}: non la cambio)`, existed: true };
    }
    return { status: 'unchanged', existed: true };
  }
  if (existing.status !== 404) throw new Error(`lettura repo: HTTP ${existing.status} ${existing.message}`);
  const path = ctx.options.org ? `orgs/${ctx.owner}/repos` : 'user/repos';
  must(ctx.ownerClient.api('POST', path, { body: { name: repo.name, private: repo.private, auto_init: false } }), 'creazione repo');
  return { status: 'created', created: true };
}

function pushRefs(ctx, repo, mirror) {
  const { options } = ctx;
  const url = options.urlTemplate.replaceAll('{owner}', ctx.owner).replaceAll('{repo}', repo.name);
  const env = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', LC_ALL: 'C' };
  if (url.startsWith('https://github.com/')) {
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${ctx.pat}`).toString('base64')}`;
  }
  const remote = run(options.git, ['-C', mirror.path, 'ls-remote', '--heads', '--tags', url], { env, timeoutMs: 10 * 60_000 });
  if (remote.status !== 0) throw new Error(`ls-remote: ${ctx.redact(remote.stderr.trim().split('\n').pop())}`);
  const onRemote = new Map();
  for (const line of remote.stdout.split('\n').filter(Boolean)) {
    const [sha, ref] = line.split('\t');
    if (!ref.endsWith('^{}')) onRemote.set(ref, sha);
  }
  const missing = (list) => list.filter(([ref, sha]) => onRemote.get(ref) !== sha).map(([ref]) => ref);
  const heads = missing(mirror.heads);
  const tags = missing(mirror.tags);
  if (!heads.length && !tags.length) return { status: 'unchanged' };
  const ordered = [
    ...heads.filter((ref) => ref === `refs/heads/${MAIN}`),
    ...heads.filter((ref) => ref !== `refs/heads/${MAIN}`),
    ...tags,
  ];
  let pushed = 0;
  for (let index = 0; index < ordered.length; index += options.pushBatch) {
    const batch = ordered.slice(index, index + options.pushBatch);
    const result = run(options.git, ['-C', mirror.path, 'push', url, ...batch.map((ref) => `${ref}:${ref}`)], {
      env, timeoutMs: options.pushTimeoutMin * 60_000,
    });
    if (result.status !== 0) {
      const reason = result.timedOut ? `timeout dopo ${options.pushTimeoutMin} minuti` : ctx.redact(result.stderr.trim().split('\n').slice(-3).join(' | '));
      throw new Error(`push del lotto ${index / options.pushBatch + 1} (${pushed}/${ordered.length} ref gia' pubblicati; rilanciare riprende da qui): ${reason}`);
    }
    pushed += batch.length;
  }
  return { status: 'created', detail: `(${heads.length} branch, ${tags.length} tag)` };
}

function applyRepoSettings(ctx, repo, desired) {
  const base = `repos/${ctx.owner}/${repo.name}`;
  const current = must(ctx.ownerClient.get(base), 'lettura repo').data;
  const patch = {};
  for (const [field, value] of Object.entries(desired.repoPatch)) {
    if (current[field] !== value) patch[field] = value;
  }
  let changed = false;
  if (Object.keys(patch).length) {
    must(ctx.ownerClient.api('PATCH', base, { body: patch }), `PATCH repo (${Object.keys(patch).join(', ')})`);
    changed = true;
  }
  if (desired.topics.length) {
    const topics = must(ctx.ownerClient.get(`${base}/topics`), 'lettura topic').data?.names || [];
    if (!sameSet(topics, desired.topics)) {
      must(ctx.ownerClient.api('PUT', `${base}/topics`, { body: { names: desired.topics } }), 'PUT topics');
      changed = true;
    }
  }
  return changed ? { status: 'updated', detail: `(${Object.keys(patch).join(', ') || 'topic'})` } : 'unchanged';
}

function applyPages(ctx, repo, desired) {
  if (!desired.pages) return 'skipped:nessuna configurazione Pages nell\'esportazione';
  const base = `repos/${ctx.owner}/${repo.name}/pages`;
  const want = desired.pages;
  const body = { build_type: want.build_type };
  if (want.build_type === 'legacy') body.source = want.source || { branch: MAIN, path: '/' };
  const current = ctx.ownerClient.get(base);
  let outcome = 'unchanged';
  if (!current.ok && current.status === 404) {
    must(ctx.ownerClient.api('POST', base, { body }), 'creazione Pages');
    outcome = 'created';
  } else {
    must(current, 'lettura Pages');
    const sameSource = want.build_type === 'workflow'
      || (current.data.source?.branch === body.source.branch && current.data.source?.path === body.source.path);
    if (current.data.build_type !== want.build_type || !sameSource) {
      must(ctx.ownerClient.api('PUT', base, { body }), 'aggiornamento Pages');
      outcome = 'updated';
    }
  }
  const after = must(ctx.ownerClient.get(base), 'rilettura Pages').data;
  const extra = {};
  if ((want.cname || null) !== (after.cname || null)) extra.cname = want.cname || null;
  if (extra.cname !== undefined) {
    must(ctx.ownerClient.api('PUT', base, { body: { ...body, cname: extra.cname } }), 'cname Pages');
    outcome = outcome === 'unchanged' ? 'updated' : outcome;
  }
  if (want.https_enforced && !after.https_enforced) {
    const https = ctx.ownerClient.api('PUT', base, { body: { ...body, https_enforced: true } });
    if (!https.ok) return { status: outcome === 'unchanged' ? 'skipped' : outcome, detail: `(https_enforced non accettato ora: ${https.message}; rilanciare piu' tardi)` };
    outcome = outcome === 'unchanged' ? 'updated' : outcome;
  }
  return outcome;
}

function applyVariables(ctx, repo, desired) {
  if (!desired.variables.length) return 'unchanged';
  const base = `repos/${ctx.owner}/${repo.name}/actions/variables`;
  const current = new Map(must(ctx.ownerClient.getAll(base, 'variables'), 'lettura variabili').data.map((item) => [item.name, item.value]));
  let created = 0;
  let updated = 0;
  for (const variable of desired.variables) {
    if (!current.has(variable.name)) {
      must(ctx.ownerClient.api('POST', base, { body: { name: variable.name, value: variable.value } }), `variabile ${variable.name}`);
      created += 1;
    } else if (current.get(variable.name) !== variable.value) {
      must(ctx.ownerClient.api('PATCH', `${base}/${encodeName(variable.name)}`, { body: { name: variable.name, value: variable.value } }), `variabile ${variable.name}`);
      updated += 1;
    }
  }
  return created || updated ? { status: created ? 'created' : 'updated', detail: `(${created} nuove, ${updated} aggiornate)` } : 'unchanged';
}

function applyLabels(ctx, repo, desired) {
  if (!desired.labels.length) return 'unchanged';
  const base = `repos/${ctx.owner}/${repo.name}/labels`;
  const current = new Map(must(ctx.ownerClient.getAll(base), 'lettura label').data.map((item) => [item.name.toLowerCase(), item]));
  let created = 0;
  let updated = 0;
  for (const label of desired.labels) {
    const existing = current.get(label.name.toLowerCase());
    const body = { color: String(label.color || 'ededed').replace(/^#/, ''), description: label.description || '' };
    if (!existing) {
      must(ctx.ownerClient.api('POST', base, { body: { name: label.name, ...body } }), `label ${label.name}`);
      created += 1;
    } else if (existing.color !== body.color || (existing.description || '') !== body.description) {
      must(ctx.ownerClient.api('PATCH', `${base}/${encodeName(existing.name)}`, { body }), `label ${label.name}`);
      updated += 1;
    }
  }
  return created || updated ? { status: created ? 'created' : 'updated', detail: `(${created} nuove, ${updated} aggiornate)` } : 'unchanged';
}

function applyHooks(ctx, repo, desired, webhookSecret) {
  if (!desired.hooks.length) return 'unchanged';
  const base = `repos/${ctx.owner}/${repo.name}/hooks`;
  const current = must(ctx.ownerClient.getAll(base), 'lettura webhook').data;
  let created = 0;
  let updated = 0;
  const skipped = [];
  for (const hook of desired.hooks) {
    const existing = current.find((item) => item.config?.url === hook.url);
    if (!existing) {
      if (!webhookSecret) { skipped.push(hook.url); continue; }
      must(ctx.ownerClient.api('POST', base, {
        body: {
          name: 'web', active: hook.active, events: hook.events,
          config: { url: hook.url, content_type: hook.content_type, secret: webhookSecret, insecure_ssl: '0' },
        },
      }), `webhook ${hook.url}`);
      created += 1;
    } else if (!sameSet(existing.events, hook.events) || existing.active !== hook.active) {
      // Il secret non e' leggibile e non si riscrive: il PATCH tocca solo eventi e stato.
      must(ctx.ownerClient.api('PATCH', `${base}/${existing.id}`, { body: { active: hook.active, events: hook.events } }), `webhook ${hook.url}`);
      updated += 1;
    }
  }
  if (skipped.length && !created && !updated) return { status: 'skipped', detail: '(FRONTALIERE_GH_WEBHOOK_SECRET non impostata nell\'ambiente: webhook non creati)' };
  if (skipped.length) return { status: 'failed', detail: '(FRONTALIERE_GH_WEBHOOK_SECRET non impostata: alcuni webhook non creati)' };
  return created || updated ? { status: created ? 'created' : 'updated', detail: `(${created} nuovi, ${updated} aggiornati)` } : 'unchanged';
}

function applyRulesets(ctx, repo, desired) {
  if (!desired.rulesets.length) return 'unchanged';
  const base = `repos/${ctx.owner}/${repo.name}/rulesets`;
  const current = must(ctx.ownerClient.getAll(base), 'lettura ruleset').data;
  let created = 0;
  for (const ruleset of desired.rulesets) {
    if (current.some((item) => item.name === ruleset.name)) continue;
    must(ctx.ownerClient.api('POST', base, { body: ruleset }), `ruleset ${ruleset.name}`);
    created += 1;
  }
  return created ? { status: 'created', detail: `(${created})` } : 'unchanged';
}

function applyAccess(ctx, repo, desired) {
  const login = ctx.options.accessLogin;
  const base = `repos/${ctx.owner}/${repo.name}`;
  const permission = desired.access;
  const current = ctx.ownerClient.get(`${base}/collaborators/${login}/permission`);
  const level = current.ok ? current.data?.permission : 'none';
  const enough = permission === 'push' ? ['admin', 'write', 'maintain'].includes(level) : ['admin', 'write', 'maintain', 'read', 'triage'].includes(level);
  if (enough) return 'unchanged';
  const invite = must(ctx.ownerClient.api('PUT', `${base}/collaborators/${login}`, { body: { permission } }), `invito di ${login}`);
  const invitationId = invite.data?.id;
  if (invite.status === 204 || !invitationId) return { status: 'created', detail: '(gia\' collaboratore)' };
  if (!ctx.defaultLogin || ctx.defaultLogin.toLowerCase() !== login.toLowerCase()) {
    return { status: 'skipped', detail: `(invito inviato; l'identita' default (${ctx.defaultLogin || 'sconosciuta'}) non e' ${login}: accettarlo a mano)` };
  }
  must(ctx.defaultClient.api('PATCH', `user/repository_invitations/${invitationId}`), 'accettazione invito');
  return { status: 'created', detail: `(invitato e accettato, ${permission === 'push' ? 'write' : 'read'})` };
}

function applyDeployKeys(ctx, repo, desired) {
  if (!desired.deployKeys.length) return 'unchanged';
  const base = `repos/${ctx.owner}/${repo.name}/keys`;
  const current = must(ctx.ownerClient.getAll(base), 'lettura chiavi').data;
  const have = new Set(current.map((item) => sshKeyMaterial(item.key)));
  let created = 0;
  for (const key of desired.deployKeys) {
    if (!key.key || have.has(sshKeyMaterial(key.key))) continue;
    const response = ctx.ownerClient.api('POST', base, { body: { title: key.title, key: key.key, read_only: Boolean(key.read_only) } });
    if (!response.ok) {
      const hint = response.status === 422 ? ' (chiave gia\' in uso su un altro repo: generare una coppia nuova e aggiornare il secret del sito)' : '';
      throw new Error(`chiave di deploy "${key.title}": HTTP ${response.status} ${response.message}${hint}`);
    }
    created += 1;
  }
  return created ? { status: 'created', detail: `(${created})` } : 'unchanged';
}

function applyActionsPolicies(ctx, repo, desired) {
  if (!desired.policies.length) return 'unchanged';
  const base = `repos/${ctx.owner}/${repo.name}/actions/policies`;
  const existing = ctx.ownerClient.getAll(base, 'policies', { headers: ACTIONS_POLICY_HEADERS });
  if (!existing.ok && existing.status !== 404) throw new Error(`lettura policy Actions: HTTP ${existing.status} ${existing.message}`);
  const names = new Set((existing.ok ? existing.data : []).map((item) => item.name));
  let created = 0;
  for (const policy of desired.policies) {
    if (names.has(policy.name)) continue;
    must(ctx.ownerClient.api('POST', base, { body: policy, headers: ACTIONS_POLICY_HEADERS }), `policy Actions ${policy.name}`);
    created += 1;
  }
  return created ? { status: 'created', detail: `(${created})` } : 'unchanged';
}

/**
 * Dopo l'accensione di Actions: ogni file di .github/workflows di main deve
 * essere registrato (nel 2026 sette non lo erano) e i workflow bloccati restano spenti.
 */
function applyWorkflows(ctx, repo, desired, mirror) {
  if (!desired.disabledWorkflows.length) return 'unchanged';
  if (!ctx.options.enableActions) return 'skipped:dopo --enable-actions';
  const base = `repos/${ctx.owner}/${repo.name}`;
  const current = must(ctx.ownerClient.get(base), 'lettura repo').data;
  if (current.default_branch !== MAIN) throw new Error(`il ramo predefinito e' ${current.default_branch}, non ${MAIN}: i workflow non si registrano`);
  const tree = run(ctx.options.git, ['-C', mirror.path, 'ls-tree', '--name-only', `refs/heads/${MAIN}`, '.github/workflows/']);
  const files = tree.status === 0 ? tree.stdout.split('\n').filter((line) => /\.ya?ml$/.test(line)) : [];
  const registered = must(ctx.ownerClient.getAll(`${base}/actions/workflows`, 'workflows'), 'elenco workflow').data;
  const byPath = new Map(registered.map((workflow) => [workflow.path, workflow]));
  const missing = files.filter((file) => !byPath.has(file));
  let disabled = 0;
  for (const name of desired.disabledWorkflows) {
    const workflow = byPath.get(`.github/workflows/${name}`);
    if (!workflow || workflow.state !== 'active') continue;
    must(ctx.ownerClient.api('PUT', `${base}/actions/workflows/${encodeName(name)}/disable`), `spegnimento ${name}`);
    disabled += 1;
  }
  if (missing.length) return { status: 'skipped', detail: `(NON registrati ${missing.length}/${files.length}: ${missing.map((file) => file.split('/').pop()).join(', ')}; un nuovo push su main che li tocca li registra; spenti ora: ${disabled})` };
  return disabled ? { status: 'updated', detail: `(${registered.length} registrati, ${files.length} file di main; spenti ${desired.disabledWorkflows.join(', ')})` } : { status: 'unchanged', detail: `(${registered.length} registrati, ${files.length} file di main)` };
}

/** Controlli del mirror su policy PRT, workflow richiesti e owner citato (nessuna rete). */
function verifyWorkflows(ctx, repo, findings) {
  if (!findings) return 'unchanged';
  const lines = workflowFindingLines(findings);
  if (!lines.length) return { status: 'unchanged', detail: `(${findings.files} workflow di main: PRT coperti dalla policy, richiesti presenti)` };
  const hard = findings.uncoveredPullRequestTarget.length + findings.blockedEvents.length + findings.requiredMissing.length;
  return { status: hard ? 'failed' : 'skipped', detail: `(${lines.join('; ')})` };
}

/**
 * Secret scanning: SOLO la rilevazione. La push protection resta com'e': puo' respingere i
 * push degli shard (che contengono pagine generate). Letto prima, scritto solo se non e' acceso.
 */
function applySecretScanning(ctx, repo) {
  if (repo.private) return 'skipped:repo privato (serve GitHub Advanced Security)';
  const base = `repos/${ctx.owner}/${repo.name}`;
  const current = must(ctx.ownerClient.get(base), 'lettura repo').data;
  const analysis = current.security_and_analysis;
  if (!analysis) return { status: 'skipped', detail: '(security_and_analysis non esposto al PAT: servono i diritti di admin sul repo)' };
  if (analysis.secret_scanning?.status === 'enabled') return 'unchanged';
  const response = ctx.ownerClient.api('PATCH', base, { body: { security_and_analysis: { secret_scanning: { status: 'enabled' } } } });
  if (!response.ok) {
    if (response.status === 422 || response.status === 403) return { status: 'skipped', detail: `(non accettato: ${response.message})` };
    throw new Error(`secret scanning: HTTP ${response.status} ${response.message}`);
  }
  return { status: 'updated', detail: '(rilevazione abilitata; push protection invariata)' };
}

function applyActions(ctx, repo, desired) {
  const base = `repos/${ctx.owner}/${repo.name}/actions/permissions`;
  const permissions = desired.actions.permissions;
  const body = { enabled: permissions.enabled !== false };
  if (body.enabled && permissions.allowed_actions) body.allowed_actions = permissions.allowed_actions;
  must(ctx.ownerClient.api('PUT', base, { body }), 'permessi Actions');
  if (desired.actions.workflowPermissions) {
    must(ctx.ownerClient.api('PUT', `${base}/workflow`, { body: desired.actions.workflowPermissions }), 'permessi dei workflow');
  }
  return 'updated';
}

function reportSecrets(ctx, repo, desired) {
  const response = ctx.ownerClient.getAll(`repos/${ctx.owner}/${repo.name}/actions/secrets`, 'secrets');
  if (!response.ok) return { status: 'skipped', detail: `(secret non leggibili: ${response.message})` };
  const present = new Set(response.data.map((item) => item.name));
  const missing = desired.secretNames.filter((name) => !present.has(name));
  if (!missing.length) return 'unchanged';
  const lines = missing.map((name) => `${name} <- ${KNOWN_SECRET_SOURCES[name] || 'da reinserire a mano'}`);
  return { status: 'skipped', detail: `(mancanti: ${lines.join('; ')})` };
}

function dispatchCodexAuthRotate(ctx, corpusRepo) {
  const targets = `${SITE_REPOSITORY} ${ctx.owner}/${corpusRepo}`;
  const result = ctx.defaultClient.api('POST', `repos/${SITE_REPOSITORY}/actions/workflows/codex-auth-rotate.yml/dispatches`, {
    body: { ref: 'main', inputs: { force: 'true', targets } },
  });
  return result.ok ? 'created' : `failed:${result.message}`;
}

export async function runBootstrap(options, { log = (line) => process.stdout.write(`${line}\n`), loadRcValue = loadRemoteConfigServerValue, env = process.env } = {}) {
  const current = readIdentity(options.identityFile);
  const corpusRepo = current?.repo || 'frontaliere-articles';
  let repos;
  try { repos = selectRepos(inventory({ owner: options.owner, corpusRepo }), options.only); } catch (error) {
    log(`✖ ${error.message}`);
    return { exitCode: EXIT.USAGE };
  }
  const settingsDir = options.settingsDir || latestSettingsDir(options.mirrorRoot);
  const patKey = options.patKey || envKeyForOwner(options.owner);
  const mirrors = new Map(repos.map((repo) => [repo.name, mirrorInfo(options, repo.name)]));
  const settingsByRepo = new Map(repos.map((repo) => [repo.name, readSettings(settingsDir, repo.name)]));
  const desiredByRepo = new Map(repos.map((repo) => [repo.name, desiredState({ repo, settings: settingsByRepo.get(repo.name), options })]));

  log(`corpus-account-bootstrap: nuovo owner ${options.owner}, ${repos.length} repo, ${options.apply ? 'APPLICA' : 'PIANO (dry-run: nessuna rete, nessuna scrittura)'}`);
  log(`  mirror: ${options.mirrorRoot}`);
  log(`  impostazioni: ${settingsDir || 'nessuna esportazione trovata: si usano i valori di ripiego'}`);
  const missingMirrors = repos.filter((repo) => !mirrors.get(repo.name).ok);
  // Controlli sul mirror (solo lettura locale): policy PRT, workflow richiesti, vecchio owner citato.
  const findingsByRepo = new Map();
  for (const repo of repos) {
    if (repo.kind !== 'corpus' || !mirrors.get(repo.name).ok) continue;
    const oldOwner = current && current.owner.toLowerCase() !== options.owner.toLowerCase() ? current.owner : null;
    findingsByRepo.set(repo.name, inspectWorkflows({
      workflows: mirrorWorkflows(options, mirrors.get(repo.name)), policies: desiredByRepo.get(repo.name).policies, oldOwner,
    }));
  }

  if (!options.apply) {
    for (const repo of repos) {
      log(repo.name);
      for (const line of planLines({ repo, desired: desiredByRepo.get(repo.name), mirror: mirrors.get(repo.name), owner: options.owner, options, findings: findingsByRepo.get(repo.name) || null })) log(`  - ${line}`);
    }
    if (options.dispatchCodexAuthRotate) log(`codex-auth-rotate: avvio di codex-auth-rotate.yml su ${SITE_REPOSITORY} (force, target ${options.owner}/${corpusRepo})`);
    log('');
    printChecklist(log, { owner: options.owner, patKey, corpusRepo });
    if (missingMirrors.length) {
      log(`✖ il piano non e' eseguibile: mirror mancanti per ${missingMirrors.map((repo) => repo.name).join(', ')}`);
      return { exitCode: EXIT.PREREQUISITE };
    }
    log('Per eseguire: rilanciare con --apply.');
    return { exitCode: EXIT.OK, dryRun: true };
  }

  // --- apply: prerequisiti -------------------------------------------------
  if (current && current.owner.toLowerCase() === options.owner.toLowerCase() && !options.allowExistingOwner) {
    log(`✖ ${options.owner} e' gia' l'owner in uso (${options.identityFile}): --apply imposterebbe default branch e Actions di repo vivi. Usa --allow-existing-owner solo per un ripristino deliberato.`);
    return { exitCode: EXIT.PREREQUISITE };
  }
  if (missingMirrors.length) {
    log(`✖ mirror mancanti: ${missingMirrors.map((repo) => repo.name).join(', ')}`);
    return { exitCode: EXIT.PREREQUISITE };
  }
  let pat = env.CORPUS_ACCOUNT_PAT || '';
  if (!pat) {
    try { pat = await loadRcValue(patKey); } catch (error) {
      log(`✖ PAT non leggibile da Remote Config (namespace firebase-server, chiave ${patKey}): ${error.message}`);
      return { exitCode: EXIT.PREREQUISITE };
    }
  }
  const ctx = createContext({ options, pat, log });
  if (!ctx.realGh) { log('✖ gh reale non trovato (FRONTALIERE_REAL_GH o /opt/homebrew/bin/gh)'); return { exitCode: EXIT.PREREQUISITE }; }
  const who = ctx.ownerClient.get('user');
  if (!who.ok) { log(`✖ il PAT non e' valido: ${who.status ? `HTTP ${who.status} ` : ''}${who.message}`); return { exitCode: EXIT.PREREQUISITE }; }
  if (who.data?.login?.toLowerCase() !== options.owner.toLowerCase()) {
    log(`✖ il PAT appartiene a ${who.data?.login}, non a ${options.owner}`);
    return { exitCode: EXIT.PREREQUISITE };
  }
  // Quota: il PAT dell'owner ha 5.000 richieste REST l'ora (e' la stessa della CI del corpus). La lettura e' gratuita.
  const quota = ctx.ownerClient.get('rate_limit');
  const core = quota.ok ? quota.data?.resources?.core : null;
  if (core && Number.isFinite(core.remaining)) {
    const resetAt = core.reset ? new Date(core.reset * 1000).toISOString() : 'sconosciuto';
    log(`  quota REST del PAT: ${core.remaining}/${core.limit} richieste, reset ${resetAt}`);
    if (core.remaining < options.minQuota) {
      log(`✖ al PAT restano ${core.remaining} richieste (soglia ${options.minQuota}): rilanciare dopo il reset (${resetAt}) o abbassare --min-quota. Un 403 con remaining=0 e' quota esaurita, non una sospensione`);
      return { exitCode: EXIT.PREREQUISITE };
    }
  } else {
    log(`  quota REST non leggibile (${quota.message || 'risposta vuota'}): si prosegue`);
  }
  const defaultWho = ctx.defaultClient.get('user');
  ctx.defaultLogin = defaultWho.ok ? defaultWho.data?.login : null;
  const webhookSecret = env.FRONTALIERE_GH_WEBHOOK_SECRET || '';
  if (!ctx.options.org) {
    const account = ctx.ownerClient.get(`users/${options.owner}`);
    if (account.ok && account.data?.type === 'Organization') ctx.options = { ...ctx.options, org: true };
  }
  log(`  PAT di ${who.data.login} valido; identita' default ${ctx.defaultLogin || 'non rilevata'}`);

  for (const repo of repos) {
    ctx.log(repo.name);
    const desired = desiredByRepo.get(repo.name);
    const mirror = mirrors.get(repo.name);
    if (!desired.hasExport) ctx.log('  - nessuna esportazione per questo repo: impostazioni di ripiego');
    let created = false;
    const ensured = guard(ctx, repo.name, 'repo', () => {
      const outcome = ensureRepo(ctx, repo);
      created = Boolean(outcome.created);
      return outcome;
    });
    if (ensured === 'failed') continue;
    if (created && !options.enableActions) {
      guard(ctx, repo.name, 'actions-hold', () => {
        must(ctx.ownerClient.api('PUT', `repos/${ctx.owner}/${repo.name}/actions/permissions`, { body: { enabled: false } }), 'spegnimento Actions');
        return 'updated';
      });
    }
    const pushed = guard(ctx, repo.name, 'push', () => pushRefs(ctx, repo, mirror));
    if (pushed === 'failed') continue;
    guard(ctx, repo.name, 'impostazioni', () => applyRepoSettings(ctx, repo, desired));
    guard(ctx, repo.name, 'pages', () => applyPages(ctx, repo, desired));
    guard(ctx, repo.name, 'variabili', () => applyVariables(ctx, repo, desired));
    guard(ctx, repo.name, 'policy-actions', () => applyActionsPolicies(ctx, repo, desired));
    if (findingsByRepo.has(repo.name)) guard(ctx, repo.name, 'verifica-workflow', () => verifyWorkflows(ctx, repo, findingsByRepo.get(repo.name)));
    guard(ctx, repo.name, 'label', () => applyLabels(ctx, repo, desired));
    guard(ctx, repo.name, 'webhook', () => applyHooks(ctx, repo, desired, webhookSecret));
    guard(ctx, repo.name, 'ruleset', () => applyRulesets(ctx, repo, desired));
    guard(ctx, repo.name, 'accesso', () => applyAccess(ctx, repo, desired));
    guard(ctx, repo.name, 'chiavi-deploy', () => applyDeployKeys(ctx, repo, desired));
    if (repo.kind === 'corpus' || repo.kind === 'shard') guard(ctx, repo.name, 'secret-scanning', () => applySecretScanning(ctx, repo));
    if (options.enableActions) guard(ctx, repo.name, 'actions', () => applyActions(ctx, repo, desired));
    if (desired.disabledWorkflows.length) guard(ctx, repo.name, 'workflow', () => applyWorkflows(ctx, repo, desired, mirror));
    guard(ctx, repo.name, 'secret', () => reportSecrets(ctx, repo, desired));
  }
  if (options.dispatchCodexAuthRotate) guard(ctx, corpusRepo, 'codex-auth-rotate', () => dispatchCodexAuthRotate(ctx, corpusRepo));

  const failed = ctx.results.filter((result) => result.status === 'failed');
  const tally = {};
  for (const result of ctx.results) tally[result.status] = (tally[result.status] || 0) + 1;
  ctx.log(`riepilogo: ${Object.entries(tally).map(([status, count]) => `${count} ${status}`).join(', ')}`);
  if (failed.length) {
    ctx.log(`passi falliti (rilanciare --apply: riprende dove si e' fermato):`);
    for (const result of failed) ctx.log(`  ✖ ${result.repo} / ${result.step}: ${result.detail}`);
  }
  if (!options.enableActions) ctx.log('Actions e\' rimasto spento sui repo creati: accenderlo con --apply --enable-actions a checklist completa.');
  ctx.log('');
  printChecklist(ctx.log, { owner: options.owner, patKey, corpusRepo });
  return { exitCode: failed.length ? EXIT.PARTIAL : EXIT.OK, results: ctx.results };
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try { options = parseArgs(argv); } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`corpus-account-bootstrap: ${error.message}\n\n${HELP}`);
    return EXIT.USAGE;
  }
  if (options.help) { process.stdout.write(HELP); return EXIT.OK; }
  try {
    return (await runBootstrap(options)).exitCode;
  } catch (error) {
    process.stderr.write(`corpus-account-bootstrap: ${error.message}\n`);
    return EXIT.PARTIAL;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
