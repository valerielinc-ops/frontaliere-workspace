import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const GIB = 1024 ** 3;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const SITE_REPO = 'valerielinc-ops/frontaliere-si-o-no';
export const SITE_AND_CORPUS = ['frontaliere-si-o-no', 'frontaliere-articles'];

export function diskLogDir(homeDir) {
  return join(homeDir, 'Library', 'Logs', 'frontaliere');
}

export function coordinatorGh(homeDir) {
  return join(homeDir, '.local', 'bin', 'gh');
}

export function mainWorkspace(checkout) {
  const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: checkout, encoding: 'utf8', timeout: 5000,
  });
  return result.status === 0 ? dirname(result.stdout.trimEnd()) : checkout;
}

export function measureFreeBytes(workspace, runCommand = spawnSync, dfBin = '/bin/df') {
  const dataVolume = '/System/Volumes/Data';
  const result = runCommand(dfBin, ['-kP', existsSync(dataVolume) ? dataVolume : workspace], {
    encoding: 'utf8', timeout: 5000,
  });
  if (result.status !== 0) return null;
  const blocks = result.stdout.trim().split(/\r?\n/).at(-1)?.trim().split(/\s+/)[3];
  return /^\d+$/.test(blocks ?? '') ? Number(blocks) * 1024 : null;
}

export function formatGiB(bytes) {
  return `${(bytes / GIB).toFixed(2)} GiB`;
}

export function launchDiskError({ workspace, homeDir = homedir(), env = process.env, runCommand }) {
  const configured = Number(env.FRONTALIERE_MIN_FREE_GIB);
  const minimum = env.FRONTALIERE_MIN_FREE_GIB?.trim() && Number.isFinite(configured) && configured >= 0 ? configured : 15;
  const free = measureFreeBytes(workspace, runCommand);
  if (free === null) return '✖ disco: misura dello spazio libero non disponibile';
  if (free >= minimum * GIB) return null;
  const lines = [`✖ disco: ${formatGiB(free)} liberi < ${minimum} GiB`];
  try {
    const { inventory } = JSON.parse(readFileSync(join(diskLogDir(homeDir), 'disk-sentinel.state.json'), 'utf8'));
    for (const { path, bytes } of inventory.largest.slice(0, 5)) {
      lines.push(`  ${path}: ${formatGiB(bytes)}`);
    }
  } catch { /* Il primo lancio può precedere la misura giornaliera. */ }
  return lines.join('\n');
}
