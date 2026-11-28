// Guardia git-safety-policy: processo vero, payload PreToolUse su stdin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, 'git-safety-policy.mjs');

function run(command, raw) {
  const input = raw ?? JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
  return spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' });
}

const BLOCKED = [
  // hooksPath
  'git -c core.hooksPath=/dev/null commit -m x',
  'git -c "core.hooksPath=/dev/null" commit -m x',
  "git -c 'core.hooksPath=' commit -m x",
  'git -c CORE.HOOKSPATH=/tmp/x commit -m x',
  'git -C /tmp/r -c core.hooksPath=/dev/null commit -m x',
  '/usr/bin/git --no-pager -c core.hookspath=/dev/null commit',
  'git --config-env=core.hooksPath=HP commit -m x',
  'git config core.hooksPath /dev/null',
  'git config --global core.hooksPath /dev/null',
  'git config --worktree core.hooksPath /dev/null',
  'git config --add core.hooksPath /x',
  'git config --replace-all core.hooksPath /x',
  'git config set core.hooksPath /x',
  'git config --local CORE.hookspath ""',
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m x',
  'export GIT_CONFIG_KEY_0="core.hooksPath"',
  "GIT_CONFIG_PARAMETERS=\"'core.hooksPath=/dev/null'\" git commit -m x",
  'env GIT_CONFIG_KEY_0=core.hooksPath git commit -m x',
  // husky
  'HUSKY=0 git commit -m x',
  'env HUSKY=0 git push',
  'export HUSKY=0; git commit -m x',
  // no-verify
  'git commit --no-verify -m x',
  'git commit -m "ok" --no-verify',
  'git push --no-verify origin main',
  'git merge --no-verify x',
  'git am --no-verify p.patch',
  'git rebase --no-verify main',
  'git cherry-pick --no-verify abc',
  'git commit -n -m x',
  'git commit -nm x',
  'git commit -anm x',
  'git am -n p.patch',
  // stash
  'git stash',
  'git stash -u',
  'git stash save wip',
  'git stash pop',
  'git stash clear',
  'git stash drop',
  'git stash push',
  'git stash push -u',
  'git stash apply',
  'git stash apply stash@{0}',
  'git stash apply --index',
  'git stash drop stash@{x}',
  'git -C /tmp/r stash',
  // struttura shell
  'cd x && git stash pop',
  'cd x; git commit --no-verify -m x',
  'false || git stash',
  'echo a | git stash',
  'echo ok\ngit stash pop',
  '(git stash pop)',
  'echo $(git stash pop)',
  'echo "$(git stash pop)"',
  'echo `git stash`',
  "bash -c 'git stash pop'",
  'sh -c "git commit --no-verify -m x"',
  "zsh -lc 'git stash'",
  'env FOO=1 git stash',
  'command git stash',
  'FOO=1 BAR=2 git stash',
  'git stash 2>&1',
  'if true; then git stash; fi',
  "eval 'git stash pop'",
  'xargs git stash',
];

const ALLOWED = [
  'echo "git stash pop"',
  'echo git stash',
  'grep -rn "git stash" docs',
  'grep --no-verify file',
  'cat stash.md',
  'git commit -m "parla di --no-verify"',
  'git commit -m "usa git -c core.hooksPath=/dev/null"',
  "git commit -m 'HUSKY=0 e git stash pop' -m body",
  'git commit -m "x" -m "-n"',
  'git commit -m -n',
  'git commit -m "msg"',
  'git commit -am "msg"',
  'git commit --amend --no-edit',
  'git commit -F msg.txt',
  'git push -n origin main',
  'git push --dry-run',
  'git merge -n x',
  'git rebase -n main',
  'git merge --no-ff x',
  'git cherry-pick -n abc',
  'git log --oneline -n 5',
  'git config --get core.hooksPath',
  'git config --get-all core.hooksPath',
  'git config --show-origin --get core.hooksPath',
  'git config --show-origin core.hooksPath',
  'git config core.hooksPath',
  'git config get core.hooksPath',
  'git config --unset core.hooksPath',
  'git config --global --unset core.hooksPath',
  'git config --worktree --unset-all core.hooksPath',
  'git config unset core.hooksPath',
  'git config user.name "core.hooksPath"',
  'git config core.editor vim',
  'git config --list',
  'git -c core.editor=true commit -m x',
  'git -c user.name=x commit -m x',
  'HUSKY=0 npm install',
  'HUSKY=1 git commit -m x',
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.editor git commit -m x',
  'git stash list',
  'git stash show -p stash@{0}',
  'git stash create',
  'git stash store -m x abc123',
  'git stash branch nuovo stash@{1}',
  'git stash apply 0123abc',
  'git stash apply --index 0123abc',
  'git stash push -m "tag-agente"',
  'git stash push --message=tag -u',
  'git stash push -um tag',
  'git stash -m tag',
  'git stash drop stash@{2}',
  'git stash drop -q stash@{0}',
  'git status',
  'git commit -m "$(cat <<\'EOF\'\nfix: parla di git stash pop e --no-verify\nEOF\n)"',
  "cat <<'EOF'\ngit stash pop\nEOF",
  'git log --grep="git stash"',
  'ls stash',
  'cat .github/hooks/git-stash.txt',
  '# git stash pop',
  'echo ok # git stash',
  'bash -c "echo git stash"',
  'git diff > stash.patch',
  '',
];

for (const command of BLOCKED) {
  test(`blocca: ${JSON.stringify(command)}`, () => {
    const result = run(command);
    assert.equal(result.status, 2, `atteso exit 2, stderr=${result.stderr}`);
    assert.match(result.stderr, /bloccat/i);
  });
}

for (const command of ALLOWED) {
  test(`permette: ${JSON.stringify(command)}`, () => {
    const result = run(command);
    assert.equal(result.status, 0, `atteso exit 0, stderr=${result.stderr}`);
    assert.equal(result.stderr, '');
  });
}

test('fail-open su input non valido', () => {
  for (const raw of ['', 'non json', '{"tool_input":null}', '[]', '{"tool_input":{"command":42}}']) {
    assert.equal(run('', raw).status, 0, raw);
  }
});

test('quote non chiuse non mandano in errore', () => {
  assert.equal(run('echo "abc').status, 0);
});
