// Every refusal of a recipe file is printed with the file and the line. The rule for a refusal with no line of
// its own: line 1, or the line of the parent key, and the message says which.
// The wrong files are written here, so that each expected line is found in the text and never typed by hand.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LISTS } from '../atelier-engine/lib/recipe-data.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-recipe-cards.mjs');

function candidate(t, before = () => {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'refusal-lines-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const folder of ['recipes', 'token_catalog']) cpSync(path.join(root, folder), path.join(cwd, folder), { recursive: true });
  const file = (name) => path.join(cwd, name);
  const read = (name) => readFileSync(file(name), 'utf8');
  const write = (name, text) => writeFileSync(file(name), text);
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { encoding: 'utf8' });
  const fixture = { cwd, file, read, write };
  git('init', '-q');
  before(fixture);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  fixture.run = () => {
    const result = spawnSync(process.execPath, [checker, '--candidate', cwd, '--git-root', cwd, '--base', 'HEAD'], { encoding: 'utf8' });
    return `${result.stdout}${result.stderr}`.split('\n');
  };
  return fixture;
}

// The line on which `anchor` ends.
function lineOf(text, anchor) {
  const at = text.indexOf(anchor);
  assert.notEqual(at, -1, `the fixture has no ${JSON.stringify(anchor)}`);
  return text.slice(0, at + anchor.length).split('\n').length;
}

const WHOLE = '(no line of its own: line 1)';
const under = (key) => `(no line of its own: the line of "${key}")`;

// `expected` rows are [name, file, anchor or null for line 1, what the refusal says, the note].
function named(t, fixture, output, expected) {
  return Promise.all(expected.map(([name, file, anchor, says, note]) => t.test(name, () => {
    const line = anchor === null ? 1 : lineOf(fixture.read(`recipes/${file}`), anchor);
    const found = output.filter((text) => text.startsWith(`recipes/${file}`) && text.includes(says));
    assert.ok(found.length, `no refusal of ${file} says ${says}:\n${output.join('\n')}`);
    assert.ok(found.some((text) => text.startsWith(`recipes/${file}:${line}: `)), `not on line ${line}:\n${found.join('\n')}`);
    if (note) assert.ok(found.some((text) => text.includes(note)), `no note ${note}:\n${found.join('\n')}`);
    else assert.ok(found.every((text) => !text.includes('(no line of its own')), found.join('\n'));
  })));
}

const QUIET = `id: controls.shared.quiet
isVariantOf: none
description: A card with nothing that must be given.
tier: 2
platform: desktop
lifecycle: draft
slots: none
props: none
examples:
  default: {}
fixed:
  anatomy:
    root:
      display: flex
`;

const CARD = `# A card that is wrong on purpose. Each wrong thing has its own line.
id: controls.shared.lines
isVariantOf: controls.shared.nothing
description:
tier: 2
platform: tablet
lifecycle: banana
colour: red
slots:
  label:
    part: nopart
    accepts:
      - text
      - widget
    wide: 1
    max: 1
  icon:
    part: checkmark
    accepts:
      - free-content
      - text
    min: 1
  zzslot:
    part: root
    accepts: [component:controls.shared.button, component:controls.shared.quiet]
  holder:
    part: root
    accepts: [component:controls.shared.button]
  quiet:
    part: root
    accepts: [component:controls.shared.quiet]
  group:
    part: root
    accepts: [entry]
  entry:
    part: root
    accepts: [text]
    min: 1
props:
  selected:
    type: boolean
    colourful: yes
  zzprop:
    type: boolean
    required: true
  size:
    enum: [md, lg]
examples:
  default:
    label: [first, second]
    zzkey: 1
    size: huge
    holder: { icon: x }
    quiet: plain
    group: plain
  other: plain
  third:
    icon:
      deep: 1
fixed:
  extra: 1
  anatomy:
    root:
      contains:
        - label
        - ghost
      textContent: "{rows}"
      when:
        nobody: true
      gapp: 1px
      layerStyle: primitives.shared.layerStyles.none-such
      width: 1px * 2
      stroke-width: 2px
      height: "{host.nobody}"
    label: {}
    checkmark:
      component: primitives.shared.icon
      props:
        glyph: NoSuchGlyph
        nope: 1
        size: 1
      slots:
        nowhere: x
      padding: 1px
    orphan: {}
    hollow:
    lost:
      component: controls.shared.missing
    pushed:
      component: controls.shared.button
      props:
        isLabelHidden: true
        disabled: maybe
        variant: loud
    bare:
      component: primitives.shared.icon
  states:
    default:
      layerStyle: primitives.shared.layerStyles.cloud-rest
    hover:
      layerStyle: primitives.shared.layerStyles.none-look
    focus:
      layerStyle: primitives.shared.layerStyles.cloud-rest
    zzstate:
      layerStyle: primitives.shared.layerStyles.cloud-rest
    precedence:
      - default
  rules:
    - id: r1
      when:
        nobody2: true
        first: ghost2
        state: zzz
      phantom:
        width: 1px
  behavior:
    phantom2: it does something
  accessibility:
    role: zzrole
    aria-zz: true
    phantom3:
      role: button
`;

const ICON_PICKER = `id: controls.shared.lines-icon
isVariantOf: none
description: A card whose icon part gives a slot content that the icon does not have.
tier: 2
platform: desktop
lifecycle: draft
slots: none
props:
  variant:
    enum: [solid]
  confirm:
    type: boolean
examples:
  default: {}
fixed:
  anatomy:
    root:
      contains: [pick]
    pick:
      component: controls.shared.button
      slots:
        icon: NoSuchIconGlyph
  states:
    solid:
      default:
        layerStyle: primitives.shared.layerStyles.cloud-rest
    ghost:
      default:
        layerStyle: primitives.shared.layerStyles.cloud-rest
  rules:
    - id: r2
      pick:
        props:
          nothing: 1
`;

test('a wrong card is named on the line of each wrong thing', async (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/controls.shared.quiet.yaml', QUIET);
  fixture.write('recipes/controls.shared.lines.yaml', CARD);
  fixture.write('recipes/controls.shared.lines-icon.yaml', ICON_PICKER);
  const output = fixture.run();
  const card = 'controls.shared.lines.yaml';
  const icon = 'controls.shared.lines-icon.yaml';
  await named(t, fixture, output, [
    ['a key that is not ours', card, 'colour: red', '"colour" is not a line of a card.'],
    ['a fixed key that is not ours', card, 'extra: 1', '"extra" is not a line of'],
    ['a platform that is not one', card, 'platform: tablet', '"tablet" is not a platform.'],
    ['a lifecycle that is not one', card, 'lifecycle: banana', '"banana" is not a lifecycle.'],
    ['a family that does not exist', card, 'isVariantOf: controls.shared.nothing', 'There is no card, shared piece or catalog entry named'],
    ['an empty value', card, 'description:', 'description is empty.'],
    ['a value that needs calc', card, 'width: 1px * 2', 'multiplies or divides outside calc().'],
    ['an icon line in px', card, 'stroke-width: 2px', 'does not follow the size of the icon.'],
    ['a slot with no part', card, 'part: nopart', 'Slot "label" names a part that the card does not have.'],
    ['a slot key that is not ours', card, 'wide: 1', '"wide" is not a line of a slot.'],
    ['a slot that accepts nothing known', card, '- widget', 'Slot "label" accepts "widget", which it cannot take.'],
    ['free content beside text', card, '    part: checkmark\n    accepts:', 'accepts free-content and something else.'],
    ['free content on another card', card, 'part: checkmark', 'puts free content in a part that is another card.'],
    ['a slot name that is not a word', card, 'zzslot:', '"zzslot" is not a word in our list.'],
    ['a prop name that is not a word', card, 'zzprop:', '"zzprop" is not a word in our list.'],
    ['a prop key that is not ours', card, 'colourful: yes', '"colourful" is not a line of a prop.'],
    ['a count that the card cannot make', card, 'textContent: "{rows}"', 'The card cannot count {rows}.'],
    ['a when that is no prop', card, 'nobody: true', '"when" names "nobody", which is not a prop of the card.'],
    ['a name that CSS does not have', card, 'gapp: 1px', '"gapp" is not a CSS name.'],
    ['a look that does not exist', card, 'layerStyle: primitives.shared.layerStyles.none-such', 'no look or shared piece named "primitives.shared.layerStyles.none-such".'],
    ['a line that the other card fixes', card, 'padding: 1px', '"padding" is fixed on primitives.shared.icon.'],
    ['a prop that the other card lacks', card, 'nope: 1', '"nope" is not a prop of the card inside.'],
    ['a value that is not in the enum', card, 'variant: loud', '"loud" is not a value of "variant".'],
    ['a value that is not on or off', card, 'disabled: maybe', '"disabled" is not true or false.'],
    ['a glyph that the catalog lacks', card, 'glyph: NoSuchGlyph', '"NoSuchGlyph" is not in the icon list.'],
    ['a slot that the other card lacks', card, 'nowhere: x', '"nowhere" is not a slot of the card inside.'],
    ['a glyph in a slot', icon, 'icon: NoSuchIconGlyph', '"NoSuchIconGlyph" is not in the icon list.'],
    ['hidden words and no icon', card, 'isLabelHidden: true', 'The words are hidden and there is no icon.'],
    ['a slot that needs content', card, '    pushed:', 'The card inside needs something in "label".'],
    ['a prop that must be given', card, '    bare:', 'The card inside needs "glyph".'],
    ['an empty part', card, '    hollow:', 'Part "hollow" is empty.'],
    ['a part name that is not a word', card, '    orphan: {}', 'Part "orphan" is not a word in our list.'],
    ['a contains that is no part', card, '- ghost', 'Part "root" contains "ghost", which is not a part.'],
    ['a component that does not exist', card, 'component: controls.shared.missing', 'Part "lost" holds the card "controls.shared.missing": that card is not there.'],
    ['a state that is missing', card, '  states:', 'The looks have no "pressed".'],
    ['a state that is not one', card, '    zzstate:', '"zzstate" is not a state of this card.'],
    ['a look of a state', card, 'layerStyle: primitives.shared.layerStyles.none-look', 'no look or shared piece named "primitives.shared.layerStyles.none-look".'],
    ['a precedence that misses a state', card, '    precedence:', '"precedence" does not name each state one time.'],
    ['a variant that is not one', icon, '    ghost:', '"ghost" is not a variant or a prop.'],
    ['a state of a variant that is missing', icon, '    solid:', 'The looks of "solid" have no "hover".'],
    ['a rule when that is nothing', card, 'nobody2: true', 'Rule "r1" looks at "nobody2", which is not a prop, state or container.'],
    ['a rule first that is no part', card, 'first: ghost2', 'Rule "r1" names a part that the card does not have.'],
    ['a rule state that is not one', card, 'state: zzz', '"zzz" is not a state of this card.'],
    ['a rule on no part', card, '      phantom:', 'Rule "r1" changes "phantom", which is not a part.'],
    ['a rule on the content of another card', icon, 'nothing: 1', '"nothing" is not a prop of the card inside.'],
    ['a behavior of nothing', card, 'phantom2: it does something', '"phantom2" is not a part, a prop or a word in our list.'],
    ['a role that is not W3C', card, 'role: zzrole', '"zzrole" is not a W3C role.'],
    ['an ARIA name that is not W3C', card, 'aria-zz: true', '"aria-zz" is not a W3C ARIA name.'],
    ['accessibility on no part', card, 'phantom3:', 'There is no part called "phantom3".'],
    ['a host value that is not listed', card, 'height: "{host.nobody}"', '{host.nobody} is not listed under needs-from-host.'],
    ['free content that is not a word', card, '  third:\n    icon:', '"icon" takes whatever the screen gives'],
    ['an example that is no map', card, 'other: plain', 'Example "other" does not name what it gives.'],
    ['an example key that is not ours', card, 'zzkey: 1', '"zzkey" is not a slot or a prop.'],
    ['a slot that the example misses', card, '\n  default:', 'Example "default" gives nothing in "icon".'],
    ['a wrong number of things', card, 'label: [first, second]', 'puts the wrong number of things in "label".'],
    ['a thing that needs more', card, 'holder: { icon: x }', 'a thing in "holder" has no "label".'],
    ['a thing that cannot fill two needs', card, 'quiet: plain', 'one word in "quiet" cannot fill a card that needs no one thing.'],
    ['an inner item that is no map', card, 'group: plain', 'Example "default", group 1 does not name what it gives.'],
    ['a required prop that an example lacks', card, '\n  default:', 'Example "default" does not give "zzprop".'],
    ['an example value that is not in the enum', card, 'size: huge', '"huge" is not a value of "size".'],
  ]);
});

test('a card with a missing key or a wrong tier is named', async (t) => {
  const fixture = candidate(t);
  const short = 'controls.shared.short';
  fixture.write(`recipes/${short}.yaml`, `# comment\nid: ${short}\ntier: 9\nexamples: none\n`);
  const output = fixture.run();
  await named(t, fixture, output, [
    ...['isVariantOf', 'description', 'platform', 'lifecycle', 'slots', 'props', 'fixed']
      .map((line) => [`a missing ${line}`, `${short}.yaml`, null, `The card has no "${line}" line.`]),
    ['examples that are no map', `${short}.yaml`, 'examples: none', '"examples" is not a map.'],
    ['a tier out of range', `${short}.yaml`, 'tier: 9', '"9" is not a tier.'],
  ]);
});

const PIECE = `# A shared piece that is wrong on purpose.
id: primitives.shared.lines
extra: 1
tier: 1
styles:
  width: "{base.size.px-36}"
  gapp: 1px
  height: "{host.nobody}"
  margin:
  color: "{base.color.nope}"
  gap: "{ base.space.px-8 }"
  padding: "{overlays.shared.alert.radius}"
  font-size: "{base.space.px-8}"
  rotate: "{base.angle.degrees-100}"
  font-family:
    shape: nothing-such
  letter-spacing: "{host.space}"
  filter: "blur({base.opacity.fraction-0-5})"
needs-from-host:
  space: "{base.radius.px-10}"
`;

test('a wrong shared piece, look and card link are named on their lines', async (t) => {
  const fixture = candidate(t);
  const piece = 'primitives.shared.lines.yaml';
  fixture.write(`recipes/${piece}`, PIECE);
  appendFileSync(fixture.file('recipes/pieces.yaml'), '  primitives.shared.lines:\n    - styles > gone\n');
  appendFileSync(fixture.file('recipes/layerStyles.yaml'), 'zzlook:\n  width: "{base.color.zz}"\n');
  fixture.write('recipes/controls.shared.up.yaml', QUIET.replaceAll('controls.shared.quiet', 'controls.shared.up')
    .replace('      display: flex', '      contains: [label]\n    label:\n      component: overlays.shared.alert-permission'));
  const output = fixture.run();
  await named(t, fixture, output, [
    ['a key that a piece cannot hold', piece, 'extra: 1', '"extra" is not a line of'],
    ['a key that a piece lacks', piece, null, 'The shared piece has no "description" line.'],
    ['a CSS name that does not exist', piece, 'gapp: 1px', '"gapp" is not a CSS name.'],
    ['a host value that is not listed', piece, 'height: "{host.nobody}"', '{host.nobody} is not listed under needs-from-host.'],
    ['an empty line', piece, 'margin:', 'styles > margin is empty.'],
    ['a value that does not exist', piece, 'color: "{base.color.nope}"', 'no value named base.color.nope'],
    ['a link with spaces', piece, 'gap: "{ base.space.px-8 }"', 'is not a link.'],
    ['a link up a tier', piece, 'padding: "{overlays.shared.alert.radius}"', 'links up a tier, to overlays.shared.alert.radius.'],
    ['a value made for another place', piece, 'font-size: "{base.space.px-8}"', 'base.space.px-8 is made for the space between things, and font-size'],
    ['a property with no scope', piece, 'rotate: "{base.angle.degrees-100}"', 'does not say which values rotate takes.'],
    ['what the host gives is in the wrong place', piece, 'space: "{base.radius.px-10}"', 'base.radius.px-10 is made for a round corner, and letter-spacing'],
    ['a function that the place does not take', piece, 'filter: "blur(', 'the first part of blur() takes a blur'],
    ['a line that is gone', piece, 'styles:', 'The line "styles > gone" of primitives.shared.lines is gone'],
    ['a look with no colour', 'layerStyles.yaml', 'zzlook:', 'The look zzlook does not say its colour.'],
    ['a value that a look does not have', 'layerStyles.yaml', 'width: "{base.color.zz}"', 'no value named base.color.zz'],
    ['a card that links up to a card', 'controls.shared.up.yaml', 'component: overlays.shared.alert-permission', 'The card links up a tier, to the card overlays.shared.alert-permission.'],
  ]);
});

test('a wrong line in the lists of exceptions and in the defaults is named', async (t) => {
  const fixture = candidate(t);
  let allowed = fixture.read('recipes/allowed.yaml');
  allowed = allowed.replace('owed:\n', 'owed:\n  - card: zz.owed\n')
    .replace('\nscopes:\n', '\nscopes:\n  - card: zz.scope\n')
    .replace('written-by-hand: []', 'written-by-hand:\n  - card: zz.hand')
    .replace('families:\n', 'families:\n  zz.family:\n    some: ""\n');
  fixture.write('recipes/allowed.yaml', allowed);
  const defaults = fixture.read('recipes/defaults.yaml').replace('rules:                      # a rule beats',
    'rules:                      # a rule beats').replace('\nmotion:', '\n  - id: zz\n    when: { platform: tv }\n    text:\n      zzline: 1\nmotion:');
  fixture.write('recipes/defaults.yaml', defaults);
  const output = fixture.run();
  await named(t, fixture, output, [
    ['an owed link with no reason', 'allowed.yaml', '- card: zz.owed', 'Each entry of "owed" needs: card, link, reason.'],
    ['a scope exception with no reason', 'allowed.yaml', '- card: zz.scope', 'Each entry of "scopes" needs: card, property, link, reason.'],
    ['a value by hand with no reason', 'allowed.yaml', '- card: zz.hand', 'Each entry of "written-by-hand" needs: card, line, reason.'],
    ['a family with no reason', 'allowed.yaml', 'some: ""', 'zz.family: each value that no card uses needs a reason'],
    ['a rule of the defaults with a wrong when', 'defaults.yaml', 'when: { platform: tv }', 'Rule "zz" does not say "when: { platform: mobile }"'],
    ['a rule of the defaults on no line', 'defaults.yaml', 'zzline: 1', 'Rule "zz" changes "text zzline", which is not a line of the defaults.'],
  ]);
});

test('a catalog value that no card uses is named on the line of its family', async (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/allowed.yaml', fixture.read('recipes/allowed.yaml').replace('    sage: the sage glass is another finish\n', ''));
  await named(t, fixture, fixture.run(), [['its family', 'allowed.yaml', '  primitives.shared.glass:',
    'primitives.shared.glass: no card uses the catalog value sage.']]);
});

test('a file that cannot be read as a recipe is named', async (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/broken.yaml', 'id: a\ntier: 2\nprops: [\n');
  fixture.write('recipes/alias.yaml', 'id: a\nfirst: &one 1\nsecond: *one\n');
  fixture.write('recipes/tagged.yaml', 'id: a\nfirst: !!str 1\n');
  fixture.write('recipes/card.json', '{}\n');
  fixture.write('recipes/noid.yaml', '# c\nfixed: {}\n');
  fixture.write('recipes/numberid.yaml', '# c\nfixed: {}\nid: 3\n');
  fixture.write('recipes/controls.shared.copy.yaml', `${fixture.read('recipes/controls.shared.button-answer.yaml')}`);
  fixture.write('recipes/null-slot.yaml', 'id: null-slot\ntier: 2\nfixed: {}\nslots:\n  a:\n');
  mkdirSync(fixture.file('recipes/folder'));
  symlinkSync('words.yaml', fixture.file('recipes/link'));
  rmSync(fixture.file('recipes/aria-names.yaml'));
  const output = fixture.run();
  await named(t, fixture, output, [
    ['YAML that cannot be read', 'broken.yaml', 'props: [\n', 'not readable YAML'],
    ['a YAML alias', 'alias.yaml', 'second: *one', 'YAML aliases are not allowed'],
    ['a YAML tag', 'tagged.yaml', 'first: !!str 1', 'YAML tags are not allowed'],
    ['a file that is no YAML', 'card.json', null, 'it is not part of the recipe format.'],
    ['a card with no id', 'noid.yaml', null, 'The card has no "id" line.'],
    ['an id that is no text', 'numberid.yaml', 'id: 3', '"3" is not an id.'],
    ['two cards with one id', 'controls.shared.copy.yaml', null, 'Two recipes have the id'],
    ['a file with the wrong name', 'controls.shared.copy.yaml', null, 'The file must be named'],
    ['a file that is not shaped like a card', 'null-slot.yaml', null, 'The card has no "isVariantOf" line.'],
  ]);
  // A folder, a symlink and a file that is not there have no line to name.
  await t.test('a thing with no text has no line', () => {
    for (const start of ['recipes/folder:1: A folder is not allowed', 'recipes/link:1: A symlink is not allowed',
      'recipes/aria-names.yaml: aria-names.yaml is not there.']) {
      assert.ok(output.some((text) => text.startsWith(start)), `${start}\n${output.join('\n')}`);
    }
  });
});

const SHAPE = (name, extra = '') => `  ${name}:\n    made-for: a test\n    text: "{colour}"\n    slots: { colour: [base.color]${extra} }\n    fields: [color]\n`;

test('a wrong shapes file is named', async (t) => {
  const shapes = async (name, text, expected) => t.test(name, async (inner) => {
    const fixture = candidate(inner);
    fixture.write('recipes/shapes.yaml', text);
    await named(inner, fixture, fixture.run(), expected.map((row) => [row[0], 'shapes.yaml', ...row.slice(1)]));
  });
  await shapes('no ceiling', `# c\nshapes:\n${SHAPE('zz')}`, [['ceiling is missing', null, 'The ceiling is missing, or it is not a whole number.']]);
  await shapes('a ceiling that is no number', `# c\nceiling: many\nshapes:\n${SHAPE('zz')}`, [['ceiling line', 'ceiling: many', 'The ceiling is missing, or it is not a whole number.']]);
  await shapes('over the ceiling', `# c\nceiling: 0\nshapes:\n${SHAPE('zz')}`, [['ceiling line', 'ceiling: 0', 'and the ceiling is 0.']]);
  await shapes('a wrong shape', `# c\nceiling: 30\nshapes:\n${SHAPE('zz', ', more: [base.color]')}`, [['the line of its slots', 'slots:', 'not in the text: more.']]);
  await shapes('YAML that cannot be read', '# c\nshapes: [\n', [['its line', 'shapes: [\n', 'not readable YAML']]);
  // This message is printed only when nothing else is wrong, so no recipe is left to need another shape.
  await t.test('a shape that no recipe uses', async (inner) => {
    const fixture = candidate(inner);
    for (const name of readdirSync(fixture.file('recipes'))) {
      if (name.endsWith('.yaml') && !LISTS.includes(name)) rmSync(fixture.file(`recipes/${name}`));
    }
    fixture.write('recipes/shapes.yaml', `# Daniel changes this list.\nceiling: 99\nshapes:\n${SHAPE('zz-unused')}`);
    await named(inner, fixture, fixture.run(), [['its name line', 'shapes.yaml', 'zz-unused:', 'no recipe uses this shape.']]);
  });
});

test('a wrong link inside a shape block is named on the line of its slot', async (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/shapes.yaml', `ceiling: 99\nshapes:\n${SHAPE('zz')}`);
  appendFileSync(fixture.file('recipes/layerStyles.yaml'), 'zzlook:\n  color:\n    shape: zz\n    colour: "{base.color.zz}"\n');
  await named(t, fixture, fixture.run(), [['the slot line', 'layerStyles.yaml', 'colour: "{base.color.zz}"', 'no value named base.color.zz']]);
});

test('a changed or missing rule file and a card that an older recipe builds are named', async (t) => {
  const lists = ['field-words.yaml', 'shapes.yaml'];
  const fixture = candidate(t, ({ file }) => {
    writeFileSync(file('recipes/shapes.yaml'), 'ceiling: 99\nshapes: {}\n');
    writeFileSync(file('recipes/field-words.yaml'), 'fields: {}\n');
  });
  for (const name of lists) appendFileSync(fixture.file(`recipes/${name}`), '# one more line\n');
  const older = 'token_catalog/02-controls.tokens.json';
  const data = JSON.parse(fixture.read(older));
  data.controls.shared.button.$extensions['app.caelos'].kind = 'button';
  fixture.write(older, JSON.stringify(data));
  const output = fixture.run();
  await named(t, fixture, output, [
    ...lists.map((name) => [`${name} changed`, name, null, 'the rule file changed', WHOLE]),
    ['a card and an older recipe', 'controls.shared.button.yaml', 'id: controls.shared.button', 'has both a card and an older recipe'],
  ]);
});

test('a refusal about a file that is not there is given no line in another file', (t) => {
  const fixture = candidate(t);
  rmSync(fixture.file('recipes/defaults.yaml'));
  const found = fixture.run().filter((line) => line.startsWith('recipes/defaults.yaml'));
  assert.ok(found.length);
  assert.deepEqual(found.filter((line) => /^recipes\/[^:]+:\d/.test(line)), []);
});

test('a card under a wrong file name that an older recipe builds is still reported with the rest', (t) => {
  const fixture = candidate(t);
  renameSync(fixture.file('recipes/controls.shared.button.yaml'), fixture.file('recipes/wrong-name.yaml'));
  const older = 'token_catalog/02-controls.tokens.json';
  const data = JSON.parse(fixture.read(older));
  data.controls.shared.button.$extensions['app.caelos'].kind = 'button';
  fixture.write(older, JSON.stringify(data));
  const output = fixture.run().join('\n');
  assert.match(output, /recipes\/controls\.shared\.button\.yaml: controls\.shared\.button has both a card and an older recipe/);
  assert.match(output, /recipes\/wrong-name\.yaml:\d+: The file must be named/);
});
