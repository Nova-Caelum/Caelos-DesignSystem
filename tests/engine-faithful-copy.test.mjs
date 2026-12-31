// The pause after Verify-diff: a measured difference with no reason never reaches Finish without a kept answer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { cardsReport } from '../atelier-engine/lib/cards-report.mjs';
import { finishJob } from '../atelier-engine/lib/finish.mjs';
import { runJob } from '../atelier-engine/lib/run.mjs';
import { acceptedDifferences, faithfulCopy, requireFaithfulCopy } from '../atelier-engine/steps/faithful-copy.mjs';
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

function job(t, differences, { store = false, more, checkout } = {}) {
  const parent = mkdtempSync(path.join(tmpdir(), 'faithful-copy-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const make = (id, rows = differences, platform = 'mobile') => {
    const folder = path.join(parent, id);
    mkdirSync(folder);
    write(folder, 'job.json', { id, chain: 'apply', platform, ...(store && { kindAnswers: path.join(parent, 'kind-answers.json') }), ...(checkout && { designSystem: { folder: checkout } }) });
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

// ---------------------------------------------------------------- what the number rule changed

const NEAR = { id: COMPOSER, field: 'padding', typed: '8.5px', decision: 'link', token: 'base.space.px-8', nearest: 'base.space.px-8', distance: 5.88 };
const GAP = { ...NEAR, field: 'gap' };
const RULE = 'the number rule gave it base.space.px-8, 5.88% away';
const differs = (property, original = '8.5px', rebuilt = '8px', need = PLACES[0]) => ({ need, state: 'rest', property, category: 'spacing', original, rebuilt });
const signed = ($value, platform = 'shared') => ({ $value, $extensions: { 'app.caelos': { status: 'canon', lifecycle: 'promoted', platform } } });
const px = (value, platform) => signed({ value, unit: 'px' }, platform);

// The checkout of a job: the lists of this repository, a few tokens made up here, and a card for each component, which links
// the token of each number of `cards` in its field. The code of these tests runs in another checkout, as ae confirm can.
function checkoutWith(t, cards, { platform = 'mobile', space = {} } = {}) {
  const checkout = mkdtempSync(path.join(realpathSync(tmpdir()), 'faithful-checkout-'));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  for (const folder of ['recipes', 'token_catalog']) mkdirSync(path.join(checkout, folder));
  for (const name of ['scopes.yaml', 'shapes.yaml']) copyFileSync(path.join(root, 'recipes', name), path.join(checkout, 'recipes', name));
  write(checkout, 'token_catalog/new-values.json', []);
  write(checkout, 'token_catalog/00-foundations.tokens.json', { base: {
    space: { 'px-8': px(8), 'px-200': px(200), ...space }, radius: { 'px-22': px(22) }, border: { 'px-2': px(2) },
    type: { size: { 'px-16': px(16) } }, opacity: { 'fraction-0-34': signed(0.34) },
  } });
  for (const [id, numbers] of Map.groupBy(cards, (number) => number.id)) {
    const lines = numbers.map(({ field, token: name }, index) => {
      const [css, slot] = field.split('.');
      return `    part-${index}: { ${css}: ${slot ? `{ shape: sides, ${slot}: "{${name}}" }` : `"{${name}}"`} }`;
    });
    writeFileSync(path.join(checkout, `recipes/${id}.yaml`), [`id: ${id}`, `platform: ${platform}`, 'fixed:', '  css:', ...lines, ''].join('\n'));
  }
  return checkout;
}
// What Generate says about the job. `numbers` is not there in a file from before the rule.
const generated = (folder, numbers) => write(folder, 'generated-components.json', { platform: 'mobile', landed: [], drafts: [], gaps: [], needComponents: [], numbers });
// A job whose cards have the numbers of `cards`, and whose generated-components.json says `numbers`.
function ruled(t, differences, numbers, { cards = numbers ?? [], store, ...look } = {}) {
  const made = job(t, differences, { store, checkout: checkoutWith(t, cards, look) });
  generated(made.folder, numbers);
  return made;
}

test('a near value of the rule is no question: the step and the end of a run accept it, and the report has it', async (t) => {
  for (const [field, properties, more = {}] of [
    ['padding', ['padding-top', 'padding-left']],
    ['padding.block', ['padding-top']],
    ['padding.inline', ['padding-left']],
    ['padding.top', ['padding-top']],
    ['padding-inline', ['padding-left']],
    ['border-radius', ['border-top-left-radius'], { typed: '21px', built: '22px', token: 'base.radius.px-22', distance: 4.76 }],
    ['border.width', ['border-top-width'], { typed: '2.1px', built: '2px', token: 'base.border.px-2', distance: 4.76 }],
    ['font-size', ['font-size'], { typed: '15.5px', built: '16px', token: 'base.type.size.px-16', distance: 3.23 }],
    ['opacity', ['opacity'], { typed: '.35', built: '0.34', token: 'base.opacity.fraction-0-34', distance: 2.86 }],
  ]) {
    const { built: rebuilt = '8px', ...number } = { ...NEAR, field, ...more };
    const original = field === 'opacity' ? '0.35' : number.typed;
    const reason = `the number rule gave it ${number.token}, ${number.distance}% away`;
    const { folder } = ruled(t, properties.map((property) => differs(property, original, rebuilt)), [number]);
    assert.deepEqual(await faithfulCopy(folder), { paused: false }, field);
    assert.doesNotThrow(() => requireFaithfulCopy(folder), field);
    const accepted = properties.map((property) => ({ component: COMPOSER, property, original, rebuilt, needs: [PLACES[0]], reason }));
    assert.deepEqual([read(folder, 'faithful-copy.json').accepted, acceptedDifferences(folder)], [accepted, accepted], field);
    const report = cardsReport(folder).join('\n');
    for (const property of properties) {
      assert.ok(report.includes(`- ${COMPOSER}, ${property}: the source screen has ${original}, the built screen has ${rebuilt}. Reason: ${reason}. In: ${PLACES[0]}`), report);
    }
  }
});

test('a difference that is not exactly the one of the rule is still a question', async (t) => {
  const padding = differs('padding-top');
  const near = 'padding 8.5px is 8px';
  // Each line: the difference, what generated-components.json says, the near values that the question names, and what the cards
  // really have, when that is something else.
  for (const [name, difference, numbers, says, look] of [
    ['another component', padding, [{ ...NEAR, id: 'controls.shared.button' }]],
    ['a place with no component', differs('padding-top', '8.5px', '8px', 'stray'), [NEAR]],
    ['a place that has the name of a card', differs('padding-top', '8.5px', '8px', 'stray'), [{ ...NEAR, id: 'stray' }]],
    ['another property', differs('font-size'), [NEAR], near],
    ['another side', differs('padding-left'), [{ ...NEAR, field: 'padding.block' }], 'padding.block 8.5px is 8px'],
    ['another built value', differs('padding-top', '8.5px', '7px'), [NEAR], near],
    ['another source value', differs('padding-top', '8.6px', '8px'), [NEAR], near],
    ['another unit', differs('padding-top', '8.5', '8'), [NEAR], near],
    ['a number that became a token', padding, [{ ...NEAR, decision: 'add' }]],
    ['no near number', padding, []],
    ['a file from before the rule', padding, undefined],
    // The row says one thing, and the rule another. Only the rule counts.
    ['a far token with a false distance', differs('padding-top', '16px', '8px'), [{ ...NEAR, typed: '16px', value: '8px' }]],
    ['the same number with a false distance', differs('padding-top', '8px', '7px'), [{ ...NEAR, typed: '8px', value: '7px' }]],
    ['a false token with its value', differs('padding-top', '8.5px', '200px'), [{ ...NEAR, token: 'base.space.px-200', value: '200px' }], near, { cards: [NEAR] }],
    ['a false token that the card has', differs('padding-top', '8.5px', '200px'), [{ ...NEAR, token: 'base.space.px-200', value: '200px' }]],
    ['a false value', differs('padding-top', '8.5px', '9px'), [{ ...NEAR, value: '9px' }], near],
    ['a false field that takes the same tokens', padding, [{ ...NEAR, value: '8px' }], undefined, { cards: [GAP] }],
    ['a false field that takes other tokens', differs('font-size', '15.5px', '16px'), [{ ...NEAR, field: 'font-size', typed: '15.5px', value: '16px' }], undefined, { cards: [NEAR] }],
    ['a card that is not there', padding, [{ ...NEAR, value: '8px' }], undefined, { cards: [] }],
    ['a typed number that is no text', padding, [{ ...NEAR, typed: 8.5 }], undefined, { cards: [NEAR] }],
    ['a row with no typed number', padding, [{ ...NEAR, typed: undefined }], undefined, { cards: [NEAR] }],
    ['a row with no field', padding, [{ ...NEAR, field: undefined }], undefined, { cards: [NEAR] }],
    ['a card with no platform', padding, [NEAR], undefined, { platform: '' }],
    ['a nearer token that came later', padding, [{ ...NEAR, value: '8px' }], undefined, { space: { 'px-8-4': px(8.4) } }],
  ]) {
    const { folder } = ruled(t, [difference], numbers, look);
    const { paused, message } = await faithfulCopy(folder);
    assert.equal(paused, true, name);
    assert.equal(/The number rule gave this card near values: (.*)/u.exec(message)?.[1], says, `${name}\n${message}`);
    assert.deepEqual(acceptedDifferences(folder), [], name);
    assert.throws(() => requireFaithfulCopy(folder), /nobody accepted it/u, name);
  }
});

test('the token, its value and the distance come from the rule, whatever the row says about them', async (t) => {
  for (const said of [{ token: 'base.space.px-200', value: '200px', distance: 0.01 }, { distance: 0 }, { token: undefined, nearest: undefined, distance: undefined }]) {
    const { folder } = ruled(t, [differs('padding-top')], [{ ...NEAR, ...said }], { cards: [NEAR] });
    assert.equal((await faithfulCopy(folder)).paused, false);
    assert.doesNotThrow(() => requireFaithfulCopy(folder));
    assert.deepEqual(acceptedDifferences(folder).map(({ reason }) => reason), [RULE]);
  }
});

test('the platform is the one of the card, not the one of the job', async (t) => {
  const desktopJob = (look) => {
    const { make } = ruled(t, [], [NEAR], look);
    const folder = make('desktop-job', [differs('padding-top')], 'desktop');
    generated(folder, [NEAR]);
    return folder;
  };
  const shared = desktopJob({ platform: 'shared' });
  assert.equal((await faithfulCopy(shared)).paused, false);
  assert.deepEqual(acceptedDifferences(shared).map(({ reason }) => reason), [RULE]);
  assert.doesNotThrow(() => requireFaithfulCopy(shared));
  // The rule gives a token of the desktop alone to a desktop card. For a shared card that needs Daniel's yes.
  for (const [platform, paused] of [['desktop', false], ['shared', true]]) {
    const folder = desktopJob({ platform, space: { 'px-8': px(8, 'desktop') } });
    assert.equal((await faithfulCopy(folder)).paused, paused, platform);
    assert.equal(acceptedDifferences(folder).length, paused ? 0 : 1, platform);
  }
});

test('the cards and the catalog are those of the checkout of the job: ae try names it, or else Finish does', async (t) => {
  const { folder } = ruled(t, [differs('padding-top')], [NEAR]);
  const { designSystem, ...rest } = read(folder, 'job.json');
  write(folder, 'job.json', { ...rest, finish: { designSystem: { ...designSystem, head: 'x' } } });
  assert.doesNotThrow(() => requireFaithfulCopy(folder));
  // With no name it is the checkout of this code, and that has no such card.
  write(folder, 'job.json', rest);
  assert.throws(() => requireFaithfulCopy(folder), /nobody accepted it/u);
});

test('a near gap that changes a width asks, and the question names each near value once', async (t) => {
  const { folder } = ruled(t, [differs('width', '320.5px', '320px')], [GAP, { ...GAP }, { ...NEAR, field: 'padding.block' }, { ...GAP, id: 'controls.shared.button', typed: '9px' }]);
  const { message } = await faithfulCopy(folder);
  assert.match(message, /- width: the source screen has 320\.5px, the built screen has 320px\n {3}The number rule gave this card near values: gap 8\.5px is 8px, padding\.block 8\.5px is 8px\n {3}Places: /u);
});

test('beside a near value of the rule, only the other difference is asked, and its answer ends the question', async (t) => {
  const { folder } = ruled(t, [differs('padding-top'), differs('width', '320.5px', '320px'), differs('color', 'old', 'new', 'stray')], [NEAR]);
  const { message } = await faithfulCopy(folder);
  assert.match(message, /^1\. units\.chat\.composer-root[^\n]*1 property in 1 place$/mu);
  assert.doesNotMatch(message, /padding-top/u);
  assert.match(message, /^2\. stray\b/mu);
  await confirmAnswers(folder, ['1=accept:the gap made it', '2=accept:it is right']);
  assert.equal((await faithfulCopy(folder)).paused, false);
  assert.deepEqual(acceptedDifferences(folder).map(({ property, reason }) => [property, reason]), [['padding-top', RULE], ['width', 'the gap made it'], ['color', 'it is right']]);
  assert.doesNotThrow(() => requireFaithfulCopy(folder));
});

test('the own answer of a person about a near value stays: the reason, and a stop', async (t) => {
  for (const [answer, check] of [
    ['accept:I looked at it', async (folder) => {
      assert.equal((await faithfulCopy(folder)).paused, false);
      assert.deepEqual(acceptedDifferences(folder).map(({ reason }) => reason), ['I looked at it']);
    }],
    ['stop', async (folder) => {
      await assert.rejects(faithfulCopy(folder), /you answered stop[\s\S]*padding-top/u);
      assert.throws(() => requireFaithfulCopy(folder), /nobody accepted it/u);
    }],
  ]) {
    const { folder } = ruled(t, [differs('padding-top')], [], { cards: [NEAR] });
    await faithfulCopy(folder);
    await confirmAnswers(folder, [`1=${answer}`]);
    generated(folder, [NEAR]);
    await check(folder);
  }
});

test('what the rule accepts is kept nowhere: a later job on the same answers, with no near number, still asks', async (t) => {
  const rows = [differs('padding-top'), differs('width', '320.5px', '320px')];
  const { folder, make, parent } = ruled(t, rows, [NEAR], { store: true });
  await faithfulCopy(folder);
  await confirmAnswers(folder, ['1=accept:the gap made it']);
  assert.equal((await faithfulCopy(folder)).paused, false);
  assert.deepEqual(acceptedDifferences(folder).map(({ property }) => property), ['padding-top', 'width']);
  for (const [where, name] of [[folder, 'kind-confirm.json'], [parent, 'kind-answers.json']]) {
    assert.deepEqual(Object.keys(read(where, name).answers).map((key) => JSON.parse(key)[3]), ['width'], name);
  }

  const later = make('later');
  generated(later, []);
  const { paused, message } = await faithfulCopy(later);
  assert.equal(paused, true);
  assert.match(message, /- padding-top: the source screen has 8\.5px, the built screen has 8px/u);
  assert.doesNotMatch(message, /- width:/u);
  assert.throws(() => requireFaithfulCopy(later), /padding-top/u);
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

test('a chain with no step that asks is complete when the rule made each difference', (t) => {
  const { folder } = ruled(t, [differs('padding-top')], [NEAR]);
  chainWithoutPause(folder, ['verify-diff']);
  assert.equal(run(folder).complete, true);
  generated(folder, []);
  assert.throws(() => run(folder), /padding-top/u);
});

test('every chain with Verify-diff asks right after it, and the step reads what the number rule did', () => {
  const chains = path.join(root, 'atelier-engine/chains');
  const withMeasure = readdirSync(chains).map((file) => [file, read(chains, file).steps.map(({ step }) => step)])
    .filter(([, steps]) => steps.includes('verify-diff'));
  assert.deepEqual(withMeasure.map(([file]) => file), ['apply-try.chain.json', 'apply.chain.json']);
  for (const [file, steps] of withMeasure) {
    assert.equal(steps[steps.indexOf('verify-diff') + 1], 'faithful-copy', file);
    assert.ok(read(chains, file).steps.find(({ step }) => step === 'faithful-copy').inputs.includes('generated-components.json'), file);
  }
});
