// A throwaway repository from the files on disk. It works in a normal checkout, in CI and in the snapshot of the commit
// hook, which is no git repository. It has the cards of real-job.mjs. `change(folder)` edits the copy before its first commit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { dropLaterCards, root } from './real-job.mjs';

// Without the variables that point git, or the checks, at another repository. The commit hook sets the second one.
export const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && name !== 'CAELOS_CATALOG_GIT_ROOT'));

export function run(command, args, cwd, env = cleanEnv) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
}

// Every byte of some folders of a checkout, also of one that is no git repository.
export const bytesOf = (checkout, folders) => Object.fromEntries(folders
  .flatMap((folder) => readdirSync(path.join(checkout, folder), { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort()
  .map((file) => [path.relative(checkout, file), readFileSync(file, 'latin1')]));

export function cloneRepository(t, change = () => {}) {
  const parent = mkdtempSync(path.join(tmpdir(), 'engine-clone-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const clone = path.join(parent, 'repo');
  cpSync(root, clone, { recursive: true, filter: (source) => !['node_modules', '.git'].includes(path.basename(source)) });
  const modules = [path.join(root, 'node_modules'), process.env.NODE_PATH].find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'no node_modules next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');
  if (dropLaterCards(clone).length) run('npm', ['run', 'build:all'], clone);
  change(clone);
  run('git', ['init', '--quiet'], clone);
  for (const [name, value] of [['gc.auto', '0'], ['maintenance.auto', 'false'], ['user.name', 'fixture'], ['user.email', 'fixture@example.invalid']]) {
    run('git', ['config', name, value], clone);
  }
  // The viewer build links to the source. Nothing is ever pushed there.
  run('git', ['remote', 'add', 'origin', 'https://github.com/example/example.git'], clone);
  run('git', ['add', '--all'], clone);
  run('git', ['commit', '--quiet', '--no-verify', '-m', 'fixture'], clone);
  return { clone, parent };
}
