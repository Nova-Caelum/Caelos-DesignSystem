// Three things about a card that is new to the repo: a slot that takes whatever the screen puts in it, the default
// text of the phone, and a line that is still open. How a card is read is recipes/README.md.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeCard } from '../atelier-engine/lib/card-writer.mjs';
import { DECIDED, PANEL, POPOVER, withCards } from './helpers/new-card.mjs';
import { accepting, audit, cardNamed, diagnostics, exampleJsx, folder, html, recipes, root, write, writeAll } from './helpers/written-cards.mjs';

const PLATFORMS = ['desktop', 'mobile'];
const messages = (from) => from.problems.map(({ message }) => message);
// A card with some lines changed. Each line must be there.
const swap = (text, ...pairs) => {
  for (let at = 0; at < pairs.length; at += 2) {
    assert.ok(text.includes(pairs[at]), pairs[at]);
    text = text.replace(pairs[at], pairs[at + 1]);
  }
  return text;
};
const readerSays = (before, after) => messages(withCards([swap(PANEL, before, after)]));
const BODY = 'body: { part: body, accepts: [free-content], max: 1 }';

// ---------------------------------------------------------------- free content

test('a slot that takes free content: read, written, typed as whatever React draws, and drawn as it comes', async () => {
  const from = withCards([PANEL]);
  assert.deepEqual(from.problems, []);
  for (const platform of PLATFORMS) {
    const { files, results } = writeAll(platform, { from });
    assert.deepEqual(results.find(({ name }) => name === 'Panel').reasons ?? [], []);
    assert.match(files[`${folder(platform)}Panel.tsx`], /^ {2}body\?: ReactNode;$/m);
    assert.deepEqual(diagnostics(files), []);
    const drawn = await html(files, platform, '<C.Panel title="Usage" body={<a href="#more">All <b>of</b> it</a>} />');
    assert.match(drawn, /__body"><a href="#more">All <b>of<\/b> it<\/a><\/div>/);
    assert.match(await html(files, platform, exampleJsx(results.find(({ name }) => name === 'Panel'))), /__body">Contents<\/div>/);
  }
});

test('no content, no part: what React draws nothing for is no content, and the number 0 is content', async () => {
  const { files } = writeAll('desktop', { from: withCards([PANEL]) });
  for (const nothing of ['', 'body=""', 'body={null}', 'body={false}', 'body={true}', 'body={[]}', 'body={[null, false]}']) {
    assert.doesNotMatch(await html(files, 'desktop', `<C.Panel title="Usage" ${nothing} />`), /__body/, nothing);
  }
  assert.match(await html(files, 'desktop', '<C.Panel title="Usage" body={0} />'), /__body">0</);
});

test('free content with no max: one copy of the part for each thing, and the first copy is still the first', async () => {
  const from = withCards([DECIDED]);
  assert.deepEqual(from.problems, []);
  const { files, results } = writeAll('mobile', { from });
  const popover = results.find(({ name }) => name === 'Popover');
  assert.deepEqual(popover.reasons ?? [], []);
  assert.match(files[`${folder('mobile')}Popover.tsx`], /^ {2}group: ReactNode\[\];$/m);
  assert.deepEqual(diagnostics(files), []);
  const drawn = await html(files, 'mobile', '<C.Popover aria-label="Usage" group={[<b>32%</b>, "Balance low"]} />');
  assert.equal(drawn.match(/__group"/g).length, 2);
  assert.match(drawn, /data-first="true"[^>]*><b>32%<\/b>/);
  assert.equal((await html(files, 'mobile', exampleJsx(popover))).match(/__group"/g).length, 2);
});

const HOLDER = `id: units.shared.holder
isVariantOf: none
description: A card that holds the panel twice, once with its own words and once with what the app gives.
tier: 5
platform: shared
lifecycle: draft
slots:
  group: { part: group, accepts: [component:patterns.shared.panel], max: 1 }
props: none
examples:
  default: { group: { title: Usage, body: Contents } }
fixed:
  anatomy:
    root: { contains: [header, group] }
    header:
      component: patterns.shared.panel
      slots: { title: Fixed, body: Words }
    group: {}
  accessibility: { role: group }
`;

test('a card that holds a card with a slot for free content: its own words, or what the app gives', async () => {
  const from = withCards([PANEL, HOLDER]);
  assert.deepEqual(from.problems, []);
  const { files } = writeAll('desktop', { from });
  assert.deepEqual(diagnostics(files), []);
  const drawn = await html(files, 'desktop', '<C.Holder group={{ title: "Given", body: <i>element</i> }} />');
  assert.match(drawn, /__body">Words<\/div>/);
  assert.match(drawn, /__body"><i>element<\/i><\/div>/);
});

test('one plain word fills a held card whose one need is free content', async () => {
  const bare = swap(PANEL,
    '  title: { part: title, accepts: [text], min: 1, max: 1 }\n', '', BODY, 'body: { part: body, accepts: [free-content], min: 1, max: 1 }',
    'title: Usage, ', '', 'contains: [title, body]', 'contains: [body]', '    title: { font-weight: "{base.type.weight.medium}" }\n', '',
    ', aria-labelledby: title', '');
  const holder = swap(HOLDER, '{ title: Usage, body: Contents }', 'Contents', 'title: Fixed, ', '');
  const from = withCards([bare, holder]);
  assert.deepEqual(from.problems, []);
  const { files } = writeAll('desktop', { from });
  assert.deepEqual(diagnostics(files), []);
  assert.match(await html(files, 'desktop', '<C.Holder group="Contents" />'), /__body">Contents<\/div>/);
  assert.match(await html(files, 'desktop', '<C.Holder group={{ body: <i>element</i> }} />'), /__body"><i>element<\/i><\/div>/);
});

const ALONE = 'patterns.shared.panel: slot body: free-content takes whatever the screen gives, so it must be the only thing that the slot accepts';
const WORD = 'body takes whatever the screen gives. Write one plain word for each thing';
for (const [name, before, after, expected] of [
  ['free content next to text', 'accepts: [free-content]', 'accepts: [free-content, text]', ALONE],
  ['free content next to a component', 'accepts: [free-content]', 'accepts: [component:primitives.shared.icon, free-content]', ALONE],
  ['free content next to a slot', 'accepts: [free-content]', 'accepts: [free-content, title]', ALONE],
  ['free content on a part that is another card', 'body: { padding: "{base.space.px-8}" }', 'body: { component: primitives.shared.icon }',
    'patterns.shared.panel: slot body: body is another card, and free-content needs a part of this card'],
  ['an example that describes the contents', 'body: Contents', 'body: { title: Contents }', `patterns.shared.panel: example default: ${WORD}`],
  ['an example that switches the contents on', 'body: Contents', 'body: true', `patterns.shared.panel: example default: ${WORD}`],
  ['any, which was the word for it before', 'accepts: [free-content]', 'accepts: [any]',
    'patterns.shared.panel: slot body: accepts any, which is not text, free-content, a component or a slot'],
]) {
  test(`refused: ${name}`, () => assert.ok(readerSays(before, after).includes(expected), readerSays(before, after).join('\n')));
}

test('refused: a held card that gets more than a plain word for its free content', () => {
  const said = messages(withCards([PANEL, swap(HOLDER, 'body: Words', 'body: { title: Words }')]));
  assert.ok(said.includes(`units.shared.holder: header: ${WORD}`), said.join('\n'));
});

test('refused: a label for a screen reader that is made of whatever the screen gives', () => {
  const from = withCards([swap(PANEL, 'aria-labelledby: title', 'aria-label: body')]);
  assert.deepEqual(write('panel', { from }).reasons, ['accessibility aria-label: body takes whatever the screen gives, so it may have no words. Use aria-labelledby']);
  const named = withCards([swap(PANEL, 'aria-labelledby: title', 'aria-labelledby: body')]);
  assert.deepEqual(write('panel', { from: named }).reasons ?? [], []);
});

// ---------------------------------------------------------------- the default text of the phone

const size = (name) => `font-size: var(--primitives-shared-typography-size-${name});`;
const line = (name) => `line-height: var(--primitives-shared-typography-line-${name});`;
const LABEL = ['line', 'size'].map((kind) => `primitives.shared.typography.${kind}`);

test('a card that says nothing about its text: 16px on 24px on the phone, and the desktop default on the desktop', () => {
  const from = withCards([PANEL]);
  for (const [platform, name, other] of [['mobile', 'mobile-label', 'label'], ['desktop', 'label', 'mobile-label']]) {
    const { files, manifest } = write('panel', { platform, from });
    assert.ok(files['Panel.css'].includes(size(name)) && files['Panel.css'].includes(line(name)), platform);
    assert.deepEqual(LABEL.map((kind) => manifest.values.includes(`${kind}.${name}`)), [true, true], platform);
    assert.deepEqual(LABEL.map((kind) => manifest.values.includes(`${kind}.${other}`)), [false, false], platform);
  }
});

test('a look gives back the default of the platform, not of the desktop', () => {
  const card = cardNamed('button');
  const looks = Object.values(card.fixed.states).flatMap((row) => Object.values(row)).map(({ layerStyle }) => layerStyle).filter(Boolean);
  const from = { ...recipes, lib: new Map(recipes.lib) };
  from.lib.set(looks[0], { look: { ...recipes.lib.get(looks[0]).look, 'font-size': '{base.type.size.px-20}' } });
  const css = writeCard(card, { recipes: from, platform: 'mobile', audit: accepting() }).files['Button.css'];
  assert.ok(css.split(size('mobile-label')).length > 2, 'the root, and each look that does not say the size');
  assert.ok(!css.includes(size('label')));
});

test('the real audit accepts the text of the phone, so the icon ships there, with the files that it accepts', () => {
  for (const platform of PLATFORMS) {
    const { files, reasons = [] } = write('icon', { platform, by: audit });
    assert.deepEqual(reasons, []);
    assert.deepEqual(Object.keys(files), ['Icon.tsx', 'Icon.css']);
    for (const [name, text] of Object.entries(files)) {
      assert.equal(readFileSync(path.join(root, folder(platform), name), 'utf8'), text, `${platform}/${name}`);
    }
  }
});

test('a phone card that says its own size is not asked about the default', () => {
  const own = swap(PANEL, 'display: grid', 'display: grid, font-size: "{base.type.size.px-20}", line-height: "{base.type.line.px-24}"');
  const asked = [];
  const by = { ...accepting(), value: (link) => { asked.push(link); return []; } };
  assert.deepEqual(write('panel', { platform: 'mobile', from: withCards([own]), by }).reasons ?? [], []);
  assert.deepEqual(asked.filter((link) => /typography\.(size|line)\./.test(link)), []);
});

const RULE = 'when: { platform: mobile }, text: {';
for (const [name, before, after, expected] of [
  ['a condition that is not the platform', 'when: { platform: mobile }', 'when: { size: large }', 'defaults: rule phone-text: when must say platform: mobile or platform: desktop'],
  ['a platform that is not one of the two', 'when: { platform: mobile }', 'when: { platform: tablet }', 'defaults: rule phone-text: when must say platform: mobile or platform: desktop'],
  ['no condition', 'when: { platform: mobile }, ', '', 'defaults: rule phone-text: when must say platform: mobile or platform: desktop'],
  ['a line that the defaults do not have', RULE, `${RULE} letter-gap: 0,`, 'defaults: rule phone-text: text letter-gap is not a line of the defaults'],
  ['a group that is not a style', RULE, 'when: { platform: mobile }, states: { hover: none }, text: {', 'defaults: rule phone-text: states hover is not a line of the defaults'],
]) {
  test(`a rule in the defaults is refused for ${name}`, () => {
    const said = messages(withCards([], { change: { 'defaults.yaml': (text) => swap(text, before, after) } }));
    assert.deepEqual(said, [expected]);
  });
}

// ---------------------------------------------------------------- undecided

const open = (where, what) => `${where}: ${what} is undecided. Decide it, then build the card.`;

test('refused: the drafted popover, with one reason for each of its four open lines', () => {
  const from = withCards([POPOVER]);
  assert.deepEqual(from.problems, [], 'a card with open lines is still a card');
  assert.deepEqual(write('Popover', { platform: 'mobile', from }).reasons.sort(),
    ['backdrop-filter', 'top', 'width', 'z-index'].map((name) => open('root', name)));
});

for (const [name, before, after, ...expected] of [
  ['a style, also in part of a value', 'padding: "{base.space.px-8}"', 'padding: "{base.space.px-8} undecided"', open('body', 'padding')],
  ['words', 'body: { padding: "{base.space.px-8}" }', 'body: { textContent: undecided }', open('body', 'textContent')],
  ['when a part is there', 'body: { padding: "{base.space.px-8}" }', 'body: { when: { selected: undecided } }', open('body', 'when.selected')],
  ['a slot', BODY, 'body: { part: body, accepts: [free-content], max: undecided }', open('card', 'slots.body.max')],
  ['a prop', 'default: false', 'default: undecided', open('card', 'props.selected.default')],
  ['the list of a prop', 'type: boolean, default: false', 'enum: undecided', open('card', 'props.selected.enum')],
  ['the type of a prop', 'type: boolean, default: false', 'type: undecided', open('card', 'props.selected.type')],
  ['all slots', PANEL.slice(PANEL.indexOf('slots:'), PANEL.indexOf('fixed:')), 'slots: undecided\nprops:\n  selected: { type: boolean, default: false }\nexamples:\n  default: {}\n', open('card', 'slots')],
  ['all props', 'props:\n  selected: { type: boolean, default: false }', 'props: undecided', open('card', 'props')],
  ['what a screen reader hears', 'aria-labelledby: title', 'aria-label: undecided, title: { aria-level: undecided }',
    open('card', 'accessibility.aria-label'), open('card', 'accessibility.title.aria-level')],
  ['a rule', '  accessibility:', '  rules:\n    - { id: on, when: { selected: true }, body: { padding: undecided, textContent: undecided } }\n  accessibility:',
    open('rule on: body', 'padding'), open('rule on: body', 'textContent')],
  ['when a rule is true', '  accessibility:', '  rules:\n    - { id: on, when: { container: { max: undecided } }, body: { padding: 0 } }\n  accessibility:', open('rule on', 'when.container.max')],
  ['one setting of the app', '  accessibility:', '  rules:\n    - { id: on, when: { selected: true }, body: { width: "{host.width}" } }\n  needs-from-host: { width: { small: undecided, large: 4px } }\n  accessibility:',
    open('card', 'needs-from-host.width.small')],
  ['what the app gives', '  accessibility:', '  rules:\n    - { id: on, when: { selected: true }, body: { width: "{host.width}" } }\n  needs-from-host: { width: undecided }\n  accessibility:',
    open('card', 'needs-from-host.width')],
]) {
  test(`refused: an open line for ${name}`, () => {
    const from = withCards([swap(PANEL, before, after)]);
    assert.deepEqual(from.problems, []);
    assert.deepEqual((write('panel', { from }).reasons ?? []).sort(), expected.sort());
  });
}

test('refused: an open line on a look, in the defaults, and on a card inside, which is named', () => {
  const styled = withCards([swap(PANEL, 'title: { font-weight', 'title: { layerStyle: primitives.shared.glass, font-weight')]);
  const glass = styled.lib.get('primitives.shared.glass');
  const lines = { 'box-shadow': 'undecided', 'font-weight': 'undecided', '::before': { content: 'undecided' }, '@media (width < 9px)': { color: 'undecided' } };
  const from = { ...styled, lib: new Map(styled.lib).set('primitives.shared.glass', { ...glass, styles: { ...glass.styles, ...lines } }) };
  assert.deepEqual(write('panel', { from }).reasons,
    ['box-shadow', 'font-weight', '::before content', '@media (width < 9px) color'].map((what) => open('primitives.shared.glass', what)),
    'the weight too: that the title says its own does not close the look');
  const base = { ...styled, defaults: { ...styled.defaults, text: { ...styled.defaults.text, color: 'undecided' } } };
  assert.deepEqual(write('panel', { from: base }).reasons, [open('defaults', 'color')]);
  const holding = withCards([swap(PANEL, 'padding: "{base.space.px-8}"', 'padding: undecided'), swap(HOLDER, 'title: Fixed', 'title: undecided')]);
  assert.deepEqual(write('holder', { from: holding }).reasons, [open('header', 'slots.title'), open('patterns.shared.panel, body', 'padding')]);
});

test('an open line that is not written stops nothing: hover on the phone, and motion in the defaults', () => {
  const card = structuredClone(cardNamed('button'));
  card.fixed.rules = [...card.fixed.rules, { id: 'over', when: { state: 'hover' }, root: { opacity: 'undecided' } }];
  const says = (platform) => writeCard(card, { recipes, platform, audit: accepting() }).reasons ?? [];
  assert.deepEqual(says('desktop'), [open('rule over: root', 'opacity')]);
  assert.deepEqual(says('mobile'), []);
  assert.equal(recipes.defaults.motion, 'undecided');
});
