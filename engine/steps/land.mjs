import { spawnSync } from 'node:child_process';
import {
  mkdirSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { safePath } from '../lib/clean-run.mjs';

const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const checkAppScript = path.join(repositoryRoot, 'scripts', 'check-app.mjs');
const maxBuffer = 16 * 1024 * 1024;

function fail(message) {
  throw new Error(message);
}

function readJson(file, label) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
    return value;
  } catch (error) {
    if (error.message === `${label} must be an object`) throw error;
    fail(`${label} could not be read as JSON: ${error.message}`);
  }
}

function configuredFolder(value, label) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be a non-empty folder path`);
  try {
    return realpathSync(path.resolve(value));
  } catch (error) {
    fail(`${label} could not be resolved: ${error.message}`);
  }
}

function appFolderFor(job) {
  const testFolder = configuredFolder(job.app?.folder, 'job.app.folder');
  const shipFolder = configuredFolder(job.finish?.app?.folder, 'job.finish.app.folder');
  if (!testFolder && !shipFolder) {
    fail('configure job.app.folder or job.finish.app.folder before running land');
  }
  if (testFolder && shipFolder && testFolder !== shipFolder) {
    fail(`job.app.folder and job.finish.app.folder differ (${testFolder} != ${shipFolder})`);
  }
  return testFolder || shipFolder;
}

function assembledDestination(appFolder, assemblePath) {
  if (typeof assemblePath !== 'string' || !assemblePath.trim()) {
    fail('assemble.path must be a non-empty relative path');
  }
  if (path.isAbsolute(assemblePath) || path.win32.isAbsolute(assemblePath)) {
    fail('assemble.path must be relative to the app folder');
  }
  if (assemblePath.split(/[\\/]/u).includes('..')) {
    fail('assemble.path must not contain a .. segment');
  }
  return safePath(appFolder, assemblePath, 'assemble.path');
}

function output(result) {
  return [result.stdout, result.stderr].map((part) => String(part || '').trim()).filter(Boolean).join('\n');
}

function run(command, args, cwd, label) {
  const result = spawnSync(command, args, {
    cwd, encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer,
  });
  if (result.status !== 0) {
    const detail = result.error?.message || (result.signal ? `stopped by ${result.signal}` : output(result));
    fail(`${label} exited ${result.status ?? 2}${detail ? `: ${detail}` : ''}`);
  }
  return result.stdout.trim();
}

function git(appFolder, args, label) {
  return run('git', args, appFolder, label);
}

function commitScreen({ appFolder, jobId, relativePath }) {
  git(appFolder, ['add', '--', relativePath], 'git add assembled screen');
  git(
    appFolder,
    ['commit', '--only', '-m', `engine: ${jobId} assembled ${relativePath}`, '--', relativePath],
    'git commit assembled screen',
  );
  return git(appFolder, ['rev-parse', 'HEAD'], 'git read assembled commit');
}

function runAppCheck(appFolder, baseCommit) {
  const result = spawnSync(process.execPath, [
    checkAppScript,
    '--check-contract',
    '--baseline', 'gate-baseline.json',
    '--base', baseCommit,
    appFolder,
  ], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
  });
  const summary = result.error
    ? `check:app could not start: ${result.error.message}`
    : output(result);
  return { exitCode: result.status ?? 2, summary };
}

export function land({ jobFolder }) {
  const job = readJson(path.join(jobFolder, 'job.json'), 'job.json');
  const assemble = readJson(path.join(jobFolder, 'assemble.json'), 'assemble.json');
  if (typeof job.id !== 'string' || !job.id.trim()) fail('job.json has no id');
  if (typeof assemble.source !== 'string') fail('assemble.source must be a string');

  const appFolder = appFolderFor(job);
  const destination = assembledDestination(appFolder, assemble.path);
  const relativePath = path.relative(appFolder, destination).split(path.sep).join('/');
  const baseCommit = git(appFolder, ['rev-parse', 'HEAD'], 'git read pre-land app HEAD');

  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, assemble.source);
  const commit = commitScreen({ appFolder, jobId: job.id, relativePath });
  const checkApp = runAppCheck(appFolder, baseCommit);
  const record = {
    jobId: job.id,
    appFolder,
    path: relativePath,
    baseCommit,
    commit,
    checkApp,
  };
  writeFileSync(path.join(jobFolder, 'land.json'), `${JSON.stringify(record, null, 2)}\n`);
  if (checkApp.exitCode !== 0) {
    fail(`check:app exited ${checkApp.exitCode}${checkApp.summary ? `:\n${checkApp.summary}` : ''}`);
  }
  return record;
}

function runAsStep(args) {
  const flag = args.indexOf('--job');
  const jobFolder = flag < 0 ? null : args[flag + 1];
  if (args[0] !== 'land' || !jobFolder) fail('usage: land --job <folder>');
  return land({ jobFolder: path.resolve(jobFolder) });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    runAsStep(process.argv.slice(2));
  } catch (error) {
    console.error(`land: ${error.message}`);
    process.exitCode = 1;
  }
}
