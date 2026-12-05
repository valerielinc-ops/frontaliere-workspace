import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [entry, ...args] = process.argv.slice(2);

const identityPath = new URL('../config/corpus-identity.json', import.meta.url);

try {
  const workspace = process.env.WORKSPACE || fileURLToPath(new URL('..', import.meta.url));
  const tokenHelper = resolve(workspace,
    'frontaliere-articles/generator/scripts/lib/google-service-account-token.mjs');
  const { getServiceAccountAccessToken } = await import(pathToFileURL(tokenHelper));
  const credentialPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    resolve(homedir(), '.config/frontaliere/sa-frontaliere-ticino.json');
  const { patRemoteConfig } = JSON.parse(readFileSync(identityPath, 'utf8'));
  const credentials = JSON.parse(readFileSync(credentialPath, 'utf8'));
  if (!credentials.project_id) throw new Error('Missing Firebase project ID');
  const project = 'projects/' + encodeURIComponent(credentials.project_id);
  const endpoint = new URL('https://firebaseremoteconfig.googleapis.com/v1/' +
    project + '/namespaces/' + encodeURIComponent(patRemoteConfig.namespace) + '/remoteConfig');
  endpoint.searchParams.set('project', project);
  const accessToken = await getServiceAccountAccessToken(
    credentials, 'https://www.googleapis.com/auth/firebase.remoteconfig');
  const response = await fetch(endpoint, {
    headers: { Authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    console.error('github-coordinator: server Remote Config returned HTTP', response.status);
    process.exit(1);
  }
  const template = await response.json();
  const key = patRemoteConfig.key;
  const parameters = [template, ...Object.values(template.parameterGroups || {})];
  const parameter = parameters.find((group) => Object.hasOwn(group.parameters || {}, key));
  const token = parameter?.parameters[key].defaultValue?.value;
  if (typeof token !== 'string' || !token.trim()) {
    console.error('github-coordinator: server Remote Config PAT missing');
    process.exit(1);
  }

  process.env.FRONTALIERE_GH_TOKEN = token;
  process.argv = [process.execPath, entry, ...args];
  await import(pathToFileURL(entry));
} catch {
  console.error('github-coordinator: unable to initialize server Remote Config authentication');
  process.exitCode = 1;
}
