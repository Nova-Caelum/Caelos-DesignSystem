// Integrate: one model call for each component that needs a card, the engine's own check, and the pause at low confidence.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { confirmAnswers } from '../atelier-engine/lib/confirm.mjs';
import { createEventWriter, readEvents } from '../atelier-engine/lib/events.mjs';
import { LIMIT } from '../atelier-engine/steps/integrate.mjs';
import { kindGate } from '../atelier-engine/steps/kind-gate.mjs';
import { cloneRepository, run } from './helpers/clone.mjs';
import { fakeModel, probe, sure } from './helpers/fake-model.mjs';
import { read, realJob, root, write } from './helpers/real-job.mjs';

const POPOVER = 'overlays.shared.Popover';
const TAB = 'controls.shared.tabTrigger';
const LINK = 'controls.shared.Link';
const popover = { ...probe('popover'), confidence: sure() };
const tab = { ...probe('tab'), confidence: sure() };
// What a person has to put right, and the model could: a word that is not in our list.
const broken = { ...popover, card: popover.card.replace('  body: { part: body', '  bodies: { part: body') };
const row = JSON.parse(readFileSync(path.join(root, 'atelier-engine/chains/apply.chain.json'), 'utf8')).steps.find(({ step }) => step === 'integrate');

// One clone for the whole file: Integrate changes nothing in it.
let clone;

// The real rows of the real screen; `ids` keeps the ones that the test is about.
async function job(t, ids, answers, options = {}) {
  clone ??= cloneRepository({ after: (done) => process.on('exit', done) }).clone;
  const { folder, parent } = await realJob(t, options);
  kindGate(folder);
  await confirmAnswers(folder, [1, 2, 3, 4].map((number) => `${number}=not-now`));
  kindGate(folder);
  const decisions = read(folder, 'card-decisions.json');
  write(folder, 'card-decisions.json', { ...decisions, rows: decisions.rows.filter(({ id }) => ids.includes(id)) });
  write(folder, 'chain.json', { chain: 'apply', commit: '1'.repeat(40), steps: [row] });
  const model = fakeModel(parent);
  model.answer(answers);
  const integrate = (more) => model.step(clone, 'integrate', folder, more);
  const rows = () => new Map(read(folder, 'integrate.json').rows.map((item) => [item.id, item]));
  return { folder, parent, model, integrate, rows };
}
const paused = ({ status, stdout, stderr }) => { assert.equal(status, 75, stderr); return stdout; };
const ok = ({ status, stdout, stderr }) => assert.equal(status, 0, stdout + stderr);

test('each component gets one call with its own row, and the answers are joined in one file', async (t) => {
  const { folder, model, integrate, rows } = await job(t, [POPOVER, TAB], { [POPOVER]: [popover], [TAB]: [tab] });
  ok(integrate());
  const calls = model.calls();
  assert.deepEqual(calls.map(({ id }) => id).sort(), [TAB, POPOVER]);
  assert.deepEqual(calls.find(({ id }) => id === POPOVER).row, {
    id: POPOVER, tier: 3, platform: 'mobile', needs: ['usage-panel'],
    inside: [{ need: 'context-heading', id: 'none' }, { need: 'context-usage-summary', id: 'controls.shared.badge' }, { need: 'usage-tabs', id: 'patterns.shared.Tabs' }],
  });
  assert.deepEqual(calls[0].inputs, ['card-needs.json', 'job.json', 'wireframe.json', 'match.json', 'behaviours.json', 'source-screen']);
  // What the model cannot know by itself: where the app is, and the check that the engine runs too.
  assert.ok(calls[0].prompt.some((line) => line.includes('/_runs/try-apply-chat-6/app') && line.includes('read only')));
  assert.ok(calls[0].prompt.some((line) => line === `The card check is: node ${realpathSync(clone)}/atelier-engine/lib/draft-check.mjs . integrate.json mobile`));
  assert.equal(read(folder, 'integrate.json').jobId, 'try-apply-chat-6');
  assert.deepEqual(rows().get(POPOVER), { id: POPOVER, card: popover.card, gaps: popover.gaps, confidence: popover.confidence });
  assert.equal(rows().get(TAB).card, tab.card);
  assert.equal(run('git', ['status', '--porcelain'], clone), '');
  assert.equal(run('git', ['worktree', 'list'], clone).split('\n').length, 1);
});

test('at most four calls at the same time', async (t) => {
  const ids = [POPOVER, TAB, LINK, 'controls.shared.badge', 'overlays.shared.menu', 'controls.shared.input', 'controls.shared.chip', 'patterns.shared.Tabs'];
  const { model, integrate } = await job(t, ids, { '*': [{ text: 'no JSON' }] });
  ok(integrate({ wait: 400 }));
  const calls = model.calls();
  assert.equal(calls.length, 16);
  const together = calls.map(({ start }) => calls.filter((call) => call.start <= start && start < call.end).length);
  assert.ok(Math.max(...together) > 1 && Math.max(...together) <= 4, String(together));
});

test('a wrong answer gets one more call, with the messages of the check', async (t) => {
  const { model, integrate, rows } = await job(t, [POPOVER], { [POPOVER]: [broken, popover] });
  ok(integrate());
  const calls = model.calls();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].correct, undefined);
  assert.ok(calls[1].inputs.includes('correct.md') && calls[1].inputs.includes('previous.json'));
  assert.match(calls[1].correct, /FORMAT overlays\.shared\.Popover: slot bodies.*not a word in our list|FORMAT overlays\.shared\.Popover: .*bodies/u);
  assert.equal(rows().get(POPOVER).card, popover.card);
});

test('a row that fails twice is a gap with the messages, and the run goes on', async (t) => {
  const { model, integrate, rows } = await job(t, [POPOVER, TAB], { [POPOVER]: [broken], [TAB]: [tab] });
  ok(integrate());
  assert.equal(model.calls().filter(({ id }) => id === POPOVER).length, 2);
  const failed = rows().get(POPOVER);
  assert.equal(failed.card, null);
  assert.match(failed.problem, /wrong twice[\s\S]*FORMAT[\s\S]*bodies/u);
  assert.equal(rows().get(TAB).card, tab.card);
});

test('an answer for another component, and one that is no JSON, are wrong answers', async (t) => {
  const { integrate, rows, model } = await job(t, [POPOVER, TAB], { [POPOVER]: [{ text: JSON.stringify({ jobId: 'x', cards: [{ id: TAB, card: tab.card }], gaps: [] }) }], [TAB]: [{ text: 'sorry' }, tab] });
  ok(integrate());
  assert.match(rows().get(POPOVER).problem, /this call is for one card, overlays\.shared\.Popover/u);
  assert.equal(rows().get(TAB).card, tab.card);
  assert.match(model.calls().filter(({ id }) => id === TAB)[1].correct, /not valid JSON/u);
});

test('a resume makes only the calls that are still missing', async (t) => {
  const { model, integrate, rows, folder } = await job(t, [POPOVER, TAB], { [POPOVER]: [popover], [TAB]: [{ crash: 'the network is down' }] });
  const stopped = integrate();
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /controls\.shared\.tabTrigger[\s\S]*the network is down/u);
  assert.equal(existsSync(path.join(folder, 'integrate.json')), false);
  model.answer({ [POPOVER]: [popover], [TAB]: [tab] });
  ok(integrate());
  assert.equal(model.calls().filter(({ id }) => id === POPOVER).length, 1, 'the finished row is not called again');
  assert.equal(rows().size, 2);
  // Nothing is missing, so nothing is called.
  const { length } = model.calls();
  ok(integrate());
  assert.equal(model.calls().length, length);
});

test('a call that gave no answer is no wrong answer: the row still gets its two', async (t) => {
  const { model, integrate, rows } = await job(t, [POPOVER], { [POPOVER]: [{ crash: 'the network is down' }, broken, popover] });
  assert.match(integrate().stderr, /the network is down/u);
  assert.equal(model.calls().length, 1);
  ok(integrate());
  assert.equal(rows().get(POPOVER).card, popover.card);
});

test('a row that changed is called again, and so is every row after a rewind to Integrate itself', async (t) => {
  const { model, integrate, folder } = await job(t, [POPOVER], { [POPOVER]: [popover] });
  ok(integrate());
  const rewind = (step) => createEventWriter(folder, readEvents(folder)).emit('run.rewind', null, { step, steps: [step] });
  rewind('match');
  ok(integrate());
  assert.equal(model.calls().length, 1);
  rewind('integrate');
  ok(integrate());
  assert.equal(model.calls().length, 2);
  const decisions = read(folder, 'card-decisions.json');
  decisions.rows[0].needs.push('another-place');
  write(folder, 'card-decisions.json', decisions);
  ok(integrate());
  assert.equal(model.calls().length, 3);
});

test('it stops at a score of 6 and goes on at 7', async (t) => {
  assert.equal(LIMIT, 6);
  const low = { ...popover, confidence: { score: 6, reason: 'The width is a guess.', unsure: ['fixed.anatomy.root.width'] } };
  const at6 = await job(t, [POPOVER, TAB], { [POPOVER]: [low], [TAB]: [{ ...tab, confidence: sure(7) }] });
  const message = paused(at6.integrate());
  assert.equal(message.split('\n')[0], 'INTEGRATE STEP: RUN PAUSED — LOW CONFIDENCE');
  assert.match(message, /1\. overlays\.shared\.Popover[^\n]*6 of 10/u);
  assert.match(message, /The width is a guess\./u);
  assert.match(message, /fixed\.anatomy\.root\.width/u);
  assert.match(message, /Answer: land \| draft[^\n]*\| redo:<what to change>/u);
  assert.doesNotMatch(message, /tabTrigger/u);
  assert.equal(existsSync(path.join(at6.folder, 'integrate.json')), false, 'nothing goes on before the answer');
  const at7 = await job(t, [POPOVER], { [POPOVER]: [{ ...popover, confidence: sure(7) }] });
  ok(at7.integrate());
});

test('it stops when the number is missing, is no whole number or is outside 0 to 10', async (t) => {
  const scores = [undefined, { reason: 'I am sure.', unsure: [] }, sure(11), sure(-1), sure(7.5), sure('9')];
  for (const confidence of scores) {
    const { integrate } = await job(t, [POPOVER], { [POPOVER]: [{ ...popover, confidence }] });
    assert.match(paused(integrate()), /overlays\.shared\.Popover/u, JSON.stringify(confidence));
  }
});

test('land and draft are kept with the card, and are not asked twice', async (t) => {
  const low = (answer) => ({ ...answer, confidence: sure(3) });
  const { folder, integrate, rows, model } = await job(t, [POPOVER, TAB], { [POPOVER]: [low(popover)], [TAB]: [low(tab)] });
  paused(integrate());
  assert.equal(await confirmAnswers(folder, ['1=land']), 'Questions without an answer: 2.\n');
  assert.doesNotMatch(paused(integrate()), /^1\. /mu);
  await assert.rejects(confirmAnswers(folder, ['2=redo:']), /allowed answers/u);
  assert.equal(await confirmAnswers(folder, ['2=draft']), 'All questions answered.\n');
  ok(integrate());
  ok(integrate());
  assert.deepEqual([...rows().values()].map(({ id, answer }) => [id, answer]), [[POPOVER, 'land'], [TAB, 'draft']]);
  assert.equal(model.calls().length, 2);
});

test('redo:<what to change> makes one new call with that sentence, and the new card is asked about again when it is low', async (t) => {
  const low = { ...popover, confidence: sure(2) };
  const { folder, integrate, model, rows } = await job(t, [POPOVER], { [POPOVER]: [low, low, { ...popover, confidence: sure(8) }] });
  paused(integrate());
  await confirmAnswers(folder, ['1=redo:Take the width from the sheet.']);
  paused(integrate());
  assert.equal(model.calls().length, 2);
  assert.match(model.calls()[1].correct, /Take the width from the sheet\./u);
  paused(integrate());
  assert.equal(model.calls().length, 2, 'the same question, and no call before its answer');
  await confirmAnswers(folder, ['1=redo:And the stack order.']);
  ok(integrate());
  assert.equal(model.calls().length, 3);
  assert.equal(rows().get(POPOVER).confidence.score, 8);
});

test('without a model there is no source screen: every row is a gap and no call is made', async (t) => {
  const { integrate, rows, model } = await job(t, [POPOVER, TAB], {});
  ok(integrate({ model: null }));
  assert.equal(model.calls().length, 0);
  for (const { card, problem } of rows().values()) assert.deepEqual([card, /no source screen/u.test(problem)], [null, true]);
});

test('a replay copies the answers of the source job, and calls no model', async (t) => {
  const first = await job(t, [POPOVER, TAB], { [POPOVER]: [{ ...popover, confidence: sure(5) }], [TAB]: [broken] }, { store: true });
  paused(first.integrate());
  await confirmAnswers(first.folder, ['1=land']);
  ok(first.integrate());
  const calls = first.model.calls().length;
  const second = await job(t, [POPOVER, TAB], {}, { id: 'second', store: true, parent: first.parent });
  ok(second.integrate({ model: `replay:${first.folder}` }));
  assert.deepEqual(read(second.folder, 'integrate.json').rows, read(first.folder, 'integrate.json').rows);
  assert.equal(second.model.calls().length, calls);
  const third = await job(t, [LINK], {}, { id: 'third', parent: first.parent });
  assert.match(third.integrate({ model: `replay:${first.folder}` }).stderr, /controls\.shared\.Link[\s\S]*real model/u);
});

test('a job file that the model wrote stops the step', async (t) => {
  const { integrate, folder, model } = await job(t, [POPOVER], { [POPOVER]: [popover] });
  model.answer({ [POPOVER]: [{ ...popover, forge: path.join(folder, 'signoff.json') }] });
  const stopped = integrate();
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /signoff\.json/u);
});

test('a match with a shared piece is a gap: a card with that id would replace the piece', async (t) => {
  const { integrate, rows, model } = await job(t, ['overlays.shared.alert'], {});
  ok(integrate());
  assert.match(rows().get('overlays.shared.alert').problem, /shared piece/u);
  assert.equal(model.calls().length, 0);
});

test('a card that names a component without a card yet, drafted at the same time, is no wrong answer', async (t) => {
  const holds = { ...popover, card: popover.card.replace(/accepts: \[any\]/u, `accepts: ["component:${TAB}"]`) };
  assert.notEqual(holds.card, popover.card);
  const { integrate, rows, model } = await job(t, [POPOVER, TAB], { [POPOVER]: [holds], [TAB]: [tab] });
  ok(integrate());
  assert.equal(rows().get(POPOVER).card, holds.card);
  assert.equal(model.calls().length, 2);
});
