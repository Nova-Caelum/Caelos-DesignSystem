// The card check for drafted cards: the model runs it, and the engine runs the same one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { checkDrafts, openBrowser, writtenByHand } from '../atelier-engine/lib/draft-check.mjs';
import { nextStep } from '../scripts/check-cards.mjs';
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

test('the cards that Codex wrote have no FORMAT and no RAW line, and each BUILD line has one next step in plain words', async () => {
  for (const name of ['popover', 'tab']) {
    const { lines: said, builds } = await check(codex(name));
    assert.deepEqual([...new Set(said.map(({ kind }) => kind))], ['BUILD'], name);
    assert.deepEqual(builds, []);
    for (const line of said) assert.ok(line.next && line.waitsFor && !line.wrong, JSON.stringify(line));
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
  assert.deepEqual(await at((text) => text.replace('"{base.space.px-8}"', '9px')), ['fixed anatomy root gap: 9px is written by hand']);
  assert.equal((await at((text) => text.replace('color: "{sys.color.danger}"', 'z-index: 4'))).length, 1);
  assert.equal((await at((text) => text.replace('color: "{sys.color.danger}"', 'color: "#ff0000"'))).length, 1);
  // Plain layout is no design value, and the words of an example are no style.
  assert.deepEqual(await at((text) => text.replace('"{base.space.px-8}"', '0').replace('title: Saved', 'title: "Saved 40px ago"')), []);
});

test('RAW: the advice writes undecided only for motion, and asks Daniel for any other unknown value', async () => {
  const { lines: said } = await check(notice((text) => text.replace('"{base.space.px-8}"', '9px')), desktop);
  const { next } = said.find(({ kind }) => kind === 'RAW');
  assert.match(next, /asks Daniel/);
  assert.match(next, /do not write undecided/);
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

test('FORMAT: the messages of the reader, with the next step from the one table', async () => {
  const card = notice((text) => text.replace('  title: { part: title,', '  headline: { part: title,').replace('title: Saved', 'headline: Saved'));
  const [line] = (await check(card, desktop)).lines;
  assert.equal(line.kind, 'FORMAT');
  assert.equal(line.wrong, true);
  assert.equal(line.waitsFor, 'word');
  assert.equal(line.message, 'headline: not a word in our list');
  assert.equal(`. ${line.next}`, nextStep(line.message, recipes));
});

test('FORMAT: a card that is not what the row asked for', async () => {
  const say = async (change, more) => lines(await check({ ...notice(change), tier: 4 }, { ...desktop, ...more }), 'FORMAT').join('\n');
  assert.equal(await say((text) => text), '');
  assert.match(await say((text) => text, { platform: 'mobile' }), /platform is desktop, and it has to be mobile/u);
  assert.match(await say((text) => text.replace('platform: desktop', 'platform: shared')), /platform is shared, and it has to be desktop/u);
  assert.match(await say((text) => text.replace('tier: 4', 'tier: 3')), /tier is 3, and it has to be 4/u);
  // A line that is not there has the reader's own message, and only that one.
  assert.doesNotMatch(await say((text) => text.replace('tier: 4\n', '')), /undefined/u);
  assert.match(await say((text) => text.replace('lifecycle: draft', 'lifecycle: promoted')), /lifecycle is promoted, and it has to be draft/u);
  assert.match(await say((text) => text.replace('id: patterns.shared.notice-line', 'id: patterns.shared.other')), /the file must be named/u);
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
  default: { body: ${things} }
fixed:
  anatomy:
    root: { contains: [body], display: grid }
    body: {}
  accessibility: { role: group }
` });

test('a card that holds a card of the other platform waits for a decision, and that is no mistake of the model', async () => {
  const menu = 'overlays.shared.flow-item-menu';
  // The second one is the example on the card of the menu: its rows are inside its groups.
  for (const things of ['[]', JSON.stringify([recipes.cards.get(menu).examples.default])]) {
    assert.deepEqual((await check(holder([menu], things), desktop)).lines, [{
      kind: 'BUILD', id: 'patterns.shared.box', message: `${menu} is a mobile card, not a desktop one`,
      next: `Decide if ${menu} serves desktop too, or if desktop gets a component with its own id`, waitsFor: 'decision', wrong: false }], things);
  }
});

test('a slot that names two cards waits, whatever its examples give: the writer would draw each thing as the first card', async () => {
  const [icon, button] = ['primitives.shared.icon', 'controls.shared.button'];
  for (const things of ['[{ glyph: Plus }, { label: Go }]', '[Plus, Go]', '[]']) {
    assert.deepEqual((await check(holder([icon, button], things), desktop)).lines, [{
      kind: 'BUILD', id: 'patterns.shared.box', message: `slot body: it takes ${icon} or ${button}, and a slot draws only one component today`,
      next: 'Keep the draft. A card cannot say yet which component each thing is, and Daniel decides how it says that', waitsFor: 'engine', wrong: false }], things);
  }
});

test('without a browser it says that the values were not tested, and it never says OK', async () => {
  const { lines: said, builds, tested } = await check(notice((text) => text.replace('text-align: center', 'text-align: middle')), { ...desktop, browser: undefined });
  assert.deepEqual([said, builds, tested], [[], [NOTICE_LINE.id], false]);
});

test('the check writes nothing in the checkout', async () => {
  const bytes = () => bytesOf(root, ['recipes', 'token_catalog', 'generated', 'src']);
  const before_ = bytes();
  await check(codex('tab'));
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
    const bad = run([codex('popover')], 'mobile');
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /^BUILD overlays\.shared\.Popover: root: z-index is undecided\. Decide this value$/mu);
    const none = run([], 'mobile');
    assert.equal(none.status, 1);
    assert.match(none.stderr, /no card/u);
  } finally { rmSync(folder, { recursive: true }); }
});
