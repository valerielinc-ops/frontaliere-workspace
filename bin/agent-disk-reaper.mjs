import { dirname, join, sep } from 'node:path';
import { coordinatorGh, DAY_MS, SITE_AND_CORPUS, SITE_REPO } from './host-disk.mjs';

const CORPUS_REPO = 'consolatoliechtenstein-art/frontaliere-articles';

function directoryStat(fs, path) {
  try {
    const stat = fs.lstatSync(path);
    return stat.isDirectory() ? stat : null;
  } catch {
    return null;
  }
}

function cleanupScratch({ homeDir, nowMs, apply, fs, runCommand, lsofBin, record }) {
  const root = join(homeDir, '.local', 'state', 'frontaliere', 'scratch');
  if (!directoryStat(fs, root)) return;
  for (const name of fs.readdirSync(root)) {
    const match = /^(\d{4})(\d{2})(\d{2})-[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}-[a-zA-Z0-9]{8}$/.exec(name);
    if (!match) continue;
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    const created = Date.parse(date);
    if (!Number.isFinite(created) || new Date(created).toISOString().slice(0, 10) !== date) continue;
    const path = join(root, name);
    const stat = directoryStat(fs, path);
    if (!stat || nowMs - Math.max(created, stat.mtimeMs) <= 7 * DAY_MS) continue;
    const open = runCommand(lsofBin, ['-nP', '-t', '+D', path], { timeout: 30_000 });
    if (open.status !== 1 || open.stdout.trim() || open.stderr.trim()) continue;
    const current = directoryStat(fs, path);
    if (!current || current.ino !== stat.ino || current.dev !== stat.dev || current.mtimeMs !== stat.mtimeMs) continue;

    if (apply) {
      try {
        fs.rmSync(path, { recursive: true });
      } catch {
        record({ action: 'delete_failed', target: 'scratch', path });
        continue;
      }
    }
    record({ action: apply ? 'delete' : 'would_delete', target: 'scratch', path });
  }
}

function worktreeEntries(output) {
  return output.split('\0\0').map((block) => {
    const fields = block.split('\0');
    return {
      path: fields.find((field) => field.startsWith('worktree '))?.slice(9),
      head: fields.find((field) => field.startsWith('HEAD '))?.slice(5),
      branch: fields.find((field) => field.startsWith('branch refs/heads/'))?.slice(18),
      busy: fields.some((field) => /^(locked|prunable)( |$)/.test(field)),
    };
  });
}

function idleCwd(path, lsofBin, runCommand) {
  const result = runCommand(lsofBin, ['-nP', '-a', '-d', 'cwd', '-F0n'], { timeout: 30_000 });
  if (result.status !== 0 || !result.stdout || result.stderr.trim()) return false;
  return !result.stdout.split('\0').some((field) => {
    if (!field.startsWith('n/')) return false;
    const cwd = field.slice(1).replace(/ \(deleted\)$/, '');
    return cwd === path || cwd.startsWith(path + sep);
  });
}

function cleanupWorktrees({ workspaceRoot, homeDir, nowMs, apply, fs, runCommand, gitBin, lsofBin, record }) {
  for (const [index, repo] of SITE_AND_CORPUS.entries()) {
    const checkout = join(workspaceRoot, repo);
    const root = join(checkout, '.claude', 'worktrees');
    if (!directoryStat(fs, root) || !directoryStat(fs, dirname(root))) continue;
    const git = (cwd, args) => runCommand(gitBin, ['-C', cwd, ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
      timeout: 30_000,
    });
    const listing = git(checkout, ['worktree', 'list', '--porcelain', '-z']);
    if (listing.status !== 0) continue;
    const candidates = worktreeEntries(listing.stdout).filter(({ path, head, branch, busy }) => {
      if (!path || dirname(path) !== root || !/^[a-f0-9]{40,64}$/.test(head ?? '')
        || !branch || branch === 'main' || busy) return false;
      const stat = directoryStat(fs, path);
      return stat && nowMs - Math.max(stat.birthtimeMs, stat.mtimeMs) > 3 * DAY_MS;
    });
    if (!candidates.length) continue;
    const isInMain = (commit, main) => git(checkout, ['merge-base', '--is-ancestor', commit, main]).status === 0;
    let refs;
    for (const { path, head, branch } of candidates) {
      const current = git(path, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none']);
      if (current.status !== 0 || current.stdout.length) continue;
      if (!isInMain(head, 'refs/remotes/origin/main')) {
        if (!refs) {
          const remote = git(checkout, ['ls-remote', '--heads', 'origin', 'refs/heads/main',
            ...candidates.map((entry) => `refs/heads/${entry.branch}`)]);
          refs = new Map(remote.status === 0 ? remote.stdout.trim().split('\n').map((line) => line.split('\t').reverse()) : []);
        }
        const main = refs.get('refs/heads/main');
        if (!/^[a-f0-9]{40,64}$/.test(main ?? '') || refs.has(`refs/heads/${branch}`)) continue;
        // Uno squash cambia gli OID; la PR deve attestare proprio la punta locale.
        const result = runCommand(coordinatorGh(homeDir), ['pr', 'list', '--repo', index === 0 ? SITE_REPO : CORPUS_REPO,
          '--state', 'merged', '--base', 'main', '--head', branch, '--json', 'headRefOid,isCrossRepository,mergeCommit'],
        { timeout: 30_000 });
        if (result.status !== 0) continue;
        let prs;
        try {
          prs = JSON.parse(result.stdout);
        } catch {
          continue;
        }
        if (!Array.isArray(prs) || !prs.some((pr) => pr.headRefOid === head && pr.isCrossRepository === false
          && /^[a-f0-9]{40,64}$/.test(pr.mergeCommit?.oid ?? '') && isInMain(pr.mergeCommit.oid, main))) continue;
      }
      const ref = `refs/heads/${branch}`;
      const sameHead = () => {
        const result = git(checkout, ['rev-parse', '--verify', ref]);
        return result.status === 0 && result.stdout.trim() === head;
      };
      if (!idleCwd(path, lsofBin, runCommand) || !sameHead()) continue;
      const checkedOut = git(path, ['symbolic-ref', '-q', 'HEAD']);
      if (checkedOut.status !== 0 || checkedOut.stdout.trim() !== ref) continue;
      if (apply && git(checkout, ['worktree', 'remove', '--', path]).status !== 0) {
        record({ action: 'delete_failed', target: 'worktree', path, branch });
        continue;
      }
      record({ action: apply ? 'delete' : 'would_delete', target: 'worktree', path, branch });
      if (apply) {
        const deleted = sameHead() && git(checkout, ['branch', '-D', '--', branch]).status === 0;
        record({ action: deleted ? 'delete' : 'delete_failed', target: 'worktree_branch', path, branch });
      }
    }
  }
}

export function reapDiskResidues(options) {
  if (!options.lsofBin) return;
  cleanupScratch(options);
  if (options.gitBin) cleanupWorktrees(options);
}
