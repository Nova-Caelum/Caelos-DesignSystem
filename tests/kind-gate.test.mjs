// The pause before a potential new component: what Match found nothing for, and nothing else.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { confirmAnswers } from '../atelier-engine/lib/confirm.mjs';
import { runJob } from '../atelier-engine/lib/run.mjs';
import { kindGate } from '../atelier-engine/steps/kind-gate.mjs';
import { read, realJob, root, write } from './helpers/real-job.mjs';

const cli = path.join(root, 'atelier-engine/cli.mjs');
const header = 'INTEGRATE STEP: RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION';
const titles = (message) => message.match(/^\d+\. .*/gmu) ?? [];
const NOT_NOW = [1, 2, 3, 4].map((number) => `${number}=not-now`);
const rowOf = (folder, id) => read(folder, 'card-decisions.json').rows.find((row) => row.id === id);

test('it asks about each new component on the real screen, once, and about nothing else', async (t) => {
  const { folder } = await realJob(t);
  const { paused, message } = kindGate(folder);
  assert.equal(paused, true);
  assert.equal(message.split('\n')[0], header);
  // Every other component of this screen is known, and most have no card. A first card is no question.
  assert.deepEqual(titles(message), ['1. meter: Match found no component for it', '2. heading: Match found no component for it',
    '3. audio-player: Match found no component for it', '4. slider: Match found no component for it']);
  assert.match(message, /Reasoning effort/u);
  assert.match(message, /Places: reasoning-effort-slider/u);
  assert.match(message, /Answer: new:<id>, a full id such as controls\.shared\.stepper \| reuse:<id>, an id that exists \| not-now/u);
  assert.equal(readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8'), message);
  assert.equal(existsSync(path.join(folder, 'card-decisions.json')), false);
});

test('one new component in five places is one question', async (t) => {
  const places = ['one', 'two', 'three', 'four', 'five'];
  const { folder } = await realJob(t, { change: ({ needs, matches }) => {
    needs.push(...places.map((id) => ({ id, what: 'A dial', purpose: 'Turns', role: 'spinbutton', states: [], parts: [], triggers: ['none'] })));
    matches.push(...places.map((need) => ({ need, match: 'none, new kind', kind: 'dial' })));
  } });
  const { message } = kindGate(folder);
  assert.equal(titles(message).filter((title) => title.includes('dial')).length, 1);
  assert.match(message, /Places: one, two, three, four, five/u);
});

test('a screen with only known components does not stop', async (t) => {
  const { folder } = await realJob(t, { change: ({ matches }) => {
    for (const row of matches.filter(({ match }) => match.startsWith('none'))) { row.match = 'overlays.shared.menu'; delete row.kind; }
  } });
  assert.deepEqual(kindGate(folder), { paused: false });
  assert.deepEqual(read(folder, 'card-decisions.json'), read(folder, 'card-needs.json'));
});

test('new:<id> goes on into Integrate as a component without a card', async (t) => {
  const { folder } = await realJob(t);
  kindGate(folder);
  assert.equal(await confirmAnswers(folder, ['1=not-now', '2=not-now', '3=not-now', '4=new:controls.shared.slider']), 'All questions answered.\n');
  assert.deepEqual(kindGate(folder), { paused: false });
  assert.deepEqual(rowOf(folder, 'controls.shared.slider'), {
    id: 'controls.shared.slider', tier: 2, platform: 'mobile', status: 'no-card', needs: ['reasoning-effort-slider'], inside: [],
    yes: { words: 'new:controls.shared.slider', date: new Date().toISOString().slice(0, 10) },
  });
  // What holds it says its id now.
  assert.deepEqual(rowOf(folder, 'patterns.shared.controlLayout').inside, [{ need: 'reasoning-effort-slider', id: 'controls.shared.slider' }]);
  // Not now: it stays a new one, and it gets no card.
  assert.deepEqual(read(folder, 'card-decisions.json').rows.filter(({ status }) => status === 'new').map(({ name }) => name), ['meter', 'heading', 'audio-player']);
});

test('reuse:<id> joins the place to that component', async (t) => {
  const { folder } = await realJob(t);
  kindGate(folder);
  await confirmAnswers(folder, ['1=reuse:controls.shared.badge', '2=not-now', '3=reuse:controls.shared.button', '4=not-now']);
  kindGate(folder);
  assert.deepEqual(rowOf(folder, 'controls.shared.badge').needs.slice(-1), ['composer-path-chip']);
  assert.ok(rowOf(folder, 'controls.shared.badge').needs.includes('context-meter-indicator'));
  assert.ok(!Object.hasOwn(rowOf(folder, 'controls.shared.badge'), 'yes'), 'nothing new, so there is no yes');
  const button = rowOf(folder, 'controls.shared.button');
  assert.equal(button.status, 'has-card');
  assert.ok(button.needs.includes('docked-voice-player'));
});

test('an answer that is no answer is refused, with what is wrong', async (t) => {
  const { folder } = await realJob(t);
  kindGate(folder);
  for (const [answer, wrong] of [
    ['new:slider', /it needs a full id, with three parts; .*such as controls\.shared\.stepper/u], ['new:controls.shard.slider', /there is no controls\.shard/u],
    ['new:controls.shared.button', /it exists; answer reuse:controls\.shared\.button/u], ['reuse:controls.shared.slider', /there is no controls\.shared\.slider/u],
    ['extend', /new:<id>/u], ['maybe', /allowed answers: new:<id>/u],
  ]) await assert.rejects(confirmAnswers(folder, [`4=${answer}`]), wrong, answer);
  assert.equal(kindGate(folder).paused, true);
});

test('an answer holds for the next job, for one platform', async (t) => {
  const first = await realJob(t, { id: 'first', store: true });
  kindGate(first.folder);
  await confirmAnswers(first.folder, ['4=new:controls.shared.slider', ...NOT_NOW.slice(0, 3)]);
  const second = await realJob(t, { id: 'second', store: true, parent: first.parent });
  assert.deepEqual(kindGate(second.folder), { paused: false });
  assert.equal(rowOf(second.folder, 'controls.shared.slider').status, 'no-card');
  // One id has one card, and phone and desktop are two interfaces, so the desktop is a question of its own.
  const desktop = await realJob(t, { id: 'desktop', store: true, parent: first.parent, job: { platform: 'desktop' } });
  assert.equal(titles(kindGate(desktop.folder).message).length, 4);
});

test('the answer new:<id> still holds when that component exists, and it is not asked again', async (t) => {
  const { folder } = await realJob(t);
  kindGate(folder);
  await confirmAnswers(folder, NOT_NOW);
  const answers = read(folder, 'kind-confirm.json');
  answers.answers[JSON.stringify(['new', 'mobile', 'slider'])].answer = 'new:primitives.shared.icon';
  write(folder, 'kind-confirm.json', answers);
  assert.deepEqual(kindGate(folder), { paused: false });
  assert.equal(rowOf(folder, 'primitives.shared.icon').status, 'has-card');
});

test('a broken file with shared answers stops the step and names the file', async (t) => {
  const { folder, parent } = await realJob(t, { store: true });
  writeFileSync(path.join(parent, 'kind-answers.json'), '{ not json\n');
  assert.throws(() => kindGate(folder), /kind-answers\.json could not be read as JSON/u);
});

test('the run stops at the question, ae confirm keeps the answers, and the next run goes on from there', async (t) => {
  const { folder } = await realJob(t);
  write(folder, 'chain.json', { chain: 'apply-try', commit: '1'.repeat(40), steps: [{
    step: 'kind-gate', kind: 'script', script: 'atelier-engine/steps/kind-gate.mjs', inputs: ['card-needs.json'],
    outputs: ['card-decisions.json', 'kind-confirm.md', 'kind-confirm.json'], check: 'npm run check:catalog',
  }] });
  const ae = (...args) => spawnSync(process.execPath, [cli, args[0], '--job', folder, ...args.slice(1)], { cwd: root, encoding: 'utf8' });
  const events = () => readFileSync(path.join(folder, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const run = ae('run');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.split('\n')[0], header);
  assert.ok(events().some(({ kind, status, step }) => kind === 'run.pause' && status === 'waiting' && step === 'kind-gate'));
  const confirm = ae('confirm', ...NOT_NOW);
  assert.equal(confirm.stdout, 'All questions answered.\n', confirm.stderr);
  assert.deepEqual(runJob(folder, { catalogCheck: () => {} }), { complete: true, resumed: true });
  assert.ok(events().some(({ kind }) => kind === 'run.resume'));
});

test('the header is in exactly one place under the engine', () => {
  const files = readdirSync(path.join(root, 'atelier-engine'), { recursive: true })
    .map((file) => path.join(root, 'atelier-engine', String(file))).filter((file) => statSync(file).isFile());
  const occurrences = files.flatMap((file) => readFileSync(file, 'utf8').split(header).slice(1).map(() => file));
  assert.equal(occurrences.length, 1, occurrences.join('\n'));
});
