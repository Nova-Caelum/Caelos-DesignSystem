// Generate: a card that builds lands with its files, in one commit. A card that does not build changes no byte.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { innerFirst } from '../atelier-engine/steps/generate.mjs';
import { bytesOf, cleanEnv, cloneRepository, run } from './helpers/clone.mjs';
import { probe, sure } from './helpers/fake-model.mjs';
import { read, write } from './helpers/real-job.mjs';
import { NOTICE_LINE } from './helpers/written-cards.mjs';

const BUTTON = 'controls.shared.button';
const OUTPUT = ['recipes', 'token_catalog', 'generated'];
const NOTICE = { id: NOTICE_LINE.id, card: NOTICE_LINE.text };
// A card that holds another one, for the same screen.
const NOTE = { id: 'patterns.shared.note-box', card: `id: patterns.shared.note-box
isVariantOf: none
description: A box around one line of words.
tier: 4
platform: desktop
lifecycle: draft
slots:
  body: { part: body, accepts: ["component:${NOTICE.id}"], min: 1, max: 1 }
props: none
examples:
  default: { body: { title: Saved } }
fixed:
  anatomy:
    root: { contains: [body], display: grid, padding: "{base.space.px-8}" }
    body: {}
  accessibility: { role: group }
` };

// The bytes of everything that a landed card can change, and what git says of the checkout.
const state = (clone) => ({
  files: bytesOf(clone, OUTPUT),
  head: run('git', ['rev-parse', 'HEAD'], clone), status: run('git', ['status', '--porcelain', '--untracked-files=all'], clone),
});
// A person made each of these with the answer new:<id>.
const yes = (id) => ({ words: `new:${id}`, date: '2026-12-25' });
const row = (id, more = {}) => ({ id, tier: 4, platform: 'desktop', status: 'no-card', needs: [`${id.split('.').at(-1)}-place`], inside: [], yes: yes(id), ...more });
const ALLOWANCES = 'card-rules.exceptions.json';
const allowed = (clone) => read(path.join(clone, 'token_catalog'), ALLOWANCES);

function job(t, answers, { platform = 'desktop', rows = answers.map(({ id }) => row(id, { platform })) } = {}) {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'generate-job-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  write(folder, 'job.json', { id: 'generate-fixture', platform });
  write(folder, 'card-decisions.json', { jobId: 'generate-fixture', platform, rows });
  write(folder, 'integrate.json', { jobId: 'generate-fixture', platform, rows: answers.map((answer) => ({ gaps: [], confidence: sure(), ...answer })) });
  return folder;
}
const generate = (clone, folder) => spawnSync(process.execPath, [path.join(clone, 'atelier-engine/steps/generate.mjs'), 'generate', '--job', folder], {
  cwd: clone, env: cleanEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
});
function made(clone, folder) {
  const { status, stdout, stderr } = generate(clone, folder);
  assert.equal(status, 0, stdout + stderr);
  return read(folder, 'generated-components.json');
}
// The tests that change nothing share one clone.
let shared;
const still = () => (shared ??= cloneRepository({ after: (done) => process.on('exit', done) }).clone);

test('a card that builds lands with its files in one commit, and the full catalog check accepts the tree', (t) => {
  const { clone } = cloneRepository(t);
  const base = run('git', ['rev-parse', 'HEAD'], clone);
  const before = allowed(clone);
  const folder = job(t, [NOTICE]);
  const result = made(clone, folder);
  assert.deepEqual(result.landed, [{ id: NOTICE.id, needs: ['notice-line-place'], gaps: [], component: 'NoticeLine',
    files: [`recipes/${NOTICE.id}.yaml`, 'generated/components/desktop/NoticeLine.css', 'generated/components/desktop/NoticeLine.tsx'] }]);
  assert.deepEqual([result.drafts, result.gaps], [[], []]);
  assert.deepEqual(result.needComponents, [{ need: 'notice-line-place', id: NOTICE.id, component: 'NoticeLine' }]);
  assert.deepEqual(result.components.find(({ id }) => id === BUTTON), { id: BUTTON, component: 'Button', role: 'button', nameFrom: 'label' }, 'and the components that were there');
  const alert = 'overlays.shared.alert-permission';
  assert.deepEqual(result.components.find(({ id }) => id === alert), {
    id: alert, component: 'AlertPermission', role: 'dialog', nameFrom: 'title', behavior: `src/behavior/${alert}.ts` }, 'what a component needs from the app');
  assert.equal(run('git', ['status', '--porcelain'], clone), '');
  assert.equal(run('git', ['rev-parse', 'HEAD~1'], clone), base);
  assert.match(run('git', ['log', '-1', '--format=%s'], clone), /engine: generate-fixture lands patterns\.shared\.notice-line/u);
  const changed = run('git', ['show', '--format=', '--name-only', 'HEAD'], clone).split('\n');
  assert.deepEqual(allowed(clone), [...before, { component: NOTICE.id, words: `new:${NOTICE.id}`, date: '2026-12-25' }], 'the answer lands with the card');
  for (const file of [...result.landed[0].files, 'generated/components/desktop/index.ts', `token_catalog/${ALLOWANCES}`]) {
    assert.ok(changed.includes(file), `${file} is not in ${changed}`);
  }
  assert.equal(readFileSync(path.join(clone, `recipes/${NOTICE.id}.yaml`), 'utf8'), NOTICE.card);
  // The engine tests are left out, because this is one of them.
  run('npm', ['run', 'check:catalog', '--', '--base', base], clone, { ...cleanEnv, CAELOS_CHECK_ENGINE_SKIP: 'this check runs inside the engine tests' });
});

test('a card with an open line never lands: each reason has what the screen shows and a next step, and no byte changes', (t) => {
  const before = state(still());
  const folder = job(t, [{ ...NOTICE, card: NOTICE.card.replace('"{base.space.px-8}"', 'undecided'),
    gaps: [{ id: NOTICE.id, line: 'fixed.anatomy.root.gap', shown: 'nine pixels', source: 'app/page.css:4', detail: 'No value matches.' }] }]);
  const { landed, drafts, needComponents } = made(still(), folder);
  assert.deepEqual(landed, []);
  assert.deepEqual(drafts.map(({ id, file, reasons }) => ({ id, file, reasons })), [{ id: NOTICE.id, file: `drafts/${NOTICE.id}.yaml`, reasons: [
    { message: 'root: gap is undecided', next: 'Decide this value', waitsFor: 'decision', shown: 'nine pixels', source: 'app/page.css:4' }] }]);
  const draft = readFileSync(path.join(folder, 'drafts', `${NOTICE.id}.yaml`), 'utf8');
  assert.match(draft, /^# A draft of patterns\.shared\.notice-line for desktop\. It does not land, because:\n# - root: gap is undecided\. On the screen: nine pixels \(app\/page\.css:4\)\. Next: Decide this value\.\n# When you add this card by hand, add its yes to token_catalog\/card-rules\.exceptions\.json too: \{"component":"patterns\.shared\.notice-line","words":"new:patterns\.shared\.notice-line","date":"2026-12-25"\}\n\nid: /u);
  assert.deepEqual(needComponents, [{ need: 'notice-line-place', id: NOTICE.id }]);
  assert.deepEqual(state(still()), before);
});

test('a component that is new, without a yes, never lands, and it says how to give one', (t) => {
  const before = state(still());
  const { landed, drafts } = made(still(), job(t, [NOTICE], { rows: [row(NOTICE.id, { yes: undefined })] }));
  assert.deepEqual(landed, []);
  assert.deepEqual(drafts[0].reasons, [{ message: `${NOTICE.id} is new to the design system, and no person said yes to it`,
    next: `Rewind to kind-gate, and answer new:${NOTICE.id}`, waitsFor: 'decision' }]);
  assert.deepEqual(state(still()), before);
});

test('a card with a sentence that no test proves never lands', (t) => {
  const before = state(still());
  const { landed, drafts } = made(still(), job(t, [{ ...NOTICE, card: NOTICE.card.replace('  accessibility:', '  behavior: { close: A press outside closes it. }\n  accessibility:') }]));
  assert.deepEqual(landed, []);
  assert.deepEqual(drafts[0].reasons.map(({ waitsFor }) => waitsFor), ['code']);
  assert.match(drafts[0].reasons[0].next, /^Write the behavior "close" and its test: src\/behavior\//u);
  assert.deepEqual(state(still()), before);
});

test('what Codex wrote in the probe stays a draft, with each value and each behavior that it waits for', (t) => {
  const before = state(still());
  const answers = [probe('popover'), probe('tab')];
  const { landed, drafts } = made(still(), job(t, answers, { platform: 'mobile', rows: answers.map(({ id }) => row(id, { platform: 'mobile', tier: id.startsWith('overlays') ? 3 : 2 })) }));
  assert.deepEqual(landed, []);
  const [popover, tab] = drafts;
  assert.deepEqual(popover.reasons.map(({ message, waitsFor, shown }) => [message, waitsFor, shown]).slice(0, 2), [
    ['root: z-index is undecided', 'decision', '40'], ['root: width is undecided', 'decision', 'min(280px, calc(100vw - 24px))']]);
  assert.ok(tab.reasons.some(({ message, shown }) => message === 'rule selected: root: box-shadow is undecided' && shown.startsWith('inset 0 0 0')));
  assert.ok([...popover.reasons, ...tab.reasons].every(({ next }) => next));
  assert.deepEqual(state(still()), before);
});

test('an inner card lands before the card that holds it', (t) => {
  assert.deepEqual(innerFirst([NOTE, NOTICE]), [NOTICE, NOTE]);
  const { clone } = cloneRepository(t);
  const { landed, drafts } = made(clone, job(t, [NOTE, NOTICE]));
  assert.deepEqual(landed.map(({ id }) => id), [NOTICE.id, NOTE.id], JSON.stringify(drafts));
});

test('when the inner card does not land, the outer card says so', (t) => {
  const before = state(still());
  const { landed, drafts } = made(still(), job(t, [NOTE, { ...NOTICE, card: NOTICE.card.replace('"{base.space.px-8}"', 'undecided') }]));
  assert.deepEqual(landed, []);
  assert.deepEqual(drafts.find(({ id }) => id === NOTE.id).reasons, [
    { message: `it holds ${NOTICE.id}, which has no card yet`, next: `Land the card of ${NOTICE.id} first`, waitsFor: 'card' }]);
  assert.deepEqual(state(still()), before);
});

test('an outer card that does not fit the inner card of the same run says why, and what to do', (t) => {
  const { clone } = cloneRepository(t);
  const { landed, drafts } = made(clone, job(t, [{ ...NOTE, card: NOTE.card.replace('{ title: Saved }', '{ label: Saved }') }, NOTICE]));
  assert.deepEqual(landed.map(({ id }) => id), [NOTICE.id]);
  assert.deepEqual(drafts.map(({ id, reasons }) => ({ id, reasons })), [{ id: NOTE.id, reasons: [
    'line 11: Example "default": a thing in "body" has no "title".',
    'line 11: Example "default": "label" is not a slot or a prop of the card inside.',
  ].map((message) => ({ message, next: `The card of ${NOTICE.id} landed after this one was written. Correct this one by hand, and add it as recipes/${NOTE.id}.yaml`, waitsFor: 'correction' })) }]);
});

test('one good card lands beside one that does not build', (t) => {
  const { clone } = cloneRepository(t);
  const { landed, drafts } = made(clone, job(t, [NOTICE, probe('popover')].map((answer) => ({ ...answer })), {
    rows: [row(NOTICE.id), row('overlays.shared.Popover', { tier: 3 })] }));
  assert.deepEqual([landed.map(({ id }) => id), drafts.map(({ id }) => id)], [[NOTICE.id], ['overlays.shared.Popover']]);
  assert.equal(existsSync(path.join(clone, 'recipes/overlays.shared.Popover.yaml')), false);
  assert.equal(run('git', ['status', '--porcelain'], clone), '');
});

test('when the commit is refused, every byte is put back, and the index too', (t) => {
  const { clone } = cloneRepository(t);
  const hook = path.join(clone, '.git/hooks/pre-commit');
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\necho the hook says no >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  const before = state(clone);
  const folder = job(t, [NOTICE]);
  const { status, stderr } = generate(clone, folder);
  assert.equal(status, 1);
  assert.match(stderr, /the hook says no/u);
  assert.deepEqual(state(clone), before);
  assert.equal(existsSync(path.join(folder, 'generated-components.json')), false);
});

// What a low card says when no person read it. `reason` is the model's own.
const unread = (score) => ({
  message: `No person has read this card. The model's confidence is ${score}`, next: `Read the card, correct it, and add it as recipes/${NOTICE.id}.yaml`, waitsFor: 'reading',
});
const LOWS = [[{ score: 4, reason: 'The gap is a guess.', unsure: [] }, '4 of 10: The gap is a guess.'], [null, 'no whole number from 0 to 10: The model gave no reason.']];

test('a low card without the answer land never lands, and it says so beside what it waits for', (t) => {
  const before = state(still());
  for (const [confidence, said] of LOWS) {
    const open = NOTICE.card.replace('"{base.space.px-8}"', 'undecided');
    const folder = job(t, [{ ...NOTICE, card: open, confidence }]);
    const { landed, drafts } = made(still(), folder);
    assert.deepEqual(landed, []);
    assert.deepEqual(drafts[0].reasons, [{ message: 'root: gap is undecided', next: 'Decide this value', waitsFor: 'decision' }, unread(said)]);
    assert.match(readFileSync(path.join(folder, 'drafts', `${NOTICE.id}.yaml`), 'utf8'), /^# - No person has read this card\. The model's confidence is .+ Next: Read the card, correct it, and add it as recipes\//mu);
    const builds = made(still(), job(t, [{ ...NOTICE, confidence }]));
    assert.deepEqual([builds.landed, builds.drafts[0].reasons], [[], [unread(said)]]);
  }
  assert.deepEqual(state(still()), before);
});

test('a low card that waited for a behavior does not land when the behavior is there, and land lands it', (t) => {
  const { clone } = cloneRepository(t);
  const card = NOTICE.card.replace('  accessibility:', '  behavior: { close: A press outside closes it. }\n  accessibility:');
  const answer = { ...NOTICE, card, confidence: LOWS[0][0] };
  const folder = job(t, [answer]);
  const waits = () => made(clone, folder).drafts.flatMap(({ reasons }) => reasons.map(({ waitsFor }) => waitsFor));
  assert.deepEqual(waits(), ['code', 'reading']);
  writeFileSync(path.join(clone, `tests/behavior/${NOTICE.id}.check.mjs`), "test('close', () => {});\n");
  assert.deepEqual(waits(), ['reading']);
  write(folder, 'integrate.json', { ...read(folder, 'integrate.json'), rows: [{ ...answer, confidence: null, gaps: [] }] });
  assert.deepEqual(waits(), ['reading'], 'a missing score is low too');
  assert.equal(existsSync(path.join(clone, `recipes/${NOTICE.id}.yaml`)), false);
  write(folder, 'integrate.json', { ...read(folder, 'integrate.json'), rows: [{ ...answer, answer: 'land', gaps: [] }] });
  assert.deepEqual(made(clone, folder).landed.map(({ id }) => id), [NOTICE.id]);
});

test('the next step of a low card works: a person adds the corrected card, and Generate gives the component', (t) => {
  const { clone } = cloneRepository(t);
  const folder = job(t, [{ ...NOTICE, confidence: LOWS[0][0] }]);
  made(clone, folder);
  const file = path.join(clone, 'recipes', `${NOTICE.id}.yaml`);
  const corrected = readFileSync(path.join(folder, 'drafts', `${NOTICE.id}.yaml`), 'utf8').replace('One line of words.', 'One line of words that a person read.');
  writeFileSync(file, corrected);
  run('npm', ['run', 'build:all'], clone);
  const { landed, drafts, gaps, needComponents } = made(clone, folder);
  assert.deepEqual([landed, drafts, gaps], [[], [], []]);
  assert.deepEqual(needComponents, [{ need: 'notice-line-place', id: NOTICE.id, component: 'NoticeLine' }]);
  assert.equal(readFileSync(file, 'utf8'), corrected);
});

test('a card that a person keeps as a draft stays one, also when it builds', (t) => {
  const before = state(still());
  const { landed, drafts } = made(still(), job(t, [{ ...NOTICE, confidence: sure(4), answer: 'draft' }]));
  assert.deepEqual(landed, []);
  // No rewind: Integrate would draft a card again that landed in this job, and Generate would write over it.
  assert.deepEqual(drafts[0].reasons, [{ message: 'You asked to keep it as a draft', next: `Read the card, correct it, and add it as recipes/${NOTICE.id}.yaml`, waitsFor: 'decision' }]);
  assert.deepEqual(state(still()), before);
});

test('each component without a card is a gap that says why, and has no component', (t) => {
  const before = state(still());
  const waits = read(path.join(still(), 'token_catalog'), 'cards-not-built.json')
    .find(({ card, platform }) => card === 'overlays.shared.flow-item-menu' && platform === 'mobile');
  const { gaps, needComponents, drafts, landed, components } = made(still(), job(t, [
    { id: 'controls.shared.Link', card: null, confidence: null, problem: "The model's card was wrong twice. FORMAT …" }], {
    platform: 'mobile',
    rows: [row('controls.shared.Link'), row(BUTTON, { status: 'other-platform' }), row('none', { name: 'meter', status: 'new' }), row('primitives.shared.icon', { status: 'has-card' }),
      row('overlays.shared.flow-item-menu', { status: 'has-card' })],
  }));
  assert.deepEqual([landed, drafts], [[], []]);
  assert.deepEqual(gaps.map(({ id, name, reason }) => [id, name, reason]), [
    ['controls.shared.Link', undefined, "controls.shared.Link has no card. The model's card was wrong twice. FORMAT …"],
    [BUTTON, undefined, `${BUTTON} has a card for the other platform only`],
    ['none', 'meter', 'meter is not in the design system, and the answer was not now'],
    // A card on main that is not built yet: its own line on the not-built list says what it waits for.
    ['overlays.shared.flow-item-menu', undefined, `overlays.shared.flow-item-menu has a card that is not built for mobile yet: ${waits.reason}`],
  ]);
  assert.ok(gaps.every(({ next }) => next));
  // The phone has no Button, and a screen of the phone gets none.
  assert.deepEqual(components, [{ id: 'primitives.shared.icon', component: 'Icon' }]);
  assert.deepEqual(needComponents.filter(({ component }) => component), [{ need: 'icon-place', id: 'primitives.shared.icon', component: 'Icon' }]);
  assert.deepEqual(state(still()), before);
});

test('an answer of another job is refused', (t) => {
  const folder = job(t, [NOTICE]);
  write(folder, 'integrate.json', { ...read(folder, 'integrate.json'), jobId: 'another' });
  assert.match(generate(still(), folder).stderr, /integrate\.json is of job "another", not generate-fixture/u);
});

test('a card takes the place of an older recipe that still builds the component, in the same commit', (t) => {
  // No entry on main has a kind any more, so this copy gives one to an entry that has no card yet.
  const id = 'controls.shared.chip';
  const list = (folder) => path.join(folder, 'token_catalog/older-recipes.json');
  const line = (text) => text.split('\n').find((item) => item.includes(`"${id}"`));
  let listed;
  const { clone } = cloneRepository(t, (copy) => {
    const controls = read(path.join(copy, 'token_catalog'), '02-controls.tokens.json');
    controls.controls.shared.chip.$extensions['app.caelos'].kind = 'button';
    write(path.join(copy, 'token_catalog'), '02-controls.tokens.json', controls);
    listed = readFileSync(list(copy), 'utf8');
    writeFileSync(list(copy), listed.replace(line(listed), line(listed).replace('"historicalInventory",', '"historicalInventory","kind",').replace(/\}(,?)$/u, ',"card":"It moves to its card later"}$1')));
  });
  assert.notEqual(readFileSync(list(clone), 'utf8'), listed);
  const entry = () => read(path.join(clone, 'token_catalog'), '02-controls.tokens.json').controls.shared.chip.$extensions['app.caelos'];
  const { kind, ...rest } = entry();
  assert.equal(kind, 'button');
  const card = NOTICE.card.replace(NOTICE.id, id).replace('tier: 4', 'tier: 2');
  const before = allowed(clone);
  const { landed, drafts } = made(clone, job(t, [{ id, card }], { rows: [row(id, { tier: 2, yes: undefined })] }));
  assert.deepEqual(landed.map((item) => item.id), [id], JSON.stringify(drafts));
  assert.deepEqual(entry(), rest, 'every other line of the entry stays');
  assert.equal(readFileSync(list(clone), 'utf8'), listed, 'the list of older recipes loses that field and nothing else');
  assert.deepEqual(allowed(clone), before, 'the catalog has the component, so it needs no yes');
  assert.equal(run('git', ['status', '--porcelain'], clone), '');
});
