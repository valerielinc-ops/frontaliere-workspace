// Unico punto della root da cui gli strumenti leggono l'identita' del corpus
// (owner, repo, PAT). Se l'account cambia si modifica solo
// config/corpus-identity.json, nello stesso schema del sito
// (scripts/lib/corpus-identity.json). Il repo Reddit/Devvit vive sotto lo
// stesso owner.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CORPUS_IDENTITY_PATH = resolve(HERE, '..', 'config', 'corpus-identity.json');
export const DEVVIT_REPO = 'frontaliere-reddit-devvit';

export function readCorpusIdentity(path = CORPUS_IDENTITY_PATH) {
  const identity = JSON.parse(readFileSync(path, 'utf8'));
  for (const field of ['owner', 'repo', 'fullName']) {
    if (typeof identity[field] !== 'string' || !identity[field]) {
      throw new Error(`corpus-identity: campo mancante: ${field}`);
    }
  }
  if (identity.fullName !== `${identity.owner}/${identity.repo}`) {
    throw new Error('corpus-identity: fullName non coincide con owner/repo');
  }
  return Object.freeze(identity);
}

const identity = readCorpusIdentity();

export const CORPUS_OWNER = identity.owner;
export const CORPUS_REPO = identity.repo;
export const CORPUS_FULL_NAME = identity.fullName;
export const DEVVIT_FULL_NAME = `${identity.owner}/${DEVVIT_REPO}`;
// Nome dell'identita' del coordinatore GitHub dell'owner del corpus (launchd
// ch.frontaliere.github-coordinator-<owner>, PAT dal namespace firebase-server).
export const CORPUS_COORDINATOR_IDENTITY = identity.owner;
export default identity;
