#!/usr/bin/env node

/**
 * PreToolUse(Bash) guard: niente bypass degli hook git e niente `git stash`
 * non etichettato.
 *
 * Il 2026-11-28 agenti delegati hanno committato con `core.hooksPath=/dev/null`
 * e usato `git stash`/`pop` in worktree che condividono la stessa pila di
 * stash (un merge perso).  Qui si blocca a monte.
 *
 * A differenza di shell-command-scanner (che maschera il testo tra virgolette)
 * serve un tokenizer che rispetti le virgolette: `-c "core.hooksPath=..."` e'
 * codice, `-m "parla di --no-verify"` e' testo.  Riconosce separatori, subshell,
 * `$( )`, backtick, heredoc (corpo saltato), `sh|bash|zsh -c`, `eval`, prefissi
 * `env`/`command`/`exec`/`nohup`/`time`/`xargs` e assegnazioni di ambiente.
 * Errore interno o input non valido: fail-open come le altre policy.
 */

import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_DEPTH = 4;
const OPERATORS = new Set([';', '&', '|', '\n', '(', ')']);
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'case', 'esac', '!', '{', '}', 'time']);
const ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)\+?=([\s\S]*)$/;
const HOOKSPATH_RE = /core\.hookspath/i;

/** Un word e' {text, plain}: `plain` = nessuna virgoletta/escape (puo' essere una redirezione). */
function parseCommands(source, depth = 0) {
  const commands = [];
  if (depth > MAX_DEPTH) return commands;
  const src = String(source ?? '');
  let words = [];
  let text = '';
  let plain = true;
  let inWord = false;
  let atWordStart = true;
  const pendingHeredocs = [];

  const pushWord = () => {
    if (inWord) words.push({ text, plain });
    text = '';
    plain = true;
    inWord = false;
  };
  const endCommand = () => {
    pushWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const add = (chunk, isPlain) => {
    text += chunk;
    inWord = true;
    if (!isPlain) plain = false;
  };

  /** Testo interno di `$( ... )` a partire dopo la `(`; ritorna [inner, indice dopo la `)`]. */
  const readParen = (from) => {
    let level = 1;
    let q = null;
    let i = from;
    for (; i < src.length; i += 1) {
      const c = src[i];
      if (q) {
        if (q === '"' && c === '\\') i += 1;
        else if (c === q) q = null;
        continue;
      }
      if (c === '\\') i += 1;
      else if (c === "'" || c === '"') q = c;
      else if (c === '(') level += 1;
      else if (c === ')') {
        level -= 1;
        if (level === 0) return [src.slice(from, i), i + 1];
      }
    }
    return [src.slice(from), src.length];
  };
  const readBacktick = (from) => {
    let i = from;
    for (; i < src.length; i += 1) {
      if (src[i] === '\\') i += 1;
      else if (src[i] === '`') return [src.slice(from, i), i + 1];
    }
    return [src.slice(from), src.length];
  };
  const recurse = (inner) => {
    for (const c of parseCommands(inner, depth + 1)) commands.push(c);
  };

  let i = 0;
  while (i < src.length) {
    const c = src[i];

    // Heredoc: dopo il newline il corpo si salta fino al delimitatore.
    if (c === '\n' && pendingHeredocs.length) {
      endCommand();
      i += 1;
      for (const { delimiter, stripTabs } of pendingHeredocs.splice(0)) {
        while (i < src.length) {
          const end = src.indexOf('\n', i);
          const line = src.slice(i, end === -1 ? src.length : end);
          i = end === -1 ? src.length : end + 1;
          if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
        }
      }
      atWordStart = true;
      continue;
    }

    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue; }
      if (i + 1 < src.length) add(src[i + 1], false);
      i += 2;
      atWordStart = false;
      continue;
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      add(src.slice(i + 1, end === -1 ? src.length : end), false);
      inWord = true;
      i = end === -1 ? src.length : end + 1;
      atWordStart = false;
      continue;
    }
    if (c === '"') {
      inWord = true;
      plain = false;
      i += 1;
      while (i < src.length && src[i] !== '"') {
        const d = src[i];
        if (d === '\\' && i + 1 < src.length) {
          if (src[i + 1] === '\n') { i += 2; continue; }
          text += ['"', '\\', '$', '`'].includes(src[i + 1]) ? src[i + 1] : d + src[i + 1];
          i += 2;
        } else if (d === '$' && src[i + 1] === '(') {
          const [inner, next] = readParen(i + 2);
          recurse(inner);
          text += '$()';
          i = next;
        } else if (d === '`') {
          const [inner, next] = readBacktick(i + 1);
          recurse(inner);
          text += '``';
          i = next;
        } else {
          text += d;
          i += 1;
        }
      }
      i += 1;
      atWordStart = false;
      continue;
    }
    if (c === '$' && src[i + 1] === '(') {
      const [inner, next] = readParen(i + 2);
      recurse(inner);
      add('$()', false);
      i = next;
      atWordStart = false;
      continue;
    }
    if (c === '$' && src[i + 1] === '{') {
      const end = src.indexOf('}', i);
      add(src.slice(i, end === -1 ? src.length : end + 1), false);
      i = end === -1 ? src.length : end + 1;
      atWordStart = false;
      continue;
    }
    if (c === '`') {
      const [inner, next] = readBacktick(i + 1);
      recurse(inner);
      add('``', false);
      i = next;
      atWordStart = false;
      continue;
    }
    if (c === '#' && atWordStart && !inWord) {
      const end = src.indexOf('\n', i);
      i = end === -1 ? src.length : end;
      continue;
    }
    if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      const m = src.slice(i).match(/^<<(-?)[ \t]*(?:(['"])(.*?)\2|([^\s;&|()<>]+))/);
      if (m) {
        pendingHeredocs.push({ delimiter: m[3] ?? m[4], stripTabs: m[1] === '-' });
        i += m[0].length;
        atWordStart = false;
        continue;
      }
    }
    // `2>&1`, `>&2`, `&>file`: la `&` fa parte della redirezione, non separa.
    if (c === '&' && (src[i - 1] === '>' || src[i - 1] === '<' || src[i + 1] === '>')) {
      add(c, true);
      i += 1;
      continue;
    }
    if (OPERATORS.has(c)) {
      endCommand();
      i += 1;
      atWordStart = true;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      pushWord();
      i += 1;
      atWordStart = true;
      continue;
    }
    add(c, true);
    i += 1;
    atWordStart = false;
  }
  endCommand();
  return commands;
}

const REDIRECT_RE = /^(?:\d*|&)(?:>>?|<>|<&|>&|>\||<)/;

/** Toglie le redirezioni non quotate (e il loro bersaglio quando e' un word a parte). */
function stripRedirections(words) {
  const out = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (w.plain && REDIRECT_RE.test(w.text)) {
      if (/^(?:\d*|&)(?:>>?|<>|<&|>&|>\||<)$/.test(w.text)) i += 1;
      continue;
    }
    out.push(w);
  }
  return out;
}

const basename = (p) => String(p).replace(/\/+$/, '').split('/').pop();

function deny(rule, message) {
  return { rule, message };
}

const HOOKS_HOW = 'Non aggirare gli hook: se un hook fallisce, correggi la causa. Per ripristinare il default usa `git config --unset core.hooksPath`.';

function envAssignmentViolation(name, value, nextIsGit) {
  if (/^GIT_CONFIG_KEY_\d+$/i.test(name) && HOOKSPATH_RE.test(value)) {
    return deny('hooks-env', `Bypass degli hook bloccato (${name} nomina core.hooksPath). ${HOOKS_HOW}`);
  }
  if (/^GIT_CONFIG_PARAMETERS$/i.test(name) && HOOKSPATH_RE.test(value)) {
    return deny('hooks-env', `Bypass degli hook bloccato (GIT_CONFIG_PARAMETERS nomina core.hooksPath). ${HOOKS_HOW}`);
  }
  if (name === 'HUSKY' && value === '0' && nextIsGit) {
    return deny('husky', `Bypass degli hook bloccato (HUSKY=0 davanti a git). ${HOOKS_HOW}`);
  }
  return null;
}

// ---------------------------------------------------------------- git

const GLOBAL_WITH_VALUE = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--attr-source']);
const GLOBAL_NO_VALUE = new Set(['-p', '-P', '--paginate', '--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--no-advice', '--html-path', '--man-path', '--info-path', '--version', '--help', '-h', '-v']);

const HOOK_SUBCOMMANDS = new Set(['commit', 'push', 'merge', 'am', 'rebase', 'cherry-pick']);
const VALUE_OPTIONS = new Set([
  '-m', '-F', '-C', '-c', '-t', '-s', '-X', '-x', '-o', '-S',
  '--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date',
  '--cleanup', '--trailer', '--exec', '--strategy', '--strategy-option', '--push-option', '--repo',
  '--onto', '--gpg-sign', '--fixup', '--squash', '--reset-author',
]);
// Opzioni corte di `commit` che consumano il resto del cluster (valore attaccato).
const COMMIT_CLUSTER_VALUE = new Set(['m', 'F', 'C', 'c', 't', 'S', 'u']);

const NO_VERIFY_RE = /^--no-ve(?:r(?:i(?:fy?)?)?)?(?:=.*)?$/;

function findNoVerify(sub, args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') return false;
    if (NO_VERIFY_RE.test(a)) return true;
    if (a.startsWith('--')) {
      if (VALUE_OPTIONS.has(a)) i += 1;
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      // `-n` salta gli hook solo in commit e am (push: dry-run; merge/rebase: no-stat).
      if (sub === 'commit' || sub === 'am') {
        for (let k = 1; k < a.length; k += 1) {
          const letter = a[k];
          if (letter === 'n') return true;
          if (sub === 'commit' && COMMIT_CLUSTER_VALUE.has(letter)) {
            if (k === a.length - 1 && 'mFCct'.includes(letter)) i += 1;
            break;
          }
        }
      } else if (VALUE_OPTIONS.has(a)) {
        i += 1;
      }
    }
  }
  return false;
}

const CONFIG_OPTS_WITH_VALUE = new Set(['-f', '--file', '--blob', '--type', '-t', '--default', '--comment']);
const CONFIG_READ_OR_UNSET = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', '--unset', '--unset-all', '--remove-section', '--rename-section', '--edit', '-e']);

function configWritesHooksPath(args) {
  const positionals = [];
  let readOrUnset = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') { positionals.push(...args.slice(i + 1)); break; }
    if (CONFIG_READ_OR_UNSET.has(a)) { readOrUnset = true; continue; }
    if (CONFIG_OPTS_WITH_VALUE.has(a)) { i += 1; continue; }
    if (a.startsWith('-') && a.length > 1) continue;
    positionals.push(a);
  }
  if (readOrUnset) return false;
  let rest = positionals;
  if (rest[0] === 'get' || rest[0] === 'unset' || rest[0] === 'list' || rest[0] === 'edit') return false;
  if (rest[0] === 'set') rest = rest.slice(1);
  return rest.length >= 2 && HOOKSPATH_RE.test(rest[0]) && /^core\.hookspath$/i.test(rest[0]);
}

const STASH_DENY_HINT = 'Usa un worktree dedicato e un commit WIP (`git commit -m "wip: ..."`), oppure `git diff > file` fuori dal repo; la pila di stash e\' condivisa tra worktree.';
const STASH_REF_RE = /^(?:refs\/)?stash(?:@\{[^}]*\})?$/;
const STASH_N_RE = /^stash@\{\d+\}$/;

function stashViolation(args) {
  const first = args[0];
  const implicitPush = first === undefined || first.startsWith('-');
  const sub = implicitPush ? 'push' : first;
  const rest = implicitPush ? args : args.slice(1);
  const positionals = rest.filter((a) => !a.startsWith('-'));
  switch (sub) {
    case 'list': case 'show': case 'create': case 'store': case 'branch':
      return null;
    case 'save': case 'pop': case 'clear':
      return deny('stash', `\`git stash ${sub}\` bloccato: tocca la pila condivisa tra worktree. ${STASH_DENY_HINT}`);
    case 'drop':
      return STASH_N_RE.test(positionals[0] || '') ? null
        : deny('stash', '`git stash drop` senza `stash@{n}` esplicito bloccato: scarta lo stash in cima, che puo\' essere di un altro agente. Indica `stash@{n}` dopo averlo verificato con `git stash list`.');
    case 'apply':
      return positionals.length > 0 && !STASH_REF_RE.test(positionals[0]) ? null
        : deny('stash', '`git stash apply` senza SHA bloccato: applica la cima della pila condivisa. Usa `git stash apply <sha>` con lo SHA del tuo stash (`git stash create`).');
    case 'push': {
      for (let i = 0; i < rest.length; i += 1) {
        const a = rest[i];
        if (a === '--') break;
        if (a === '--message' || a.startsWith('--message=')) return null;
        if (a.startsWith('--')) continue;
        if (a.startsWith('-') && a.length > 1 && a.slice(1).includes('m')) return null;
      }
      return deny('stash', `\`git stash\` senza messaggio bloccato: serve \`git stash push -m "<tag-agente>"\`, altrimenti non si distingue il tuo stash. ${STASH_DENY_HINT}`);
    }
    default:
      return null;
  }
}

function analyzeGit(args, env) {
  // opzioni globali
  let i = 0;
  for (; i < args.length; i += 1) {
    const a = args[i];
    if (a === '-c' || (a.startsWith('-c') && a.length > 2 && !a.startsWith('--'))) {
      const kv = a === '-c' ? String(args[i + 1] ?? '') : a.slice(2);
      if (a === '-c') i += 1;
      if (/^core\.hookspath(?:=|$)/i.test(kv)) return deny('hooks-config', `Bypass degli hook bloccato (git -c core.hooksPath). ${HOOKS_HOW}`);
      continue;
    }
    if (a === '--config-env' || a.startsWith('--config-env=')) {
      const kv = a === '--config-env' ? String(args[i + 1] ?? '') : a.slice('--config-env='.length);
      if (a === '--config-env') i += 1;
      if (/^core\.hookspath(?:=|$)/i.test(kv)) return deny('hooks-config', `Bypass degli hook bloccato (--config-env=core.hooksPath). ${HOOKS_HOW}`);
      continue;
    }
    if (GLOBAL_WITH_VALUE.has(a)) { i += 1; continue; }
    if (/^--(?:git-dir|work-tree|namespace|exec-path|super-prefix|attr-source)=/.test(a)) continue;
    if (GLOBAL_NO_VALUE.has(a)) continue;
    break;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === undefined) return null;

  if (sub === 'config') {
    return configWritesHooksPath(rest)
      ? deny('hooks-config', `Scrittura di core.hooksPath bloccata. ${HOOKS_HOW}`)
      : null;
  }
  if (sub === 'stash') return stashViolation(rest);
  if (HOOK_SUBCOMMANDS.has(sub) && findNoVerify(sub, rest)) {
    return deny('no-verify', `\`git ${sub} --no-verify\`/\`-n\` bloccato: gli hook non si saltano. Correggi la causa del fallimento dell'hook e rilancia il comando normale.`);
  }
  void env;
  return null;
}

// ---------------------------------------------------------- comandi

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

function analyzeCommand(rawWords, depth, out) {
  let words = stripRedirections(rawWords);
  const assigns = [];
  const takeAssignments = () => {
    while (words.length) {
      const m = words[0].text.match(ASSIGN_RE);
      if (!m || !words[0].plain && !/^[A-Za-z_]/.test(words[0].text)) break;
      assigns.push([m[1], m[2]]);
      words = words.slice(1);
    }
  };

  for (let guard = 0; guard < 12; guard += 1) {
    takeAssignments();
    if (!words.length) break;
    const head = words[0].text;
    const name = basename(head);
    if (RESERVED.has(head)) { words = words.slice(1); continue; }
    if (name === 'env') {
      words = words.slice(1);
      while (words.length) {
        const t = words[0].text;
        if (t === '-u' || t === '-C' || t === '--unset' || t === '--chdir') { words = words.slice(2); continue; }
        if (t === '-S' || t === '--split-string') {
          if (words[1]) out.push(...parseCommands(words[1].text, depth + 1));
          words = words.slice(2);
          continue;
        }
        if (t.startsWith('-') && t !== '-' ) { words = words.slice(1); continue; }
        break;
      }
      continue;
    }
    if (['command', 'exec', 'nohup', 'builtin', 'time', 'nice', 'setsid'].includes(name)) {
      words = words.slice(1);
      while (words.length && words[0].text.startsWith('-')) words = words.slice(1);
      continue;
    }
    if (name === 'xargs') {
      words = words.slice(1);
      while (words.length && words[0].text.startsWith('-')) {
        words = ['-I', '-n', '-P', '-L', '-s', '-d', '-E'].includes(words[0].text) ? words.slice(2) : words.slice(1);
      }
      continue;
    }
    break;
  }

  const prog = words.length ? basename(words[0].text) : '';
  const args = words.slice(1).map((w) => w.text);
  const isGit = prog === 'git';

  for (const [name, value] of assigns) {
    const v = envAssignmentViolation(name, value, isGit);
    if (v) return v;
  }
  if (prog === 'export' || prog === 'declare' || prog === 'typeset' || prog === 'set') {
    for (const a of args) {
      const m = a.match(ASSIGN_RE);
      if (m) {
        const v = envAssignmentViolation(m[1], m[2], true);
        if (v) return v;
      }
    }
  }
  if (isGit) return analyzeGit(args);

  if (SHELLS.has(prog)) {
    for (let i = 0; i < args.length; i += 1) {
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(args[i]) && args[i + 1] !== undefined) {
        out.push(...parseCommands(args[i + 1], depth + 1));
        break;
      }
    }
  } else if (prog === 'eval' && args.length) {
    out.push(...parseCommands(args.join(' '), depth + 1));
  }
  return null;
}

/** Restituisce `{rule, message}` per il primo uso vietato, altrimenti `null`. */
export function gitSafetyViolation(command, depth = 0) {
  if (depth > MAX_DEPTH) return null;
  const queue = parseCommands(command, depth);
  for (let n = 0; n < queue.length && n < 500; n += 1) {
    const violation = analyzeCommand(queue[n], depth, queue);
    if (violation) return violation;
  }
  return null;
}

function commandFromStdin() {
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    return String(payload?.tool_input?.command || '');
  } catch {
    return '';
  }
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let violation = null;
  try {
    const command = commandFromStdin();
    violation = command ? gitSafetyViolation(command) : null;
  } catch {
    violation = null; // fail-open
  }
  if (violation) {
    process.stderr.write(`${violation.message}\n`);
    process.exit(2);
  }
  process.exit(0);
}
