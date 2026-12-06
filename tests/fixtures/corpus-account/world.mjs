// Mondo finto per i test del kit di ricreazione: remoti git locali (file://),
// `gh` finto con stato JSON e wrapper per i due ruoli (default / owner).
import { chmodSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventory } from '../../../bin/corpus-account-lib.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const FAKE_GH = join(dirname(fileURLToPath(import.meta.url)), 'fake-gh.mjs');
export const OLD_OWNER = 'old-owner';
export const NEW_OWNER = 'new-owner';
export const WORKFLOW_FILES = ['enable-native-automerge.yml', 'generate-daily-brief.yml', 'publish-api.yml', 'translate-pending.yml'];
export const HOOK_SECRET_OLD = 'OLD_HOOK_SECRET_VALUE_123';

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' } });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

export function makeWorld({ owner = OLD_OWNER } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'corpus-account-'));
  const remotes = join(dir, 'remotes');
  const work = join(dir, 'work');
  mkdirSync(work, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'a.txt'), 'uno\n');
  mkdirSync(join(work, '.github', 'workflows'), { recursive: true });
  for (const file of WORKFLOW_FILES) writeFileSync(join(work, '.github', 'workflows', file), 'name: x\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'uno');
  writeFileSync(join(work, 'a.txt'), 'due\n');
  git(work, 'commit', '-q', '-am', 'due');
  git(work, 'branch', 'feature/x');
  git(work, 'tag', 'v1');
  const repos = inventory({ owner });
  const state = { users: { [OLD_OWNER]: 'User', [NEW_OWNER]: 'User', 'valerielinc-ops': 'User' }, repos: {}, invitations: [], nextId: 100 };
  repos.forEach((repo, index) => {
    const bare = join(remotes, owner, `${repo.name}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    git(dir, 'init', '--bare', '-q', '-b', 'main', bare);
    git(work, 'push', '-q', bare, 'main', 'feature/x', 'v1');
    git(bare, 'update-ref', 'refs/pull/1/head', git(bare, 'rev-parse', 'main'));
    state.repos[`${owner}/${repo.name}`] = {
      full_name: `${owner}/${repo.name}`, private: repo.private, default_branch: repo.kind === 'corpus' ? 'codex-branch' : 'main',
      description: `descrizione ${repo.name}`, homepage: null, topics: repo.kind === 'corpus' ? ['corpus'] : [],
      allow_auto_merge: true, delete_branch_on_merge: true, allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false,
      has_issues: true, has_projects: false, has_wiki: false,
      pages: repo.kind === 'corpus'
        ? { build_type: 'workflow', source: { branch: 'main', path: '/' }, cname: null, https_enforced: true, public: true, status: 'built', html_url: 'x' }
        : (repo.kind === 'shard' ? { build_type: 'legacy', source: { branch: 'main', path: '/' }, cname: null, https_enforced: true, public: true, status: 'built', html_url: 'x' } : null),
      actions: { permissions: { enabled: true, allowed_actions: 'all' }, workflow: { default_workflow_permissions: 'write', can_approve_pull_request_reviews: true } },
      variables: repo.kind === 'corpus' ? [{ name: 'CHAIN_ARMED', value: 'false' }, { name: 'CANTON_DAILY_BUDGET_CAP', value: '12' }] : [],
      secrets: repo.kind === 'corpus' ? ['CODEX_AUTH_JSON', 'APP_ID', 'OTHER_SECRET'] : [],
      labels: [{ name: 'bug', color: 'd73a4a', description: 'default' }, { name: 'sibling-debt', color: '0e8a16', description: 'debito' }],
      hooks: repo.kind === 'corpus' ? [{ id: 50 + index, active: true, events: ['pull_request'], config: { url: 'https://gh-default.frontaliereticino.ch/github/webhook', content_type: 'json', insecure_ssl: '0', secret: HOOK_SECRET_OLD } }] : [],
      rulesets: repo.kind === 'corpus' ? [{ id: 7, name: 'main-protect', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: [{ type: 'deletion' }], bypass_actors: [] }] : [],
      collaborators: { 'valerielinc-ops': repo.access === 'push' ? 'write' : 'read' },
      policies: repo.kind === 'corpus' ? [{ id: 24008, name: 'allow-pull_request_target-automerge-retry', target: 'actions', enforcement: 'active', conditions: { workflow_path: { include: ['.github/workflows/enable-native-automerge.yml'], exclude: [] } }, rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }] }] : [],
      // publish-api.yml volutamente non registrato: il bootstrap deve segnalarlo.
      workflows: repo.kind === 'corpus' ? [{ path: '.github/workflows/enable-native-automerge.yml', name: 'a', state: 'active' }, { path: '.github/workflows/generate-daily-brief.yml', name: 'b', state: 'active' }, { path: '.github/workflows/translate-pending.yml', name: 'c', state: 'active' }] : [],
      keys: repo.kind === 'shard' ? [{ id: 900 + index, title: 'site deploy', key: `ssh-ed25519 AAAAKEY${index} comment`, read_only: false, verified: true, created_at: 'x' }] : [],
    };
  });
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  return describeWorld(dir, work);
}

function describeWorld(dir, work = join(dir, 'work')) {
  const remotes = join(dir, 'remotes');
  const statePath = join(dir, 'state.json');
  const logPath = join(dir, 'calls.log');
  const wrapper = (name, login) => {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\nFAKE_GH_LOGIN=${login} exec ${process.execPath} ${FAKE_GH} "$@"\n`);
    chmodSync(file, 0o755);
    return file;
  };
  return {
    dir, remotes, statePath, logPath, work,
    mirrorRoot: join(dir, 'mirror'),
    urlTemplate: `file://${remotes}/{owner}/{repo}.git`,
    defaultGh: wrapper('gh-default', 'valerielinc-ops'),
    ownerGh: wrapper('gh-owner-old', OLD_OWNER),
    newOwnerGh: wrapper('gh-owner-new', NEW_OWNER),
    env: { ...process.env, FAKE_GH_STATE: statePath, FAKE_GH_LOG: logPath, FAKE_GH_REMOTES: remotes, GIT_CONFIG_NOSYSTEM: '1' },
    git,
  };
}

/** Copia di un mondo gia' costruito: stesso contenuto, percorsi nuovi (i test lo mutano). */
export function cloneWorld(world) {
  const dir = mkdtempSync(join(tmpdir(), 'corpus-account-'));
  cpSync(world.dir, dir, { recursive: true });
  return describeWorld(dir);
}
