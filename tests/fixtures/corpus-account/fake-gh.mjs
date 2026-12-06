#!/usr/bin/env node
// `gh` finto per i test del kit di ricreazione dell'account del corpus: una
// minuscola GitHub in un file JSON (FAKE_GH_STATE). Nessuna chiamata di rete.
//   FAKE_GH_STATE    file di stato (JSON)
//   FAKE_GH_LOG      file dove appendere una riga JSON per chiamata
//   FAKE_GH_LOGIN    login di chi chiama (identita' del token)
//   FAKE_GH_REMOTES  cartella dei remoti bare: <owner>/<repo>.git (creati con le POST di repo)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';

const statePath = process.env.FAKE_GH_STATE;
const login = process.env.FAKE_GH_LOGIN || 'valerielinc-ops';
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
state.repos ||= {};
state.users ||= {};
state.invitations ||= [];
state.nextId ||= 100;

const args = process.argv.slice(2);
const apiIndex = args.indexOf('api');
if (apiIndex < 0) { process.stderr.write('fake-gh: solo `api`\n'); process.exit(2); }
const method = args[apiIndex + 2];
let path = args[apiIndex + 3];
let body = null;
const inputIndex = args.indexOf('--input');
if (inputIndex >= 0) {
  // Come il coordinatore: lo stdin non arriva; il body si legge solo da un file (`--input <file>`).
  const source = args[inputIndex + 1];
  if (source === '-') { process.stderr.write('gh: --input - non inoltrato dal coordinatore (data cannot be null)\n'); process.exit(1); }
  const text = readFileSync(source, 'utf8');
  body = text ? JSON.parse(text) : null;
}

function save() { writeFileSync(statePath, JSON.stringify(state, null, 2)); }
function log(extra = {}) {
  if (!process.env.FAKE_GH_LOG) return;
  appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify({ login, method, path, hasToken: Boolean(process.env.GH_TOKEN), body, ...extra })}\n`);
}
function reply(status, data) {
  log({ status });
  if (status >= 400) {
    process.stdout.write(`${JSON.stringify({ message: data })}\n`);
    process.stderr.write(`gh: ${data} (HTTP ${status})\n`);
    process.exit(1);
  }
  save();
  if (data !== undefined && data !== null) process.stdout.write(`${JSON.stringify(data)}\n`);
  process.exit(0);
}

if (state.suspended && !path.startsWith('user')) reply(403, 'Sorry. Your account was suspended');

const [route, query = ''] = path.split('?');
const page = Number(new URLSearchParams(query).get('page') || 1);
const parts = route.split('/');
const list = (items, key) => { const out = page > 1 ? [] : items; return key ? { total_count: out.length, [key]: out } : out; };

if (route === 'user') reply(200, { login, type: 'User' });
if (route === 'rate_limit') {
  const core = state.rateLimit || { limit: 5000, remaining: 5000, reset: 1796000000 };
  reply(200, { resources: { core } });
}
if (route === 'user/repository_invitations') {
  if (method === 'GET') reply(200, list(state.invitations.filter((item) => item.invitee === login)));
}
let match = /^user\/repository_invitations\/(\d+)$/.exec(route);
if (match && method === 'PATCH') {
  const invitation = state.invitations.find((item) => item.id === Number(match[1]) && item.invitee === login);
  if (!invitation) reply(404, 'Not Found');
  state.repos[invitation.repo].collaborators[login] = invitation.permission === 'push' ? 'write' : 'read';
  state.invitations = state.invitations.filter((item) => item !== invitation);
  reply(204);
}
match = /^users\/([^/]+)$/.exec(route);
if (match) {
  const type = state.users[match[1]];
  if (!type) reply(404, 'Not Found');
  reply(200, { login: match[1], type });
}
match = /^(?:user|orgs\/([^/]+))\/repos$/.exec(route);
if (match && method === 'POST') {
  const owner = match[1] || login;
  const full = `${owner}/${body.name}`;
  if (state.repos[full]) reply(422, 'name already exists on this account');
  state.repos[full] = {
    full_name: full, private: Boolean(body.private), default_branch: 'main', description: null, homepage: null, topics: [],
    allow_auto_merge: false, delete_branch_on_merge: false, allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true,
    has_issues: true, has_projects: true, has_wiki: true,
    security_and_analysis: { secret_scanning: { status: 'disabled' }, secret_scanning_push_protection: { status: 'disabled' } },
    pages: null, actions: { permissions: { enabled: true, allowed_actions: 'all' }, workflow: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false } },
    variables: [], secrets: [], labels: [{ name: 'bug', color: 'd73a4a', description: 'default' }], hooks: [], rulesets: [], collaborators: {}, keys: [],
  };
  if (process.env.FAKE_GH_REMOTES) {
    const dir = join(process.env.FAKE_GH_REMOTES, owner, `${body.name}.git`);
    mkdirSync(dirname(dir), { recursive: true });
    spawnSync('git', ['init', '--bare', '-q', '-b', 'main', dir]);
  }
  reply(201, { full_name: full });
}
match = /^repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(route);
if (!match) reply(404, 'Not Found');
const [, owner, name, rest = ''] = match;
const full = `${owner}/${name}`;
if (owner === 'valerielinc-ops' && name === 'frontaliere-si-o-no') {
  if (/^actions\/workflows\/[^/]+\/dispatches$/.test(rest)) reply(204);
}
const repo = state.repos[full];
if (!repo) reply(404, 'Not Found');
const unique = state.keysGlobalUnique;
const sub = rest.split('/');

if (rest === '') {
  if (method === 'GET') {
    reply(200, { ...repo, visibility: repo.private ? 'private' : 'public', size: 1, pushed_at: '2026-12-05T00:00:00Z', secretLeak: undefined });
  }
  if (method === 'PATCH') {
    const { security_and_analysis: analysis, ...plain } = body;
    Object.assign(repo, plain);
    if (analysis) {
      if (repo.private) reply(422, 'Secret scanning is not available for this repository');
      repo.security_and_analysis ||= {};
      for (const [feature, value] of Object.entries(analysis)) repo.security_and_analysis[feature] = { ...repo.security_and_analysis[feature], ...value };
    }
    reply(200, repo);
  }
}
if (rest === 'topics') {
  if (method === 'GET') reply(200, { names: repo.topics });
  if (method === 'PUT') { repo.topics = body.names; reply(200, { names: repo.topics }); }
}
if (rest === 'pages') {
  if (method === 'GET') reply(repo.pages ? 200 : 404, repo.pages || 'Not Found');
  if (method === 'POST') {
    repo.pages = { build_type: body.build_type, source: body.source || { branch: 'main', path: '/' }, cname: null, https_enforced: false, public: true, status: 'built', html_url: `https://${owner}.github.io/${name}/` };
    reply(201, repo.pages);
  }
  if (method === 'PUT') {
    if (!repo.pages) reply(404, 'Not Found');
    if (body.build_type) repo.pages.build_type = body.build_type;
    if (body.source) repo.pages.source = body.source;
    if ('cname' in body) repo.pages.cname = body.cname;
    if ('https_enforced' in body) {
      if (state.httpsNotReady) reply(422, 'The certificate does not exist yet');
      repo.pages.https_enforced = body.https_enforced;
    }
    reply(204);
  }
}
if (rest === 'actions/permissions') {
  if (method === 'GET') reply(200, repo.actions.permissions);
  if (method === 'PUT') { repo.actions.permissions = { ...repo.actions.permissions, ...body }; reply(204); }
}
if (rest === 'actions/permissions/workflow') {
  if (method === 'GET') reply(200, repo.actions.workflow);
  if (method === 'PUT') { repo.actions.workflow = body; reply(204); }
}
if (rest === 'actions/policies') {
  repo.policies ||= [];
  if (method === 'GET') reply(200, list(repo.policies.map((policy) => ({ id: policy.id, name: policy.name, target: policy.target, enforcement: policy.enforcement })), 'policies'));
  if (method === 'POST') {
    if (!args.includes('X-GitHub-Api-Version: 2026-03-10')) reply(400, 'versione API mancante');
    state.nextId += 1;
    repo.policies.push({ id: state.nextId, ...body });
    reply(201, { id: state.nextId });
  }
}
if (sub[0] === 'actions' && sub[1] === 'policies' && sub[2] && method === 'GET') {
  const policy = (repo.policies || []).find((item) => item.id === Number(sub[2]));
  if (!policy) reply(404, 'Not Found');
  reply(200, policy);
}
if (rest === 'actions/workflows' && method === 'GET') reply(200, list(repo.workflows || [], 'workflows'));
match = /^actions\/workflows\/([^/]+)\/disable$/.exec(rest);
if (match && method === 'PUT') {
  const workflow = (repo.workflows || []).find((item) => item.path.endsWith(`/${match[1]}`));
  if (!workflow) reply(404, 'Not Found');
  workflow.state = 'disabled_manually';
  reply(204);
}
if (rest === 'actions/variables') {
  if (method === 'GET') reply(200, list(repo.variables, 'variables'));
  if (method === 'POST') { repo.variables.push({ name: body.name, value: body.value }); reply(201); }
}
if (sub[0] === 'actions' && sub[1] === 'variables' && sub[2] && method === 'PATCH') {
  const variable = repo.variables.find((item) => item.name === decodeURIComponent(sub[2]));
  if (!variable) reply(404, 'Not Found');
  variable.value = body.value;
  reply(204);
}
if (rest === 'actions/secrets' && method === 'GET') reply(200, list(repo.secrets.map((secretName) => ({ name: secretName, created_at: 'x' })), 'secrets'));
if (rest === 'labels') {
  if (method === 'GET') reply(200, list(repo.labels));
  if (method === 'POST') { repo.labels.push({ name: body.name, color: body.color, description: body.description }); reply(201); }
}
if (sub[0] === 'labels' && sub[1] && method === 'PATCH') {
  const label = repo.labels.find((item) => item.name === decodeURIComponent(sub[1]));
  if (!label) reply(404, 'Not Found');
  Object.assign(label, body);
  reply(200, label);
}
if (rest === 'hooks') {
  if (method === 'GET') reply(200, list(repo.hooks.map((hook) => ({ id: hook.id, name: 'web', active: hook.active, events: hook.events, config: { url: hook.config.url, content_type: hook.config.content_type, insecure_ssl: hook.config.insecure_ssl } }))));
  if (method === 'POST') {
    state.nextId += 1;
    repo.hooks.push({ id: state.nextId, active: body.active, events: body.events, config: body.config });
    reply(201, { id: state.nextId });
  }
}
if (sub[0] === 'hooks' && sub[1] && method === 'PATCH') {
  const hook = repo.hooks.find((item) => item.id === Number(sub[1]));
  if (!hook) reply(404, 'Not Found');
  Object.assign(hook, body);
  reply(200, { id: hook.id });
}
if (rest === 'rulesets') {
  if (repo.private && state.rulesetsNeedUpgrade !== false) reply(403, 'Upgrade to GitHub Pro or make this repository public to enable this feature.');
  if (method === 'GET') reply(200, list(repo.rulesets.map((ruleset) => ({ id: ruleset.id, name: ruleset.name }))));
  if (method === 'POST') { state.nextId += 1; repo.rulesets.push({ id: state.nextId, ...body }); reply(201, { id: state.nextId }); }
}
if (sub[0] === 'rulesets' && sub[1] && method === 'GET') {
  const ruleset = repo.rulesets.find((item) => item.id === Number(sub[1]));
  if (!ruleset) reply(404, 'Not Found');
  reply(200, ruleset);
}
if (rest.startsWith('collaborators') && !rest.includes('/')) {
  if (method === 'GET') reply(200, list(Object.entries(repo.collaborators).map(([user, role]) => ({ login: user, role_name: role, permissions: { push: role !== 'read', pull: true } }))));
}
match = /^collaborators\/([^/]+)(\/permission)?$/.exec(rest);
if (match) {
  if (match[2] && method === 'GET') reply(200, { permission: repo.collaborators[match[1]] || 'none' });
  if (!match[2] && method === 'PUT') {
    if (repo.collaborators[match[1]]) reply(204);
    state.nextId += 1;
    state.invitations = state.invitations.filter((item) => !(item.repo === full && item.invitee === match[1]));
    state.invitations.push({ id: state.nextId, repo: full, invitee: match[1], permission: body.permission });
    reply(201, { id: state.nextId });
  }
}
if (rest === 'keys') {
  if (method === 'GET') reply(200, list(repo.keys));
  if (method === 'POST') {
    const material = body.key.trim().split(/\s+/).slice(0, 2).join(' ');
    if (unique && Object.values(state.repos).some((other) => other.keys.some((key) => key.key.startsWith(material)))) reply(422, 'key is already in use');
    state.nextId += 1;
    repo.keys.push({ id: state.nextId, title: body.title, key: body.key, read_only: body.read_only, verified: true, created_at: 'x' });
    reply(201, { id: state.nextId });
  }
}
reply(404, `Not Found (fake-gh: ${method} ${rest})`);
