import { spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const maxBuffer = 16 * 1024 * 1024;
const require = createRequire(import.meta.url);
const Ajv2020 = require('ajv/dist/2020.js').default;
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });

function resultText(result) {
  return String(result.stderr || result.stdout || '').trim();
}

function git(cwd, args, label) {
  const result = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed${resultText(result) ? `: ${resultText(result)}` : ''}`);
  }
  return result.stdout;
}

// No hooks: `core.hooksPath` can be a folder of the work tree, where the model writes.
function repositoryGit(gitDir, workTree, args, label, env = process.env) {
  const result = spawnSync('git', [
    '-c', 'core.hooksPath=/dev/null', `--git-dir=${gitDir}`, `--work-tree=${workTree}`, ...args,
  ], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed${resultText(result) ? `: ${resultText(result)}` : ''}`);
  }
  return result.stdout;
}

function safeRelative(file, label) {
  if (typeof file !== 'string' || !file.trim() || path.isAbsolute(file)) {
    throw new Error(`${label} must be a non-empty relative path`);
  }
  const normalized = path.normalize(file);
  if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`${label} must stay inside its root`);
  }
  return normalized;
}

export function safePath(root, file, label) {
  const relative = safeRelative(file, label);
  const absoluteRoot = path.resolve(root);
  const absolute = path.resolve(absoluteRoot, relative);
  const contained = path.relative(absoluteRoot, absolute);
  if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) {
    throw new Error(`${label} must stay inside its root`);
  }
  let current = absoluteRoot;
  for (const part of contained.split(path.sep)) {
    current = path.join(current, part);
    if (!existsSync(current)) break;
    if (lstatSync(current).isSymbolicLink()) throw new Error(`${label} crosses symbolic link ${file}`);
  }
  return absolute;
}

// A clone and no worktree, because calls run side by side: git reads the record of every other worktree, also one that
// another call is still writing. The clone borrows the objects of the source, and it has no remote to push to.
export function withDetachedCheckout({ gitRoot, baseCommit }, useCheckout) {
  const root = path.resolve(gitRoot);
  const resolvedBase = git(root, ['rev-parse', '--verify', '--end-of-options', `${baseCommit}^{commit}`], 'base commit').trim();
  const gitDir = git(root, ['rev-parse', '--absolute-git-dir'], 'source repository git directory').trim();
  const container = mkdtempSync(path.join(tmpdir(), 'caelos-model-step-'));
  const checkout = path.join(container, 'checkout');
  const checkoutGitDir = path.join(checkout, '.git');
  try {
    git(root, ['clone', '--quiet', '--shared', '--no-checkout', root, checkout], 'fresh checkout');
    repositoryGit(checkoutGitDir, checkout, ['checkout', '--quiet', '--detach', resolvedBase], 'fresh checkout');
    repositoryGit(checkoutGitDir, checkout, ['remote', 'remove', 'origin'], 'fresh checkout');
    return useCheckout({
      checkout, baseCommit: resolvedBase, container, gitDir, checkoutGitDir,
    });
  } finally {
    // A folder that stays is no reason to lose the answer or the error of the call.
    try {
      rmSync(container, { recursive: true, force: true });
    } catch (error) {
      process.stderr.write(`the temporary folder ${container} stays: ${error.message}\n`);
    }
  }
}

export function readBaseFile({ gitRoot, baseCommit, file, label }) {
  const relative = safeRelative(file, label).split(path.sep).join('/');
  return git(path.resolve(gitRoot), [
    'show', `${baseCommit}:${relative}`,
  ], `${label} ${file} at ${baseCommit}`);
}

export function assertOnlyDeclaredChanges({
  checkout, gitDir, checkoutGitDir, baseCommit, outputs, guardIndex,
}) {
  const checkoutHead = repositoryGit(
    checkoutGitDir, checkout, ['rev-parse', '--verify', 'HEAD'], 'model HEAD check',
  ).trim();
  if (checkoutHead !== baseCommit) {
    throw new Error(
      `model step moved HEAD from base ${baseCommit} to ${checkoutHead}; ` +
        'a model commit or any other HEAD movement is forbidden',
    );
  }

  const allowed = new Set(outputs.map((file) => safeRelative(file, 'declared output').split(path.sep).join('/')));
  // Through the git dir of the source: the model can write in the one of its checkout, and a line there could hide a file.
  const guardEnv = { ...process.env, GIT_INDEX_FILE: guardIndex };
  repositoryGit(gitDir, checkout, ['read-tree', baseCommit], 'model guard index', guardEnv);
  const status = repositoryGit(gitDir, checkout, [
    'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching',
  ], 'model change check', guardEnv);
  // The first column compares the base with the HEAD of the source, which may have moved on since the job was pinned. The
  // second one compares the files of the checkout with the base.
  const changed = status.split('\0').filter((record) => record && record[1] !== ' ').map((record) => record.slice(3));
  const extra = changed.find((file) => !allowed.has(file));
  if (extra) throw new Error(`model step changed undeclared file ${extra}; declare it as an output or remove the change`);
}

export function snapshotFileList(root) {
  const files = new Set();
  function visit(folder, prefix) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path.join(folder, entry.name), relative);
      else files.add(relative);
    }
  }
  visit(path.resolve(root), '');
  return files;
}

export function assertNoUnexpectedJobFiles({ before, after, outputs }) {
  const allowed = new Set(outputs.map((file) => safeRelative(file, 'declared output').split(path.sep).join('/')));
  const forged = [...after].find((file) => !before.has(file) && !allowed.has(file));
  if (forged) throw new Error(`model step wrote undeclared file ${forged} into the job folder`);
}

export function parseJsonSchema(schemaText, schemaName) {
  let schema;
  try {
    schema = JSON.parse(schemaText);
  } catch (error) {
    throw new Error(`${schemaName} is not a valid JSON schema: ${error.message}`);
  }
  try {
    return ajv.compile(schema);
  } catch (error) {
    throw new Error(`${schemaName} is not a valid JSON schema: ${error.message}`);
  }
}

function dotPath(instancePath) {
  return instancePath.split('/').slice(1)
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
    .join('.');
}

export function validateJsonOutput(outputFile, validate) {
  let value;
  try {
    value = JSON.parse(readFileSync(outputFile, 'utf8'));
  } catch (error) {
    throw new Error(`${path.basename(outputFile)} is not valid JSON: ${error.message}`);
  }
  if (!validate(value)) {
    const errors = [
      path.basename(outputFile),
      ...validate.errors.map((error) => `field ${dotPath(error.instancePath)} ${error.message}`),
    ];
    throw new Error(errors.join('; '));
  }
  return value;
}

export function requireRegularOutput(checkout, output) {
  const file = safePath(checkout, output, 'declared output');
  if (!existsSync(file)) throw new Error(`model step did not write declared output ${output}`);
  if (!lstatSync(file).isFile()) throw new Error(`model step output ${output} must be a regular file`);
  return file;
}

export function outputDestination(jobFolder, output) {
  const file = safePath(jobFolder, output, 'declared output destination');
  mkdirSync(path.dirname(file), { recursive: true });
  return safePath(jobFolder, output, 'declared output destination');
}
