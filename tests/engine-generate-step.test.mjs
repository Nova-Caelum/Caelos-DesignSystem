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
const generate = (clone, folder, env = cleanEnv) => spawnSync(process.execPath, [path.join(clone, 'atelier-engine/steps/generate.mjs'), 'generate', '--job', folder], {
  cwd: clone, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
});
function made(clone, folder, env) {
  const { status, stdout, stderr } = generate(clone, folder, env);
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

// ---- the number rule, with the real worker. Each number is as far from the tokens of today as its decision needs.

const FOUNDATION = 'token_catalog/00-foundations.tokens.json';
const LOG = 'token_catalog/new-values.json';
const sized = (line, answer = NOTICE) => ({ ...answer, card: answer.card.replace('gap: "{base.space.px-8}"', line) });
const logOf = (clone) => read(clone, LOG);
const textIn = (clone, file) => readFileSync(path.join(clone, file), 'utf8');
const approvals = ({ reasons }) => reasons.filter(({ waitsFor }) => waitsFor === 'approval').map(({ message }) => message);

test('a number near a token lands as its link, and the catalog and the log stay as they are', (t) => {
  const { clone } = cloneRepository(t);
  const before = [FOUNDATION, LOG].map((file) => textIn(clone, file));
  const folder = job(t, [sized('gap: 8.5px')]);
  const { landed, drafts, numbers } = made(clone, folder);
  assert.deepEqual([landed.map(({ id }) => id), drafts], [[NOTICE.id], []]);
  assert.equal(textIn(clone, `recipes/${NOTICE.id}.yaml`), NOTICE.card);
  assert.deepEqual([FOUNDATION, LOG].map((file) => textIn(clone, file)), before);
  assert.deepEqual(numbers, [{ id: NOTICE.id, field: 'gap', typed: '8.5px', decision: 'link', token: 'base.space.px-8', nearest: 'base.space.px-8', distance: 5.88 }]);
  assert.deepEqual(made(clone, folder).numbers, numbers, 'a second run says it too');
  // The step that compares the screens runs in the same checkout, and finds the card and the rule there.
  write(folder, 'verify-diff.json', { unexplained: 1, vanished: 0, unrealised: 0, changedUnmeasured: 0,
    differences: [{ need: 'notice-line-place', state: 'rest', property: 'gap', original: '8.5px', rebuilt: '8px' }] });
  run(process.execPath, [path.join(clone, 'atelier-engine/steps/faithful-copy.mjs'), 'faithful-copy', '--job', folder], clone);
  assert.deepEqual(read(folder, 'faithful-copy.json').accepted.map(({ reason }) => reason), ['the number rule gave it base.space.px-8, 5.88% away']);
  assert.equal(run('git', ['status', '--porcelain'], clone), '');
});

test('a new component with a number that becomes a token lands in one whole commit: the hook lets it pass, and so does the full catalog check', (t) => {
  const { clone, parent } = cloneRepository(t);
  run('npm', ['run', 'hooks'], clone);
  const base = run('git', ['rev-parse', 'HEAD'], clone);
  const old = logOf(clone);
  const yes = allowed(clone);
  const folder = job(t, [sized('gap: 35px')]);
  const trace = path.join(parent, 'git-trace.txt');
  const first = made(clone, folder, { ...cleanEnv, GIT_TRACE: trace });
  assert.match(readFileSync(trace, 'utf8'), /run_command: .*\.husky\/_\/pre-commit/u, 'the hook of the repository checks the commit of the job');
  const added = [{ id: NOTICE.id, field: 'gap', typed: '35px', decision: 'add', token: 'base.space.px-35', nearest: 'base.space.px-30', distance: 14.29 }];
  assert.deepEqual([first.landed.map(({ id }) => id), first.drafts, first.numbers], [[NOTICE.id], [], added]);
  assert.equal(textIn(clone, `recipes/${NOTICE.id}.yaml`), sized('gap: "{base.space.px-35}"').card);
  const { $value, $extensions: { 'app.caelos': { status, lifecycle, platform } } } = read(clone, FOUNDATION).base.space['px-35'];
  assert.deepEqual([$value, status, lifecycle, platform], [{ value: 35, unit: 'px' }, 'canon', 'promoted', 'desktop']);
  const { date, ...line } = logOf(clone).at(-1);
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/u);
  assert.deepEqual([logOf(clone).slice(0, -1), line], [old, { decision: 'add', token: 'base.space.px-35', value: '35px', platform: 'desktop', from: null,
    nearest: 'base.space.px-30', distance: 14.29, card: NOTICE.id, field: 'gap', typed: '35px', agent: 'atelier-engine', session: 'generate-fixture' }]);
  assert.equal(run('git', ['status', '--porcelain'], clone), '');
  assert.equal(run('git', ['rev-parse', 'HEAD~1'], clone), base);
  const changed = run('git', ['show', '--format=', '--name-only', 'HEAD'], clone).split('\n');
  for (const file of [`recipes/${NOTICE.id}.yaml`, FOUNDATION, LOG, `token_catalog/${ALLOWANCES}`, 'token_catalog/versions.lock.json', 'generated/tokens.css']) {
    assert.ok(changed.includes(file), `${file} is not in ${changed}`);
  }
  assert.deepEqual(allowed(clone), [...yes, { component: NOTICE.id, words: `new:${NOTICE.id}`, date: '2026-12-25' }], 'the yes for the component is in the same commit');
  run('npm', ['run', 'check:catalog', '--', '--base', base], clone, { ...cleanEnv, CAELOS_CHECK_ENGINE_SKIP: 'this check runs inside the engine tests' });

  // One more build changes no file. A second run changes nothing, and it still says which token this job added.
  run('npm', ['run', 'build:all'], clone);
  assert.equal(run('git', ['status', '--porcelain'], clone), '');
  const landed = state(clone);
  assert.deepEqual(made(clone, folder), first);
  assert.deepEqual(state(clone), landed);
});

test('the second card of a job links the token that the first one added', (t) => {
  const { clone } = cloneRepository(t);
  const old = logOf(clone).length;
  const note = { ...NOTE, card: NOTE.card.replace('padding: "{base.space.px-8}"', 'padding: 36px') };
  const { landed, drafts, numbers } = made(clone, job(t, [note, sized('gap: 35px')]));
  assert.deepEqual([landed.map(({ id }) => id), drafts], [[NOTICE.id, NOTE.id], []]);
  assert.deepEqual(numbers.map(({ id, typed, decision, token, distance }) => [id, typed, decision, token, distance]), [
    [NOTICE.id, '35px', 'add', 'base.space.px-35', 14.29], [NOTE.id, '36px', 'link', 'base.space.px-35', 2.78]]);
  assert.match(textIn(clone, `recipes/${NOTE.id}.yaml`), /padding: "\{base\.space\.px-35\}"/u);
  assert.equal(logOf(clone).length, old + 1);
});

test('two cards of a job with the same new number give one token and one line of the log', (t) => {
  const { clone } = cloneRepository(t);
  const old = logOf(clone).length;
  const note = { ...NOTE, card: NOTE.card.replace('padding: "{base.space.px-8}"', 'padding: 35px') };
  const { landed, numbers } = made(clone, job(t, [note, sized('gap: 35px')]));
  assert.deepEqual(landed.map(({ id }) => id), [NOTICE.id, NOTE.id]);
  assert.deepEqual(numbers.map(({ id, decision, token }) => [id, decision, token]), [[NOTICE.id, 'add', 'base.space.px-35']]);
  assert.equal(logOf(clone).length, old + 1);
  for (const { id } of landed) assert.match(textIn(clone, `recipes/${id}.yaml`), /"\{base\.space\.px-35\}"/u);
});

test('a number that needs a yes, or that stops, keeps its card a draft with the number as it was typed, and no byte changes', (t) => {
  const before = state(still());
  for (const [line, waitsFor, message] of [
    ['line-height: 30px', 'approval', /^line 14: line-height 30px links base\.type\.line\.px-30, .* is for mobile only until Daniel opens it$/u],
    ['gap: 60px', 'approval', /^line 14: gap 60px is 50% away from base\.space\.px-30, so it becomes the token base\.space\.px-60 only with Daniel's yes$/u],
    ['border-radius: 44px', 'approval', /^line 14: border-radius 44px links base\.radius\.px-44, .* waits for Daniel's yes$/u],
    ['gap: 1rem', 'correction', /^line 14: gap 1rem stays typed: gap takes px here/u],
  ]) {
    const folder = job(t, [sized(line)]);
    const { landed, drafts, numbers } = made(still(), folder);
    assert.deepEqual([landed, drafts.map(({ id }) => id), numbers], [[], [NOTICE.id], []], line);
    assert.deepEqual(drafts[0].reasons.map((reason) => reason.waitsFor), [waitsFor], line);
    assert.match(drafts[0].reasons[0].message, message);
    assert.ok(readFileSync(path.join(folder, 'drafts', `${NOTICE.id}.yaml`), 'utf8').endsWith(`\n\n${sized(line).card}`), line);
  }
  assert.deepEqual(state(still()), before);
});

test('a card with a number that becomes a token and one that needs a yes stays a draft, and no byte changes', (t) => {
  const before = state(still());
  const { landed, drafts, numbers } = made(still(), job(t, [sized('gap: 35px, padding: 60px')]));
  assert.deepEqual([landed, numbers], [[], []]);
  assert.deepEqual(drafts.map((draft) => approvals(draft).length), [1]);
  assert.deepEqual(state(still()), before);
});

test('the next step of a card that waits for a number works: a person adds it, the command places it, his yes is logged, and Generate gives the component', (t) => {
  const { clone, parent } = cloneRepository(t);
  const base = run('git', ['rev-parse', 'HEAD'], clone);
  const folder = job(t, [sized('gap: 60px')]);
  const { drafts: [{ reasons: [{ next }] }] } = made(clone, folder);
  // A person can correct the card too, and that stays.
  const file = path.join(clone, 'recipes', `${NOTICE.id}.yaml`);
  writeFileSync(file, readFileSync(path.join(folder, 'drafts', `${NOTICE.id}.yaml`), 'utf8').replace('One line of words.', 'One line of words that a person read.'));
  write(path.join(clone, 'token_catalog'), ALLOWANCES, [...allowed(clone), { component: NOTICE.id, words: `new:${NOTICE.id}`, date: '2026-12-25' }]);
  const words = path.join(parent, 'words.txt');
  writeFileSync(words, 'TEST TEXT, not a message\n');
  // The two commands are the ones of the next step.
  const commands = [...next.matchAll(/npm (run numbers -- .+? --session <id>)/gu)].map(([, args]) => args.replace('<name>', 'tester').replace('<id>', 'test-1').replace('<file>', words).split(' '));
  assert.deepEqual(commands.map((args) => args[3]), ['--card', '--approve']);
  run('npm', commands[0], clone);
  assert.match(readFileSync(file, 'utf8'), /gap: "\{base\.space\.px-60\}"/u);
  run('npm', commands[1], clone);
  run('npm', ['run', 'build:all'], clone);
  run('npm', ['run', 'check:numbers', '--', '--base', base], clone);
  const corrected = readFileSync(file, 'utf8');
  const { landed, drafts, gaps, needComponents } = made(clone, folder);
  assert.deepEqual([landed, drafts, gaps], [[], [], []]);
  assert.deepEqual(needComponents, [{ need: 'notice-line-place', id: NOTICE.id, component: 'NoticeLine' }]);
  assert.equal(readFileSync(file, 'utf8'), corrected, 'the card of the person stays');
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
  // One value of this card is a sum that no shape is written for, so the model corrects that one.
  assert.deepEqual(popover.reasons.filter(({ waitsFor }) => waitsFor === 'correction').map(({ message }) => /^line 25: top calc\(.+ stays typed: /u.test(message)), [true]);
  assert.deepEqual(popover.reasons.filter(({ waitsFor }) => waitsFor === 'decision').map(({ message, waitsFor, shown }) => [message, waitsFor, shown]), [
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

test('an outer card with a number that stops keeps the next step of that number, also when its inner card landed', (t) => {
  const { clone } = cloneRepository(t);
  const note = { ...NOTE, card: NOTE.card.replace('padding: "{base.space.px-8}"', 'padding: 1rem') };
  const { landed, drafts } = made(clone, job(t, [note, NOTICE]));
  assert.deepEqual(landed.map(({ id }) => id), [NOTICE.id]);
  assert.deepEqual(drafts.map(({ reasons }) => reasons.map(({ next }) => next)), [['When that is not possible, leave the line out and add a gap that asks Daniel']]);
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
  // The second one also adds a token.
  for (const answer of [NOTICE, sized('gap: 35px')]) {
    const folder = job(t, [answer]);
    const { status, stderr } = generate(clone, folder);
    assert.equal(status, 1);
    assert.match(stderr, /the hook says no/u);
    assert.deepEqual(state(clone), before);
    assert.equal(existsSync(path.join(folder, 'generated-components.json')), false);
  }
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
  // The phone has no Button, and a screen of the phone gets none. It has the row that the menu holds.
  const held = { id: 'controls.shared.button-menu-row', component: 'ButtonMenuRow', role: 'menuitem', behavior: 'src/behavior/controls.shared.button-menu-row.ts' };
  assert.deepEqual(components, [held, { id: 'primitives.shared.icon', component: 'Icon' }]);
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
