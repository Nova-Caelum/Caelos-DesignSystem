import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const maxBuffer = 16 * 1024 * 1024;

export function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionName(flag) {
  return flag.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

export function options(args, allowed) {
  const values = {
    base: 'origin/main',
    candidate: process.cwd(),
    gitRoot: process.env.CAELOS_CATALOG_GIT_ROOT || process.cwd(),
  };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!allowed.includes(flag) || seen.has(flag) || !value || value.startsWith('--')) {
      throw new Error(`invalid argument ${flag}; use ${allowed.map((name) => `${name} <value>`).join(', ')}`);
    }
    seen.add(flag);
    values[optionName(flag)] = value;
  }
  values.candidate = path.resolve(values.candidate);
  values.gitRoot = path.resolve(values.gitRoot);
  values.provided = seen;
  return values;
}

export function createContext(values) {
  return { candidate: path.resolve(values.candidate), gitRoot: path.resolve(values.gitRoot) };
}

export function git(context, args) {
  return execFileSync('git', ['-C', context.gitRoot, ...args], {
    encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function baseTree(ref, context) {
  try {
    return git(context, ['rev-parse', '--verify', '--end-of-options', `${ref}^{tree}`]).trim();
  } catch {
    throw new Error(`cannot read Git base ${ref}; fetch the base branch or pass --base <ref>`);
  }
}

export function treeFiles(tree, prefix, context) {
  const args = ['ls-tree', '-r', '--name-only', '-z', tree, '--'];
  if (prefix) args.push(prefix);
  return new Set(git(context, args).split('\0').filter(Boolean));
}

export function readTreeJson(file, tree, context) {
  const source = `${file} at base ${tree}`;
  try {
    return JSON.parse(git(context, ['show', `${tree}:${file}`]));
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'invalid JSON' : 'cannot read input';
    throw new Error(`${source}: ${reason}; supply a readable JSON file`);
  }
}

function relativeInside(root, file, label) {
  const absolute = path.resolve(root, file);
  const relative = path.relative(root, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label}: path must stay inside the candidate; pass a candidate-relative file`);
  }
  return { absolute, relative };
}

export function regularCandidatePath(context, file) {
  const { absolute, relative } = relativeInside(context.candidate, file, file);
  const parts = relative.split(path.sep);
  let current = context.candidate;
  for (const part of ['', ...parts]) {
    if (part) current = path.join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return { absolute, relative };
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`${relative}: candidate input is a symlink; replace the symlink with a regular file`);
    }
  }
  return { absolute, relative };
}

export function readCandidateJson(file, context) {
  const { absolute, relative } = regularCandidatePath(context, file);
  try {
    return JSON.parse(readFileSync(absolute, 'utf8'));
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'invalid JSON' : 'cannot read input';
    throw new Error(`${relative}: ${reason}; supply a readable JSON file`);
  }
}

export function guardBaseNone({ base, candidate, gitRoot }) {
  if (base !== 'none') return;
  let hasCommit = true;
  try {
    hasCommit = Boolean(git({ gitRoot }, ['rev-list', '-n', '1', '--all']).trim());
  } catch {
    hasCommit = true;
  }
  if (!process.env.CAELOS_CATALOG_GIT_ROOT || hasCommit ||
      path.resolve(candidate) !== path.resolve(process.cwd())) {
    throw new Error("--base none is only for a repository's first commit; pass --base <ref>");
  }
}

// Every file under a candidate folder. A symlink counts as a file and is never followed.
export function candidateFiles(context, folder) {
  const out = [];
  const walk = (relative) => {
    let stat;
    try {
      stat = lstatSync(path.join(context.candidate, relative));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (!stat.isDirectory()) out.push(relative);
    else {
      for (const name of readdirSync(path.join(context.candidate, relative)).sort()) {
        if (name !== '.DS_Store') walk(`${relative}/${name}`);
      }
    }
  };
  walk(folder);
  return out;
}
