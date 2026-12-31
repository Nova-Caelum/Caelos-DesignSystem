// The card check for drafted cards: the model runs it, and the engine runs the same one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { checkDrafts, openBrowser, writtenByHand } from '../atelier-engine/lib/draft-check.mjs';
import { bytesOf } from './helpers/clone.mjs';
import { NOTICE_LINE, recipes, root } from './helpers/written-cards.mjs';

const { parse } = createRequire(import.meta.url)('yaml');
const codex = (name) => JSON.parse(readFileSync(path.join(root, `tests/fixtures/engine-cards/${name}.integrate.json`), 'utf8')).cards[0];
let browser;
before(async () => { browser = await openBrowser(); });
after(async () => { await browser?.close(); });
const check = (card, more = {}) => checkDrafts({ root, platform: 'mobile', drafts: [card], browser, ...more });
const notice = (change = (text) => text) => ({ id: NOTICE_LINE.id, card: change(NOTICE_LINE.text) });
const desktop = { platform: 'desktop' };
const lines = (result, kind) => result.lines.filter((line) => line.kind === kind).map(({ message }) => message);

test('a card whose every value is approved builds, and there is nothing to say', async () => {
  const result = await check(notice(), desktop);
  assert.deepEqual(result.lines, []);
  assert.deepEqual(result.builds, [NOTICE_LINE.id]);
});

// Codex wrote both cards before the value check was there.
test('the cards that Codex wrote have no FORMAT line, a RAW line for each value that the value check refuses, and each line has one next step', async () => {
  for (const [name, typed] of Object.entries({ popover: ['top calc('], tab: ['flex 1 1 0 ', 'border-radius 50% ', 'box-shadow 0 0 ', 'box-shadow 0 0 ', '> border: ', '> place-items: center ', '> flex: none '] })) {
    const { lines: said, builds } = await check(codex(name));
    assert.deepEqual([...new Set(said.map(({ kind }) => kind))], ['RAW', 'BUILD'], name);
    assert.deepEqual(builds, []);
    for (const { kind, next, waitsFor, wrong } of said) assert.ok(next && waitsFor && wrong === (kind === 'RAW'), name);
    const raw = said.filter(({ kind }) => kind === 'RAW').map(({ message }) => message);
    assert.equal(raw.length, typed.length, raw.join('\n'));
    typed.forEach((text, index) => assert.ok(raw[index].includes(text), `${raw[index]} has no ${text}`));
  }
  const { lines: popover } = await check(codex('popover'));
  assert.deepEqual(popover.filter(({ waitsFor }) => waitsFor === 'decision').map(({ message, next }) => [message, next]), [
    ['root: z-index is undecided', 'Decide this value'], ['root: width is undecided', 'Decide this value']]);
  assert.match(popover.find(({ waitsFor }) => waitsFor === 'code').next, /^Write the behavior "\w+" and its test: src\/behavior\/overlays\.shared\.Popover\.ts and tests\/behavior\/overlays\.shared\.Popover\.check\.mjs$/u);
});

test('a value that serves the other platform waits for approval on this one', async () => {
  const wrong = (await check(notice((text) => text.replace('{base.space.px-8}', '{controls.shared.tabTrigger.pad-x}')), desktop)).lines;
  assert.ok(wrong.length && wrong.every(({ kind, waitsFor, next }) => kind === 'BUILD' && waitsFor === 'approval' && /for desktop$/u.test(next)), JSON.stringify(wrong));
});

test('RAW: a design value written by hand', async () => {
  const at = async (change) => lines(await check(notice(change), desktop), 'RAW');
  const more = (line) => (text) => text.replace('  accessibility:', `${line}\n  accessibility:`);
  assert.deepEqual(await at((text) => text.replace('display: grid', 'display: grid, place-items: center')), [
    'line 14: fixed > anatomy > root > place-items: center is typed by hand. place-items takes one link, one shape or no plain word'], 'what the commit hook refuses');
  // The value check reads no sentence, and the check of a landing does.
  assert.deepEqual(await at(more('  behavior: { open: After 300ms. }')), ['fixed behavior open: After 300ms. is written by hand']);
  assert.equal((await at((text) => text.replace('color: "{sys.color.danger}"', 'z-index: 4'))).length, 1);
  assert.equal((await at((text) => text.replace('color: "{sys.color.danger}"', 'color: "#ff0000"'))).length, 1);
  // Plain layout is no design value, and the words of an example are no style.
  assert.deepEqual(await at((text) => text.replace('"{base.space.px-8}"', '0').replace('title: Saved', 'title: "Saved 40px ago"')), []);
});

test('RAW: the advice writes undecided only for motion, and asks Daniel for any other unknown value', async () => {
  const { lines: said } = await check(notice((text) => text.replace('"{sys.color.danger}"', '"#ff0000"')), desktop);
  const { next } = said.find(({ kind }) => kind === 'RAW');
  assert.match(next, /asks Daniel/);
  assert.match(next, /do not write undecided/);
});

// ---- the number rule. The numbers are far from the tokens of today by the share that each decision needs.

const sized = (line) => notice((text) => text.replace('gap: "{base.space.px-8}"', line));
const LINE = `recipes/${NOTICE_LINE.id}.yaml:14`;
const FOUNDATION = 'token_catalog/00-foundations.tokens.json';
const LOG = 'token_catalog/new-values.json';

test('NUMBER: a number that links and one that becomes a token are only told, and the card builds with both', async () => {
  const { lines: said, builds, numbers, writes } = await check(sized('gap: 8.5px, padding: 35px'), { ...desktop, session: 'a-job' });
  assert.deepEqual([said, builds], [[], [NOTICE_LINE.id]]);
  assert.deepEqual(numbers.map(({ id, typed, decision, token, distance, say }) => [id, typed, decision, token, distance, say.startsWith(`${LINE} `)]), [
    [NOTICE_LINE.id, '8.5px', 'link', 'base.space.px-8', 5.88, true], [NOTICE_LINE.id, '35px', 'add', 'base.space.px-35', 14.29, true]]);
  // What a card that lands writes: its links, the catalog with the token, and the log with one line more.
  assert.deepEqual(writes.map(({ file }) => file), [`recipes/${NOTICE_LINE.id}.yaml`, FOUNDATION, LOG]);
  const [card, foundation, log] = writes.map(({ text }) => text);
  assert.equal(card, sized('gap: "{base.space.px-8}", padding: "{base.space.px-35}"').card);
  assert.deepEqual(JSON.parse(foundation).base.space['px-35'].$value, { value: 35, unit: 'px' });
  const before_ = JSON.parse(readFileSync(path.join(root, LOG), 'utf8'));
  assert.deepEqual(JSON.parse(log).slice(0, -1), before_);
  const { decision, token, typed, card: id, agent, session } = JSON.parse(log).at(-1);
  assert.deepEqual([decision, token, typed, id, agent, session], ['add', 'base.space.px-35', '35px', NOTICE_LINE.id, 'atelier-engine', 'a-job']);
});

test('a card with only links writes only itself', async () => {
  assert.deepEqual((await check(sized('gap: 8.5px'), desktop)).writes.map(({ file }) => file), [`recipes/${NOTICE_LINE.id}.yaml`]);
});

test('BUILD: a number that needs a yes waits for approval, in one line that says what comes next', async () => {
  for (const [line, message, next] of [
    ['gap: 60px', 'line 14: gap 60px is 50% away from base.space.px-30, so it becomes the token base.space.px-60 only with Daniel\'s yes', /Show Daniel the number\. After his yes, the driver runs npm run numbers -- --approve base\.space\.px-60 --words-file/],
    ['border-radius: 44px', 'line 14: border-radius 44px links base.radius.px-44, the same number, and that token waits for Daniel\'s yes', /Show Daniel the number\. After .* --approve base\.radius\.px-44 --platform shared /],
    ['line-height: 30px', 'line 14: line-height 30px links base.type.line.px-30, the same number, and that token is for mobile only until Daniel opens it', /Show Daniel the number on the built card.* --approve base\.type\.line\.px-30 --platform shared /],
  ]) {
    const { lines: said, builds, numbers } = await check(sized(line), desktop);
    assert.deepEqual([said.length, builds, numbers], [1, [], []], JSON.stringify(said));
    const [{ next: step, ...rest }] = said;
    assert.deepEqual(rest, { kind: 'BUILD', id: NOTICE_LINE.id, message, waitsFor: 'approval', wrong: false });
    assert.match(step, new RegExp(`^Add the card as recipes/${NOTICE_LINE.id}\\.yaml and run npm run numbers -- --card ${NOTICE_LINE.id} --agent <name> --session <id>\\. `));
    assert.match(step, next);
  }
});

test('RAW: a number that stops has the sentence of the worker, once', async () => {
  for (const [line, message] of [
    ['gap: 1rem', `line 14: gap 1rem stays typed: gap takes px here. Write it that way, then run this command again.`],
    ['padding: 8px 12px', `line 14: padding 8px 12px stays typed: it is not one single number, or it is a share of a size. Write it as a shape of recipes/shapes.yaml with one value in each slot, then run this command again.`],
    ['padding: { shape: sides-2, block: 1rem, inline: 8px }', `line 14: padding.block 1rem stays typed: padding.block takes px here. Write it that way, then run this command again.`],
    ['margin-left: -8px', `line 14: margin-left -8px stays typed: it is below zero, and a person decides about that. Ask Daniel.`],
  ]) {
    const { lines: said, builds, numbers } = await check(sized(line), desktop);
    assert.deepEqual(said.map(({ kind, message: text, wrong, waitsFor }) => [kind, text, wrong, waitsFor]), [['RAW', message, true, 'correction']]);
    assert.match(said[0].next, /leave the line out and add a gap/);
    assert.deepEqual(builds, []);
    assert.deepEqual(numbers.map(({ typed }) => typed), line.includes('inline: 8px') ? ['8px'] : []);
  }
  // Two faults on one line are two lines.
  const both = lines(await check(sized('gap: 1rem, place-items: center'), desktop), 'RAW');
  assert.equal(both.length, 2, both.join('\n'));
});

test('BUILD: a value that is left open where the writer does not look waits for a decision, because the commit hook refuses it', async () => {
  const { text } = NOTICE_LINE;
  for (const [card, place] of [
    [`${text}  needs-from-host: { text-size: undecided }\n`, 'fixed > needs-from-host > text-size'],
    [text.replace('title: Saved', 'title: undecided'), 'examples > default > title'],
  ]) {
    const { lines: said, builds } = await check({ ...sized('gap: 8px'), card }, desktop);
    assert.deepEqual([said, builds], [[{ kind: 'BUILD', id: NOTICE_LINE.id, message: `${place} is undecided`, next: 'Decide this value', waitsFor: 'decision', wrong: false }], []]);
  }
  // Where the writer says it, it is said once.
  assert.equal((await check(sized('gap: undecided'), desktop)).lines.length, 1);
});

test('a card that is no draft, or that is for the other platform, gets its FORMAT line and no number is placed', async () => {
  for (const [from, to] of [['lifecycle: draft', 'lifecycle: promoted'], ['platform: desktop', 'platform: mobile']]) {
    const { lines: said, numbers, writes } = await check({ ...sized('gap: 8.5px'), card: sized('gap: 8.5px').card.replace(from, to) }, desktop);
    assert.deepEqual([said.map(({ kind }) => kind), numbers, writes], [['FORMAT'], [], []], JSON.stringify(said));
  }
});

test('RAW: the name of a part is never one of the words that are skipped', () => {
  const at = (card) => [...writtenByHand(parse(card))];
  for (const name of ['description', 'examples', 'behavior', 'textContent', 'place']) {
    assert.deepEqual(at(`fixed: { anatomy: { ${name}: { padding: 13px } } }`), [`fixed anatomy ${name} padding: 13px`]);
    assert.deepEqual(at(`fixed: { rules: [{ id: narrow, ${name}: { padding: 13px } }] }`), [`fixed rules ${name} padding: 13px`]);
    assert.deepEqual(at(`fixed: { states: { ${name}: { default: { padding: 13px } } } }`), [`fixed states ${name} default padding: 13px`]);
  }
  // A sentence says a design value with a link too, and so does a condition.
  assert.deepEqual(at(`
fixed:
  rules: [{ id: narrow, when: { container: { max: 384px } } }]
  behavior: { open: After 300ms. }
  needs-from-host: { place: 10px above the box, height: { place: 40px from the top } }
`), ['fixed rules when container max: 384px', 'fixed behavior open: After 300ms.', 'fixed needs-from-host place: 10px above the box',
    'fixed needs-from-host height place: 40px from the top']);
  assert.deepEqual(at('fixed: { rules: [{ when: { container: { max: "{base.size.px-384}" } } }], needs-from-host: { place: "{base.space.px-10} above" } }'), []);
  // A share of the screen or of a size is a design value. The whole, the half and nothing are plain layout.
  for (const [line, typed] of [['max-height: 70vh', 1], ['width: 60%', 1], ['stroke-width: calc(100% / 12)', 1], ['width: calc(100% * 0.6)', 1],
    ['max-height: "calc(100vh * {base.ratio.fraction-0-7})"', 0], ['width: 100%', 0], ['top: 50%', 0], ['margin-left: "calc(-1 * {base.size.px-16})"', 0]]) {
    assert.equal(at(`fixed: { anatomy: { root: { ${line} } } }`).length, typed, line);
  }
  // Where they are those words, they stay skipped: what the component is, an example, the words on it.
  assert.deepEqual(at(`
description: A row 40px high.
examples: { default: { description: Saved 40px ago } }
states: { hover: { description: After 300ms. } }
fixed:
  anatomy: { tag: { textContent: 40px } }
  rules: [{ id: narrow, tag: { textContent: 40px } }]
`), []);
});

test('FORMAT: a finding of the format check, with its line and its fix', async () => {
  const card = notice((text) => text.replace('  title: { part: title,', '  headline: { part: title,').replace('title: Saved', 'headline: Saved'));
  const [line] = (await check(card, desktop)).lines;
  assert.equal(line.kind, 'FORMAT');
  assert.equal(line.wrong, true);
  assert.equal(line.waitsFor, 'word');
  assert.equal(line.message, 'line 8: "headline" is not a word in our list.');
  assert.match(line.next, /Use a word of recipes\/words\.yaml\.$/u);
});

test('FORMAT: a card that is not what the row asked for', async () => {
  const say = async (change, more) => lines(await check({ ...notice(change), tier: 4 }, { ...desktop, ...more }), 'FORMAT').join('\n');
  assert.equal(await say((text) => text), '');
  assert.match(await say((text) => text, { platform: 'mobile' }), /platform is desktop, and it has to be mobile/u);
  assert.match(await say((text) => text.replace('platform: desktop', 'platform: shared')), /platform is shared, and it has to be desktop/u);
  assert.match(await say((text) => text.replace('tier: 4', 'tier: 3')), /tier is 3, and it has to be 4/u);
  // A line that is not there has the finding of the format check, and only that one.
  assert.doesNotMatch(await say((text) => text.replace('tier: 4\n', '')), /undefined/u);
  assert.match(await say((text) => text.replace('lifecycle: draft', 'lifecycle: promoted')), /lifecycle is promoted, and it has to be draft/u);
  assert.match(await say((text) => text.replace('id: patterns.shared.notice-line', 'id: patterns.shared.other')), /The file must be named/u);
  assert.match(await say(() => 'id: [unclosed'), /not readable YAML/u);
  assert.match(await say(() => ''), /./u);
});

test('FORMAT: a value that CSS does not have, also on a card with an open line', async () => {
  const wrong = (text) => text.replace('text-align: center', 'text-align: middle');
  assert.deepEqual(lines(await check(notice(wrong), desktop), 'FORMAT'), ['title: text-align: middle is not a value that CSS has']);
  const open = await check(notice((text) => wrong(text).replace('"{base.space.px-8}"', 'undecided')), desktop);
  assert.deepEqual(lines(open, 'FORMAT'), ['title: text-align: middle is not a value that CSS has']);
  assert.deepEqual(lines(open, 'BUILD'), ['root: gap is undecided']);
});

// A card for the desktop whose one part takes other cards.
const holder = (accepts, things) => ({ id: 'patterns.shared.box', card: `id: patterns.shared.box
isVariantOf: none
description: A box around other cards.
tier: 4
platform: desktop
lifecycle: draft
slots:
  body: { part: body, accepts: [${accepts.map((id) => `"component:${id}"`)}] }
props: none
examples:
  default: ${things ? `{ body: ${things} }` : '{}'}
fixed:
  anatomy:
    root: { contains: [body], display: grid }
    body: {}
  accessibility: { role: group }
` });

test('a card that holds a card of the other platform waits for a decision, and that is no mistake of the model', async () => {
  const menu = 'overlays.shared.flow-item-menu';
  // The second one is the example on the card of the menu: its rows are inside its groups.
  for (const things of [undefined, JSON.stringify([recipes.cards.get(menu).examples.default])]) {
    assert.deepEqual((await check(holder([menu], things), desktop)).lines, [{
      kind: 'BUILD', id: 'patterns.shared.box', message: `${menu} is a mobile card, not a desktop one`,
      next: `Decide if ${menu} serves desktop too, or if desktop gets a component with its own id`, waitsFor: 'decision', wrong: false }], things);
  }
});

test('a slot that names two cards waits, whatever its examples give: the writer would draw each thing as the first card', async () => {
  const [icon, button] = ['primitives.shared.icon', 'controls.shared.button'];
  for (const things of ['[{ glyph: Plus }, { label: Go }]', '[Plus, Go]', undefined]) {
    assert.deepEqual((await check(holder([icon, button], things), desktop)).lines, [{
      kind: 'BUILD', id: 'patterns.shared.box', message: `slot body: it takes ${icon} or ${button}, and a slot draws only one component today`,
      next: 'Keep the draft. A card cannot say yet which component each thing is, and Daniel decides how it says that', waitsFor: 'engine', wrong: false }], things);
  }
});

test('without a browser it says that the values were not tested, and it never says OK', async () => {
  const { lines: said, builds, tested } = await check(notice(), { ...desktop, browser: undefined });
  assert.deepEqual([said, builds, tested], [[], [NOTICE_LINE.id], false]);
  // The value check knows this one without a browser.
  const wrong = await check(notice((text) => text.replace('text-align: center', 'text-align: middle')), { ...desktop, browser: undefined });
  assert.deepEqual([wrong.lines.map(({ kind }) => kind), wrong.builds, wrong.tested], [['RAW'], [], false]);
});

test('the check writes nothing in the checkout', async () => {
  const bytes = () => bytesOf(root, ['recipes', 'token_catalog', 'generated', 'src']);
  const before_ = bytes();
  await check(codex('tab'));
  const { writes } = await check(sized('gap: 35px'), desktop);
  assert.equal(writes.length, 3, 'it adds a token');
  assert.deepEqual(bytes(), before_);
});

test('as a command it prints the same lines, and its exit code says if something is wrong', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'draft-check-'));
  try {
    const run = (cards, platform) => {
      writeFileSync(path.join(folder, 'integrate.json'), JSON.stringify({ cards }));
      return spawnSync(process.execPath, [path.join(root, 'atelier-engine/lib/draft-check.mjs'), root, path.join(folder, 'integrate.json'), platform], { encoding: 'utf8' });
    };
    const good = run([notice()], 'desktop');
    assert.deepEqual([good.status, good.stdout], [0, `OK ${NOTICE_LINE.id}: builds\n`], good.stderr);
    const told = run([sized('gap: 8.5px, padding: 35px')], 'desktop');
    assert.equal(told.status, 0, told.stderr);
    assert.match(told.stdout, new RegExp(`^NUMBER ${NOTICE_LINE.id}: ${LINE} gap 8\\.5px links .*\\nNUMBER ${NOTICE_LINE.id}: ${LINE} padding 35px gets the new token .*\\nOK ${NOTICE_LINE.id}: builds\\n$`));
    const stopped = run([sized('gap: 1rem')], 'desktop');
    assert.equal(stopped.status, 1);
    assert.match(stopped.stdout, new RegExp(`^RAW ${NOTICE_LINE.id}: line 14: gap 1rem stays typed: `));
    const bad = run([codex('popover')], 'mobile');
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /^BUILD overlays\.shared\.Popover: root: z-index is undecided\. Decide this value$/mu);
    const none = run([], 'mobile');
    assert.equal(none.status, 1);
    assert.match(none.stderr, /no card/u);
  } finally { rmSync(folder, { recursive: true }); }
});
