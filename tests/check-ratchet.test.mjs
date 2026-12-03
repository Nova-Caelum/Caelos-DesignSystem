import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-ratchet.mjs');
const checkApp = path.join(root, 'scripts/check-app.mjs');
const fixtureRoot = path.join(root, 'tests/fixtures/check-ratchet');
const paintFixtureRoot = path.join(root, 'tests/fixtures/paint-rule/app');
const exceptions = 'token_catalog/tier-line.exceptions.json';
const original = 'overlays.shared.notice.foreground';

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.CI;
  return env;
}

function countsFixture(name) {
  return JSON.parse(readFileSync(path.join(fixtureRoot, `${name}.json.fixture`), 'utf8'));
}

function materializeFixture(source, prefix) {
  const destination = mkdtempSync(path.join(tmpdir(), prefix));
  const copy = (from, to) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (entry.name === 'README.md') continue;
      const sourcePath = path.join(from, entry.name);
      if (entry.isDirectory()) {
        copy(sourcePath, path.join(to, entry.name));
      } else if (entry.name.endsWith('.fixture')) {
        const destinationPath = path.join(to, entry.name.slice(0, -'.fixture'.length));
        mkdirSync(path.dirname(destinationPath), { recursive: true });
        writeFileSync(destinationPath, readFileSync(sourcePath));
      }
    }
  };
  copy(source, destination);
  return destination;
}

function fixture(t, { commit = true } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'catalog-ratchet-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (name, data) => {
    const destination = path.join(cwd, name);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, JSON.stringify(data));
  };
  mkdirSync(path.join(cwd, 'token_catalog'));
  for (const file of ['recipe.schema.json', 'paint-families.json']) {
    copyFileSync(path.join(root, 'token_catalog', file), path.join(cwd, 'token_catalog', file));
  }
  write(exceptions, [original]);
  write('token_catalog/00-foundations.tokens.json', {
    base: { shared: { ink: { $type: 'color', $value: `#${'0'.repeat(6)}` } } },
  });
  write('gate-baseline.json', { 'app/page.ts': { 'raw-style': 2 } });
  git('init', '-q');
  git('config', 'user.email', 'catalog-test@example.invalid');
  git('config', 'user.name', 'Catalog test');
  let base;
  if (commit) {
    git('add', '.');
    git('commit', '-qm', 'base');
    base = git('rev-parse', 'HEAD^{tree}');
  }
  const runAt = (baseRef, ...args) => spawnSync(process.execPath, [
    checker, '--base', baseRef, '--candidate', cwd, '--git-root', cwd, ...args,
  ], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  const runLocal = (...args) => spawnSync(process.execPath, [
    checker, '--candidate', cwd, '--git-root', cwd, ...args,
  ], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  const run = (...args) => runAt(base ?? 'none', ...args);
  return { base, cwd, write, git, run, runAt, runLocal };
}

test('A1 reads the exceptions list from the candidate', (t) => {
  const { write, run } = fixture(t);
  write(exceptions, [original, 'units.chat.notice.foreground']);
  const result = run();
  assert.equal(result.status, 1, `expected paint exceptions addition to fail, got ${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /units\.chat\.notice\.foreground.*added/);
});

test('A3 validates candidate schema data in full ratchet mode', (t) => {
  const { run, write } = fixture(t);
  write('token_catalog/recipe.schema.json', {
    type: 'object', required: ['lifecycle'], properties: { lifecycle: { type: 'string', const: 'promoted' } },
  });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /const.*lifecycle.*does not implement/);
});

test('A4 refuses a symlinked exceptions input', (t) => {
  const { cwd, run } = fixture(t);
  const outside = path.join(path.dirname(cwd), `${path.basename(cwd)}-exceptions.json`);
  t.after(() => rmSync(outside, { force: true }));
  writeFileSync(outside, '[]');
  unlinkSync(path.join(cwd, exceptions));
  symlinkSync(outside, path.join(cwd, exceptions));
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /symlink.*replace the symlink with a regular file/i);
});

test('G fails when the base tree lacks the exceptions input', (t) => {
  const { cwd, git } = fixture(t);
  git('update-index', '--force-remove', '--', exceptions);
  const base = git('write-tree');
  const result = spawnSync(process.execPath, [
    checker, '--base', base, '--candidate', cwd, '--git-root', cwd,
  ], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /tier-line\.exceptions\.json at base.*cannot read input/);
});

test('ratchet fails loudly when a requested baseline is missing', (t) => {
  const { run } = fixture(t);
  const result = run('--baseline', 'missing.json');
  assert.equal(result.status, 1, `expected missing baseline to fail, got ${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /missing\.json.*(cannot read|missing)/i);
});

test('ratchet accepts shrinking counts and rejects increases, new rules and new files', (t) => {
  const { write, run } = fixture(t);
  const file = 'gate-baseline.json';
  write(exceptions, []);
  write(file, { 'app/page.ts': { 'raw-style': 1 } });
  const smaller = run('--baseline', file);
  assert.equal(smaller.status, 0, smaller.stderr);
  write(file, { 'app/page.ts': { 'raw-style': 3, 'unknown-token': 1 }, 'app/next.ts': { 'raw-style': 1 } });
  const larger = run('--baseline', file);
  assert.equal(larger.status, 1, larger.stderr);
  assert.match(larger.stderr, /count rose from 2 to 3/);
  assert.match(larger.stderr, /app\/page\.ts \(unknown-token\).*0 to 1/);
  assert.match(larger.stderr, /app\/next\.ts \(raw-style\).*0 to 1/);
});

test('app gate baseline passes when current per-file rule counts shrink', (t) => {
  const { git, runAt, write } = fixture(t);
  write('gate-baseline.json', countsFixture('gate-baseline'));
  git('add', 'gate-baseline.json');
  const base = git('write-tree');
  write('gate-actual.json', countsFixture('gate-actual-shrink'));
  const result = runAt(base, '--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 0, result.stderr);
});

test('app gate baseline fails when a per-file rule count rises', (t) => {
  const { git, runAt, write } = fixture(t);
  write('gate-baseline.json', countsFixture('gate-baseline'));
  git('add', 'gate-baseline.json');
  const base = git('write-tree');
  write('gate-actual.json', countsFixture('gate-actual-increase'));
  const result = runAt(base, '--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /count rose from 2 to 3/);
});

test('app gate baseline fails when findings appear in a new file', (t) => {
  const { git, runAt, write } = fixture(t);
  write('gate-baseline.json', countsFixture('gate-baseline'));
  git('add', 'gate-baseline.json');
  const base = git('write-tree');
  write('gate-actual.json', countsFixture('gate-actual-new-file'));
  const result = runAt(base, '--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /app\/new-page\.tsx \(raw-style\).*0 to 1/);
});

function paintApp(t, prefix, { commit = true } = {}) {
  const app = materializeFixture(paintFixtureRoot, prefix);
  t.after(() => rmSync(app, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: app, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('config', 'user.email', 'catalog-test@example.invalid');
  git('config', 'user.name', 'Catalog test');
  if (commit) {
    git('add', '.');
    git('commit', '-qm', 'base');
  }
  const checkAppAt = (args, { cwd = root, env = cleanEnv() } = {}) => spawnSync(process.execPath, [
    checkApp, ...args,
  ], { cwd, encoding: 'utf8', env });
  return { app, checkAppAt, git };
}

function writeActualBaseline(app) {
  const written = spawnSync(process.execPath, [
    checkApp, '--baseline', 'gate-baseline.json', '--write-baseline', app,
  ], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  assert.equal(written.status, 0, `${written.stdout}${written.stderr}`);
}

test('check:app page-paint refusal names the file, rule and counts', (t) => {
  const { app, checkAppAt, git } = paintApp(t, 'check-app-paint-baseline-', { commit: false });
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const result = checkAppAt(['--baseline', 'gate-baseline.json', app, '--base', 'HEAD']);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /src\/pages\/PaintedPage\.tsx \(page-paint\).*0 to 2/);
});

test('check:app refuses a baseline check without --base and says to pass it', (t) => {
  const { app, checkAppAt } = paintApp(t, 'check-app-no-base-');
  writeActualBaseline(app);
  const result = checkAppAt(['--baseline', 'gate-baseline.json', app]);
  assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /pass --base <ref>/);
  assert.doesNotMatch(result.stdout, /ratchet passed/);
});

test('check:app passes a baseline that equals the base baseline and the actual findings', (t) => {
  const { app, checkAppAt, git } = paintApp(t, 'check-app-base-pass-', { commit: false });
  writeActualBaseline(app);
  git('add', '.');
  git('commit', '-qm', 'base');
  const result = checkAppAt(['--baseline', 'gate-baseline.json', app, '--base', 'HEAD']);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /Shrink-only catalog ratchet passed/);
});

test('check:app refuses --base none in a repository that has a base commit', (t) => {
  const { app, checkAppAt } = paintApp(t, 'check-app-base-none-');
  writeActualBaseline(app);
  const result = checkAppAt(['--baseline', 'gate-baseline.json', app, '--base', 'none'], {
    cwd: app, env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: app }),
  });
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /--base none is only for a repository's first commit/);
});

test('ratchet with actual findings and no --base compares with the default base', (t) => {
  const { runLocal, write } = fixture(t);
  write('gate-actual.json', { 'app/page.ts': { 'raw-style': 2 } });
  const result = runLocal('--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /cannot read Git base origin\/main; fetch the base branch or pass --base <ref>/);
});

test('base comparison refuses a baseline lowered below the actual findings', (t) => {
  const { run, write } = fixture(t);
  write('gate-baseline.json', { 'app/page.ts': { 'raw-style': 0 } });
  write('gate-actual.json', { 'app/page.ts': { 'raw-style': 2 } });
  const result = run('--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /gate-baseline\.json: app\/page\.ts \(raw-style\) actual count rose from 0 to 2 above the baseline/);
});

test('base comparison refuses a deleted baseline entry whose findings still exist', (t) => {
  const { run, write } = fixture(t);
  write('gate-baseline.json', {});
  write('gate-actual.json', { 'app/page.ts': { 'raw-style': 2 } });
  const result = run('--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /app\/page\.ts \(raw-style\) actual count rose from 0 to 2 above the baseline/);
});

test('base comparison accepts lowering both the findings and the baseline', (t) => {
  const { run, write } = fixture(t);
  write('gate-baseline.json', { 'app/page.ts': { 'raw-style': 1 } });
  write('gate-actual.json', { 'app/page.ts': { 'raw-style': 1 } });
  const result = run('--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /Shrink-only catalog ratchet passed/);
});

test('base comparison rejects a baseline entry with no rule counts', (t) => {
  const { run, write } = fixture(t);
  write('gate-baseline.json', { 'app/page.ts': {} });
  write('gate-actual.json', {});
  const result = run('--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /gate-baseline\.json: expected rule counts for app\/page\.ts/);
});

test('base none on a first commit requires the baseline to equal the actual findings', (t) => {
  const { cwd, write } = fixture(t, { commit: false });
  const runFirst = () => spawnSync(process.execPath, [
    checker, '--base', 'none', '--git-root', cwd, '--mode', 'baseline',
    '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json',
  ], { cwd, encoding: 'utf8', env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }) });
  write('gate-actual.json', { 'app/page.ts': { 'raw-style': 1 } });
  const padded = runFirst();
  assert.equal(padded.status, 1, `${padded.stdout}${padded.stderr}`);
  assert.match(padded.stderr, /app\/page\.ts \(raw-style\).*baseline 2.*actual 1/);
  write('gate-baseline.json', { 'app/page.ts': { 'raw-style': 1 } });
  const exact = runFirst();
  assert.equal(exact.status, 0, `${exact.stdout}${exact.stderr}`);
});

test('check:app forwards base comparison and refuses a matching same-change baseline raise', (t) => {
  const app = materializeFixture(paintFixtureRoot, 'check-app-base-baseline-');
  t.after(() => rmSync(app, { recursive: true, force: true }));
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: app, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('config', 'user.email', 'catalog-test@example.invalid');
  git('config', 'user.name', 'Catalog test');
  git('add', '.');
  git('commit', '-qm', 'base');
  writeFileSync(path.join(app, 'gate-baseline.json'), JSON.stringify({
    'src/pages/ClassPaintPage.tsx': { 'page-paint': 1 },
    'src/pages/PaintedPage.tsx': { 'page-paint': 2 },
  }));
  const result = spawnSync(process.execPath, [
    checkApp, '--baseline', 'gate-baseline.json', app, '--base', 'HEAD',
  ], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /src\/pages\/ClassPaintPage\.tsx \(page-paint\).*0 to 1/);
});

test('base comparison refuses a same-change baseline and actual count raise', (t) => {
  const { run, write } = fixture(t);
  write('gate-baseline.json', { 'app/page.ts': { 'raw-style': 3 } });
  write('gate-actual.json', { 'app/page.ts': { 'raw-style': 3 } });
  const result = run('--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /app\/page\.ts \(raw-style\).*2 to 3/);
});

test('base comparison refuses a same-change new file and matching baseline entry', (t) => {
  const { run, write } = fixture(t);
  const counts = {
    'app/page.ts': { 'raw-style': 2 },
    'app/new-page.tsx': { 'page-paint': 1 },
  };
  write('gate-baseline.json', counts);
  write('gate-actual.json', counts);
  const result = run('--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /app\/new-page\.tsx \(page-paint\).*0 to 1/);
});

test('first baseline passes only when it equals the actual findings', (t) => {
  const { cwd, git, runAt, write } = fixture(t);
  git('update-index', '--force-remove', '--', 'gate-baseline.json');
  const baseWithoutBaseline = git('write-tree');
  const counts = { 'app/page.ts': { 'raw-style': 2 } };
  write('gate-baseline.json', counts);
  write('gate-actual.json', counts);
  const result = runAt(
    baseWithoutBaseline, '--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json',
  );
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /Shrink-only catalog ratchet passed/);
  assert.equal(readFileSync(path.join(cwd, 'gate-baseline.json'), 'utf8'), JSON.stringify(counts));
});

test('first baseline refuses counts padded above the actual findings', (t) => {
  const { git, runAt, write } = fixture(t);
  git('update-index', '--force-remove', '--', 'gate-baseline.json');
  const baseWithoutBaseline = git('write-tree');
  write('gate-baseline.json', { 'app/page.ts': { 'raw-style': 3 } });
  write('gate-actual.json', { 'app/page.ts': { 'raw-style': 2 } });
  const result = runAt(
    baseWithoutBaseline, '--mode', 'baseline', '--baseline', 'gate-baseline.json', '--actual', 'gate-actual.json',
  );
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /app\/page\.ts \(raw-style\).*baseline 3.*actual 2/);
});

test('F refuses base none in a repository with commits', (t) => {
  const { cwd } = fixture(t);
  const result = spawnSync(process.execPath, [checker, '--base', 'none', '--git-root', cwd], {
    cwd, encoding: 'utf8', env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--base none is only for a repository's first commit/);
});

test('F accepts base none only in a marked repository with no commits', (t) => {
  const { cwd } = fixture(t, { commit: false });
  const result = spawnSync(process.execPath, [checker, '--base', 'none', '--git-root', cwd], {
    cwd, encoding: 'utf8', env: cleanEnv({ CAELOS_CATALOG_GIT_ROOT: cwd }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no base given: ratchet comparison skipped/);
});

test('I baseline mode reads no catalog or exceptions data and works outside the trusted root', (t) => {
  const gitRoot = mkdtempSync(path.join(tmpdir(), 'catalog-baseline-git-'));
  const candidate = mkdtempSync(path.join(tmpdir(), 'catalog-baseline-candidate-'));
  const runner = mkdtempSync(path.join(tmpdir(), 'catalog-baseline-runner-'));
  t.after(() => {
    rmSync(gitRoot, { recursive: true, force: true });
    rmSync(candidate, { recursive: true, force: true });
    rmSync(runner, { recursive: true, force: true });
  });
  writeFileSync(path.join(gitRoot, 'gate.json'), JSON.stringify({ file: { rule: 2 } }));
  let result = spawnSync('git', ['init', '-q'], { cwd: gitRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  result = spawnSync('git', ['config', 'gc.auto', '0'], { cwd: gitRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  result = spawnSync('git', ['config', 'maintenance.auto', 'false'], { cwd: gitRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  result = spawnSync('git', ['add', '.'], { cwd: gitRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  result = spawnSync('git', ['write-tree'], { cwd: gitRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const base = result.stdout.trim();
  writeFileSync(path.join(candidate, 'gate.json'), JSON.stringify({ file: { rule: 1 } }));
  result = spawnSync(process.execPath, [
    checker, '--mode', 'baseline', '--baseline', 'gate.json', '--base', base,
    '--candidate', candidate, '--git-root', gitRoot,
  ], { cwd: runner, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Shrink-only catalog ratchet passed/);
});
