import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkSourceCoverage, formatCoverageRefusal } from '../../scripts/behaviour-check/count-handlers.mjs';
import { writeCardsReport } from './cards-report.mjs';
import { PLATFORMS } from './catalog-platform.mjs';
import { readEvents } from './events.mjs';
import { prepareFinishInputs } from './try-finish.mjs';
import {
  checkEnvironment, ensureHookShims, formatEnvironmentProblems, modelStepsForEnvironment,
} from './preflight.mjs';
import { syncPackageFiles } from '../steps/land.mjs';
import { assertCodexAvailable } from '../adapters/codex.mjs';

const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const catalogPackage = 'caelos-design-system-catalog';
const maxBuffer = 64 * 1024 * 1024;

function output(result) {
  return [result.stdout, result.stderr]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join('\n');
}

function processResult(command, args, cwd) {
  return spawnSync(command, args, {
    cwd, encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer,
  });
}

function gitConfig(repository, key) {
  const result = processResult('git', ['-C', repository, 'config', '--get', key], repositoryRoot);
  if (result.status === 1) return '';
  if (result.status !== 0) {
    throw new Error(output(result) || `git config exited ${result.status}`);
  }
  return result.stdout.trim();
}

function appUrlResult(url) {
  const result = processResult('curl', [
    '--silent', '--show-error', '--output', '/dev/null', '--write-out', '%{http_code}',
    '--connect-timeout', '5', '--max-time', '10', '--globoff', '--proto', '=http,https', '--url', url,
  ], repositoryRoot);
  if (result.status !== 0) throw new Error(`${url}: ${result.error?.message || output(result) || `curl exited ${result.status}`}`);
  return { url, status: Number(result.stdout.trim()) };
}

function environmentRunners(observeConfig) {
  return {
    home: homedir(),
    gitConfig,
    exists: existsSync,
    assertCodexAvailable: () => assertCodexAvailable({
      command: process.env.CAELOS_CODEX_COMMAND || 'codex',
    }),
    ...(observeConfig ? {
      checkOriginalUrl: () => appUrlResult(observeConfig.originalUrl),
      checkRebuiltUrl: () => appUrlResult(observeConfig.rebuiltUrl),
    } : {}),
  };
}

function selectedModel(options) {
  const model = options.model ?? process.env.CAELOS_STEP_MODEL ?? '';
  return typeof model === 'string' ? model.trim() : '';
}

function chainSteps(chain, jobFolder = null) {
  const snapshot = jobFolder === null ? null : path.join(jobFolder, 'chain.json');
  const file = snapshot && existsSync(snapshot)
    ? snapshot
    : path.join(repositoryRoot, 'atelier-engine', 'chains', `${chain}.chain.json`);
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed.steps)) throw new Error(`chain ${chain} has no steps; fix the chain and try again`);
  return parsed.steps;
}

function requireEnvironment({
  appRepository, chain, designRepository = repositoryRoot, jobFolder = null, jobsRoot, lockFile,
  options, observeConfig,
}) {
  const problems = checkEnvironment({
    repositoryRoot: designRepository,
    appRepository,
    jobsRoot,
    modelSteps: modelStepsForEnvironment(chainSteps(chain, jobFolder), selectedModel(options)),
    lockFile: lockFile ?? path.join(homedir(), '.caelos-local', 'vault-guard', 'vault-flood.lock'),
    runners: environmentRunners(observeConfig),
  });
  if (problems.length > 0) throw new Error(formatEnvironmentProblems(problems));
}

function hookShimRunners() {
  return {
    gitConfig,
    exists: existsSync,
    copyDirectory: (source, destination) => cpSync(source, destination, { recursive: true }),
  };
}

function restoreHookShims(mainRepository, worktree) {
  return ensureHookShims({ mainRepository, worktree, runners: hookShimRunners() });
}

function mainCheckout(worktree) {
  const commonGitDirectory = git(
    worktree,
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    'reading the main checkout for the run worktree',
    'restore the Git worktree registration and try again',
  );
  return path.basename(commonGitDirectory) === '.git'
    ? path.dirname(commonGitDirectory)
    : worktree;
}

function requireSuccess(command, args, cwd, label, fix) {
  const result = processResult(command, args, cwd);
  if (result.status !== 0) {
    const detail = result.error?.message || (result.signal ? `stopped by ${result.signal}` : output(result));
    throw new Error(`${label} failed${detail ? `: ${detail}` : ''}; ${fix}`);
  }
  return result.stdout.trim();
}

function requireDirectory(folder, label, fix) {
  try {
    if (!statSync(folder).isDirectory()) throw new Error('path is not a directory');
  } catch (error) {
    throw new Error(`${label} is unavailable at ${folder}: ${error.message}; ${fix}`);
  }
}

function requireFile(file, label, fix) {
  try {
    if (!statSync(file).isFile()) throw new Error('path is not a regular file');
  } catch (error) {
    throw new Error(`${label} is unavailable at ${file}: ${error.message}; ${fix}`);
  }
}

function safeRelative(value, label) {
  if (typeof value !== 'string' || !value.trim() || path.isAbsolute(value) || path.win32.isAbsolute(value)) {
    throw new Error(`${label} must be a non-empty app-relative path; fix ${label} and try again`);
  }
  const normalized = path.normalize(value);
  if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`${label} must stay inside the app repository; fix ${label} and try again`);
  }
  return normalized.split(path.sep).join('/');
}

function copyDirectory(source, destination) {
  const cloned = processResult('cp', ['-Rc', source, destination], repositoryRoot);
  if (cloned.status === 0) return 'cp -Rc';
  const copied = processResult('cp', ['-R', source, destination], repositoryRoot);
  if (copied.status !== 0) {
    const detail = copied.error?.message || output(copied) || output(cloned);
    throw new Error(`recursive copy from ${source} to ${destination} failed${detail ? `: ${detail}` : ''}; fix the paths and try again`);
  }
  return 'cp -R';
}

function isInside(folder, candidate) {
  const relative = path.relative(folder, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function privateInstallRefusal(nodeModules, reason) {
  throw new Error(
    `app node_modules at ${nodeModules} ${reason}; remove ${nodeModules}; ae try installs a private copy`,
  );
}

function verifyPrivateNodeModules(appWorktree, { required }) {
  const nodeModules = path.join(appWorktree, 'node_modules');
  let entry;
  try {
    entry = lstatSync(nodeModules);
  } catch (error) {
    if (error.code === 'ENOENT' && !required) return nodeModules;
    if (error.code === 'ENOENT') privateInstallRefusal(nodeModules, 'was not created by npm ci');
    privateInstallRefusal(nodeModules, `could not be inspected: ${error.message}`);
  }
  if (entry.isSymbolicLink()) privateInstallRefusal(nodeModules, 'is a symbolic link and cannot be reused');
  if (!entry.isDirectory()) privateInstallRefusal(nodeModules, 'is not a directory and cannot be reused');
  const appRoot = realpathSync(appWorktree);
  const installedRoot = realpathSync(nodeModules);
  if (!isInside(appRoot, installedRoot)) {
    privateInstallRefusal(nodeModules, `resolves outside the app worktree at ${installedRoot}`);
  }
  return nodeModules;
}

export function installAppDependencies(appWorktree, runner = processResult) {
  requireFile(
    path.join(appWorktree, 'package-lock.json'),
    'app worktree lockfile',
    'commit package-lock.json in the app repository and try again',
  );
  verifyPrivateNodeModules(appWorktree, { required: false });
  const result = runner('npm', ['ci'], appWorktree);
  if (result.status !== 0) {
    const detail = result.error?.message || (result.signal ? `stopped by ${result.signal}` : output(result));
    throw new Error(`npm ci failed in app worktree ${appWorktree}${detail ? `: ${detail}` : ''}; fix the lockfile or install error and try again`);
  }
  verifyPrivateNodeModules(appWorktree, { required: true });
  return 'npm ci';
}

function git(repository, args, label, fix) {
  return requireSuccess('git', ['-C', repository, ...args], repositoryRoot, label, fix);
}

function pushRunBranch(worktree, branch) {
  const origin = processResult('git', ['-C', worktree, 'remote', 'get-url', 'origin'], repositoryRoot);
  if (origin.status !== 0) return 'no origin remote';
  const pushed = processResult('git', ['-C', worktree, 'push', '--set-upstream', 'origin', branch], repositoryRoot);
  if (pushed.status === 0) return 'pushed';
  const detail = output(pushed).split(/\r?\n/u)[0] || `git push exited ${pushed.status}`;
  return `failed: ${detail}`;
}

function branchAvailable(repository, branch) {
  const result = processResult('git', ['-C', repository, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`], repositoryRoot);
  if (result.status === 1) return;
  if (result.status === 0) {
    throw new Error(`branch ${branch} already exists in ${repository}; choose a new --id and try again`);
  }
  throw new Error(`could not check branch ${branch} in ${repository}: ${output(result)}; fix the repository and try again`);
}

function configSupportsGeneratedComponents(appRepository, commit) {
  const names = git(
    appRepository,
    ['ls-tree', '--name-only', commit],
    'reading the app next config names',
    'fix the app commit and try again',
  ).split(/\r?\n/u).filter((name) => /^next\.config\.[^/]+$/u.test(name));
  const packagePattern = /transpilePackages\s*:\s*\[[\s\S]*?['"]caelos-design-system-catalog['"][\s\S]*?\]/u;
  return names.some((name) => {
    const source = git(
      appRepository,
      ['show', `${commit}:${name}`],
      `reading ${name} at --app-commit`,
      'fix the next config and try again',
    );
    return packagePattern.test(source);
  });
}

function requireId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id)) {
    throw new Error('--id must use letters, numbers, dots, dashes, or underscores; fix --id and try again');
  }
}

function preflight(options) {
  requireSuccess('git', ['--version'], repositoryRoot, 'git availability check', 'install git and try again');
  requireId(options.id);
  const hasScreen = options.screen !== undefined;
  const hasBrief = options.brief !== undefined;
  if (hasScreen === hasBrief) {
    throw new Error('choose exactly one of --screen or --brief; fix the command and try again');
  }
  if (hasScreen && options.observe === undefined) {
    throw new Error('--observe is required with --screen; pass the original and rebuilt URLs and try again');
  }
  if (hasBrief && options.observe !== undefined) {
    throw new Error('--observe requires --screen; remove it or choose a screen and try again');
  }
  if (!PLATFORMS.includes(options.platform)) {
    throw new Error('--platform must be mobile, desktop or shared: mobile and desktop use different catalog values, so the job states which; fix the command and try again');
  }

  const jobsRoot = path.resolve(options.jobsRoot);
  const runsRoot = path.resolve(options.runsRoot ?? path.join(homedir(), 'NovaCaelum_code', '_runs'));
  const jobFolder = path.join(jobsRoot, options.id);
  const runFolder = path.join(runsRoot, options.id);
  if (existsSync(jobFolder)) throw new Error(`job folder ${jobFolder} already exists; choose a new --id and try again`);
  if (existsSync(runFolder)) throw new Error(`run folder ${runFolder} already exists; choose a new --id and try again`);

  requireDirectory(repositoryRoot, 'design-system repository', 'run ae try from the design-system checkout');
  git(repositoryRoot, ['rev-parse', '--is-inside-work-tree'], 'design-system repository check', 'run ae try from a Git checkout');
  const designCommit = git(repositoryRoot, ['rev-parse', 'HEAD'], 'reading design-system HEAD', 'restore the design-system Git checkout');
  const designModules = path.join(repositoryRoot, 'node_modules');
  requireDirectory(designModules, 'design-system node_modules', 'install dependencies in the design-system repository and try again');

  const appRepository = path.resolve(options.appRepository);
  requireDirectory(appRepository, 'app repository', 'pass --app-repo with the app Git checkout');
  git(appRepository, ['rev-parse', '--is-inside-work-tree'], 'app repository check', 'fix --app-repo and try again');
  const appCommit = git(
    appRepository,
    ['rev-parse', '--verify', '--end-of-options', `${options.appCommit}^{commit}`],
    'app commit check',
    'fix --app-commit and try again',
  );
  if (!configSupportsGeneratedComponents(appRepository, appCommit)) {
    throw new Error(`the app next.config.* at --app-commit must name ${catalogPackage} in transpilePackages; fix it because the preview cannot compile generated components`);
  }

  let screenSource = null;
  let screen = null;
  let brief = null;
  let observeConfig = null;
  if (hasScreen) {
    screen = safeRelative(options.screen, '--screen');
    const result = processResult('git', ['-C', appRepository, 'show', `${appCommit}:${screen}`], repositoryRoot);
    if (result.status !== 0) {
      throw new Error(`screen ${screen} is missing at --app-commit ${appCommit}; fix --screen or --app-commit and try again`);
    }
    screenSource = result.stdout;
    const observeFile = path.resolve(options.observe);
    requireFile(observeFile, 'observe config', 'fix --observe and try again');
    try {
      const config = JSON.parse(readFileSync(observeFile, 'utf8'));
      if (config === null || typeof config !== 'object' || Array.isArray(config)
        || typeof config.originalUrl !== 'string' || !config.originalUrl
        || typeof config.rebuiltUrl !== 'string' || !config.rebuiltUrl
        || !Array.isArray(config.pageStates) || config.pageStates.length === 0) {
        throw new Error('expected originalUrl, rebuiltUrl, and a non-empty pageStates array');
      }
      observeConfig = {
        originalUrl: config.originalUrl,
        rebuiltUrl: config.rebuiltUrl,
        commit: appCommit,
        pageStates: config.pageStates,
      };
    } catch (error) {
      throw new Error(`observe config is invalid at ${observeFile}: ${error.message}; fix --observe and try again`);
    }
  } else {
    brief = path.resolve(options.brief);
    requireFile(brief, 'brief', 'fix --brief and try again');
  }

  // Apply proves fail, then pass on its target files (CLS-163): each one is a
  // file at --app-commit, written to job.targets so the one command carries them.
  const targets = [];
  for (const target of options.targets ?? []) {
    if (!hasScreen) {
      throw new Error('--target requires --screen; only an Apply job has targets; remove --target or choose a screen and try again');
    }
    const file = safeRelative(target, '--target');
    if (targets.includes(file)) throw new Error(`--target ${file} is given twice; give each target once and try again`);
    const kind = processResult('git', ['-C', appRepository, 'cat-file', '-t', `${appCommit}:${file}`], repositoryRoot);
    if (kind.status !== 0 || kind.stdout.trim() !== 'blob') {
      throw new Error(`--target ${file} is not a file at --app-commit ${appCommit}; fix --target or --app-commit and try again`);
    }
    targets.push(file);
  }

  let behaviours = null;
  if (options.behaviours !== undefined) {
    const listFile = path.resolve(options.behaviours);
    requireFile(listFile, 'behaviours file', 'fix --behaviours and try again');
    // Keep the exact list checked against the pinned source for the job.
    behaviours = readFileSync(listFile, 'utf8');
    if (hasScreen) {
      const coverage = checkSourceCoverage({ source: screenSource, screen, listSource: behaviours, listFile });
      if (coverage.missing.length || coverage.problems.length) {
        throw new Error(`Handler check refused for ${screen}: ${formatCoverageRefusal(coverage)}. Fix --behaviours and try again.`);
      }
    }
  }
  let reference = null;
  if (options.reference !== undefined) {
    reference = path.resolve(options.reference);
    requireDirectory(reference, 'reference folder', 'fix --reference and try again');
  }

  const branch = `run/${options.id}`;
  branchAvailable(repositoryRoot, branch);
  branchAvailable(appRepository, branch);
  requireEnvironment({
    appRepository,
    chain: hasScreen ? 'apply-try' : 'creative-try',
    jobsRoot,
    lockFile: options.lockFile,
    options,
    observeConfig,
  });
  return {
    appCommit,
    appRepository,
    behaviours,
    branch,
    brief,
    chain: hasScreen ? 'apply-try' : 'creative-try',
    designCommit,
    designModules,
    jobFolder,
    jobsRoot,
    observeConfig,
    reference,
    runFolder,
    runsRoot,
    screen,
    screenSource,
    targets,
  };
}

function readJobRecord(jobFolder) {
  const file = path.join(jobFolder, 'job.json');
  requireFile(file, 'job record', 'fix --id or --jobs-root and try again');
  try {
    const job = JSON.parse(readFileSync(file, 'utf8'));
    if (job === null || typeof job !== 'object' || Array.isArray(job)) throw new Error('record is not an object');
    return job;
  } catch (error) {
    throw new Error(`job record is invalid at ${file}: ${error.message}; repair the job record and try again`);
  }
}

function resumePreflight(options) {
  requireId(options.id);
  const jobsRoot = path.resolve(options.jobsRoot);
  const runsRoot = path.resolve(options.runsRoot ?? path.join(homedir(), 'NovaCaelum_code', '_runs'));
  const jobFolder = path.join(jobsRoot, options.id);
  const runFolder = path.join(runsRoot, options.id);
  const job = readJobRecord(jobFolder);
  if (job.id !== options.id) {
    throw new Error(`job record at ${jobFolder} names id ${JSON.stringify(job.id)} instead of ${JSON.stringify(options.id)}; fix --id or the job record and try again`);
  }
  if (typeof job.chain !== 'string' || !job.chain) {
    throw new Error(`job record at ${jobFolder} has no chain; repair the job record and try again`);
  }
  requireDirectory(runFolder, 'run folder', 'fix --id or --runs-root and try again');
  const designSystemWorktree = path.join(runFolder, 'ds');
  const appWorktree = path.join(runFolder, 'app');
  requireDirectory(designSystemWorktree, 'design-system run worktree', 'restore the paused run worktree and try again');
  requireDirectory(appWorktree, 'app run worktree', 'restore the paused run worktree and try again');
  const appRepository = typeof job.appRepository === 'string' && job.appRepository
    ? path.resolve(job.appRepository)
    : mainCheckout(appWorktree);
  const designRepository = mainCheckout(designSystemWorktree);
  requireEnvironment({
    appRepository,
    chain: job.chain,
    designRepository,
    jobFolder,
    jobsRoot,
    observeConfig: job.chain === 'apply-try'
      ? JSON.parse(readFileSync(path.join(jobFolder, 'observe.json'), 'utf8'))
      : null,
    lockFile: options.lockFile,
    options,
  });
  restoreHookShims(designRepository, designSystemWorktree);
  restoreHookShims(appRepository, appWorktree);
  return {
    chain: job.chain,
    behaviourVerified: job.behaviourVerified === true,
    jobFolder,
    jobsRoot,
    appRepository,
    runFolder,
    runsRoot,
  };
}

function baseSummary(prepared, worktrees, copyMethods, behaviourVerified, designSystemPush) {
  return {
    chain: prepared.chain,
    jobFolder: prepared.jobFolder,
    runFolder: prepared.runFolder,
    designSystemWorktree: worktrees.designSystem,
    appWorktree: worktrees.app,
    behaviourVerified,
    behaviour: behaviourVerified ? 'behaviour verified' : 'behaviour not verified',
    copyMethods,
    designSystemPush,
    previewCommand: `npm run dev --prefix ${worktrees.app}`,
  };
}

export class TryRunError extends Error {
  constructor(message, summary, { exitCode = 1, passthrough = '' } = {}) {
    super(message);
    this.summary = summary;
    this.exitCode = exitCode;
    this.passthrough = passthrough;
  }
}

function prepareFreshJob(prepared, options, worktrees, copyMethods, runner) {
  const behaviourVerified = prepared.behaviours !== null;
  mkdirSync(prepared.jobsRoot, { recursive: true });
  mkdirSync(prepared.jobFolder);
  mkdirSync(prepared.runFolder, { recursive: true });
  writeFileSync(path.join(prepared.jobFolder, 'job.json'), `${JSON.stringify({
    id: options.id,
    chain: prepared.chain,
    platform: options.platform,
    ...(prepared.targets.length ? { targets: prepared.targets } : {}),
    behaviourVerified,
    kindAnswers: path.join(prepared.jobsRoot, 'kind-answers.json'),
    appRepository: prepared.appRepository,
    tryBase: { designSystem: prepared.designCommit, app: prepared.appCommit },
    app: { folder: worktrees.app },
    designSystem: { folder: worktrees.designSystem },
  }, null, 2)}\n`);
  if (prepared.screenSource !== null) writeFileSync(path.join(prepared.jobFolder, 'source-screen'), prepared.screenSource);
  else copyFileSync(prepared.brief, path.join(prepared.jobFolder, 'brief.md'));
  if (prepared.observeConfig !== null) {
    writeFileSync(path.join(prepared.jobFolder, 'observe.json'), `${JSON.stringify(prepared.observeConfig, null, 2)}\n`);
  }
  if (prepared.behaviours !== null) writeFileSync(path.join(prepared.jobFolder, 'behaviours.json'), prepared.behaviours);
  else writeFileSync(path.join(prepared.jobFolder, 'behaviours.json'), `${JSON.stringify({ screen: 'source-screen', lines: [] }, null, 2)}\n`);
  if (prepared.reference) cpSync(prepared.reference, path.join(prepared.jobFolder, 'reference'), { recursive: true });
  else {
    mkdirSync(path.join(prepared.jobFolder, 'reference'));
    writeFileSync(path.join(prepared.jobFolder, 'reference', 'NONE.md'), 'No reference was supplied for this scratch job.\n');
  }

  git(
    repositoryRoot,
    ['worktree', 'add', '-b', prepared.branch, worktrees.designSystem, prepared.designCommit],
    'creating the design-system run worktree',
    'fix the Git worktree error and retry with a new --id',
  );
  git(
    prepared.appRepository,
    ['worktree', 'add', '-b', prepared.branch, worktrees.app, prepared.appCommit],
    'creating the app run worktree',
    'fix the Git worktree error and retry with a new --id',
  );
  restoreHookShims(repositoryRoot, worktrees.designSystem);
  restoreHookShims(prepared.appRepository, worktrees.app);
  copyMethods.designSystemNodeModules = copyDirectory(prepared.designModules, path.join(worktrees.designSystem, 'node_modules'));
  copyMethods.appNodeModules = installAppDependencies(worktrees.app, runner);
}

function recordedOutcome(jobFolder) {
  let events;
  try {
    events = readEvents(jobFolder);
  } catch (error) {
    return { status: 'failed', failedStep: null, error: error.message };
  }
  const boundary = events.findLastIndex(({ kind }) => kind === 'run.start' || kind === 'run.resume');
  const last = boundary < 0 ? null : events.slice(boundary + 1).at(-1);
  if (last?.kind === 'run.end' && last.status === 'ok') return { status: 'ok' };
  if (last?.kind === 'run.pause' && typeof last.step === 'string' && last.step) {
    return { status: 'paused', pausedAt: last.step };
  }
  const failedStep = events.findLast(({ kind }) => kind === 'node.fail')?.node
    ?? events.findLast(({ kind }) => kind.startsWith('node.'))?.node
    ?? null;
  return {
    status: 'failed',
    failedStep,
    error: 'events.jsonl did not end with run.end status ok or run.pause after the latest run start',
  };
}

export function tryJob(options) {
  const prepared = options.resume ? resumePreflight(options) : preflight(options);
  const worktrees = {
    designSystem: path.join(prepared.runFolder, 'ds'),
    app: path.join(prepared.runFolder, 'app'),
  };
  const behaviourVerified = options.resume ? prepared.behaviourVerified : prepared.behaviours !== null;
  const copyMethods = {};
  const designSystemPush = { atStart: null, afterRun: null };
  if (!options.resume) {
    prepareFreshJob(prepared, options, worktrees, copyMethods, options.runner ?? processResult);
    designSystemPush.atStart = pushRunBranch(worktrees.designSystem, prepared.branch);
    if (designSystemPush.atStart.startsWith('failed:')) {
      throw new Error(
        `design-system push for branch ${prepared.branch} ${designSystemPush.atStart}; fix the origin remote or credentials, then retry with a new --id`,
      );
    }
  }

  const runArgs = [path.join(worktrees.designSystem, 'atelier-engine', 'cli.mjs'), 'run', '--job', prepared.jobFolder];
  if (options.model !== undefined) runArgs.push('--model', options.model);
  const run = processResult(process.execPath, runArgs, worktrees.designSystem);
  designSystemPush.afterRun = pushRunBranch(worktrees.designSystem, `run/${options.id}`);
  const outcome = recordedOutcome(prepared.jobFolder);
  if (run.status !== 0 || outcome.status === 'failed') {
    const summary = {
      ...baseSummary(prepared, worktrees, copyMethods, behaviourVerified, designSystemPush),
      status: 'failed',
      failedStep: outcome.failedStep ?? null,
      error: output(run) || outcome.error,
    };
    throw new TryRunError(`ae try failed${summary.failedStep ? ` at step ${summary.failedStep}` : ''}; inspect the kept worktrees`, summary);
  }
  if (outcome.status === 'paused') {
    const confirmation = path.join(prepared.jobFolder, 'kind-confirm.md');
    const summary = {
      ...baseSummary(prepared, worktrees, copyMethods, behaviourVerified, designSystemPush),
      status: 'paused',
      pausedAt: outcome.pausedAt,
      ...(existsSync(confirmation) ? { confirm: confirmation } : {}),
    };
    const model = options.model ?? process.env.CAELOS_STEP_MODEL ?? '<id>';
    const message = [
      `Next: ae confirm --job ${prepared.jobFolder} …`,
      `Then, from ${worktrees.designSystem}: ae run --job ${prepared.jobFolder} --model ${model}`,
      `Or, to push the run branch too: ae try --resume --id ${options.id} --jobs-root ${prepared.jobsRoot} --runs-root ${prepared.runsRoot} --model ${model}`,
    ].join('\n');
    throw new TryRunError(message, summary, { exitCode: 3, passthrough: run.stdout });
  }

  const packageFilesSync = syncPackageFiles(worktrees.app, worktrees.designSystem);
  packageFilesSync.finish({ keep: true });
  copyMethods.packageFiles = packageFilesSync.entries;
  const cardsReport = writeCardsReport(prepared.jobFolder);
  const finish = prepared.chain === 'apply-try' && readJobRecord(prepared.jobFolder).tryBase
    ? prepareFinishInputs(prepared.jobFolder, worktrees)
    : null;
  return {
    ...baseSummary(prepared, worktrees, copyMethods, behaviourVerified, designSystemPush),
    ...(cardsReport ? { cardsReport } : {}),
    ...(finish ? { finish } : {}),
    status: 'ok',
  };
}
