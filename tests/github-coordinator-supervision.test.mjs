import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  socketEndpointVerdict,
  standbyForCoordinatorOwner,
  supervisedStandbyEnabled,
} from '../bin/github-coordinator.mjs';
import { GitHubEventBroker, workflowSelectorMatchesRun } from '../bin/github-event-broker.mjs';
import { waitForCoordinatorStop } from '../bin/github-coordinator-client.mjs';
import {
  defaultIdentities,
  launchAgentsDirectory,
  launchdHealthFindings,
} from '../bin/github-coordinator-health.mjs';
import { CORPUS_COORDINATOR_IDENTITY } from '../bin/corpus-identity.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const sleep = (milliseconds) => new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

function startServe(stateDirectory, identity, extraEnv = {}) {
  const child = spawn(process.execPath, [join(ROOT, 'bin', 'github-coordinator.mjs'), 'serve', '--identity', identity], {
    cwd: ROOT,
    env: {
      ...process.env,
      FRONTALIERE_GH_STATE_DIR: stateDirectory,
      FRONTALIERE_GH_IDENTITY: identity,
      FRONTALIERE_GH_TOKEN: 'test-token-not-real',
      FRONTALIERE_REAL_GH: '/bin/echo',
      FRONTALIERE_GH_WEBHOOK_SECRET: 'supervision-secret',
      FRONTALIERE_GH_SUPERVISED: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderrText = '';
  child.stderr.on('data', (chunk) => { child.stderrText += chunk; });
  child.exited = new Promise((resolvePromise) => {
    child.once('exit', (code, signal) => resolvePromise({ code, signal }));
  });
  return child;
}

async function waitUntil(predicate, timeoutMs, describe) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(50);
  }
  throw new Error(`timeout: ${describe()}`);
}

function ownerPid(stateDirectory, identity) {
  try {
    return JSON.parse(readFileSync(join(stateDirectory, `github-coordinator-${identity}.sock.owner`), 'utf8')).pid;
  } catch {
    return null;
  }
}

// A raw ping: the client helpers auto-start a daemon through the launcher,
// which would load Remote Config and race the process under test.
function pingOk(identity) {
  const socket = join(process.env.FRONTALIERE_GH_STATE_DIR, `github-coordinator-${identity}.sock`);
  return new Promise((resolvePromise) => {
    const connection = createConnection(socket);
    let buffer = '';
    const timer = setTimeout(() => { connection.destroy(); resolvePromise(false); }, 2_000);
    connection.on('connect', () => connection.write(`${JSON.stringify({ type: 'ping' })}\n`));
    connection.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      clearTimeout(timer);
      connection.end();
      try {
        resolvePromise(JSON.parse(buffer.slice(0, buffer.indexOf('\n'))).ok === true);
      } catch {
        resolvePromise(false);
      }
    });
    connection.on('error', () => { clearTimeout(timer); resolvePromise(false); });
  });
}

function withStateDirectory(prefix, body) {
  return async () => {
    const stateDirectory = mkdtempSync(`/tmp/${prefix}-`);
    const previous = process.env.FRONTALIERE_GH_STATE_DIR;
    process.env.FRONTALIERE_GH_STATE_DIR = stateDirectory;
    const children = [];
    try {
      await body(stateDirectory, children);
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      if (previous === undefined) delete process.env.FRONTALIERE_GH_STATE_DIR;
      else process.env.FRONTALIERE_GH_STATE_DIR = previous;
      rmSync(stateDirectory, { recursive: true, force: true });
    }
  };
}

test('lo standby supervisionato si attiva solo con FRONTALIERE_GH_SUPERVISED=1', () => {
  assert.equal(supervisedStandbyEnabled({ FRONTALIERE_GH_SUPERVISED: '1' }), true);
  assert.equal(supervisedStandbyEnabled({ FRONTALIERE_GH_SUPERVISED: '' }), false);
  assert.equal(supervisedStandbyEnabled({}), false);
});

test('socketEndpointVerdict distingue endpoint presente, assente e sostituito', () => {
  const socketStat = (ino) => () => ({ ino, isSocket: () => true });
  assert.equal(socketEndpointVerdict('/x', 7, socketStat(7)), 'ok');
  assert.equal(socketEndpointVerdict('/x', 7, socketStat(8)), 'replaced');
  assert.equal(socketEndpointVerdict('/x', 7, () => ({ ino: 7, isSocket: () => false })), 'replaced');
  assert.equal(socketEndpointVerdict('/x', 7, () => {
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  }), 'missing');
  // A transient stat failure other than ENOENT must not take the daemon down.
  assert.equal(socketEndpointVerdict('/x', 7, () => {
    throw Object.assign(new Error('busy'), { code: 'EIO' });
  }), 'ok');
});

test('standbyForCoordinatorOwner attende e subentra una sola volta', async () => {
  let attempts = 0;
  const claimed = [];
  const lines = [];
  const standby = standbyForCoordinatorOwner({
    identity: 'unit',
    socket: '/nonexistent/unit.sock',
    lockPath: '/nonexistent/unit.sock.owner',
    pollMs: 10,
    claim: () => {
      attempts += 1;
      if (attempts === 2) throw new Error('transient');
      return attempts >= 4 ? { fd: -1, ownerId: 'lock' } : null;
    },
    onClaimed: (lock) => claimed.push(lock),
    log: (line) => lines.push(line),
    describeOwner: () => null,
  });
  await waitUntil(() => claimed.length === 1, 2_000, () => `attempts=${attempts}`);
  await sleep(50);
  assert.equal(claimed.length, 1);
  assert.equal(attempts, 4);
  assert.equal(standby.isWaiting(), false);
  assert.ok(lines.some((line) => line.includes('standby claim failed: transient')));
  assert.ok(lines.some((line) => line.includes('standby over')));
});

test('workflowSelectorMatchesRun riconosce il nome visualizzato di un run REST', () => {
  const run = { name: 'Deploy to GitHub Pages', path: '.github/workflows/deploy.yml', workflow_id: 42 };
  assert.equal(workflowSelectorMatchesRun(run, 'Deploy to GitHub Pages'), true);
  assert.equal(workflowSelectorMatchesRun(run, 'deploy.yml'), true);
  assert.equal(workflowSelectorMatchesRun(run, 'tests.yml'), false);
});

test('senza supervisione un secondo serve esce subito lasciando il socket al primo', withStateDirectory(
  'frontaliere-coordinator-unsupervised',
  async (stateDirectory, children) => {
    const identity = `unsupervised-${process.pid}`;
    const first = startServe(stateDirectory, identity);
    children.push(first);
    await waitUntil(() => pingOk(identity), 8_000, () => first.stderrText);
    const second = startServe(stateDirectory, identity);
    children.push(second);
    const exit = await Promise.race([second.exited, sleep(5_000).then(() => 'still-running')]);
    assert.deepEqual(exit, { code: 0, signal: null });
    assert.equal(ownerPid(stateDirectory, identity), first.pid);
    assert.equal(await pingOk(identity), true);
    first.kill('SIGTERM');
    await first.exited;
  },
));

test('il processo supervisionato resta in standby e subentra quando l owner termina', withStateDirectory(
  'frontaliere-coordinator-standby',
  async (stateDirectory, children) => {
    const identity = `standby-${process.pid}`;
    const external = startServe(stateDirectory, identity);
    children.push(external);
    await waitUntil(() => pingOk(identity), 8_000, () => external.stderrText);

    const supervised = startServe(stateDirectory, identity, { FRONTALIERE_GH_SUPERVISED: '1' });
    children.push(supervised);
    await waitUntil(
      () => supervised.stderrText.includes('standby;'),
      5_000,
      () => supervised.stderrText,
    );
    await sleep(2_500);
    assert.equal(supervised.exitCode, null, 'lo standby non deve uscire (niente respawn launchd)');
    assert.equal(ownerPid(stateDirectory, identity), external.pid);
    assert.match(supervised.stderrText, new RegExp(`owned by pid ${external.pid}`));

    external.kill('SIGTERM');
    await external.exited;
    await waitUntil(
      async () => ownerPid(stateDirectory, identity) === supervised.pid && await pingOk(identity),
      10_000,
      () => supervised.stderrText,
    );
    assert.match(supervised.stderrText, /standby over/);

    supervised.kill('SIGTERM');
    assert.deepEqual(await supervised.exited, { code: 0, signal: null });
    assert.equal(existsSync(join(stateDirectory, `github-coordinator-${identity}.sock`)), false);
  },
));

test('lo standby recupera il socket da una copia non supervisionata solo quando è inattiva', withStateDirectory(
  'frontaliere-coordinator-reclaim',
  async (stateDirectory, children) => {
    const identity = `reclaim-${process.pid}`;
    const manual = startServe(stateDirectory, identity, { FRONTALIERE_REAL_GH: '/bin/sleep' });
    children.push(manual);
    await waitUntil(() => pingOk(identity), 8_000, () => manual.stderrText);
    const owner = JSON.parse(readFileSync(join(stateDirectory, `github-coordinator-${identity}.sock.owner`), 'utf8'));
    assert.equal(owner.supervised, false);

    // Keep the manual copy busy: an exec on the fake gh sleeps 4 s.
    const busy = createConnection(join(stateDirectory, `github-coordinator-${identity}.sock`));
    busy.on('error', () => {});
    busy.on('connect', () => busy.write(`${JSON.stringify({ type: 'exec', args: ['4'], cwd: '/tmp' })}\n`));
    await waitUntil(async () => (await rawRequest(identity, { type: 'status', compact: true })).response.status.active > 0,
      5_000, () => manual.stderrText);

    const supervised = startServe(stateDirectory, identity, {
      FRONTALIERE_GH_SUPERVISED: '1',
      FRONTALIERE_GH_RECLAIM_GRACE_MS: '200',
    });
    children.push(supervised);
    await sleep(2_500);
    assert.equal(manual.exitCode, null, 'una copia occupata non va interrotta');
    assert.equal(ownerPid(stateDirectory, identity), manual.pid);

    assert.deepEqual(await Promise.race([manual.exited, sleep(15_000).then(() => 'still-running')]),
      { code: 0, signal: null });
    await waitUntil(
      async () => ownerPid(stateDirectory, identity) === supervised.pid && await pingOk(identity),
      10_000,
      () => supervised.stderrText,
    );
    assert.match(supervised.stderrText, new RegExp(`reclaims ${identity} socket from unsupervised pid ${manual.pid}`));
    const reclaimed = JSON.parse(readFileSync(join(stateDirectory, `github-coordinator-${identity}.sock.owner`), 'utf8'));
    assert.equal(reclaimed.supervised, true);
    busy.destroy();
    supervised.kill('SIGTERM');
    await supervised.exited;
  },
));

test('lo standby non recupera mai il socket da un owner supervisionato', withStateDirectory(
  'frontaliere-coordinator-no-reclaim',
  async (stateDirectory, children) => {
    const identity = `no-reclaim-${process.pid}`;
    const first = startServe(stateDirectory, identity, { FRONTALIERE_GH_SUPERVISED: '1' });
    children.push(first);
    await waitUntil(() => pingOk(identity), 8_000, () => first.stderrText);
    const second = startServe(stateDirectory, identity, {
      FRONTALIERE_GH_SUPERVISED: '1',
      FRONTALIERE_GH_RECLAIM_GRACE_MS: '0',
    });
    children.push(second);
    await waitUntil(() => second.stderrText.includes('standby;'), 5_000, () => second.stderrText);
    await sleep(4_500);
    assert.equal(first.exitCode, null);
    assert.equal(ownerPid(stateDirectory, identity), first.pid);
    assert.doesNotMatch(second.stderrText, /reclaims/);
    second.kill('SIGTERM');
    await second.exited;
    first.kill('SIGTERM');
    await first.exited;
  },
));

test('uno standby senza lock esce subito su SIGTERM', withStateDirectory(
  'frontaliere-coordinator-standby-term',
  async (stateDirectory, children) => {
    const identity = `standby-term-${process.pid}`;
    const external = startServe(stateDirectory, identity);
    children.push(external);
    await waitUntil(() => pingOk(identity), 8_000, () => external.stderrText);
    const supervised = startServe(stateDirectory, identity, { FRONTALIERE_GH_SUPERVISED: '1' });
    children.push(supervised);
    await waitUntil(() => supervised.stderrText.includes('standby;'), 5_000, () => supervised.stderrText);
    supervised.kill('SIGTERM');
    assert.deepEqual(await supervised.exited, { code: 0, signal: null });
    assert.equal(ownerPid(stateDirectory, identity), external.pid);
    assert.equal(await pingOk(identity), true);
    external.kill('SIGTERM');
    await external.exited;
  },
));

test('un endpoint rimosso o sostituito restituisce l identita a launchd senza toccare il file altrui', withStateDirectory(
  'frontaliere-coordinator-endpoint',
  async (stateDirectory, children) => {
    const identity = `endpoint-${process.pid}`;
    const socket = join(stateDirectory, `github-coordinator-${identity}.sock`);
    const child = startServe(stateDirectory, identity);
    children.push(child);
    await waitUntil(() => pingOk(identity), 8_000, () => child.stderrText);
    unlinkSync(socket);
    writeFileSync(socket, 'placeholder owned by someone else');
    const exit = await Promise.race([child.exited, sleep(12_000).then(() => 'still-running')]);
    assert.deepEqual(exit, { code: 1, signal: null }, child.stderrText);
    assert.match(child.stderrText, /socket_endpoint_lost/);
    assert.equal(readFileSync(socket, 'utf8'), 'placeholder owned by someone else');
    assert.equal(existsSync(`${socket}.owner`), false);
    await waitForCoordinatorStop(identity, 1_000);
  },
));

test('github-coordinator-release riscrive i plist verso la release corrente in dry-run', () => {
  const sandbox = mkdtempSync('/tmp/frontaliere-coordinator-release-');
  try {
    const releaseRoot = join(sandbox, 'release-root');
    const agents = join(sandbox, 'LaunchAgents');
    mkdirSync(join(releaseRoot, 'releases', 'abc123', 'bin'), { recursive: true });
    mkdirSync(agents, { recursive: true });
    symlinkSync('releases/abc123', join(releaseRoot, 'current'));
    const label = 'ch.frontaliere.github-coordinator-default';
    const workspace = spawnSync('git', ['-C', ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
    }).stdout.trim().replace(/\/\.git$/, '');
    const plistJson = join(sandbox, 'input.json');
    writeFileSync(plistJson, JSON.stringify({
      Label: label,
      ProgramArguments: [`${workspace}/bin/github-coordinator-launcher`, 'serve', '--identity', 'default'],
      EnvironmentVariables: { HOME: '/Users/example', PATH: '/usr/bin:/bin' },
      KeepAlive: true,
      ThrottleInterval: 10,
    }));
    const convert = spawnSync('plutil', ['-convert', 'xml1', '-o', join(agents, `${label}.plist`), plistJson]);
    if (convert.status !== 0) {
      // plutil is macOS-only; the launchd migration is too.
      return;
    }
    const result = spawnSync(join(ROOT, 'bin', 'github-coordinator-release'), [
      'migrate-launchd', '--dry-run', '--label', label,
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FRONTALIERE_GH_RELEASE_ROOT: releaseRoot,
        FRONTALIERE_LAUNCH_AGENTS_DIR: agents,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`\\+\\s*<string>${releaseRoot}/current/bin/github-coordinator-launcher</string>`));
    assert.match(result.stdout, /\+\s*<key>FRONTALIERE_GH_SUPERVISED<\/key>/);
    assert.match(result.stdout, /\+\s*<key>WORKSPACE<\/key>/);
    // Background clamps the control plane to priority 4: never render it.
    assert.match(result.stdout, /\+\s*<key>ProcessType<\/key>\s*\n\+\s*<string>Interactive<\/string>/);
    assert.doesNotMatch(result.stdout, /\+\s*<string>Background<\/string>/);
    // Dry-run never touches the installed plist.
    const installed = spawnSync('plutil', ['-extract', 'ProgramArguments.0', 'raw', '-o', '-', join(agents, `${label}.plist`)], {
      encoding: 'utf8',
    }).stdout.trim();
    assert.equal(installed, `${workspace}/bin/github-coordinator-launcher`);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('una release installata include config/ e il routing la legge', () => {
  const releaseRoot = mkdtempSync('/tmp/frontaliere-coordinator-release-install-');
  try {
    const sha = spawnSync('git', ['-C', ROOT, 'rev-parse', 'origin/main'], { encoding: 'utf8' }).stdout.trim();
    const install = spawnSync(join(ROOT, 'bin', 'github-coordinator-release'), ['install', '--ref', sha], {
      encoding: 'utf8',
      env: { ...process.env, FRONTALIERE_GH_RELEASE_ROOT: releaseRoot },
    });
    assert.equal(install.status, 0, install.stderr);
    const release = join(releaseRoot, 'releases', sha);
    assert.ok(existsSync(join(release, 'config', 'github-event-routing.json')));
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const { loadEventRouting } = await import(${JSON.stringify(join(release, 'bin', 'github-event-routing.mjs'))});
      process.stdout.write(String(loadEventRouting().routes.size));
    `], { encoding: 'utf8' });
    assert.equal(probe.status, 0, probe.stderr);
    assert.ok(Number(probe.stdout.trim()) > 0);
  } finally {
    spawnSync('chmod', ['-R', 'u+w', releaseRoot]);
    rmSync(releaseRoot, { recursive: true, force: true });
  }
});

test('unsubscribe con agentId stacca solo quell agente da una subscription condivisa', () => {
  const directory = mkdtempSync('/tmp/frontaliere-broker-unsubscribe-');
  try {
    const broker = new GitHubEventBroker({ stateFile: join(directory, 'events.json'), webhookSecret: 'secret' });
    const spec = { repo: 'owner/repo', resource: 'pull_request', number: 7, waitFor: ['merged'], shared: true };
    const first = broker.subscribe({ ...spec, agentId: 'agent-a' });
    const joined = broker.subscribe({ ...spec, agentId: 'agent-b' });
    assert.equal(joined.id, first.id);
    assert.equal(joined.sharedJoin, true);

    const detached = broker.unsubscribe(first.id, { agentId: 'agent-b' });
    assert.equal(detached.removed, false);
    assert.equal(detached.detached, true);
    assert.ok(broker.getSubscriptionRecord(first.id), 'la subscription resta per agent-a');

    const last = broker.unsubscribe(first.id, { agentId: 'agent-a' });
    assert.equal(last.removed, true);
    assert.equal(broker.getSubscriptionRecord(first.id), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('il broker del worker di load non riscrive lo stato migrato', () => {
  const directory = mkdtempSync('/tmp/frontaliere-broker-loader-');
  try {
    const stateFile = join(directory, 'events.json');
    const seed = new GitHubEventBroker({ stateFile, webhookSecret: 'secret' });
    seed.subscribe({ repo: 'owner/repo', resource: 'pull_request', number: 1, waitFor: ['merged'], agentId: 'a' });
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    state.migratedLegacyFiles = ['/legacy/github-events-test.json'];
    writeFileSync(stateFile, `${JSON.stringify(state)}\n`);
    const before = statSync(stateFile).mtimeMs;
    const bytes = readFileSync(stateFile, 'utf8');
    const loaded = new GitHubEventBroker({
      stateFile,
      webhookSecret: null,
      canPersist: () => false,
      deferMigrationPersist: true,
    });
    assert.equal(loaded.state.subscriptions.length, 1);
    assert.equal(statSync(stateFile).mtimeMs, before);
    assert.equal(readFileSync(stateFile, 'utf8'), bytes);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function rawRequest(identity, request, timeoutMs = 5_000) {
  const socket = join(process.env.FRONTALIERE_GH_STATE_DIR, `github-coordinator-${identity}.sock`);
  return new Promise((resolvePromise, rejectPromise) => {
    const started = Date.now();
    const connection = createConnection(socket);
    let buffer = '';
    const timer = setTimeout(() => {
      connection.destroy();
      rejectPromise(new Error(`timeout ${request.type}`));
    }, timeoutMs);
    connection.on('connect', () => connection.write(`${JSON.stringify(request)}\n`));
    connection.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      clearTimeout(timer);
      connection.end();
      const line = buffer.slice(0, buffer.indexOf('\n'));
      resolvePromise({ response: JSON.parse(line), bytes: line.length, ms: Date.now() - started });
    });
    connection.on('error', (error) => { clearTimeout(timer); rejectPromise(error); });
  });
}

test('la barriera di readiness degli eventi risponde con lo status compatto', withStateDirectory(
  'frontaliere-coordinator-readiness',
  async (stateDirectory, children) => {
    const identity = `readiness-${process.pid}`;
    const child = startServe(stateDirectory, identity);
    children.push(child);
    await waitUntil(() => pingOk(identity), 8_000, () => child.stderrText);
    const barrier = await rawRequest(identity, { type: 'status', compact: true, waitForEventBroker: true });
    assert.equal(barrier.response.ok, true);
    assert.equal(barrier.response.status.events.webhookSecretConfigured, true);
    assert.equal(barrier.response.status.events.loading, false);
    assert.equal(barrier.response.status.events.subscriptions, undefined);
    const full = await rawRequest(identity, { type: 'status' });
    assert.ok(Array.isArray(full.response.status.events.subscriptions), 'lo status completo resta disponibile');
    child.kill('SIGTERM');
    await child.exited;
  },
));

// Replay of the production backlog: set FRONTALIERE_GH_REPLAY_STATE to a copy
// of github-events-<identity>.json. Skipped when the snapshot is absent.
test('replay: un backlog di produzione non blocca ping e non perde stato', {
  skip: !process.env.FRONTALIERE_GH_REPLAY_STATE,
}, withStateDirectory('frontaliere-coordinator-replay', async (stateDirectory, children) => {
  const identity = `replay-${process.pid}`;
  const stateFile = join(stateDirectory, `github-events-${identity}.json`);
  writeFileSync(stateFile, readFileSync(process.env.FRONTALIERE_GH_REPLAY_STATE));
  const original = JSON.parse(readFileSync(stateFile, 'utf8'));
  const pendingOf = (state) => state.subscriptions.reduce((sum, item) => sum + (item.pending?.length || 0), 0);
  const child = startServe(stateDirectory, identity);
  children.push(child);
  const pings = [];
  const deadline = Date.now() + 20_000;
  let ready = null;
  while (Date.now() < deadline && !ready) {
    try {
      const ping = await rawRequest(identity, { type: 'ping', compact: true }, 3_000);
      pings.push(ping.ms);
      if (ping.response.status.events.loading === false) {
        ready = await rawRequest(identity, { type: 'status', compact: true, waitForEventBroker: true }, 3_000);
      }
    } catch {
      await sleep(20);
    }
  }
  assert.ok(ready, `broker mai pronto: ${child.stderrText}`);
  assert.ok(Math.max(...pings) < 1_000, `ping lenti durante il load: ${pings.join(',')}`);
  assert.ok(ready.bytes < 8_192, `barriera troppo grande: ${ready.bytes} byte`);
  child.kill('SIGTERM');
  assert.deepEqual(await child.exited, { code: 0, signal: null });
  const after = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(after.subscriptions.length, original.subscriptions.length);
  assert.equal(pendingOf(after), pendingOf(original));
  console.log(`replay: ${original.subscriptions.length} subscription, ${pendingOf(original)} pending, `
    + `ping max ${Math.max(...pings)} ms su ${pings.length}, barriera ${ready.bytes} B in ${ready.ms} ms`);
}));

test('github-coordinator-release attende un coordinator inattivo prima di fermarlo', withStateDirectory(
  'frontaliere-coordinator-idle',
  async (stateDirectory, children) => {
    const identity = `idle-${process.pid}`;
    // The fake gh sleeps: an exec request keeps the coordinator busy.
    const child = startServe(stateDirectory, identity, { FRONTALIERE_REAL_GH: '/bin/sleep' });
    children.push(child);
    await waitUntil(() => pingOk(identity), 8_000, () => child.stderrText);
    const runRelease = (env) => new Promise((resolvePromise) => {
      const release = spawn(join(ROOT, 'bin', 'github-coordinator-release'), ['wait-idle', '--identity', identity], {
        env: { ...process.env, FRONTALIERE_GH_STATE_DIR: stateDirectory, ...env },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      release.stderr.on('data', (chunk) => { stderr += chunk; });
      release.on('exit', (code) => resolvePromise({ code, stderr }));
    });

    assert.equal((await runRelease({})).code, 0, 'un coordinator inattivo non fa attendere');

    const busy = createConnection(join(stateDirectory, `github-coordinator-${identity}.sock`));
    busy.on('error', () => {});
    busy.on('connect', () => busy.write(`${JSON.stringify({ type: 'exec', args: ['4'], cwd: '/tmp' })}\n`));
    await waitUntil(async () => {
      const status = await rawRequest(identity, { type: 'status', compact: true });
      return status.response.status.active > 0 || status.response.status.queueLength > 0;
    }, 5_000, () => child.stderrText);

    const impatient = await runRelease({ IDLE_TIMEOUT_S: '1' });
    assert.notEqual(impatient.code, 0);
    assert.match(impatient.stderr, /mai inattivo/);

    const patient = await runRelease({ IDLE_TIMEOUT_S: '30' });
    assert.equal(patient.code, 0, patient.stderr);
    assert.match(patient.stderr, /attendo che si svuotino/);
    busy.destroy();
    child.kill('SIGTERM');
    await child.exited;
  },
));

// --- host-aware identities: health and release consider the corpus coordinator
// --- only where its launchd plist is installed.

test('health: senza plist corpus l identita di default e solo default', () => {
  const seen = [];
  const identities = defaultIdentities({
    env: {},
    home: '/Users/example',
    exists: (path) => { seen.push(path); return false; },
  });
  assert.deepEqual(identities, ['default']);
  assert.deepEqual(seen, [
    `/Users/example/Library/LaunchAgents/ch.frontaliere.github-coordinator-${CORPUS_COORDINATOR_IDENTITY}.plist`,
  ]);
});

test('health: con il plist corpus presente entrambe le identita sono controllate', () => {
  assert.deepEqual(
    defaultIdentities({ env: {}, home: '/Users/example', exists: () => true }),
    ['default', CORPUS_COORDINATOR_IDENTITY],
  );
});

test('health: FRONTALIERE_LAUNCH_AGENTS_DIR sposta la directory cercata', () => {
  const env = { FRONTALIERE_LAUNCH_AGENTS_DIR: '/tmp/agenti-di-prova' };
  assert.equal(launchAgentsDirectory({ env, home: '/Users/example' }), '/tmp/agenti-di-prova');
  const seen = [];
  defaultIdentities({ env, home: '/Users/example', exists: (path) => { seen.push(path); return false; } });
  assert.match(seen[0], /^\/tmp\/agenti-di-prova\/ch\.frontaliere\.github-coordinator-/);
});

test('health: plist corpus assente non produce launchd_not_running, presente e fermo si', () => {
  const stopped = { supported: true, state: 'not_loaded' };
  // Absent plist: the identity is never checked, so no finding can exist for it.
  const absent = defaultIdentities({ env: {}, exists: () => false })
    .flatMap((identity) => launchdHealthFindings(identity, identity === 'default'
      ? { supported: true, state: 'running' }
      : stopped, { processHealthy: true }).alerts);
  assert.deepEqual(absent, []);
  // Present plist with the service down: alert as before.
  const present = defaultIdentities({ env: {}, exists: () => true })
    .flatMap((identity) => launchdHealthFindings(identity, identity === 'default'
      ? { supported: true, state: 'running' }
      : stopped).alerts);
  assert.equal(present.length, 1);
  assert.equal(present[0].code, 'launchd_not_running');
  assert.match(present[0].message, new RegExp(`^${CORPUS_COORDINATOR_IDENTITY}: launchd state is not_loaded`));
});

function runHealthCli(sandbox, agentsDirectory) {
  const home = join(sandbox, 'home');
  mkdirSync(home, { recursive: true });
  const result = spawnSync(process.execPath, [join(ROOT, 'bin', 'github-coordinator-health.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      HOME: home,
      FRONTALIERE_GH_STATE_DIR: join(sandbox, 'state'),
      FRONTALIERE_LAUNCH_AGENTS_DIR: agentsDirectory,
    },
  });
  return JSON.parse(result.stdout).identities.map((entry) => entry.identity);
}

test('health CLI: la lista delle identita segue il plist corpus nella directory dei launch agent', () => {
  const sandbox = mkdtempSync('/tmp/frontaliere-health-identities-');
  try {
    mkdirSync(join(sandbox, 'state'), { recursive: true });
    const agents = join(sandbox, 'LaunchAgents');
    mkdirSync(agents, { recursive: true });
    assert.deepEqual(runHealthCli(sandbox, agents), ['default']);
    writeFileSync(join(agents, `ch.frontaliere.github-coordinator-${CORPUS_COORDINATOR_IDENTITY}.plist`), '');
    assert.deepEqual(runHealthCli(sandbox, agents), ['default', CORPUS_COORDINATOR_IDENTITY]);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('release: label senza plist sono saltate con una nota, senza kickstart ne errore', () => {
  const sandbox = mkdtempSync('/tmp/frontaliere-coordinator-release-skip-');
  try {
    const agents = join(sandbox, 'LaunchAgents');
    mkdirSync(agents, { recursive: true });
    const env = {
      ...process.env,
      FRONTALIERE_GH_RELEASE_ROOT: join(sandbox, 'release-root'),
      FRONTALIERE_GH_STATE_DIR: join(sandbox, 'state'),
      FRONTALIERE_LAUNCH_AGENTS_DIR: agents,
    };
    const corpusLabel = `ch.frontaliere.github-coordinator-${CORPUS_COORDINATOR_IDENTITY}`;
    // Empty agents directory: restart has nothing to restart and must not call launchctl.
    const restart = spawnSync(join(ROOT, 'bin', 'github-coordinator-release'), ['restart'], { encoding: 'utf8', env });
    assert.equal(restart.status, 0, restart.stderr);
    assert.doesNotMatch(restart.stderr, /kickstart|bootstrap/);
    assert.match(restart.stderr, new RegExp(`${corpusLabel}: plist assente .*salto`));
    const status = spawnSync(join(ROOT, 'bin', 'github-coordinator-release'), ['status'], { encoding: 'utf8', env });
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stderr, new RegExp(`${corpusLabel}: plist assente .*salto`));
    assert.doesNotMatch(status.stdout, new RegExp(`^${corpusLabel} pid=`, 'm'));
    assert.doesNotMatch(status.stdout, /^owner /m);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('release: il loop owner di status elenca solo le identita con plist', () => {
  const sandbox = mkdtempSync('/tmp/frontaliere-coordinator-release-owner-');
  try {
    const agents = join(sandbox, 'LaunchAgents');
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, 'ch.frontaliere.github-coordinator-default.plist'), '');
    const status = spawnSync(join(ROOT, 'bin', 'github-coordinator-release'), ['status'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FRONTALIERE_GH_RELEASE_ROOT: join(sandbox, 'release-root'),
        FRONTALIERE_GH_STATE_DIR: join(sandbox, 'state'),
        FRONTALIERE_LAUNCH_AGENTS_DIR: agents,
      },
    });
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /^owner default: pid=/m);
    assert.doesNotMatch(status.stdout, new RegExp(`^owner ${CORPUS_COORDINATOR_IDENTITY}:`, 'm'));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('release: migrate-launchd senza --label salta i plist assenti invece di fallire', () => {
  const sandbox = mkdtempSync('/tmp/frontaliere-coordinator-release-migrate-');
  try {
    const releaseRoot = join(sandbox, 'release-root');
    const agents = join(sandbox, 'LaunchAgents');
    mkdirSync(join(releaseRoot, 'releases', 'abc123', 'bin'), { recursive: true });
    mkdirSync(agents, { recursive: true });
    symlinkSync('releases/abc123', join(releaseRoot, 'current'));
    const label = 'ch.frontaliere.github-coordinator-default';
    const workspace = spawnSync('git', ['-C', ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
    }).stdout.trim().replace(/\/\.git$/, '');
    const plistJson = join(sandbox, 'input.json');
    writeFileSync(plistJson, JSON.stringify({
      Label: label,
      ProgramArguments: [`${workspace}/bin/github-coordinator-launcher`, 'serve', '--identity', 'default'],
      EnvironmentVariables: { PATH: '/usr/bin:/bin' },
    }));
    const convert = spawnSync('plutil', ['-convert', 'xml1', '-o', join(agents, `${label}.plist`), plistJson]);
    if (convert.status !== 0) return; // plutil is macOS-only, like the migration.
    const result = spawnSync(join(ROOT, 'bin', 'github-coordinator-release'), ['migrate-launchd', '--dry-run'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FRONTALIERE_GH_RELEASE_ROOT: releaseRoot,
        FRONTALIERE_LAUNCH_AGENTS_DIR: agents,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`${CORPUS_COORDINATOR_IDENTITY}: plist assente`));
    assert.match(result.stdout, new RegExp(`== ${label}`));
    assert.doesNotMatch(result.stdout, new RegExp(`== .*${CORPUS_COORDINATOR_IDENTITY}`));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
