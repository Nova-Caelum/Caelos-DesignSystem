import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { safePath } from '../lib/clean-run.mjs';

const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const checkAppScript = path.join(repositoryRoot, 'scripts', 'check-app.mjs');
const catalogPackage = 'caelos-design-system-catalog';
const maxBuffer = 16 * 1024 * 1024;
const require = createRequire(import.meta.url);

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

function requireDirectory(folder, label) {
  try {
    if (!statSync(folder).isDirectory()) fail('path is not a directory');
  } catch (error) {
    fail(`${label} is unavailable at ${folder}: ${error.message}`);
  }
}

function syncGenerated(appFolder) {
  const source = path.join(repositoryRoot, 'generated');
  const installedPackage = path.join(appFolder, 'node_modules', catalogPackage);
  const destination = path.join(installedPackage, 'generated');
  const installedPackageExisted = existsSync(installedPackage);
  const destinationExisted = existsSync(destination);
  const backup = path.join(installedPackage, `.generated-land-backup-${process.pid}-${Date.now()}`);
  requireDirectory(source, 'repository generated directory');
  mkdirSync(installedPackage, { recursive: true });
  if (destinationExisted) renameSync(destination, backup);
  try {
    cpSync(source, destination, { recursive: true });
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    if (destinationExisted) renameSync(backup, destination);
    if (!installedPackageExisted) rmSync(installedPackage, { recursive: true, force: true });
    throw error;
  }
  return {
    installedPackageExisted,
    finish({ keep }) {
      if (keep) {
        rmSync(backup, { recursive: true, force: true });
        return;
      }
      rmSync(destination, { recursive: true, force: true });
      if (destinationExisted) renameSync(backup, destination);
      if (!installedPackageExisted) rmSync(installedPackage, { recursive: true, force: true });
    },
  };
}

function loadTypeScript(appFolder) {
  const candidates = [
    path.join(appFolder, 'node_modules', 'typescript'),
    path.join(repositoryRoot, 'node_modules', 'typescript'),
  ];
  const failures = [];
  for (const candidate of candidates) {
    if (!existsSync(path.join(candidate, 'package.json'))) {
      failures.push(`${candidate} is missing`);
      continue;
    }
    try {
      return require(candidate);
    } catch (error) {
      failures.push(`${candidate} could not be loaded: ${error.message}`);
    }
  }
  fail(`TypeScript is unavailable from the app and design-system repository (${failures.join('; ')})`);
}

function exportedNames(ts, file, source) {
  const resolvedFile = path.resolve(file);
  const options = {
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    noEmit: true,
    noLib: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.Latest,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (candidate) => path.resolve(candidate) === resolvedFile || ts.sys.fileExists(candidate);
  host.readFile = (candidate) => (
    path.resolve(candidate) === resolvedFile ? source : ts.sys.readFile(candidate)
  );
  host.getSourceFile = (candidate, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (path.resolve(candidate) === resolvedFile) {
      return ts.createSourceFile(
        candidate,
        source,
        languageVersion,
        true,
        candidate.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
    }
    return getSourceFile(candidate, languageVersion, onError, shouldCreateNewSourceFile);
  };
  const program = ts.createProgram([resolvedFile], options, host);
  const sourceFile = program.getSourceFile(resolvedFile);
  const moduleSymbol = sourceFile && program.getTypeChecker().getSymbolAtLocation(sourceFile);
  if (!sourceFile || !moduleSymbol) return [];
  return program.getTypeChecker().getExportsOfModule(moduleSymbol)
    .map((symbol) => symbol.getName())
    .filter((name) => name !== 'export=')
    .sort((left, right) => left.localeCompare(right));
}

function normalizedDiagnosticFile(appFolder, file) {
  const absolute = path.isAbsolute(file) ? file : path.resolve(appFolder, file);
  const relative = path.relative(appFolder, absolute);
  if (relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join('/');
  }
  return path.normalize(file).split(path.sep).join('/');
}

function typecheckDiagnostics(appFolder, text) {
  const diagnostics = [];
  const clean = text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '');
  for (const line of clean.split(/\r?\n/u)) {
    const located = /^(.*)\(\d+,\d+\): error TS\d+: (.+)$/u.exec(line);
    if (located) {
      diagnostics.push({ file: normalizedDiagnosticFile(appFolder, located[1]), message: located[2] });
      continue;
    }
    const global = /^error TS\d+: (.+)$/u.exec(line);
    if (global) diagnostics.push({ file: '<global>', message: global[1] });
  }
  return diagnostics;
}

function runTypecheck(appFolder) {
  const packageJson = readJson(path.join(appFolder, 'package.json'), 'app package.json');
  if (typeof packageJson.scripts?.typecheck !== 'string' || !packageJson.scripts.typecheck.trim()) {
    return [];
  }
  const result = spawnSync('npm', ['run', 'typecheck'], {
    cwd: appFolder,
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
  });
  const summary = result.error
    ? `app typecheck could not start: ${result.error.message}`
    : output(result);
  const diagnostics = typecheckDiagnostics(appFolder, summary);
  if (result.error || (result.status !== 0 && diagnostics.length === 0)) {
    fail(`app typecheck exited ${result.status ?? 2}${summary ? `:\n${summary}` : ''}`);
  }
  return diagnostics;
}

function diagnosticText(diagnostic) {
  return `${diagnostic.file}: ${diagnostic.message}`;
}

function typecheckRecord(before, after) {
  const beforeKeys = new Set(before.map(diagnosticText));
  const newErrors = [...new Set(after.map(diagnosticText).filter((error) => !beforeKeys.has(error)))];
  return { before: before.length, after: after.length, new: newErrors };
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
  const typescript = loadTypeScript(appFolder);
  const sourceScreen = path.join(jobFolder, 'source-screen');
  const hadDestination = existsSync(destination);
  const previousSource = hadDestination ? readFileSync(destination) : null;
  let wroteDestination = false;
  let keepGenerated = false;

  const generatedSync = syncGenerated(appFolder);

  try {
    const before = runTypecheck(appFolder);
    const originalExports = existsSync(sourceScreen)
      ? exportedNames(typescript, destination, readFileSync(sourceScreen, 'utf8'))
      : null;
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, assemble.source);
    wroteDestination = true;

    const landedExports = originalExports === null
      ? null
      : exportedNames(typescript, destination, assemble.source);
    const exportsRecord = originalExports === null
      ? 'no original'
      : {
        original: originalExports,
        landed: landedExports,
        missing: originalExports.filter((name) => !landedExports.includes(name)),
      };
    const after = runTypecheck(appFolder);
    const typecheck = typecheckRecord(before, after);
    const checkApp = runAppCheck(appFolder, baseCommit);
    const record = {
      jobId: job.id,
      appFolder,
      path: relativePath,
      baseCommit,
      commit: null,
      checkApp,
      exports: exportsRecord,
      typecheck,
    };
    const refusals = [];
    if (exportsRecord !== 'no original' && exportsRecord.missing.length > 0) {
      refusals.push(`missing exports: ${exportsRecord.missing.join(', ')}`);
    }
    if (typecheck.new.length > 0) {
      refusals.push(`new typecheck errors:\n${typecheck.new.join('\n')}`);
    }
    if (checkApp.exitCode !== 0) {
      refusals.push(`check:app exited ${checkApp.exitCode}${checkApp.summary ? `:\n${checkApp.summary}` : ''}`);
    }
    if (refusals.length > 0) {
      writeFileSync(path.join(jobFolder, 'land.json'), `${JSON.stringify(record, null, 2)}\n`);
      fail(refusals.join('\n'));
    }

    record.commit = commitScreen({ appFolder, jobId: job.id, relativePath });
    writeFileSync(path.join(jobFolder, 'land.json'), `${JSON.stringify(record, null, 2)}\n`);
    wroteDestination = false;
    keepGenerated = generatedSync.installedPackageExisted;
    return record;
  } finally {
    if (wroteDestination) {
      if (hadDestination) writeFileSync(destination, previousSource);
      else rmSync(destination, { force: true });
    }
    generatedSync.finish({ keep: keepGenerated });
  }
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
