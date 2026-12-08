import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));

// Git exports these to hooks; a nested repository must not inherit them.
function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  delete env.HUSKY;
  return env;
}

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

// The pre-commit hook and CI both run this file in a tree that holds only tracked files
// (the hook's checkout-index snapshot has no .git), so presence in the tree is the check.
test('the commit hook shims ship with the tree, so a fresh worktree has them without an install', () => {
  const preCommit = path.join(repository, '.husky', '_', 'pre-commit');
  assert.ok(existsSync(path.join(repository, '.husky', '_', 'h')), '.husky/_/h must be tracked');
  assert.ok(existsSync(preCommit), '.husky/_/pre-commit must be tracked');
  assert.ok(statSync(preCommit).mode & 0o100, '.husky/_/pre-commit must be executable');
});

test('a commit in a checkout of the shipped .husky files alone runs .husky/pre-commit', (t) => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'hook-shims-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  for (const entry of readdirSync(path.join(repository, '.husky'), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.relative(repository, path.join(entry.parentPath, entry.name));
    mkdirSync(path.dirname(path.join(temporary, file)), { recursive: true });
    copyFileSync(path.join(repository, file), path.join(temporary, file));
  }
  // Stand in for the real suite: the hook leaves a marker and refuses the commit.
  writeFileSync(path.join(temporary, '.husky', 'pre-commit'), 'echo ran > hook-ran\nexit 1\n');
  git(temporary, ['init', '-q']);
  git(temporary, ['config', 'user.email', 'hook-shims@test.invalid']);
  git(temporary, ['config', 'user.name', 'hook shims test']);
  git(temporary, ['config', 'core.hooksPath', '.husky/_']);
  writeFileSync(path.join(temporary, 'file.txt'), 'content\n');
  git(temporary, ['add', 'file.txt']);
  const commit = spawnSync('git', ['commit', '-q', '-m', 'probe'], { cwd: temporary, env: cleanEnv(), encoding: 'utf8' });
  assert.ok(existsSync(path.join(temporary, 'hook-ran')), 'the pre-commit hook did not run');
  assert.notEqual(commit.status, 0, 'a failing pre-commit hook must refuse the commit');
});

test('the repository installs dependencies with scripts off, as CI does', () => {
  const npmrc = readFileSync(path.join(repository, '.npmrc'), 'utf8');
  assert.match(npmrc, /^ignore-scripts=true$/mu);
});
