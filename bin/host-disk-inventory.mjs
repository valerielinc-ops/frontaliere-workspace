import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { coordinatorGh, DAY_MS, formatGiB, GIB, SITE_AND_CORPUS, SITE_REPO } from './host-disk.mjs';

export const INVENTORY_INTERVAL_S = DAY_MS / 1000;
const ISSUE_INTERVAL_MS = 6 * 60 * 60 * 1000;

// The registry of host data directories. Callers (and tests) may pass their own,
// so a test does not depend on which real entries exist in config/host-data-dirs.json.
export function loadHostDataRegistry() {
  return JSON.parse(readFileSync(new URL('../config/host-data-dirs.json', import.meta.url), 'utf8'));
}

export function measureInventory({ homeDir, workspaceRoot, nowEpoch, runCommand, registry = loadHostDataRegistry() }) {
  const today = new Date(nowEpoch * 1000).toISOString().slice(0, 10);
  const roots = [
    { path: join(homeDir, 'Downloads'), kind: 'downloads' },
    ...['share', 'state'].map((kind) => ({ path: join(homeDir, '.local', kind, 'frontaliere'), kind })),
    ...SITE_AND_CORPUS.map((repo) => ({ path: join(workspaceRoot, repo, '.claude', 'worktrees'), kind: 'worktrees' })),
  ];
  const directories = [];
  const totals = [];
  const alerts = [];
  const incomplete = [];
  let worktreeBytes = 0;
  let worktreesMeasured = 0;
  const displayPath = (path) => {
    const suffix = relative(homeDir, path);
    return suffix.startsWith(`..${sep}`) ? `~/Projects/frontaliere/${relative(workspaceRoot, path)}` : `~/${suffix}`;
  };
  for (const root of roots) {
    if (!existsSync(root.path)) continue;
    const result = runCommand('/usr/bin/nice', ['-n', '10', '/usr/bin/du', '-k', '-d', '1', root.path], { timeout: 300_000 });
    const children = new Map();
    let total;
    for (const line of result.stdout.split('\n')) {
      const match = /^(\d+)\t(.+)$/.exec(line);
      if (!match) continue;
      const [, blocks, path] = match;
      const bytes = Number(blocks) * 1024;
      if (path === root.path) total = bytes;
      else if (dirname(path) === root.path) children.set(path, bytes);
    }
    if (result.status !== 0 || total === undefined) incomplete.push(displayPath(root.path));
    if (total !== undefined) totals.push({ path: displayPath(root.path), bytes: total });
    for (const [path, bytes] of children) directories.push({ path: displayPath(path), bytes });
    if (root.kind === 'downloads' && total > 5 * GIB) {
      alerts.push(`~/Downloads (${formatGiB(total)}), limite 5 GiB. Sposta o elimina i residui di lavoro.`);
    }
    if (root.kind === 'worktrees' && total !== undefined) {
      worktreeBytes += total;
      worktreesMeasured++;
    }
    if (!Object.hasOwn(registry, root.kind)) continue;
    const entries = registry[root.kind];
    for (const [path, bytes] of children) {
      if (!Object.hasOwn(entries, relative(root.path, path)) && bytes > GIB) {
        alerts.push(`${displayPath(path)} (${formatGiB(bytes)}) senza registrazione. Registra la directory oppure archiviala o rimuovila.`);
      }
    }
    for (const [name, entry] of Object.entries(entries)) {
      const path = join(root.path, name);
      if (entry.expiresOn && today > entry.expiresOn && existsSync(path)) {
        const bytes = children.get(path);
        alerts.push(`${displayPath(path)} (${bytes === undefined ? 'misura indisponibile' : formatGiB(bytes)}), scaduta il ${entry.expiresOn}. Archivia su GCS o rimuovi.`);
      }
    }
  }
  if (worktreesMeasured && worktreeBytes > 15 * GIB) {
    const paths = roots.filter(({ kind }) => kind === 'worktrees').map(({ path }) => displayPath(path));
    alerts.push(`${paths.join(' e ')} (${formatGiB(worktreeBytes)} complessivi), limite 15 GiB. Controlla i candidati con bin/agent-orphan-reaper.`);
  }
  directories.sort((left, right) => right.bytes - left.bytes);
  return { measuredAt: nowEpoch, largest: directories.slice(0, 5), totals, alerts, incomplete };
}

export function syncDiskIssue({ homeDir, freeBytes, inventory, nowEpoch, runCommand, shortHost = hostname().split('.')[0], previous }) {
  const alerts = inventory?.alerts ?? [];
  const low = freeBytes !== null && freeBytes < 10 * GIB;
  const unhealthy = low || alerts.length > 0;
  const recovered = freeBytes > 20 * GIB && inventory && !alerts.length && !inventory.incomplete.length
    && nowEpoch - inventory.measuredAt < INVENTORY_INTERVAL_S;
  if (!unhealthy && !recovered) return { status: 'idle' };

  const title = `Disco: ${shortHost}`;
  const gh = (args) => runCommand(coordinatorGh(homeDir), ['issue', ...args, '--repo', SITE_REPO], { timeout: 60_000 });
  const fields = 'number,title,state,updatedAt';
  if (previous?.title === title && nowEpoch - previous.at < ISSUE_INTERVAL_MS / 1000) {
    return { status: 'throttled' };
  }
  const lookup = previous?.number && previous.title === title
    ? gh(['view', String(previous.number), '--json', fields])
    : gh(['list', '--state', 'all', '--search', `"${title}" in:title`, '--json', fields, '--limit', '100']);
  if (lookup.status !== 0) return { status: 'lookup_failed' };
  let issue;
  try {
    const data = JSON.parse(lookup.stdout);
    issue = (Array.isArray(data) ? data : [data]).find((entry) => entry.title === title);
  } catch {
    return { status: 'lookup_failed' };
  }
  if (!unhealthy && issue?.state !== 'OPEN') return { status: 'healthy' };
  if (issue && nowEpoch * 1000 - Date.parse(issue.updatedAt) < ISSUE_INTERVAL_MS) return { status: 'throttled' };

  const body = [
    freeBytes === null ? 'Spazio libero indisponibile.' : `Volume dati con ${formatGiB(freeBytes)} liberi.`,
    '',
    ...(low ? [
      '- Meno di 10 GiB liberi. Controlla i residui in ~/Downloads e avvia bin/agent-orphan-reaper in dry-run prima di liberare spazio.',
      ...(inventory?.totals ?? []).map(({ path, bytes }) => `- ${path} (${formatGiB(bytes)} nell’ultima misura).`),
    ] : []),
    ...alerts.map((alert) => `- ${alert.replace(/[<>\r\n]/g, ' ')}`),
  ].join('\n');
  const number = issue ? String(issue.number) : null;
  let result;
  let status;
  if (!unhealthy) {
    result = gh(['close', number]);
    status = 'closed';
  } else if (!issue) {
    result = gh(['create', '--title', title, '--body', body]);
    status = 'created';
  } else if (issue.state === 'CLOSED') {
    // Conserva l'issue e pubblica il nuovo report con una sola mutazione.
    result = gh(['reopen', number, '--comment', body]);
    status = 'reopened';
  } else {
    result = gh(['edit', number, '--body', body]);
    status = 'updated';
  }
  if (result.status !== 0) return { status: 'mutation_failed' };
  const createdNumber = /\/issues\/(\d+)\b/.exec(result.stdout)?.[1];
  return { status, mutation: { title, at: nowEpoch, number: issue?.number ?? Number(createdNumber) } };
}
