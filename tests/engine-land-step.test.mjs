import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const landStep = path.join(repository, 'engine', 'steps', 'land.mjs');
const fixtureRoot = path.join(repository, 'tests', 'fixtures', 'land-step');
const appFixture = path.join(repository, 'tests', 'fixtures', 'engine-finish', 'app');

function command(cwd, commandName, ...args) {
  const result = spawnSync(commandName, args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, `${commandName} ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
}

function makeApp(root) {
  const app = path.join(root, 'app-repository');
  cpSync(appFixture, app, { recursive: true });
  for (const name of ['design-system-enforcer-gate.config.json', 'tokens.css']) {
    copyFileSync(path.join(fixtureRoot, name), path.join(app, name));
  }
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  command(app, 'git', 'init', '--quiet');
  command(app, 'git', 'config', 'user.name', 'land-step-test');
  command(app, 'git', 'config', 'user.email', 'land-step-test@example.invalid');
  command(app, 'git', 'add', '--all');
  command(app, 'git', 'commit', '--quiet', '-m', 'app fixture base');
  return app;
}

function makeJob(root, { app, assemblePath = 'app/landed/page.tsx', source = 'safe-page.tsx', configure = true } = {}) {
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
    handlers: [],
  }, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'handler-count.json'), '{}\n');
  return jobFolder;
}

function runLand(jobFolder) {
  return spawnSync(process.execPath, [landStep, 'land', '--job', jobFolder], {
    cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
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
    checkApp: {
      exitCode: 0,
      summary: record.checkApp.summary,
    },
  });
  assert.match(record.checkApp.summary, /Shrink-only catalog ratchet passed/u);
  assert.equal(command(app, 'git', 'status', '--porcelain'), '');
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
  const jobFolder = makeJob(root, { app, source: 'raw-colour-page.tsx' });

  const result = runLand(jobFolder);
  assert.notEqual(result.status, 0, 'raw colour unexpectedly passed');
  assert.match(result.stderr, /app\/landed\/page\.tsx/u);
  assert.match(result.stderr, /(colour|page-paint|raw-style)/u);
  const record = JSON.parse(readFileSync(path.join(jobFolder, 'land.json'), 'utf8'));
  assert.notEqual(record.checkApp.exitCode, 0);
  assert.match(record.checkApp.summary, /app\/landed\/page\.tsx/u);
  assert.match(result.stderr, new RegExp(record.checkApp.summary.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
});
