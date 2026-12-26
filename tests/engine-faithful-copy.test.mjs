// The pause after Verify-diff: a measured difference with no reason never reaches Finish without a kept answer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { finishJob } from '../atelier-engine/lib/finish.mjs';
import { runJob } from '../atelier-engine/lib/run.mjs';
import { acceptedDifferences, faithfulCopy } from '../atelier-engine/steps/faithful-copy.mjs';
import { confirmAnswers } from '../atelier-engine/lib/confirm.mjs';
import { bytesOf } from './helpers/clone.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'atelier-engine/cli.mjs');
const write = (folder, name, value) => writeFileSync(path.join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
const read = (folder, name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));

// The recorded run try-apply-chat-6: seven controls in one component, all kept markup, two properties.
const COMPOSER = 'units.chat.composer-root';
const PLACES = ['open-commands-control', 'select-model-control', 'start-live-control', 'file-command-item',
  'voice-reply-command-item', 'test-command-item', 'review-command-item'];
const [OLD_LINE, NEW_LINE, OLD_CORNER, NEW_CORNER] = ['old line', 'new line', 'old corner', 'new corner'];
const measured = (places = PLACES, corner = NEW_CORNER) => places.flatMap((need) => [
  { need, state: 'rest', property: 'border-top-color', category: 'colour', original: OLD_LINE, rebuilt: NEW_LINE },
  { need, state: 'rest', property: 'border-top-left-radius', category: 'shape', original: OLD_CORNER, rebuilt: corner },
]);
const counts = (differences, more = {}) => ({
  explained: 0, unexplained: differences.length, vanished: 0, unrealised: 0, changedUnmeasured: 0, differences, ...more,
});

function job(t, differences, { store = false, more } = {}) {
  const parent = mkdtempSync(path.join(tmpdir(), 'faithful-copy-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const make = (id, rows = differences, platform = 'mobile') => {
    const folder = path.join(parent, id);
    mkdirSync(folder);
    write(folder, 'job.json', { id, chain: 'apply', platform, ...(store && { kindAnswers: path.join(parent, 'kind-answers.json') }) });
    write(folder, 'match.json', { matches: [...PLACES.map((need) => ({ need, match: COMPOSER })), { need: 'stray', match: 'none' }] });
    write(folder, 'verify-diff.json', counts(rows, more));
    return folder;
  };
  return { folder: make('job'), make, parent };
}

test('no unexplained difference: the run goes on without a question', async (t) => {
  const { folder } = job(t, []);
  assert.equal((await faithfulCopy(folder)).paused, false);
  assert.deepEqual(read(folder, 'faithful-copy.json'), { accepted: [] });
});

test('seven places in one component are one question that names the property, the source value and the built value', async (t) => {
  const { folder } = job(t, measured());
  const { paused, message } = await faithfulCopy(folder);
  assert.equal(paused, true);
  assert.match(message, /^INTEGRATE STEP: RUN PAUSED — LOW CONFIDENCE\n/u);
  assert.equal(message.match(/^\d+\. /gmu).length, 1);
  assert.match(message, /units\.chat\.composer-root[^\n]*2 properties[^\n]*7 places/u);
  assert.match(message, /border-top-color: the source screen has old line, the built screen has new line/u);
  assert.match(message, /border-top-left-radius: the source screen has old corner, the built screen has new corner/u);
  assert.match(message, /accept:<reason> \| stop/u);
  assert.equal(existsSync(path.join(folder, 'faithful-copy.json')), false);
});

test('an element that matched no component is a question of its own', async (t) => {
  const { folder } = job(t, [...measured(), ...measured(['stray'])]);
  const { message } = await faithfulCopy(folder);
  assert.equal(message.match(/^\d+\. /gmu).length, 2);
  assert.match(message, /^2\. stray\b/mu);
});

test('an accepted difference is kept with its reason, and the run goes on', async (t) => {
  const { folder } = job(t, measured());
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=accept:the source screen is older than the ruling']);
  assert.equal((await faithfulCopy(folder)).paused, false);
  const { accepted } = read(folder, 'faithful-copy.json');
  assert.deepEqual(accepted, ['border-top-color', 'border-top-left-radius'].map((property, index) => ({
    component: COMPOSER, property, original: [OLD_LINE, OLD_CORNER][index], rebuilt: [NEW_LINE, NEW_CORNER][index],
    needs: PLACES, reason: 'the source screen is older than the ruling',
  })));
  assert.deepEqual(acceptedDifferences(folder), accepted);
});

for (const answer of ['accept', 'accept:', 'accept:   ', 'redo:make it square', 'land', '']) {
  test(`the answer ${JSON.stringify(answer)} is refused`, async (t) => {
    const { folder } = job(t, measured());
    await faithfulCopy(folder);
    await assert.rejects(confirmAnswers(folder, [`1=${answer}`]), /accept:<reason> \| stop|use <n>=<answer>/u);
    assert.equal((await faithfulCopy(folder)).paused, true);
  });
}

test('a changed built value asks again, and only for what changed', async (t) => {
  const { folder } = job(t, measured());
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=accept:first reason']);
  write(folder, 'verify-diff.json', counts(measured(PLACES, 'another corner')));
  const { paused, message } = await faithfulCopy(folder);
  assert.equal(paused, true);
  assert.match(message, /border-top-left-radius: the source screen has old corner, the built screen has another corner/u);
  assert.doesNotMatch(message, /border-top-color/u);
  await confirmAnswers(folder, ['1=accept:second reason']);
  assert.equal((await faithfulCopy(folder)).paused, false);
  assert.deepEqual(acceptedDifferences(folder).map(({ property, reason }) => [property, reason]),
    [['border-top-color', 'first reason'], ['border-top-left-radius', 'second reason']]);
});

test('the same set in one more place needs no new answer, in this job or in the next', async (t) => {
  const { folder, make } = job(t, measured(PLACES.slice(1)), { store: true });
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=accept:the ruling is newer']);
  write(folder, 'verify-diff.json', counts(measured()));
  assert.equal((await faithfulCopy(folder)).paused, false);
  assert.equal((await faithfulCopy(make('next', measured()))).paused, false);
});

test('an accepted difference holds for one platform: the phone does not answer for the desktop', async (t) => {
  const { folder, make } = job(t, measured(), { store: true });
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=accept:the phone has its own corner']);
  assert.equal((await faithfulCopy(make('phone', measured()))).paused, false);
  const desktop = make('desktop', measured(), 'desktop');
  assert.equal((await faithfulCopy(desktop)).paused, true);
  assert.deepEqual(acceptedDifferences(desktop), []);
});

test('an answer for a place without a component stays in its own job: another screen can use the same id', async (t) => {
  const both = [...measured(), ...measured(['stray'])];
  const { folder, make } = job(t, both, { store: true });
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=accept:the ruling is newer', '2=accept:this place is right']);
  assert.equal((await faithfulCopy(folder)).paused, false);
  const { message } = await faithfulCopy(make('next', both));
  assert.match(message, /^2\. stray\b/mu);
  assert.doesNotMatch(message, /^1\. /mu);
});

test('stop ends the run as failed, and a later answer can still accept', async (t) => {
  const { folder, make } = job(t, measured(), { store: true });
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=stop']);
  await assert.rejects(faithfulCopy(folder), /stop[\s\S]*units\.chat\.composer-root/u);
  // Stop is about this run. It does not answer for the next one.
  assert.equal((await faithfulCopy(make('next', measured()))).paused, true);
  await confirmAnswers(folder, ['1=accept:looked again, it is right']);
  assert.equal((await faithfulCopy(folder)).paused, false);
});

test('the answer never goes into the catalog, a card or dispositions.json', async (t) => {
  const { folder } = job(t, measured(), { store: true });
  write(folder, 'dispositions.json', { rows: [] });
  const before = readFileSync(path.join(folder, 'dispositions.json'), 'utf8');
  const bytes = () => bytesOf(root, ['token_catalog', 'recipes']);
  const tree = bytes();
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=accept:it is right']);
  await faithfulCopy(folder);
  assert.equal(readFileSync(path.join(folder, 'dispositions.json'), 'utf8'), before);
  assert.deepEqual(bytes(), tree);
});

test('as a step it exits 75, and ae confirm takes the answer', (t) => {
  const { folder } = job(t, measured());
  const step = () => spawnSync(process.execPath, [path.join(root, 'atelier-engine/steps/faithful-copy.mjs'), 'faithful-copy', '--job', folder], { encoding: 'utf8' });
  const paused = step();
  assert.equal(paused.status, 75, paused.stderr);
  assert.match(paused.stdout, /LOW CONFIDENCE/u);
  assert.equal(readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8'), paused.stdout);
  const confirmed = spawnSync(process.execPath, [cli, 'confirm', '--job', folder, '1=accept:it is right'], { encoding: 'utf8' });
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.match(confirmed.stdout, /All questions answered/u);
  assert.equal(step().status, 0);
});

// ---------------------------------------------------------------- closed when nobody asks

const never = new Proxy({}, { get: (_, name) => () => { throw new Error(`${String(name)} was called`); } });
const finish = (folder) => finishJob({ jobFolder: folder, evidenceFolder: folder, github: never, git: never });

test('Finish refuses an unexplained difference that has no kept answer, before it pushes anything', async (t) => {
  const { folder } = job(t, measured());
  write(folder, 'job.json', { ...read(folder, 'job.json'), finish: { designSystem: { head: 'x' } } });
  write(folder, 'signoff.json', { status: 'promoted' });
  await assert.rejects(finish(folder), /finish refused[\s\S]*units\.chat\.composer-root[\s\S]*border-top-color/u);
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=stop']);
  await assert.rejects(finish(folder), /finish refused/u);
  await confirmAnswers(folder, ['1=accept:it is right']);
  // The refusal is gone: Finish now goes on to its next check.
  await assert.rejects(finish(folder), (error) => !/finish refused/u.test(error.message));
});

for (const [name, value] of Object.entries({
  'counts and no list': { unexplained: 3, vanished: 0, unrealised: 0, changedUnmeasured: 0 },
  'a list shorter than its count': counts(measured(), { unexplained: 99 }),
  'a vanished element': counts([], { vanished: 1 }),
  'a decided change that did not happen': counts([], { unrealised: 1 }),
  'an element that was not measured': counts([], { changedUnmeasured: 1 }),
  'no numbers at all': {},
})) {
  test(`Finish refuses a verify-diff.json with ${name}`, async (t) => {
    const { folder } = job(t, []);
    write(folder, 'verify-diff.json', value);
    write(folder, 'job.json', { ...read(folder, 'job.json'), finish: { designSystem: { head: 'x' } } });
    write(folder, 'signoff.json', { status: 'promoted' });
    await assert.rejects(finish(folder), /finish refused/u);
  });
}

// A chain of its own, as a snapshot: Verify-diff, and no step that asks.
function chainWithoutPause(folder, steps) {
  write(folder, 'job.json', { ...read(folder, 'job.json'), chain: 'measured' });
  write(folder, 'chain.json', {
    chain: 'measured', commit: '1'.repeat(40),
    steps: steps.map((step) => ({
      step, kind: 'script', script: `atelier-engine/steps/${step}.mjs`, inputs: [], outputs: [`${step}.done`], check: 'npm run check:catalog',
    })),
  });
}
const run = (folder) => runJob(folder, { stepRunner: () => ({}), catalogCheck: () => {} });
const events = (folder) => readFileSync(path.join(folder, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

for (const steps of [['verify-diff'], ['verify-diff', 'count-handlers']]) {
  test(`a chain that ends ${steps.join(' > ')} fails on one unexplained difference, also when it is run again`, async (t) => {
    const { folder } = job(t, measured(['stray']).slice(0, 1));
    chainWithoutPause(folder, steps);
    assert.throws(() => run(folder), /border-top-color/u);
    assert.deepEqual(events(folder).at(-1).status, 'failed');
    assert.throws(() => run(folder), /border-top-color/u);
    // The same chain with nothing unexplained is complete.
    write(folder, 'verify-diff.json', counts([]));
    assert.equal(run(folder).complete, true);
    // A finished run whose measurement is then replaced is not complete any more.
    write(folder, 'verify-diff.json', counts(measured(['stray'])));
    assert.throws(() => run(folder), /border-top-color/u);
  });
}

test('every chain with Verify-diff asks right after it', () => {
  const chains = path.join(root, 'atelier-engine/chains');
  const withMeasure = readdirSync(chains).map((file) => [file, read(chains, file).steps.map(({ step }) => step)])
    .filter(([, steps]) => steps.includes('verify-diff'));
  assert.deepEqual(withMeasure.map(([file]) => file), ['apply-try.chain.json', 'apply.chain.json']);
  for (const [file, steps] of withMeasure) assert.equal(steps[steps.indexOf('verify-diff') + 1], 'faithful-copy', file);
});
