import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// The commit hook names the folder of the commit's own index here. Each folder in these tests has an index of its own.
delete process.env.CAELOS_CATALOG_GIT_ROOT;
const listFile = 'scripts/catalog-checks.json';
const DRIFT = 'scripts/drift.mjs';
const list = (...checks) => ({ checks: checks.map((check) => (typeof check === 'string' ? { npm: check } : check)) });
const scriptsOf = (...names) => Object.fromEntries(names.map((name) => [name, 'the npm of this fixture runs nothing']));

// A checkout with only the runner, its list and its package.json. Its npm writes down how it was started.
function aggregateFixture(t, checks = list({ tierDrift: DRIFT }, 'check:one', 'check:two', 'check:three')) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'catalog-aggregate-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const file of ['scripts/run-checks.mjs', 'atelier-engine/lib/git-candidate.mjs']) cpSync(path.join(root, file), path.join(cwd, file));
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), typeof text === 'string' ? text : JSON.stringify(text));
  };
  write(listFile, checks);
  write('package.json', { scripts: scriptsOf('check:one', 'check:two', 'check:three', 'check:recipes', 'check:other', 'check:ratchet') });
  const log = path.join(cwd, 'calls.log');
  write('bin/npm', [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    "fs.appendFileSync(process.env.CALL_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
    "if (process.argv[3] === process.env.KILL_CHECK) process.kill(process.pid, 'SIGKILL');",
    "if ((process.env.FAIL_CHECK || '').split(',').includes(process.argv[3])) process.exit(7);",
  ].join('\n'));
  chmodSync(path.join(cwd, 'bin/npm'), 0o755);
  write(DRIFT, [
    "import { appendFileSync, lstatSync } from 'node:fs';",
    "import path from 'node:path';",
    "appendFileSync(process.env.CALL_LOG, JSON.stringify(['drift', ...process.argv.slice(2)]) + '\\n');",
    "if (process.env.FAIL_DRIFT) process.exit(5);",
    "if (process.env.REFUSE_SNAPSHOT_LINK) {",
    "  try { lstatSync(path.join(process.argv[2], 'cache-link')); process.exit(9); } catch (error) { if (error.code !== 'ENOENT') throw error; }",
    "}",
  ].join('\n'));
  const candidate = path.join(cwd, 'candidate');
  mkdirSync(candidate);
  const environment = { ...process.env, PATH: `${path.join(cwd, 'bin')}${path.delimiter}${process.env.PATH}`, CALL_LOG: log };
  // The commit hook sets it, and it changes where the tier drift script looks.
  delete environment.CAELOS_CATALOG_GIT_ROOT;
  const run = (args, extra = {}, from = cwd) => spawnSync(process.execPath, [path.join(cwd, 'scripts/run-checks.mjs'), ...args], {
    cwd: from, encoding: 'utf8', env: { ...environment, ...extra },
  });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : []);
  const started = () => calls().map(([first, second]) => (first === 'drift' ? first : second));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const repository = (...files) => {
    git('init', '-q');
    git('config', 'gc.auto', '0');
    git('config', 'maintenance.auto', 'false');
    git('add', 'scripts', 'bin', ...files);
  };
  return { cwd, candidate, run, calls, started, write, repository };
}

test('H accepts three checks, forwards candidate arguments, and scopes paired and baseline', (t) => {
  const { cwd, candidate, run, calls } = aggregateFixture(t, list({ tierDrift: DRIFT },
    { npm: 'check:recipes', options: ['--paired'] }, 'check:other', { npm: 'check:ratchet', options: ['--baseline'] }));
  const result = run([
    '--base', 'base-ref', '--candidate', candidate, '--git-root', cwd,
    '--paired', 'paired.json', '--baseline', 'baseline.json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls(), [
    ['drift', candidate],
    ['run', 'check:recipes', '--', '--base', 'base-ref', '--candidate', candidate, '--git-root', cwd, '--paired', 'paired.json'],
    ['run', 'check:other', '--', '--base', 'base-ref', '--candidate', candidate, '--git-root', cwd],
    ['run', 'check:ratchet', '--', '--base', 'base-ref', '--candidate', candidate, '--git-root', cwd, '--baseline', 'baseline.json'],
  ]);
});

test('only the base goes to a check when nothing is given', (t) => {
  const { run, calls, repository } = aggregateFixture(t, list({ tierDrift: DRIFT }, { npm: 'check:recipes', options: ['--paired'] }));
  repository();
  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls()[1], ['run', 'check:recipes', '--', '--base', 'origin/main']);
});

test('an option is known because an entry of the list names it', (t) => {
  const { candidate, run, calls } = aggregateFixture(t, list('check:one', { npm: 'check:two', options: ['--word-list'] }));
  assert.equal(run(['--candidate', candidate, '--word-list', 'words.csv']).status, 0);
  assert.deepEqual(calls().map((call) => call.slice(-2)), [['--candidate', candidate], ['--word-list', 'words.csv']]);
  const refused = run(['--paired', 'paired.json']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /invalid argument --paired; use .*--word-list <value>/);
  assert.equal(calls().length, 2);
});

test('H runs every check and names each failure', (t) => {
  const { candidate, run, started } = aggregateFixture(t);
  const result = run(['--base', 'base-ref', '--candidate', candidate], { FAIL_CHECK: 'check:one,check:three' });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(started(), ['drift', 'check:one', 'check:two', 'check:three']);
  // On stderr, because the engine shows only that of a red check.
  assert.equal(result.stderr, [
    'check:catalog: 2 of 4 checks passed, 2 failed.',
    `  passed: ${DRIFT}`,
    '  passed: check:two',
    '  FAILED: check:one (exit code 7)',
    '  FAILED: check:three (exit code 7)',
    '',
  ].join('\n'));
});

test('the last lines name every check that passed', (t) => {
  const { candidate, run } = aggregateFixture(t);
  assert.deepEqual((({ status, stdout, stderr }) => ({ status, stdout, stderr }))(run(['--candidate', candidate])), {
    status: 0, stderr: '',
    stdout: `check:catalog: 4 of 4 checks passed.\n  passed: ${DRIFT}\n  passed: check:one\n  passed: check:two\n  passed: check:three\n`,
  });
});

test('a check that is stopped by a signal is red, and the next checks run', (t) => {
  const { candidate, run, started } = aggregateFixture(t);
  const result = run(['--candidate', candidate], { KILL_CHECK: 'check:one' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /3 of 4 checks passed, 1 failed\.\n[^]*\n {2}FAILED: check:one \(stopped by SIGKILL\)\n$/);
  assert.deepEqual(started(), ['drift', 'check:one', 'check:two', 'check:three']);
});

test('a check that cannot start is red, and it is named', (t) => {
  const { candidate, run } = aggregateFixture(t);
  const result = run(['--candidate', candidate], { PATH: candidate });
  assert.equal(result.status, 1);
  for (const name of ['one', 'two', 'three']) assert.match(result.stderr, new RegExp(`\n {2}FAILED: check:${name} \\(cannot start: .*ENOENT\\)\n`));
  assert.match(result.stderr, new RegExp(`\n {2}passed: ${DRIFT}\n`));
});

test('a check that package.json does not have, or has with no command, is red and is not started', (t) => {
  const { candidate, run, started, write } = aggregateFixture(t);
  write('package.json', { scripts: { ...scriptsOf('check:three'), 'check:two': ' ' } });
  const result = run(['--candidate', candidate]);
  assert.equal(result.status, 1);
  for (const name of ['one', 'two']) assert.match(result.stderr, new RegExp(`\n {2}FAILED: check:${name} \\(not a script in package\\.json\\)\n`));
  assert.deepEqual(started(), ['drift', 'check:three']);
});

test('a red tier drift script is named, and the next checks run', (t) => {
  const { candidate, run, started } = aggregateFixture(t);
  const result = run(['--candidate', candidate], { FAIL_DRIFT: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`\n {2}FAILED: ${DRIFT} \\(exit code 5\\)\n$`));
  assert.deepEqual(started(), ['drift', 'check:one', 'check:two', 'check:three']);
});

test('H snapshot mode skips an untracked symlink instead of copying it', (t) => {
  const { cwd, run, repository, calls } = aggregateFixture(t);
  const outside = mkdtempSync(path.join(tmpdir(), 'catalog-link-target-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(outside, path.join(cwd, 'cache-link'));
  repository();
  const result = run(['--base', 'base-ref'], { REFUSE_SNAPSHOT_LINK: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(calls()[0][1]), false, 'the snapshot is gone after the run');
});

test('H snapshot mode refuses a tracked symlink to a directory, and the next checks run', (t) => {
  const { cwd, run, repository, started } = aggregateFixture(t);
  const outside = mkdtempSync(path.join(tmpdir(), 'catalog-tracked-link-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(outside, path.join(cwd, 'linked-directory'));
  repository('linked-directory');
  const result = run(['--base', 'base-ref']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FAILED: scripts\/drift\.mjs \(cannot run: linked-directory.*tracked symlinked directory.*replace/i);
  assert.deepEqual(started(), ['check:one', 'check:two', 'check:three']);
});

test('in the snapshot of the commit hook the tier drift script reads the working directory', (t) => {
  const { cwd, candidate, run, calls } = aggregateFixture(t);
  assert.equal(run([], { CAELOS_CATALOG_GIT_ROOT: cwd }, candidate).status, 0);
  assert.equal(path.basename(calls()[0][1]), 'candidate');
});

// A pull request must not choose its own checks.
test('the list and package.json come from the checkout of the runner, not from the candidate or the working directory', (t) => {
  const { candidate, run, started, write } = aggregateFixture(t);
  write(`candidate/${listFile}`, list('check:mine'));
  write('candidate/package.json', { scripts: scriptsOf('check:mine') });
  const result = run(['--candidate', candidate], {}, candidate);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(started(), ['drift', 'check:one', 'check:two', 'check:three']);
});

for (const [name, text, says] of [
  ['is not there', undefined, /cannot be read/],
  ['is not JSON', '{ "checks": [', /is not JSON/],
  ['is no object', [], /"checks"/],
  ['has no checks', {}, /no checks/],
  ['has an empty list', list(), /no checks/],
  ['has a list that is no list', { checks: 'check:one' }, /no checks/],
  ['has an unknown key', { ...list('check:one'), check: [] }, /unknown key "check"/],
  ['has an entry of neither kind', list('check:one', { run: 'check:two' }), /entry 2 .*"npm".*"tierDrift"/],
  ['has an entry that is no object', { checks: ['check:one'] }, /entry 1 .*"npm".*"tierDrift"/],
  ['has an entry of both kinds', list({ npm: 'check:one', tierDrift: DRIFT }), /entry 1 .*"npm".*"tierDrift"/],
  ['has an entry with no name', list({ npm: '' }), /entry 1 .*"npm"/],
  ['has an unknown key in an entry', list({ npm: 'check:one', option: ['--paired'] }), /entry 1 \(check:one\).*unknown key "option"/],
  ['gives options to the tier drift script', list({ tierDrift: DRIFT, options: ['--paired'] }), /entry 1 .*unknown key "options"/],
  ['has the same check twice', list('check:one', 'check:two', 'check:one'), /entry 3 \(check:one\).*twice/],
  ['has an option without --', list({ npm: 'check:one', options: ['paired'] }), /entry 1 \(check:one\).*"paired".*--/],
  ['has options that are no list', list({ npm: 'check:one', options: '--paired' }), /entry 1 \(check:one\).*"options"/],
  ['names an option that every check gets', list({ npm: 'check:one', options: ['--base'] }), /entry 1 \(check:one\).*"--base".*every check/],
]) {
  test(`a list that ${name} is red, and no check starts`, (t) => {
    const { cwd, candidate, run, started, write } = aggregateFixture(t);
    if (text === undefined) rmSync(path.join(cwd, listFile));
    else write(listFile, text);
    const result = run(['--candidate', candidate]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^scripts\/catalog-checks\.json/);
    assert.match(result.stderr, says);
    assert.deepEqual(started(), []);
  });
}

test('check:catalog is the runner, and package.json has each check of its list', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(scripts['check:catalog'], 'node scripts/run-checks.mjs');
  const { checks } = JSON.parse(readFileSync(path.join(root, listFile), 'utf8'));
  assert.deepEqual(checks.filter(({ npm, tierDrift }) => (npm ? !scripts[npm] : !existsSync(path.join(root, tierDrift)))), []);
});
