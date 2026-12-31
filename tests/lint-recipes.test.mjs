// `ae lint-recipes` gives every finding of both card checks in one run, and it writes counts to a record.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'atelier-engine/cli.mjs');
const BUTTON = 'recipes/controls.shared.button.yaml';
const RULES = 'The rules are in recipes/README.md.';
const GREEN = /^lint-recipes: findings: 0, files with a finding: 0, other error lines: 0\. Both card checks passed\. .*npm run check:catalog is the judge\.\n$/;

let work;
before(() => { work = realpathSync(mkdtempSync(path.join(tmpdir(), 'lint-recipes-'))); });
after(() => rmSync(work, { recursive: true, force: true }));

// No test may write to the record of this machine, and none may take its names from it.
function home() {
  const folder = mkdtempSync(path.join(work, 'home-'));
  const env = { ...process.env, HOME: folder, USERPROFILE: folder };
  for (const name of ['NC_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CAELOS_CATALOG_GIT_ROOT']) delete env[name];
  const file = path.join(folder, '.caelos-local/recipe-lint/findings.jsonl');
  return { folder, env, file, records: () => readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse) };
}
const lastLine = (text) => text.trimEnd().split('\n').at(-1);

// ---------------------------------------------------------------- the two real checks

// This checkout as one commit, because the commit hook runs the tests on a copy without Git.
let base;
let head;
before(() => {
  base = path.join(work, 'base');
  const left = new Set(['.git', 'node_modules', 'dist']);
  cpSync(root, base, { recursive: true, filter: (from) => !left.has(path.basename(from)) });
  const git = (...args) => execFileSync('git', ['-C', base, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  head = git('rev-parse', 'HEAD');
});

function candidate(changes = []) {
  const folder = mkdtempSync(path.join(work, 'candidate-'));
  cpSync(base, folder, { recursive: true, filter: (from) => path.basename(from) !== '.git' });
  const card = path.join(folder, BUTTON);
  const text = changes.reduce((now, [from, to]) => {
    assert.ok(now.includes(from), from);
    return now.replace(from, to);
  }, readFileSync(card, 'utf8'));
  writeFileSync(card, text);
  return { folder, lineOf: (words) => text.split('\n').findIndex((line) => line.includes(words)) + 1 };
}

test('one card with a format fault and a typed value gives both findings, and it runs from any folder', () => {
  const { folder, lineOf } = candidate([['\ntier: 2\n', '\ntier: banana\n'], ['      height: "{base.size.px-44}"', '      height: 12px']]);
  const { env, records } = home();
  const elsewhere = mkdtempSync(path.join(work, 'elsewhere-'));
  const result = spawnSync(process.execPath, [cli, 'lint-recipes', '--candidate', folder, '--base', 'HEAD', '--git-root', base], {
    cwd: elsewhere, encoding: 'utf8', env });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  const lines = result.stderr.trimEnd().split('\n');
  assert.ok(lines[0].startsWith(`${BUTTON}:${lineOf('tier: banana')}: "banana" is not a tier.`), result.stderr);
  assert.ok(lines[1].startsWith(`${BUTTON}:${lineOf('height: 12px')}: fixed > anatomy > root > height: 12px is typed by hand.`), result.stderr);
  assert.ok(lines.includes(RULES), 'the other lines of the checks are there too');
  assert.equal(lines.at(-1),
    'lint-recipes: findings: 2, files with a finding: 1, other error lines: 0. FAILED: check:recipe-cards (exit code 1), check:typed-values (exit code 1).');
  const [{ time, ...record }] = records();
  assert.equal(new Date(time).toISOString(), time);
  assert.deepEqual(record, {
    agent: 'unknown', session: 'unknown', commit: head, total: 2, other: 0, files: { [BUTTON]: { format: 1, value: 1 } },
  });
});

test('cards without a fault are green, the run is in the record, and the judge is another command', () => {
  const { env, records } = home();
  const result = spawnSync('npm', ['run', '--silent', 'lint:recipes', '--', '--candidate', candidate().folder, '--base', 'HEAD', '--git-root', base], {
    cwd: root, encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, GREEN);
  assert.deepEqual(records().map(({ total, other, files }) => ({ total, other, files })), [{ total: 0, other: 0, files: {} }]);
});

test('a check that is red without a finding makes the command red', () => {
  const { env, records } = home();
  const result = spawnSync(process.execPath, [cli, 'lint-recipes', '--candidate', candidate().folder, '--base', 'nowhere', '--git-root', base], {
    encoding: 'utf8', env });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /^cannot read Git base nowhere; .* The rules are in recipes\/README\.md\.\n/);
  assert.match(lastLine(result.stderr), /findings: 0, .* other error lines: 1\. FAILED: check:recipe-cards \(exit code 1\)\.$/);
  assert.deepEqual(records().map(({ total, other }) => ({ total, other })), [{ total: 0, other: 1 }]);
});

// ---------------------------------------------------------------- the command around two checks that say what a test wants

// A check that writes the text of its variable to stderr. A signal stops it.
const FAKE = (name) => `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.STARTS, JSON.stringify(['${name}', process.cwd(), ...process.argv.slice(2)]) + '\\n');
const { text = '', code = 0, signal, blow = 0 } = JSON.parse(process.env.${name} ?? '{}');
console.log('Older recipes left: 3.');
process.stderr.write(text + 'x'.repeat(blow));
if (signal) process.kill(process.pid, signal);
process.exitCode = code;
`;
function fake() {
  const folder = realpathSync(mkdtempSync(path.join(work, 'fake-')));
  for (const file of ['lint-recipes.mjs', 'findings-record.mjs', 'git-candidate.mjs']) {
    cpSync(path.join(root, 'atelier-engine/lib', file), path.join(folder, 'atelier-engine/lib', file));
  }
  mkdirSync(path.join(folder, 'scripts'));
  writeFileSync(path.join(folder, 'scripts/check-recipe-cards.mjs'), FAKE('CARDS'));
  writeFileSync(path.join(folder, 'scripts/check-typed-values.mjs'), FAKE('VALUES'));
  writeFileSync(path.join(folder, 'start.mjs'), `import { lintRecipes } from './atelier-engine/lib/lint-recipes.mjs';
if (process.env.NO_NODE) process.execPath = '/nowhere/node';
process.exitCode = lintRecipes(process.argv.slice(2));
`);
  const { env, ...rest } = home();
  const starts = path.join(folder, 'starts');
  const run = ({ cards, values, args = [], more = {} } = {}) => spawnSync(process.execPath, [path.join(folder, 'start.mjs'), ...args], {
    cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...env, STARTS: starts, ...(cards && { CARDS: JSON.stringify(cards) }), ...(values && { VALUES: JSON.stringify(values) }), ...more },
  });
  return { ...rest, folder, run, starts: () => readFileSync(starts, 'utf8').trim().split('\n').map(JSON.parse) };
}

test('the findings of both checks are one list, by file and then line, and no other line is lost', () => {
  const { run, records } = fake();
  const result = run({
    cards: { code: 1, text: `recipes/b.yaml:2: two.\nrecipes/a.yaml: no line.\nrecipes/a.yaml:10: ten.\n\n  at a stack line\nrecipes/my notes.txt:1: a space.\nbroken: 4:5: no file. ${RULES}\n${RULES}\n` },
    values: { code: 1, text: 'recipes/a.yaml:9: nine: 12:30: is no line.\nrecipes/b.yaml:2: two again.\ntoken_catalog: a fault.\n3 typed values or faults. A CSS field holds one link.\n' },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, [
    'recipes/a.yaml:9: nine: 12:30: is no line.',
    'recipes/a.yaml:10: ten.',
    'recipes/b.yaml:2: two.',
    'recipes/b.yaml:2: two again.',
    'recipes/my notes.txt:1: a space.',
    'recipes/a.yaml: no line.',
    '',
    '  at a stack line',
    `broken: 4:5: no file. ${RULES}`,
    RULES,
    'token_catalog: a fault.',
    '3 typed values or faults. A CSS field holds one link.',
    'lint-recipes: findings: 5, files with a finding: 3, other error lines: 5. FAILED: check:recipe-cards (exit code 1), check:typed-values (exit code 1).',
    '',
  ].join('\n'));
  const [{ total, other, files }] = records();
  assert.deepEqual({ total, other, files }, { total: 5, other: 5, files: {
    'recipes/a.yaml': { format: 1, value: 1 }, 'recipes/b.yaml': { format: 1, value: 1 }, 'recipes/my notes.txt': { format: 1, value: 0 } } });
});

test('the options go to both checks only when they are given, and the checks keep the working directory', () => {
  const { folder, run, starts } = fake();
  assert.equal(run().status, 0);
  assert.equal(run({ cards: { code: 1 }, args: ['--agent', 'me', '--git-root', '.', '--base', 'main', '--candidate', 'other'] }).status, 1);
  const all = ['--base', 'main', '--candidate', path.join(folder, 'other'), '--git-root', folder];
  assert.deepEqual(starts(), [['CARDS', folder], ['VALUES', folder], ['CARDS', folder, ...all], ['VALUES', folder, ...all]]);
});

test('a check that says nothing, is stopped or cannot start is red, and it is named', () => {
  const { run } = fake();
  for (const [settings, says] of [
    [{ values: { code: 3 } }, /FAILED: check:typed-values \(exit code 3\)\.$/],
    [{ cards: { signal: 'SIGKILL' } }, /FAILED: check:recipe-cards \(stopped by SIGKILL\)\.$/],
    [{ more: { NO_NODE: '1' } }, /FAILED: check:recipe-cards \(cannot start: .*ENOENT\), check:typed-values \(cannot start: .*ENOENT\)\.$/],
  ]) {
    const result = run(settings);
    assert.equal(result.status, 1, result.stdout);
    assert.match(lastLine(result.stderr), says);
  }
});

test('a check that writes megabytes is not stopped, and all of it is printed', () => {
  const blow = 3 * 1024 * 1024;
  const result = fake().run({ cards: { code: 1, blow } });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.indexOf('\n'), blow);
  assert.match(lastLine(result.stderr), /FAILED: check:recipe-cards \(exit code 1\)\.$/);
});

test('an option that the command does not have starts no check and writes no record', () => {
  const { run, file, folder } = fake();
  for (const args of [['--paired', 'x'], ['--agent'], ['--report', 'x']]) {
    const result = run({ args });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /invalid argument --/);
  }
  assert.deepEqual([existsSync(file), existsSync(path.join(folder, 'starts'))], [false, false]);
});

test('with the id of a card, only its findings are printed, and a fault in another card is red and counted', () => {
  const { folder } = candidate([['      height: "{base.size.px-44}"', '      height: 12px']]);
  const { env, records } = home();
  const run = (...names) => spawnSync(process.execPath, [cli, 'lint-recipes', ...names, '--candidate', folder, '--base', 'HEAD', '--git-root', base], { encoding: 'utf8', env });
  const other = run('controls.shared.input');
  assert.equal(other.status, 1);
  assert.doesNotMatch(other.stderr, /^recipes\//m);
  assert.match(other.stderr, /^1 typed values or faults\./m);
  assert.match(lastLine(other.stderr), /findings: 1, .* In other files than recipes\/controls\.shared\.input\.yaml: 1; the command without a name shows them\. FAILED: check:typed-values/);
  const own = run('controls.shared.button');
  assert.equal(own.status, 1);
  assert.match(own.stderr, /^recipes\/controls\.shared\.button\.yaml:\d+: .*height: 12px/);
  assert.match(lastLine(own.stderr), /In other files than recipes\/controls\.shared\.button\.yaml: 0;/);
  assert.deepEqual(records().map(({ files }) => files), Array(2).fill({ [BUTTON]: { format: 0, value: 1 } }), 'the record holds every file');
});

test('a name with no card starts no check, and two names give the usage', () => {
  const { folder, run, file } = fake();
  mkdirSync(path.join(folder, 'recipes'));
  writeFileSync(path.join(folder, 'recipes/a.b.c.yaml'), '');
  for (const id of ['a.b', 'A.b.c', '../recipes/a.b.c']) {
    const result = run({ args: ['--candidate', '.', id] });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`${path.join(folder, 'recipes', `${id}.yaml`)} is not there`), result.stderr);
  }
  const two = run({ args: ['a.b.c', 'a.b.c'] });
  assert.notEqual(two.status, 0);
  assert.match(two.stderr, /usage: ae lint-recipes \[<card id>\]/);
  assert.deepEqual([existsSync(file), existsSync(path.join(folder, 'starts'))], [false, false]);
  assert.equal(run({ args: ['a.b.c'] }).status, 0);
});

// ---------------------------------------------------------------- the record

test('each run is one line of the record, with who ran it and never the words of a finding', () => {
  const { run, file, records } = fake();
  const fault = { cards: { code: 1, text: 'recipes/a.yaml:1: the words of a card.\nmore words of a card\n' } };
  const session = { NC_AGENT: 'from-env', CLAUDE_CODE_SESSION_ID: 'session-env' };
  run({ ...fault, more: session });
  run({ more: session, args: ['--agent', 'from-option', '--session', 's-1'] });
  run({ more: session, args: ['--agent', '', '--session', ' '] });
  run({ more: { NC_AGENT: '', CLAUDE_CODE_SESSION_ID: ' ' } });
  assert.deepEqual(records().map(({ agent, session: id }) => [agent, id]),
    [['from-env', 'session-env'], ['from-option', 's-1'], ['from-env', 'session-env'], ['unknown', 'unknown']]);
  assert.deepEqual(Object.keys(records()[0]), ['time', 'agent', 'session', 'commit', 'total', 'other', 'files']);
  assert.equal(records()[0].commit, 'unknown', 'the folder is no repository');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /words/);
});

test('a record that cannot be written gives one warning and changes nothing else', () => {
  for (const cards of [{ code: 0 }, { code: 1, text: 'recipes/a.yaml:1: a fault.\n' }]) {
    const good = fake().run({ cards });
    const { folder: blocked, env } = home();
    writeFileSync(path.join(blocked, '.caelos-local'), 'a file where the folder has to be');
    const bad = fake().run({ cards, more: { HOME: env.HOME, USERPROFILE: env.USERPROFILE } });
    assert.equal(bad.status, good.status);
    assert.equal(bad.stdout, good.stdout);
    const warnings = bad.stderr.split('\n').filter((line) => line.includes('the findings record could not be written'));
    assert.equal(warnings.length, 1, bad.stderr);
    assert.equal(bad.stderr.replace(`${warnings[0]}\n`, ''), good.stderr);
  }
});

const reportOf = (env) => spawnSync(process.execPath, [cli, 'lint-recipes', '--report'], { encoding: 'utf8', env });

test('the report names the cards with the most findings and what each agent did', () => {
  const { env, file } = home();
  const row = (agent, day, files, other = 0) => JSON.stringify({ time: `2026-12-${day}T10:00:00.000Z`, agent, session: 's', commit: 'c', other, files,
    total: Object.values(files).reduce((sum, { format, value }) => sum + format + value, 0) });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${[
    row('ann', '01', { 'recipes/a.yaml': { format: 2, value: 1 }, 'recipes/b.yaml': { format: 1, value: 0 } }),
    row('bob', '02', { 'recipes/a.yaml': { format: 900, value: 100 } }),
    row('ann', '03', { 'recipes/a.yaml': { format: 1, value: 0 } }),
    row('ann', '04', {}),
    row('ann', '05', {}, 2),
    '{ "time": "2026-12-06T10:00', 'null', '{ "agent": "x" }',
  ].join('\n')}\n`);
  const { status, stdout, stderr } = reportOf(env);
  assert.deepEqual({ status, stderr }, { status: 0, stderr: '' });
  assert.equal(stdout, [
    `${file}: 5 runs. Lines that are not readable and were skipped: 3.`,
    'Card files with the most findings in one run (2 of 2):',
    '  recipes/a.yaml: 1000 (bob, 2026-12-02T10:00:00.000Z)',
    '  recipes/b.yaml: 1 (ann, 2026-12-01T10:00:00.000Z)',
    'Agents:',
    '  bob: 1 runs, 1 red, 1000 findings',
    '  ann: 4 runs, 3 red, 5 findings',
    '',
  ].join('\n'));
});

test('a report without a record says so, and that is no failure', () => {
  const { env, file } = home();
  const { status, stdout } = reportOf(env);
  assert.equal(status, 0);
  assert.match(stdout, /^There is no findings record yet\./);
  assert.equal(existsSync(file), false);
});

test('package.json has the shortcuts, and the usage of ae names the command', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(scripts['lint:recipes'], 'node atelier-engine/cli.mjs lint-recipes');
  assert.equal(scripts['lint:recipes:report'], 'node atelier-engine/cli.mjs lint-recipes --report');
  assert.match(spawnSync(process.execPath, [cli], { encoding: 'utf8' }).stderr, /ae lint-recipes \[<card id>\] \[--base <ref>\].*\| ae lint-recipes --report/);
});
