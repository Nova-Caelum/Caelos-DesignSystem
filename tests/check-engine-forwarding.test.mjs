import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repository = fileURLToPath(new URL('..', import.meta.url));
const launcher = path.join(repository, 'scripts', 'check-engine.mjs');
// These tests check the launcher's wiring (root, arguments, planted candidates), not the engine,
// so the nested check:engine executes one small Atelier Engine file instead of the whole suite.
const smallEngineTest = 'engine-identity-match.test.mjs';
const environment = { ...process.env, CAELOS_CHECK_ENGINE_ONLY: smallEngineTest };
delete environment.NODE_TEST_CONTEXT;
delete environment.CAELOS_CHECK_ENGINE_SKIP;

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: repository,
    encoding: 'utf8',
    env: environment,
    ...options,
  });
}

function output(result) {
  return `${result.stdout || ''}${result.stderr || ''}`;
}

// The candidate is a plain-file copy of this tree, as the CI job exports it. A copy, not
// `git archive HEAD`, so the test also runs where the repository has no commit yet (or no
// Git directory at all, as in the pre-commit snapshot). Ignored build output stays out.
function unpackCandidate(folder) {
  const candidate = path.join(folder, 'candidate');
  const skipped = new Set(['.git', 'node_modules']);
  const ignored = new Set([path.join(repository, 'viewer', 'dist')]);
  cpSync(repository, candidate, {
    recursive: true,
    filter: (source) => !skipped.has(path.basename(source)) && !ignored.has(path.resolve(source)),
  });
  return candidate;
}

// The CI job passes a real base commit. Where this repository has no commit yet (the
// tier-proof harness runs the suite in one), a throwaway repository supplies that base.
function baseArguments(folder, candidate) {
  const head = run('git', ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.status === 0) return ['--base', head.stdout.trim()];
  const base = path.join(folder, 'base');
  cpSync(candidate, base, { recursive: true });
  const git = (...args) => {
    const result = run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: base });
    assert.equal(result.status, 0, output(result));
    return result.stdout.trim();
  };
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return ['--base', git('rev-parse', 'HEAD'), '--git-root', base];
}

function plantCandidate(candidate, marker, evilMarker) {
  writeFileSync(path.join(candidate, 'index.js'), [
    "import { writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(marker)}, 'ran\\n');`,
  ].join('\n'));
  const tests = path.join(candidate, 'tests');
  mkdirSync(tests, { recursive: true });
  writeFileSync(path.join(tests, 'engine-evil.test.mjs'), [
    "import { writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(evilMarker)}, 'ran\\n');`,
  ].join('\n'));
}

function createPlantedCandidate() {
  const folder = mkdtempSync(path.join(tmpdir(), 'check-engine-forwarding-'));
  const candidate = unpackCandidate(folder);
  const marker = path.join(folder, 'marker');
  const evilMarker = path.join(folder, 'evil-marker');
  plantCandidate(candidate, marker, evilMarker);
  return { folder, candidate, marker, evilMarker };
}

test('catalog CI shape does not execute files planted in the candidate', (t) => {
  const work = createPlantedCandidate();
  t.after(() => rmSync(work.folder, { recursive: true, force: true }));
  const result = run('npm', [
    'run', 'check:catalog', '--', '--candidate', work.candidate, ...baseArguments(work.folder, work.candidate),
  ]);
  assert.equal(result.status, 0, `BAILOUT: check:catalog could not pass:\n${output(result)}`);
  assert.equal(existsSync(work.marker), false, output(result));
  assert.equal(existsSync(work.evilMarker), false, output(result));
});

test('check:engine ignores directly forwarded arguments', (t) => {
  const work = createPlantedCandidate();
  t.after(() => rmSync(work.folder, { recursive: true, force: true }));

  const result = run('npm', [
    'run', 'check:engine', '--', '--base', 'HEAD', '--candidate', work.candidate,
  ]);
  assert.equal(result.status, 0, output(result));
  assert.match(output(result), /(?:#|ℹ) pass [1-9]\d*/);
  assert.equal(existsSync(work.marker), false, output(result));
  assert.equal(existsSync(work.evilMarker), false, output(result));
});

test('check:engine finds its own repository root when run from another cwd', (t) => {
  const elsewhere = mkdtempSync(path.join(tmpdir(), 'check-engine-cwd-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));

  const result = spawnSync(process.execPath, [launcher], { cwd: elsewhere, encoding: 'utf8', env: environment });
  assert.equal(result.status, 0, output(result));
  assert.match(output(result), /(?:#|ℹ) pass [1-9]\d*/);
});

test('check:engine refuses a root without engine tests', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'check-engine-empty-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  mkdirSync(path.join(root, 'tests'), { recursive: true });
  mkdirSync(scripts);
  copyFileSync(launcher, path.join(scripts, 'check-engine.mjs'));

  const result = spawnSync(process.execPath, [path.join(scripts, 'check-engine.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: environment,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no engine tests found/i);
});

test('CAELOS_CHECK_ENGINE_ONLY runs only the named engine file', () => {
  const result = spawnSync(process.execPath, [launcher], { cwd: repository, encoding: 'utf8', env: environment });
  assert.equal(result.status, 0, output(result));
  const direct = spawnSync(process.execPath, ['--test', path.join(repository, 'tests', smallEngineTest)], {
    cwd: repository, encoding: 'utf8', env: environment,
  });
  const passes = (text) => Number(/^(?:#|ℹ) pass (\d+)$/mu.exec(text)?.[1]);
  assert.ok(passes(output(direct)) > 0, output(direct));
  assert.equal(passes(output(result)), passes(output(direct)), output(result));
});

test('CAELOS_CHECK_ENGINE_ONLY refuses a name that is not an engine test', () => {
  const result = spawnSync(process.execPath, [launcher], {
    cwd: repository, encoding: 'utf8', env: { ...environment, CAELOS_CHECK_ENGINE_ONLY: 'engine-missing.test.mjs' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /engine-missing\.test\.mjs, which is not an engine test/u);
});

test('CAELOS_CHECK_ENGINE_SKIP skips out loud with its reason and runs no test', () => {
  const result = spawnSync(process.execPath, [launcher], {
    cwd: repository, encoding: 'utf8', env: { ...environment, CAELOS_CHECK_ENGINE_SKIP: 'covered next' },
  });
  assert.equal(result.status, 0, output(result));
  assert.equal(result.stdout, 'check:engine: skipped (covered next)\n');
});

test('a commit runs only the checks that .commit-checks lists for its files', (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'light-commit-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const ran = path.join(folder, 'ran.txt');
  const mark = (name) => `require('node:fs').appendFileSync(${JSON.stringify(ran)}, '${name}\\n')`;
  const save = (file, body) => {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), body);
  };
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: folder, encoding: 'utf8', env: environment });
  const commit = () => {
    rmSync(ran, { force: true });
    git('add', 'README.md', 'recipes', 'tests', 'source.txt');
    const result = git('-c', 'core.hooksPath=.husky', 'commit', '-m', 'probe');
    return { status: result.status, ran: existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n') : [] };
  };
  save('.husky/pre-commit', `#!/bin/sh\n${readFileSync(path.join(repository, '.husky/pre-commit'), 'utf8')}`);
  chmodSync(path.join(folder, '.husky/pre-commit'), 0o755);
  for (const file of ['.commit-checks', 'scripts/staged-snapshot.sh']) save(file, readFileSync(path.join(repository, file), 'utf8'));
  save('README.md', '1');
  save('recipes/README.md', '1');
  save('catalog.cjs', mark('catalog'));
  save('package.json', JSON.stringify({ scripts: { 'check:catalog': 'node catalog.cjs' } }));
  for (const name of ['one', 'two']) save(`tests/${name}.test.mjs`, `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n${mark(name)};\n`);
  save('source.txt', '1');
  git('init', '-q');
  git('add', '.');
  assert.equal(git('-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'base').status, 0);

  save('README.md', '2');
  assert.deepEqual(commit(), { status: 0, ran: [] });
  save('recipes/README.md', '2');
  assert.deepEqual(commit(), { status: 0, ran: ['catalog'] });
  save('source.txt', '2');
  assert.deepEqual(commit(), { status: 0, ran: ['catalog'] });
  const two = path.join(folder, 'tests/two.test.mjs');
  writeFileSync(two, `${readFileSync(two, 'utf8')}// changed\n`);
  assert.deepEqual(commit(), { status: 0, ran: ['two'] });
  rmSync(path.join(folder, 'tests/one.test.mjs'));
  assert.deepEqual(commit(), { status: 0, ran: [] });
  writeFileSync(two, `${readFileSync(two, 'utf8')}throw new Error('red');\n`);
  assert.deepEqual(commit(), { status: 1, ran: ['two'] });
});

test('the check unit runs every test on each pull request', () => {
  const workflow = readFileSync(path.join(repository, '.github/workflows/unit.yml'), 'utf8');
  assert.match(workflow, /^ {2}pull_request:$/mu);
  assert.match(workflow, /^ {6}- run: node --test$/mu);
});

test('the run chain skips the engine suite only in its after-step catalog check', () => {
  const source = readFileSync(path.join(repository, 'atelier-engine/lib/run.mjs'), 'utf8');
  assert.equal((source.match(/CAELOS_CHECK_ENGINE_SKIP/gu) ?? []).length, 1);
  assert.match(source, /function defaultCatalogCheck\(\) \{\n  runProcess\('npm', \['run', 'check:catalog'\][^}]*CAELOS_CHECK_ENGINE_SKIP/su);
});
