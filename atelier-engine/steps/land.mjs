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
  return result.stdout.trimEnd();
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

function isInside(folder, candidate) {
  const relative = path.relative(folder, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function targetPackageDirectory(appFolder) {
  const appRoot = realpathSync(appFolder);
  const targetPackageDir = path.resolve(appFolder, 'node_modules', catalogPackage);
  let existingAncestor = targetPackageDir;
  while (!existsSync(existingAncestor)) existingAncestor = path.dirname(existingAncestor);
  const resolvedTarget = path.resolve(
    realpathSync(existingAncestor),
    path.relative(existingAncestor, targetPackageDir),
  );
  if (!isInside(appRoot, resolvedTarget)) {
    fail(`targetPackageDir ${targetPackageDir} resolves outside the run app worktree ${appRoot}`);
  }
  return targetPackageDir;
}

function designSystemProvenance(packageRoot) {
  const dsCommit = git(packageRoot, ['rev-parse', 'HEAD'], 'git read design-system HEAD');
  const status = git(
    packageRoot,
    ['status', '--porcelain=v1', '--untracked-files=all'],
    'git read design-system status',
  );
  const lines = status.split(/\r?\n/u).filter(Boolean);
  return {
    dsCommit,
    dsDirty: lines.length > 0,
    dsDirtyFiles: lines.slice(0, 50).map((line) => line.slice(3).split(' -> ').at(-1)),
  };
}

function packageFilePath(value, index) {
  const label = `package.json files[${index}]`;
  if (typeof value !== 'string' || !value.trim()) {
    fail(`${label} must be a non-empty relative path; fix package.json files and try again`);
  }
  if (path.isAbsolute(value) || path.win32.isAbsolute(value)) {
    fail(`${label} must be relative; fix package.json files and try again`);
  }
  const normalized = path.normalize(value);
  if (normalized === '.' || normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    fail(`${label} must stay inside the package; fix package.json files and try again`);
  }
  return normalized.replace(/[\\/]+$/u, '').split(path.sep).join('/');
}

function slotStylesheets(assemble) {
  if (!Array.isArray(assemble.slotStylesheets)) fail('assemble.slotStylesheets must be an array');
  return [...new Set(assemble.slotStylesheets.map((entry, index) => {
    if (typeof entry !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(entry)) {
      fail(`assemble.slotStylesheets[${index}] must be a safe generated slot entry name`);
    }
    return entry;
  }))];
}

function verifyInstalledSlots(appFolder, entries) {
  const installedPackage = path.join(appFolder, 'node_modules', catalogPackage);
  const packageJson = readJson(path.join(installedPackage, 'package.json'), 'installed package.json');
  if (packageJson.exports?.['./slots/*'] !== './generated/slots/*') {
    fail('syncPackageFiles did not copy the ./slots/* export into the installed package');
  }
  for (const entry of entries) {
    const stylesheet = path.join(installedPackage, 'generated', 'slots', `${entry}.css`);
    try {
      if (!statSync(stylesheet).isFile()) fail('path is not a regular file');
    } catch (error) {
      fail(`syncPackageFiles did not copy generated/slots/${entry}.css into the installed package: ${error.message}`);
    }
  }
}

function addSlotImports(appFolder, entries) {
  if (!entries.length) return null;
  const relativePath = 'app/globals.css';
  const globalsFile = path.join(appFolder, relativePath);
  let previous;
  try {
    previous = readFileSync(globalsFile, 'utf8');
  } catch (error) {
    fail(`${relativePath} could not be read for slot imports: ${error.message}`);
  }
  const imports = entries.map((entry) => `@import "${catalogPackage}/slots/${entry}.css";`);
  const importSet = new Set(imports);
  const lines = previous.split('\n').filter((line) => !importSet.has(line.trim()));
  let insertAt = -1;
  for (const [index, line] of lines.entries()) {
    if (/^\s*@import\s+["']caelos-design-system-catalog\//u.test(line)) insertAt = index;
  }
  if (insertAt < 0) fail(`${relativePath} has no existing ${catalogPackage} imports`);
  lines.splice(insertAt + 1, 0, ...imports);
  const source = lines.join('\n');
  if (source !== previous) writeFileSync(globalsFile, source);
  return { file: globalsFile, previous, relativePath, changed: source !== previous };
}

export function syncPackageFiles(appFolder, packageRoot = repositoryRoot) {
  const targetPackageDir = targetPackageDirectory(appFolder);
  const provenance = designSystemProvenance(packageRoot);
  const packageFile = path.join(packageRoot, 'package.json');
  const packageJson = readJson(packageFile, 'repository package.json');
  if (!Array.isArray(packageJson.files)) {
    fail('repository package.json files must be an array; fix package.json files and try again');
  }
  const declared = packageJson.files.map(packageFilePath);
  const entries = [...new Set([...declared, 'package.json'])];
  const sources = entries.map((entry) => {
    const source = path.join(packageRoot, entry);
    try {
      statSync(source);
    } catch (error) {
      const display = packageJson.files[declared.indexOf(entry)] ?? entry;
      fail(`package.json files entry "${display}" is unavailable at ${source}: ${error.message}; create that path or fix package.json files and try again`);
    }
    return { entry, source };
  });
  const installedPackage = targetPackageDir;
  const installedPackageExisted = existsSync(installedPackage);
  const backupRoot = path.join(
    path.dirname(installedPackage),
    `.${catalogPackage}-land-backup-${process.pid}-${Date.now()}`,
  );
  const synced = [];
  mkdirSync(installedPackage, { recursive: true });
  try {
    for (const [index, { entry, source }] of sources.entries()) {
      const destination = path.join(installedPackage, entry);
      const backup = path.join(backupRoot, String(index));
      const destinationExisted = existsSync(destination);
      if (destinationExisted) {
        mkdirSync(backupRoot, { recursive: true });
        renameSync(destination, backup);
      }
      synced.push({ backup, destination, destinationExisted });
      mkdirSync(path.dirname(destination), { recursive: true });
      cpSync(source, destination, { recursive: true });
    }
  } catch (error) {
    for (const { backup, destination, destinationExisted } of synced.reverse()) {
      rmSync(destination, { recursive: true, force: true });
      if (destinationExisted) renameSync(backup, destination);
    }
    rmSync(backupRoot, { recursive: true, force: true });
    if (!installedPackageExisted) rmSync(installedPackage, { recursive: true, force: true });
    throw error;
  }
  let finished = false;
  return {
    entries,
    installedPackageExisted,
    ...provenance,
    targetPackageDir,
    finish({ keep }) {
      if (finished) return;
      finished = true;
      if (keep) {
        rmSync(backupRoot, { recursive: true, force: true });
        return;
      }
      for (const { backup, destination, destinationExisted } of synced.reverse()) {
        rmSync(destination, { recursive: true, force: true });
        if (destinationExisted) renameSync(backup, destination);
      }
      rmSync(backupRoot, { recursive: true, force: true });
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

function commitScreen({ appFolder, jobId, relativePath, extraPaths = [] }) {
  const paths = [relativePath, ...extraPaths];
  git(appFolder, ['add', '--', ...paths], 'git add assembled screen');
  git(
    appFolder,
    ['commit', '--only', '-m', `engine: ${jobId} assembled ${relativePath}`, '--', ...paths],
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
  const slots = slotStylesheets(assemble);

  const appFolder = appFolderFor(job);
  const destination = assembledDestination(appFolder, assemble.path);
  const relativePath = path.relative(appFolder, destination).split(path.sep).join('/');
  const baseCommit = git(appFolder, ['rev-parse', 'HEAD'], 'git read pre-land app HEAD');
  const typescript = loadTypeScript(appFolder);
  const sourceScreen = path.join(jobFolder, 'source-screen');
  const hadDestination = existsSync(destination);
  const previousSource = hadDestination ? readFileSync(destination) : null;
  let wroteDestination = false;
  let globalsChange = null;
  let keepPackageFiles = false;

  const packageFilesSync = syncPackageFiles(appFolder);

  try {
    verifyInstalledSlots(appFolder, slots);
    globalsChange = addSlotImports(appFolder, slots);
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
      dsCommit: packageFilesSync.dsCommit,
      dsDirty: packageFilesSync.dsDirty,
      dsDirtyFiles: packageFilesSync.dsDirtyFiles,
      targetPackageDir: packageFilesSync.targetPackageDir,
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

    record.commit = commitScreen({
      appFolder,
      jobId: job.id,
      relativePath,
      extraPaths: globalsChange?.changed ? [globalsChange.relativePath] : [],
    });
    writeFileSync(path.join(jobFolder, 'land.json'), `${JSON.stringify(record, null, 2)}\n`);
    wroteDestination = false;
    globalsChange = null;
    keepPackageFiles = packageFilesSync.installedPackageExisted;
    return record;
  } finally {
    if (wroteDestination) {
      if (hadDestination) writeFileSync(destination, previousSource);
      else rmSync(destination, { force: true });
    }
    if (globalsChange?.changed) writeFileSync(globalsChange.file, globalsChange.previous);
    packageFilesSync.finish({ keep: keepPackageFiles });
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
