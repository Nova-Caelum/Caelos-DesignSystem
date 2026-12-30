#!/usr/bin/env node
// Runs every check of scripts/catalog-checks.json, also after one failed, and names each failure at the end.
//   npm run check:catalog -- [--base <ref>] [--candidate <checkout>] [--git-root <repository>] [an option that the list names]
// The list and package.json come from the checkout of this file, never from the candidate: a pull request must not
// choose its own checks. The result comes from exit codes only.
import { spawnSync } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createContext, git, options } from '../atelier-engine/lib/git-candidate.mjs';

const trustedRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const listFile = 'scripts/catalog-checks.json';
const sharedOptions = ['--base', '--candidate', '--git-root'];

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function readTrustedJson(file) {
  try {
    return JSON.parse(readFileSync(path.join(trustedRoot, file), 'utf8'));
  } catch (error) {
    throw new Error(`${file} ${error instanceof SyntaxError ? 'is not JSON' : 'cannot be read'}: ${error.message}`);
  }
}

// The checks of the list: { name, npm or tierDrift, options }. A list with a fault starts no check.
function readChecks() {
  const refuse = (what) => { throw new Error(`${listFile}: ${what}`); };
  const refuseUnknown = (value, known, where = '') => {
    const key = Object.keys(value).find((name) => !known.includes(name));
    if (key) refuse(`${where}unknown key "${key}"; use ${known.join(', ')}`);
  };
  const list = readTrustedJson(listFile);
  if (!object(list)) refuse('it has to be an object with the key "checks"');
  refuseUnknown(list, ['$comment', 'checks']);
  if (!Array.isArray(list.checks) || !list.checks.length) refuse('no checks; "checks" has to name at least one');
  const seen = new Set();
  return list.checks.map((entry, index) => {
    const kinds = object(entry) ? ['npm', 'tierDrift'].filter((kind) => Object.hasOwn(entry, kind)) : [];
    const name = kinds.length === 1 && entry[kinds[0]];
    if (typeof name !== 'string' || !name) {
      refuse(`entry ${index + 1} ${JSON.stringify(entry)} has to name one check, with "npm" or with "tierDrift"`);
    }
    const where = `entry ${index + 1} (${name}): `;
    refuseUnknown(entry, entry.npm ? ['npm', 'options'] : ['tierDrift'], where);
    if (seen.has(name)) refuse(`${where}the same check is there twice; take one out`);
    seen.add(name);
    const extra = entry.options ?? [];
    if (!Array.isArray(extra)) refuse(`${where}"options" has to be a list`);
    for (const flag of extra) {
      if (typeof flag !== 'string' || !/^--[a-z]/.test(flag)) refuse(`${where}option ${JSON.stringify(flag)} has to start with --`);
      if (sharedOptions.includes(flag)) refuse(`${where}option "${flag}" goes to every check; take it out`);
    }
    return { ...entry, name, options: extra };
  });
}

// Why a started process is red, or undefined when it passed.
function failure({ error, signal, status }) {
  if (error) return `cannot start: ${error.message}`;
  if (signal) return `stopped by ${signal}`;
  return status === 0 ? undefined : `exit code ${status}`;
}

const node = (args) => failure(spawnSync(process.execPath, args, { stdio: 'inherit', cwd: trustedRoot }));

function tierDrift(script, candidate, context) {
  const trustedScript = path.resolve(trustedRoot, script);
  if (candidate) return node([trustedScript, candidate]);
  if (process.env.CAELOS_CATALOG_GIT_ROOT) return node([trustedScript, process.cwd()]);
  const snapshot = mkdtempSync(path.join(tmpdir(), 'caelos-catalog-check-'));
  try {
    const root = realpathSync(trustedRoot);
    const tracked = new Set(git(context, ['ls-files', '--cached', '-z']).split('\0').filter(Boolean));
    const files = new Set(git(context, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean));
    for (const file of files) {
      let stat;
      try {
        const absolute = path.resolve(root, file);
        const parent = path.dirname(absolute);
        if (realpathSync(parent) !== parent) {
          if (tracked.has(file)) throw new Error(`${file}: tracked path uses a symlinked directory; replace it with a regular directory`);
          continue;
        }
        stat = lstatSync(absolute);
        if (stat.isSymbolicLink()) {
          if (!tracked.has(file)) continue;
          if (statSync(absolute).isDirectory()) {
            throw new Error(`${file}: tracked symlinked directory is unsupported; replace it with a regular directory`);
          }
        }
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (stat.isDirectory()) throw new Error(`${file}: expected a tracked file; cannot snapshot a directory entry`);
      const dest = path.join(snapshot, file);
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(path.join(root, file), dest, { verbatimSymlinks: true });
    }
    return node([trustedScript, snapshot]);
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

// npm runs a script with no command and ends with exit code 0, so such a script counts as not there.
function npmRun(name, args, scripts) {
  if (!Object.hasOwn(scripts, name) || !String(scripts[name]).trim()) return 'not a script in package.json';
  return failure(spawnSync('npm', ['run', name, '--', ...args], { stdio: 'inherit', cwd: trustedRoot }));
}

function runChecks(args) {
  const checks = readChecks();
  const scripts = readTrustedJson('package.json').scripts ?? {};
  const values = options(args, [...new Set([...sharedOptions, ...checks.flatMap((check) => check.options)])]);
  const given = (flag, value) => (values.provided.has(flag) ? [flag, value] : []);
  // `options` accepted the arguments, so the value of an option is the argument after it.
  const extra = (flag) => given(flag, args[args.indexOf(flag) + 1]);
  const shared = ['--base', values.base, ...given('--candidate', values.candidate), ...given('--git-root', values.gitRoot)];
  const run = (check) => {
    try {
      if (check.npm) return npmRun(check.npm, [...shared, ...check.options.flatMap(extra)], scripts);
      return tierDrift(check.tierDrift, values.provided.has('--candidate') && values.candidate, createContext(values));
    } catch (error) {
      return `cannot run: ${error.message}`;
    }
  };
  const results = checks.map((check) => ({ name: check.name, reason: run(check) }));
  const passed = results.filter(({ reason }) => !reason);
  const failed = results.filter(({ reason }) => reason);
  const result = [
    `check:catalog: ${passed.length} of ${results.length} checks passed${failed.length ? `, ${failed.length} failed` : ''}.`,
    ...passed.map(({ name }) => `  passed: ${name}`),
    ...failed.map(({ name, reason }) => `  FAILED: ${name} (${reason})`),
  ].join('\n');
  if (failed.length) throw new Error(result);
  console.log(result);
}

try {
  runChecks(process.argv.slice(2));
} catch (error) {
  // stderr, because a caller such as the engine shows only that of a red command.
  console.error(error.message);
  process.exitCode = 1;
}
