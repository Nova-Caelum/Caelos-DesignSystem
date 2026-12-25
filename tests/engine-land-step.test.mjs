import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const landStep = path.join(repository, 'atelier-engine', 'steps', 'land.mjs');
const fixtureRoot = path.join(repository, 'tests', 'fixtures', 'land-step');
const appFixture = path.join(repository, 'tests', 'fixtures', 'engine-finish', 'app');
let defaultDesignSystem;
let defaultDesignSystemRoot;

function command(cwd, commandName, ...args) {
  const result = spawnSync(commandName, args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, `${commandName} ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
}

async function removeFixture(root) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      return;
    } catch (error) {
      if (!['EBUSY', 'ENOTEMPTY', 'EPERM'].includes(error.code) || attempt === 9) throw error;
      await delay(100);
    }
  }
}

function makeApp(root) {
  const app = path.join(root, 'app-repository');
  cpSync(appFixture, app, { recursive: true });
  for (const name of [
    'design-system-enforcer-gate.config.json', 'package.json', 'tokens.css', 'tsconfig.json',
  ]) {
    copyFileSync(path.join(fixtureRoot, name), path.join(app, name));
  }
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  writeFileSync(path.join(app, '.gitignore'), 'node_modules/\n');
  const appModules = path.join(app, 'node_modules');
  mkdirSync(path.join(appModules, 'caelos-design-system-catalog', 'generated'), { recursive: true });
  writeFileSync(path.join(appModules, 'caelos-design-system-catalog', 'generated', 'stale.ts'), 'stale\n');
  const typescript = [
    path.join(repository, 'node_modules', 'typescript'),
    ...(process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean)
      .map((root) => path.join(root, 'typescript')),
  ].find((folder) => existsSync(path.join(folder, 'package.json')));
  assert.ok(typescript, 'no TypeScript installation found next to the repository or in NODE_PATH');
  symlinkSync(typescript, path.join(appModules, 'typescript'), 'dir');
  command(app, 'git', 'init', '--quiet');
  command(app, 'git', 'config', 'user.name', 'land-step-test');
  command(app, 'git', 'config', 'user.email', 'land-step-test@example.invalid');
  command(app, 'git', 'add', '--all');
  command(app, 'git', 'commit', '--quiet', '-m', 'app fixture base');
  return app;
}

function makeJob(root, {
  app,
  assemblePath = 'app/landed/page.tsx',
  source = 'safe-page.tsx',
  original = null,
  configure = true,
  slotStylesheets = [],
} = {}) {
  const jobFolder = path.join(root, 'job');
  mkdirSync(jobFolder);
  const job = { id: 'land-step-fixture', chain: 'apply-try' };
  if (configure) job.app = { folder: app };
  writeFileSync(path.join(jobFolder, 'job.json'), `${JSON.stringify(job, null, 2)}\n`);
  const fixtureSource = readFileSync(path.join(fixtureRoot, source), 'utf8');
  const assembledSource = fixtureSource.replace('__RAW_COLOUR__', `#${['ff', '00', '00'].join('')}`);
  writeFileSync(path.join(jobFolder, 'assemble.json'), `${JSON.stringify({
    path: assemblePath,
    source: assembledSource,
    importedEntries: [],
    slotStylesheets,
    handlers: [],
  }, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'handler-count.json'), '{}\n');
  if (original) copyFileSync(path.join(fixtureRoot, original), path.join(jobFolder, 'source-screen'));
  return jobFolder;
}

function runLand(jobFolder) {
  assert.ok(defaultDesignSystem, 'default design-system fixture was not prepared');
  return runLandFrom(defaultDesignSystem, jobFolder);
}

function runLandFrom(designSystem, jobFolder) {
  return spawnSync(process.execPath, [path.join(designSystem, 'atelier-engine', 'steps', 'land.mjs'), 'land', '--job', jobFolder], {
    cwd: designSystem, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function makePackageFixture(root, files, { dirtyFile = null } = {}) {
  const designSystem = path.join(root, 'design-system');
  cpSync(repository, designSystem, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH]
    .find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'test needs the repository node_modules or NODE_PATH');
  symlinkSync(modules, path.join(designSystem, 'node_modules'), 'dir');
  const packageJson = JSON.parse(readFileSync(path.join(designSystem, 'package.json'), 'utf8'));
  packageJson.files = files;
  writeFileSync(path.join(designSystem, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
  mkdirSync(path.join(designSystem, 'src', 'extra'), { recursive: true });
  copyFileSync(
    path.join(fixtureRoot, 'extra-package-file.ts'),
    path.join(designSystem, 'src', 'extra', 'index.ts'),
  );
  command(designSystem, 'git', 'init', '--quiet');
  command(designSystem, 'git', 'config', 'gc.auto', '0');
  command(designSystem, 'git', 'config', 'maintenance.auto', 'false');
  command(designSystem, 'git', 'config', 'user.name', 'land-step-test');
  command(designSystem, 'git', 'config', 'user.email', 'land-step-test@example.invalid');
  command(designSystem, 'git', 'add', '--all');
  command(designSystem, 'git', 'commit', '--quiet', '-m', 'design-system fixture base');
  if (dirtyFile) writeFileSync(path.join(designSystem, dirtyFile), 'uncommitted\n');
  return designSystem;
}

test.before(() => {
  defaultDesignSystemRoot = mkdtempSync(path.join(tmpdir(), 'engine-land-design-system-'));
  const packageJson = JSON.parse(readFileSync(path.join(repository, 'package.json'), 'utf8'));
  defaultDesignSystem = makePackageFixture(defaultDesignSystemRoot, packageJson.files);
});

test.after(() => rmSync(defaultDesignSystemRoot, { recursive: true, force: true }));

function directorySnapshot(root, relative = '') {
  return readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const entryRelative = path.join(relative, entry.name);
    if (entry.isDirectory()) return directorySnapshot(root, entryRelative);
    assert.equal(entry.isFile(), true, `unexpected non-file in fixture snapshot: ${entryRelative}`);
    return [[entryRelative.split(path.sep).join('/'), readFileSync(path.join(root, entryRelative), 'utf8')]];
  });
}

test('a safe assemble.path is written, committed, checked, and recorded', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-safe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  const baseCommit = command(app, 'git', 'rev-parse', 'HEAD');
  const jobFolder = makeJob(root, { app });

  const result = runLand(jobFolder);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const relative = 'app/landed/page.tsx';
  const source = readFileSync(path.join(fixtureRoot, 'safe-page.tsx'), 'utf8');
  assert.equal(readFileSync(path.join(app, relative), 'utf8'), source);
  const commit = command(app, 'git', 'rev-parse', 'HEAD');
  assert.notEqual(commit, baseCommit);
  assert.equal(command(app, 'git', 'show', `${commit}:${relative}`), source.trim());
  assert.equal(command(app, 'git', 'show', '--format=%s', '--no-patch', commit), `engine: land-step-fixture assembled ${relative}`);
  assert.deepEqual(command(app, 'git', 'show', '--format=', '--name-only', commit).split('\n').filter(Boolean), [relative]);

  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.deepEqual(record, {
    jobId: 'land-step-fixture',
    appFolder: realpathSync(app),
    path: relative,
    baseCommit,
    commit,
    dsCommit: record.dsCommit,
    dsDirty: record.dsDirty,
    dsDirtyFiles: record.dsDirtyFiles,
    targetPackageDir: record.targetPackageDir,
    checkApp: {
      exitCode: 0,
      summary: record.checkApp.summary,
    },
    exports: 'no original',
    typecheck: {
      before: 0,
      after: 0,
      new: [],
    },
  });
  assert.equal(typeof record.dsCommit, 'string');
  assert.equal(typeof record.dsDirty, 'boolean');
  assert.ok(Array.isArray(record.dsDirtyFiles));
  assert.equal(record.targetPackageDir, path.join(realpathSync(app), 'node_modules', 'caelos-design-system-catalog'));
  assert.match(record.checkApp.summary, /Shrink-only catalog ratchet passed/u);
  assert.equal(command(app, 'git', 'status', '--porcelain'), '');
});

test('land refuses a screen that drops an original named export without committing', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-export-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  const baseCommit = command(app, 'git', 'rev-parse', 'HEAD');
  const jobFolder = makeJob(root, {
    app,
    source: 'default-chat-screen.tsx',
    original: 'named-chat-screen.tsx',
  });

  const result = runLand(jobFolder);
  assert.notEqual(result.status, 0, 'missing export unexpectedly passed');
  assert.match(result.stderr, /missing exports?: ChatScreen/u);
  assert.equal(command(app, 'git', 'rev-parse', 'HEAD'), baseCommit);
  assert.equal(existsSync(path.join(app, 'app/landed/page.tsx')), false);
  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.deepEqual(record.exports, {
    original: ['ChatScreen', 'default'],
    landed: ['default'],
    missing: ['ChatScreen'],
  });
});

test('land refuses a screen with a new type error without committing', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-type-error-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  const baseCommit = command(app, 'git', 'rev-parse', 'HEAD');
  const jobFolder = makeJob(root, { app, source: 'type-error-page.tsx' });

  const result = runLand(jobFolder);
  assert.notEqual(result.status, 0, 'new type error unexpectedly passed');
  assert.match(result.stderr, /Type 'string' is not assignable to type 'number'/u);
  assert.equal(command(app, 'git', 'rev-parse', 'HEAD'), baseCommit);
  assert.equal(existsSync(path.join(app, 'app/landed/page.tsx')), false);
  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.equal(record.typecheck.before, 0);
  assert.equal(record.typecheck.after, 1);
  assert.equal(record.typecheck.new.length, 1);
  assert.match(record.typecheck.new[0], /app\/landed\/page\.tsx: Type 'string'/u);
});

test('a pre-existing type error is reported but does not fail land', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-existing-type-error-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  copyFileSync(path.join(fixtureRoot, 'pre-existing-type-error.tsx'), path.join(app, 'app', 'broken.tsx'));
  command(app, 'git', 'add', 'app/broken.tsx');
  command(app, 'git', 'commit', '--quiet', '-m', 'add existing type error');
  const jobFolder = makeJob(root, { app });

  const result = runLand(jobFolder);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.equal(record.typecheck.before, 1);
  assert.equal(record.typecheck.after, 1);
  assert.deepEqual(record.typecheck.new, []);
});

test('a brief job records that there is no original export surface', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-brief-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  const jobFolder = makeJob(root, { app });

  const result = runLand(jobFolder);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.equal(record.exports, 'no original');
});

test('land syncs every package files path and package.json into the app package', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-generated-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const designSystem = makePackageFixture(root, ['generated/', 'src/extra/']);
  const app = makeApp(root);
  const jobFolder = makeJob(root, { app });

  const result = runLandFrom(designSystem, jobFolder);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const installedPackage = path.join(app, 'node_modules', 'caelos-design-system-catalog');
  const installedGenerated = path.join(installedPackage, 'generated');
  assert.deepEqual(directorySnapshot(installedGenerated), directorySnapshot(path.join(designSystem, 'generated')));
  assert.equal(existsSync(path.join(installedGenerated, 'stale.ts')), false);
  assert.deepEqual(
    directorySnapshot(path.join(installedPackage, 'src', 'extra')),
    directorySnapshot(path.join(designSystem, 'src', 'extra')),
  );
  assert.equal(
    readFileSync(path.join(installedPackage, 'package.json'), 'utf8'),
    readFileSync(path.join(designSystem, 'package.json'), 'utf8'),
  );
});

test('land records the dirty design-system commit and copied package target', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-provenance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const designSystem = makePackageFixture(root, ['generated/', 'src/extra/'], {
    dirtyFile: 'uncommitted.txt',
  });
  const app = makeApp(root);
  const jobFolder = makeJob(root, { app });

  const result = runLandFrom(designSystem, jobFolder);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.equal(record.dsCommit, command(designSystem, 'git', 'rev-parse', 'HEAD'));
  assert.equal(record.dsDirty, true);
  assert.deepEqual(record.dsDirtyFiles, ['uncommitted.txt']);
  assert.equal(
    record.targetPackageDir,
    path.join(realpathSync(app), 'node_modules', 'caelos-design-system-catalog'),
  );
});

test('land refuses a package target outside the run app worktree', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-external-package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  const sharedModules = path.join(root, 'shared-node-modules');
  renameSync(path.join(app, 'node_modules'), sharedModules);
  symlinkSync(sharedModules, path.join(app, 'node_modules'), 'dir');
  const jobFolder = makeJob(root, { app });

  const result = runLand(jobFolder);
  assert.notEqual(result.status, 0, 'external target unexpectedly passed');
  assert.match(result.stderr, /targetPackageDir.*outside.*app worktree/iu);
  assert.equal(existsSync(path.join(jobFolder, 'land.json')), false);
});

test('land imports each slot stylesheet exactly once after the existing catalog imports', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-slot-import-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  mkdirSync(path.join(app, 'app'), { recursive: true });
  writeFileSync(path.join(app, 'app', 'globals.css'), [
    '@import "caelos-design-system-catalog/tokens.css";',
    '@import "caelos-design-system-catalog/tailwind-theme.css";',
    '',
    'body { margin: 0; }',
    '',
  ].join('\n'));
  command(app, 'git', 'add', 'app/globals.css');
  command(app, 'git', 'commit', '--quiet', '-m', 'add globals');
  const jobFolder = makeJob(root, {
    app,
    slotStylesheets: ['units.chat.composer-root', 'units.chat.composer-root'],
  });

  const result = runLand(jobFolder);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const globals = readFileSync(path.join(app, 'app', 'globals.css'), 'utf8');
  const slotImport = '@import "caelos-design-system-catalog/slots/units.chat.composer-root.css";';
  assert.equal(globals.split(slotImport).length - 1, 1);
  assert.ok(globals.indexOf(slotImport) > globals.indexOf('tailwind-theme.css'));
  assert.ok(globals.indexOf(slotImport) < globals.indexOf('body {'));
  const installed = path.join(app, 'node_modules', 'caelos-design-system-catalog');
  assert.equal(existsSync(path.join(installed, 'generated', 'slots', 'units.chat.composer-root.css')), true);
  assert.equal(
    JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8')).exports['./slots/*'],
    './generated/slots/*',
  );
});

test('land refuses a missing package files path and names the fix', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-missing-package-file-'));
  t.after(() => removeFixture(root));
  const designSystem = makePackageFixture(root, ['generated/', 'src/missing/']);
  const app = makeApp(root);
  const jobFolder = makeJob(root, { app });

  const result = runLandFrom(designSystem, jobFolder);
  assert.notEqual(result.status, 0, 'missing package files path unexpectedly passed');
  assert.match(result.stderr, /src\/missing\//u);
  assert.match(result.stderr, /fix package\.json files/iu);
});

test('unsafe assemble.path values are refused without writing outside the app', async (t) => {
  const cases = [
    { name: 'absolute', value: '/etc/x.tsx' },
    { name: 'parent', value: '../outside.tsx', outside: 'outside.tsx' },
    { name: 'nested parent', value: 'app/../../outside.tsx', outside: 'outside.tsx' },
    { name: 'escaping symlink', value: 'escape/x.tsx', symlink: true },
  ];

  for (const unsafe of cases) {
    await t.test(unsafe.name, () => {
      const root = mkdtempSync(path.join(tmpdir(), `engine-land-${unsafe.name.replaceAll(' ', '-')}-`));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const app = makeApp(root);
      const baseCommit = command(app, 'git', 'rev-parse', 'HEAD');
      let outside;
      if (unsafe.symlink) {
        outside = path.join(root, 'outside-folder', 'x.tsx');
        mkdirSync(path.dirname(outside));
        symlinkSync(path.dirname(outside), path.join(app, 'escape'), 'dir');
        assert.equal(lstatSync(path.join(app, 'escape')).isSymbolicLink(), true);
      } else if (unsafe.outside) {
        outside = path.join(root, unsafe.outside);
      }
      const jobFolder = makeJob(root, { app, assemblePath: unsafe.value });

      const result = runLand(jobFolder);
      assert.notEqual(result.status, 0, 'unsafe path unexpectedly passed');
      assert.match(result.stderr, /assemble\.path/u);
      if (outside) assert.equal(existsSync(outside), false, `${outside} was written`);
      assert.equal(command(app, 'git', 'rev-parse', 'HEAD'), baseCommit);
      assert.equal(existsSync(path.join(jobFolder, 'land.json')), false);
    });
  }
});

test('land refuses a job with no app folder configured', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-no-app-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const jobFolder = makeJob(root, { configure: false });

  const result = runLand(jobFolder);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /job\.app\.folder/u);
  assert.match(result.stderr, /job\.finish\.app\.folder/u);
  assert.equal(existsSync(path.join(jobFolder, 'land.json')), false);
});

test('a failing app check fails land and includes the gate output', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-land-check-fail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root);
  const baseCommit = command(app, 'git', 'rev-parse', 'HEAD');
  const jobFolder = makeJob(root, { app, source: 'raw-colour-page.tsx' });

  const result = runLand(jobFolder);
  assert.notEqual(result.status, 0, 'raw colour unexpectedly passed');
  assert.match(result.stderr, /app\/landed\/page\.tsx/u);
  assert.match(result.stderr, /(colour|page-paint|raw-style)/u);
  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.notEqual(record.checkApp.exitCode, 0);
  assert.match(record.checkApp.summary, /app\/landed\/page\.tsx/u);
  assert.match(result.stderr, new RegExp(record.checkApp.summary.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
  assert.equal(command(app, 'git', 'rev-parse', 'HEAD'), baseCommit);
  assert.equal(existsSync(path.join(app, 'app/landed/page.tsx')), false);
});
