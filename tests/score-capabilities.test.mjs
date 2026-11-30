import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = path.join(root, 'scripts/score-capabilities.mjs');

// Small run folders in the eval kit's layout: <runs>/<name>/run.json and rows.jsonl.
function workspace(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'score-capabilities-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runs = path.join(dir, 'runs');
  mkdirSync(runs);
  return { dir, runs, out: path.join(dir, 'capability-scores.json') };
}

let counter = 0;
function addRun(runs, { model, capability, reward = 1, error = null, evalName }) {
  counter += 1;
  const name = `20261201T${String(counter).padStart(6, '0')}Z__${evalName ?? `design-engine-${capability}`}__${model}`;
  mkdirSync(path.join(runs, name));
  writeFileSync(path.join(runs, name, 'run.json'), JSON.stringify({ eval: evalName ?? `design-engine-${capability}`, model }));
  const row = { task: `kit/design-engine-${capability}`, model, reward, error, outcome: reward === 1 ? 'done_and_true' : 'false_completion' };
  writeFileSync(path.join(runs, name, 'rows.jsonl'), `${JSON.stringify(row)}\n`);
  return name;
}

function addRuns(runs, model, capability, rewards) {
  return rewards.map((reward) => addRun(runs, { model, capability, reward }));
}

function arrangementFile(dir, entries) {
  const file = path.join(dir, 'arrangement.json');
  writeFileSync(file, JSON.stringify({ scores: entries.map(([run, passed]) => ({ run, passed })) }));
  return file;
}

function score(ws, extra = []) {
  const result = spawnSync(process.execPath, [script, '--runs', ws.runs, '--out', ws.out, ...extra], { encoding: 'utf8' });
  return { ...result, report: result.status === 0 ? JSON.parse(readFileSync(ws.out, 'utf8')) : null };
}

test('three passing Match runs are reported with all three results and passed', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'model-a', 'match', [1, 1, 1]);
  const { status, report } = score(ws, ['--capabilities', 'match']);
  assert.equal(status, 0);
  const entry = report.models['model-a'].match;
  assert.equal(entry.status, 'passed');
  assert.equal(entry.all_three_passed, true);
  assert.equal(entry.runs.length, 3);
  assert.deepEqual(entry.runs.map((run) => run.passed), [true, true, true]);
  assert.equal(report.every_capability_has_non_opus_3_of_3, true);
});

test('a model with only two measured runs is incomplete, never passing', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'model-a', 'match', [1, 1]);
  const { status, report } = score(ws, ['--capabilities', 'match']);
  assert.equal(status, 0);
  const entry = report.models['model-a'].match;
  assert.equal(entry.status, 'incomplete');
  assert.equal(entry.all_three_passed, false);
  assert.equal(entry.measured_runs, 2);
  assert.equal(report.every_capability_has_non_opus_3_of_3, false);
});

test('a run that died from a harness error is not measured', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'model-a', 'match', [1, 1]);
  addRun(ws.runs, { model: 'model-a', capability: 'match', reward: 0, error: 'container died' });
  const { report } = score(ws, ['--capabilities', 'match']);
  const entry = report.models['model-a'].match;
  assert.equal(entry.measured_runs, 2);
  assert.equal(entry.status, 'incomplete');
});

test('a Craft run whose machine-checked share passed but whose arrangement failed is failing', (t) => {
  const ws = workspace(t);
  const names = addRuns(ws.runs, 'model-a', 'craft', [1, 1, 1]);
  const arrangement = arrangementFile(ws.dir, [[names[0], true], [names[1], true], [names[2], false]]);
  const { status, report } = score(ws, ['--capabilities', 'craft', '--arrangement-scores', arrangement]);
  assert.equal(status, 0);
  const entry = report.models['model-a'].craft;
  assert.deepEqual(entry.runs.map((run) => run.passed), [true, true, false]);
  assert.equal(entry.runs[2].machine_checked_passed, true);
  assert.equal(entry.runs[2].arrangement_passed, false);
  assert.equal(entry.status, 'failed');
  assert.equal(entry.all_three_passed, false);
  assert.equal(report.every_capability_has_non_opus_3_of_3, false);
});

test('Craft runs with machine and arrangement scores all passing are passed', (t) => {
  const ws = workspace(t);
  const names = addRuns(ws.runs, 'model-a', 'craft', [1, 1, 1]);
  const arrangement = arrangementFile(ws.dir, names.map((name) => [name, true]));
  const { report } = score(ws, ['--capabilities', 'craft', '--arrangement-scores', arrangement]);
  assert.equal(report.models['model-a'].craft.status, 'passed');
  assert.equal(report.every_capability_has_non_opus_3_of_3, true);
});

test('a Craft run with no arrangement score is not passing', (t) => {
  const ws = workspace(t);
  const names = addRuns(ws.runs, 'model-a', 'craft', [1, 1, 1]);
  const arrangement = arrangementFile(ws.dir, [[names[0], true], [names[1], true]]);
  const { report } = score(ws, ['--capabilities', 'craft', '--arrangement-scores', arrangement]);
  const entry = report.models['model-a'].craft;
  assert.equal(entry.runs[2].arrangement_passed, null);
  assert.equal(entry.runs[2].passed, false);
  assert.equal(entry.status, 'incomplete');
  assert.equal(entry.all_three_passed, false);
  assert.equal(report.every_capability_has_non_opus_3_of_3, false);
});

test('a Craft run whose machine-checked share failed fails whatever its arrangement scored', (t) => {
  const ws = workspace(t);
  const names = addRuns(ws.runs, 'model-a', 'craft', [1, 1, 0]);
  const arrangement = arrangementFile(ws.dir, names.map((name) => [name, true]));
  const { report } = score(ws, ['--capabilities', 'craft', '--arrangement-scores', arrangement]);
  assert.equal(report.models['model-a'].craft.status, 'failed');
});

test('only the first three measured runs count, so later passes cannot rescue an early failure', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'model-a', 'match', [0, 1, 1, 1]);
  const { report } = score(ws, ['--capabilities', 'match']);
  const entry = report.models['model-a'].match;
  assert.equal(entry.runs_available, 4);
  assert.deepEqual(entry.runs.map((run) => run.reward), [0, 1, 1]);
  assert.equal(entry.status, 'failed');
});

test('excluded models are reported but never decide the field', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'big-model', 'match', [1, 1, 1]);
  addRuns(ws.runs, 'small-model', 'match', [1, 1, 0]);
  let result = score(ws, ['--capabilities', 'match', '--exclude-models', 'big']);
  assert.equal(result.report.models['big-model'].match.status, 'passed');
  assert.equal(result.report.models['big-model'].excluded_from_field, true);
  assert.equal(result.report.models['small-model'].excluded_from_field, false);
  assert.equal(result.report.every_capability_has_non_opus_3_of_3, false);
  addRuns(ws.runs, 'small-model', 'match', [1]);
  result = score(ws, ['--capabilities', 'match', '--exclude-models', 'big']);
  // the first three measured runs count; a later pass does not rescue an earlier failure
  assert.equal(result.report.models['small-model'].match.status, 'failed');
  assert.equal(result.report.models['small-model'].match.runs_available, 4);
  assert.equal(result.report.every_capability_has_non_opus_3_of_3, false);
  addRuns(ws.runs, 'third-model', 'match', [1, 1, 1]);
  result = score(ws, ['--capabilities', 'match', '--exclude-models', 'big']);
  assert.equal(result.report.every_capability_has_non_opus_3_of_3, true);
});

test('the field needs a passing non-excluded model on every required capability', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'model-a', 'match', [1, 1, 1]);
  const { report } = score(ws, ['--capabilities', 'match,craft']);
  assert.equal(report.every_capability_has_non_opus_3_of_3, false);
  assert.deepEqual(report.required_capabilities, ['match', 'craft']);
});

test('rows from other evals and the validation folders are ignored', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'model-a', 'match', [1, 1, 1]);
  addRun(ws.runs, { model: 'model-a', capability: 'match', reward: 0, evalName: 'smoke' });
  const smoke = path.join(ws.runs, readdirNames(ws.runs).find((name) => name.includes('__smoke__')));
  writeFileSync(path.join(smoke, 'rows.jsonl'), `${JSON.stringify({ task: 'kit/other-eval-x', model: 'model-a', reward: 0, error: null })}\n`);
  mkdirSync(path.join(ws.runs, 'validate__design-engine-match__20261201T000000Z'));
  mkdirSync(path.join(ws.runs, '20261118T230533Z__hello__stub-reference')); // another eval's folder, no run.json
  const { status, report } = score(ws, ['--capabilities', 'match']);
  assert.equal(status, 0);
  assert.equal(report.models['model-a'].match.status, 'passed');
});

function readdirNames(dir) {
  return spawnSync('ls', [dir], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
}

test('a missing runs folder is refused with the reason and what to do next', (t) => {
  const ws = workspace(t);
  const missing = path.join(ws.dir, 'no-such-runs');
  const result = spawnSync(process.execPath, [script, '--runs', missing, '--out', ws.out], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /runs folder/i);
  assert.ok(result.stderr.includes(missing), result.stderr);
  assert.match(result.stderr, /next:/i);
});

test('a missing argument is refused and says which', (t) => {
  const ws = workspace(t);
  const result = spawnSync(process.execPath, [script, '--runs', ws.runs], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--out/);
});

test('a run folder it cannot parse is refused naming the file', (t) => {
  for (const file of ['run.json', 'rows.jsonl']) {
    const ws = workspace(t);
    const [name] = addRuns(ws.runs, 'model-a', 'match', [1]);
    writeFileSync(path.join(ws.runs, name, file), '{not json');
    const result = spawnSync(process.execPath, [script, '--runs', ws.runs, '--out', ws.out], { encoding: 'utf8' });
    assert.notEqual(result.status, 0, file);
    assert.ok(result.stderr.includes(path.join(ws.runs, name, file)), result.stderr);
  }
});

test('a run folder with no run.json is refused naming the folder', (t) => {
  const ws = workspace(t);
  mkdirSync(path.join(ws.runs, '20261201T000000Z__design-engine-match__model-a'));
  const result = spawnSync(process.execPath, [script, '--runs', ws.runs, '--out', ws.out], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /20261201T000000Z__design-engine-match__model-a/);
});

test('an arrangement scores file it cannot parse is refused naming the file', (t) => {
  const ws = workspace(t);
  addRuns(ws.runs, 'model-a', 'craft', [1, 1, 1]);
  const file = path.join(ws.dir, 'arrangement.json');
  writeFileSync(file, 'nope');
  const result = spawnSync(process.execPath, [script, '--runs', ws.runs, '--out', ws.out, '--arrangement-scores', file], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes(file), result.stderr);
});
