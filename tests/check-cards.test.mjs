import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { hash } from '../atelier-engine/lib/openeasel-hash.mjs';
import { planRepair } from '../atelier-engine/lib/openeasel-project.mjs';
import { landToken } from '../atelier-engine/steps/generate.mjs';
import { nextStep } from '../scripts/check-cards.mjs';
import { giveOlderButton } from './helpers/older-button.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-cards.mjs');
const card = 'recipes/controls.shared.button-answer.yaml';
const controls = 'token_catalog/02-controls.tokens.json';
const list = 'token_catalog/older-recipes.json';
const allowances = 'token_catalog/card-rules.exceptions.json';

function candidate(t, { before = () => {} } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'check-cards-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const folder of ['recipes', 'token_catalog', 'templates']) {
    cpSync(path.join(root, folder), path.join(cwd, folder), { recursive: true });
  }
  const file = (name) => path.join(cwd, name);
  const edit = (name, change) => {
    const data = JSON.parse(readFileSync(file(name), 'utf8'));
    change(data);
    writeFileSync(file(name), `${JSON.stringify(data, null, 2)}\n`);
  };
  const write = (name, text) => {
    mkdirSync(path.dirname(file(name)), { recursive: true });
    writeFileSync(file(name), text);
  };
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { encoding: 'utf8' });
  const fixture = { cwd, file, edit, write, git };
  fixture.commit = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'base'); };
  fixture.run = () => {
    const result = spawnSync(process.execPath, [checker, '--candidate', cwd, '--git-root', cwd, '--base', 'HEAD'], { encoding: 'utf8' });
    return { status: result.status, text: `${result.stdout}${result.stderr}` };
  };
  git('init', '-q');
  before(fixture);
  fixture.commit();
  return fixture;
}

const appOf = (data, entry) => entry.split('.').reduce((node, key) => node[key], data).$extensions['app.caelos'];

function refused(fixture, ...expected) {
  const { status, text } = fixture.run();
  assert.equal(status, 1, text);
  for (const pattern of expected) assert.match(text, pattern);
  assert.match(text, /The rules are in recipes\/README\.md/);
  assert.match(text, /Older recipes left: \d+/);
}

function passes(fixture) {
  const { status, text } = fixture.run();
  assert.equal(status, 0, text);
  assert.match(text, /Older recipes left: \d+/);
}

test('the repository as it is passes, and says how many older recipes are left', (t) => {
  passes(candidate(t));
});

test('a wrong card is refused', (t) => {
  const fixture = candidate(t);
  appendFileSync(fixture.file(card), 'colour: red\n');
  refused(fixture, /recipes\/controls\.shared\.button-answer\.yaml:\d+: .*colour: not a word in our list/);
});

// Each refusal says where, what is wrong, and what to do next.
const button = 'recipes/controls.shared.button.yaml';
for (const [name, from, to, ...expected] of [
  ['an empty value on a part', 'display: inline-flex', 'width:\n      display: inline-flex', /root\.width: empty\. Write a value or none/],
  ['a property that CSS does not have', 'gap: ', 'gapp: ', /root: gapp is not a CSS name\. Did you mean gap\? Use a property from recipes\/css-properties\.yaml/],
  ['a misspelled part', 'contains: [icon, label,', 'contains: [icon, lable,', /root: contains lable, which is not a part\. Each name under contains needs its own part/],
  ['a misspelled section', 'behavior:', 'behaviour:', /behaviour: not a word in our list\. Did you mean behavior\? .*A new word needs Daniel's yes/],
  ['a look that does not exist', 'layerStyles.cloud-rest ', 'layerStyles.cloud-rust ', /no recipe named primitives\.shared\.layerStyles\.cloud-rust\. Did you mean primitives\.shared\.layerStyles\.cloud-rest/],
  ['a platform that does not exist', 'platform: shared', 'platform: tablet', /platform: tablet is not a platform\. platform: write desktop, mobile or shared\. If you do not know which, ask Daniel/],
  ['a lifecycle that does not exist', /^lifecycle: \w+/m, 'lifecycle: banana', /lifecycle: banana is not one of draft, promoted/],
  ['no platform', 'platform: shared\n', '', /platform: missing\. Every card has all of its lines/],
]) {
  test(`${name} is refused with the next step`, (t) => {
    const fixture = candidate(t);
    rewrite(fixture, button, from, to);
    refused(fixture, ...expected);
    // The list of cards that are not built is not the mistake here.
    assert.doesNotMatch(fixture.run().text, /cards-not-built/);
  });
}

test('a value that the catalog does not have is refused, with the nearest one', (t) => {
  const fixture = candidate(t);
  rewrite(fixture, button, 'gap: "{base.space.px-8}"', 'gap: "{base.space.px-88}"');
  refused(fixture, /no value named base\.space\.px-88\. Did you mean base\.space\.px-\d+.*\? Link a value .*do not make one up/);
});

test('a half-written card gets the advice for a card, not for a shared piece', (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/controls.shared.thing.yaml', 'id: controls.shared.thing\ntier: 2\nexamples: none\n');
  refused(fixture, /isVariantOf, description, platform, lifecycle, slots, props, fixed: missing\. Every card/,
    /examples: none is not a map\. Write each example under a name/);
  assert.doesNotMatch(fixture.run().text, /pieces\.csv/);
});

test('YAML that cannot be read is refused with its line', (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/controls.shared.thing.yaml', 'id: controls.shared.thing\ntier: 2\nprops: [\n');
  refused(fixture, /controls\.shared\.thing\.yaml:\d+: not readable YAML at line \d+: /);
});

test('a card in JSON is refused', (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/controls.shared.thing.json', '{"id":"controls.shared.thing"}\n');
  refused(fixture, /recipes\/controls\.shared\.thing\.json:1: not part of the recipe format/);
});

test('a new card with a new id is found and checked with no code change', (t) => {
  const fixture = candidate(t);
  const text = readFileSync(fixture.file(card), 'utf8').replaceAll('controls.shared.button-answer', 'controls.shared.other-answer');
  fixture.write('recipes/controls.shared.other-answer.yaml', text);
  passes(fixture);
  fixture.write('recipes/controls.shared.other-answer.yaml', `${text}colour: red\n`);
  refused(fixture, /recipes\/controls\.shared\.other-answer\.yaml:\d+: /);
});

test('a new older-shape recipe field in the catalog is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').slots = { label: {} }; });
  refused(fixture, /token_catalog\/02-controls\.tokens\.json: controls\.shared\.chip .*slots/);
});

test('a recipe under a field name that no list knows is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').anatomy = { root: {} }; });
  refused(fixture, /controls\.shared\.chip .*anatomy/);
});

test('a recipe outside the usual place in the catalog is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { data.controls.shared.chip.$extensions.other = { slots: {} }; });
  refused(fixture, /controls\.shared\.chip .*\$extensions\.other/);
});

test('a new recipe entry is refused, also when the list is grown to hold it', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { data.controls.shared.newthing = { $extensions: { 'app.caelos': { lifecycle: 'draft', variants: {} } } }; });
  fixture.edit(list, (data) => { data.entries['controls.shared.newthing'] = { fields: ['variants'] }; });
  refused(fixture, /older-recipes\.json: controls\.shared\.newthing .*may only shrink/, /02-controls\.tokens\.json: controls\.shared\.newthing .*new/);
});

test('a changed older recipe is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.button').defaultVariants.added = 'yes'; });
  refused(fixture, /02-controls\.tokens\.json: controls\.shared\.button .*defaultVariants.*changed/);
});

test('status and plain values stay allowed', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => {
    Object.assign(appOf(data, 'controls.shared.button'), { status: 'canon', statusBefore: 'draft', evidence: 'seen' });
    appOf(data, 'controls.shared.chip').note = 'a note';
  });
  passes(fixture);
});

test('an older recipe can leave when its list line leaves with it', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { delete appOf(data, 'controls.shared.chip').shapeRadii; });
  refused(fixture, /older-recipes\.json: controls\.shared\.chip .*shapeRadii.*remove/);
  fixture.edit(list, (data) => {
    const entry = data.entries['controls.shared.chip'];
    entry.fields = entry.fields.filter((name) => name !== 'shapeRadii');
    if (!entry.fields.length) delete data.entries['controls.shared.chip'];
  });
  passes(fixture);
});

test('a missing list is refused', (t) => {
  const fixture = candidate(t);
  renameSync(fixture.file(list), fixture.file('token_catalog/moved.json'));
  refused(fixture, /older-recipes\.json/);
});

test('a card for an older recipe that builds a component is refused', (t) => {
  const fixture = candidate(t, { before: ({ cwd }) => giveOlderButton(cwd) });
  passes(fixture);
  fixture.edit(list, (data) => { delete data.entries['controls.shared.button'].card; });
  refused(fixture, /recipes\/controls\.shared\.button\.yaml:\d+: .*has both a card and an older recipe/);
});

const notBuilt = 'token_catalog/cards-not-built.json';
const waiting = (short, platform, reason = 'the phone defaults are not approved') => ({ card: `controls.shared.${short}`, platform, reason });
const listed = (...entries) => (fixture) => fixture.write(notBuilt, JSON.stringify(entries));

test('the first list of cards that are not built is accepted, and it may only shrink', (t) => {
  const fixture = candidate(t);
  listed(waiting('button', 'mobile'), waiting('button-menu-row', 'mobile'))(fixture);
  passes(fixture);

  const later = candidate(t, { before: listed(waiting('button', 'mobile'), waiting('button-menu-row', 'mobile')) });
  passes(later);
  listed(waiting('button', 'mobile', 'another reason'))(later);
  passes(later);
  // A list of the same length, with one card in the place of another.
  listed(waiting('button', 'mobile'), waiting('button-menu-row', 'desktop'))(later);
  refused(later, /cards-not-built\.json: controls\.shared\.button-menu-row on desktop was added; the list may only shrink/);
  listed(waiting('button', 'mobile'), waiting('button-menu-row', 'mobile'), waiting('button', 'desktop'))(later);
  refused(later, /cards-not-built\.json: controls\.shared\.button on desktop was added; the list may only shrink/);
  rmSync(later.file(notBuilt));
  passes(later);
});

test('the list of cards that are not built names real cards, each with a platform and a reason', (t) => {
  const fixture = candidate(t);
  listed(waiting('no-such-card', 'mobile'))(fixture);
  refused(fixture, /cards-not-built\.json: there is no card controls\.shared\.no-such-card for mobile; remove it/);
  listed(waiting('button-answer', 'mobile'))(fixture);
  refused(fixture, /cards-not-built\.json: there is no card controls\.shared\.button-answer for mobile; remove it/);
  for (const wrong of [{}, [waiting('button', 'shared')], [waiting('button', 'mobile', ' ')], [{ card: 'controls.shared.button', platform: 'mobile' }],
    [{ ...waiting('button', 'mobile'), variants: {} }], [waiting('button', 'mobile'), waiting('button', 'mobile', 'twice')]]) {
    fixture.write(notBuilt, JSON.stringify(wrong));
    refused(fixture, /cards-not-built\.json: expected a list of { "card", "platform", "reason" }/);
  }
});

test('a file in openeasel/ is refused', (t) => {
  const fixture = candidate(t);
  fixture.write('openeasel/button.json', '{}\n');
  refused(fixture, /openeasel\/button\.json: /);
});

test('a new template is refused, a changed one is not', (t) => {
  const fixture = candidate(t);
  appendFileSync(fixture.file('templates/button.mjs'), '// changed\n');
  passes(fixture);
  fixture.write('templates/card.mjs', 'export default {};\n');
  refused(fixture, /templates\/card\.mjs: a new template/);
});

test('a changed rule file needs an allowance that the base already holds', (t) => {
  const fixture = candidate(t);
  const rules = 'recipes/css-properties.yaml';
  appendFileSync(fixture.file(rules), '  - roundness\n');
  const sha256 = createHash('sha256').update(readFileSync(fixture.file(rules))).digest('hex');
  const allowance = { file: rules, sha256, words: 'Yes, add it.', date: '2026-12-25' };
  refused(fixture, /recipes\/css-properties\.yaml:1: .*changed/, new RegExp(sha256));

  fixture.write(allowances, `${JSON.stringify([allowance])}\n`);
  refused(fixture, /recipes\/css-properties\.yaml:1: /);

  const allowed = candidate(t, { before: (base) => base.write(allowances, `${JSON.stringify([allowance])}\n`) });
  appendFileSync(allowed.file(rules), '  - roundness\n');
  passes(allowed);
});

test('the shapes and the word list are rule files: a change of either needs an allowance that the base holds', (t) => {
  for (const rules of ['recipes/shapes.yaml', 'recipes/field-words.yaml']) {
    const fixture = candidate(t);
    appendFileSync(fixture.file(rules), '# one more line\n');
    refused(fixture, new RegExp(`${rules.replaceAll('.', '\\.')}:1: the rule file changed and the base does not allow it\\. Ask Daniel`));

    const sha256 = createHash('sha256').update(readFileSync(fixture.file(rules))).digest('hex');
    const allowed = candidate(t, allowing([{ file: rules, sha256, words: 'Yes.', date: '2026-12-28' }]));
    appendFileSync(allowed.file(rules), '# one more line\n');
    passes(allowed);
  }
});

test('an allowance with no words or date is refused', (t) => {
  const fixture = candidate(t);
  fixture.write(allowances, `${JSON.stringify([{ file: 'recipes/README.md', sha256: 'a'.repeat(64), words: ' ', date: 'today' }])}\n`);
  refused(fixture, /card-rules\.exceptions\.json: /);
});

test('a removed rule file is refused', (t) => {
  const fixture = candidate(t);
  renameSync(fixture.file('recipes/aria-names.yaml'), fixture.file('aria-names.yaml'));
  refused(fixture, /recipes\/aria-names\.yaml: /);
});

test('the scopes may arrive with their list of exceptions, and from then on they are a rule file and that list may only shrink', (t) => {
  const scopes = 'recipes/scopes.yaml';
  // The base has no scopes, and an allowed.yaml from before them.
  const arrives = candidate(t, {
    before: (base) => {
      renameSync(base.file(scopes), path.join(base.cwd, '.git/scopes-moved'));
      renameSync(base.file(allowed), path.join(base.cwd, '.git/allowed-moved'));
      base.write(allowed, readFileSync(path.join(base.cwd, '.git/allowed-moved'), 'utf8').replace(/\nscopes:\n[^]*?\n\n/, '\n'));
    },
  });
  for (const [moved, file] of [['.git/scopes-moved', scopes], ['.git/allowed-moved', allowed]]) renameSync(arrives.file(moved), arrives.file(file));
  passes(arrives);
  assert.match(arrives.run().text, /Values in a place that they are not made for: 5 \(recipes\/allowed\.yaml\)\./);

  const changed = candidate(t);
  appendFileSync(changed.file(scopes), '# one more line\n');
  refused(changed, /recipes\/scopes\.yaml:1: the rule file changed and the base does not allow it\. Ask Daniel/);

  const row = '  - card: controls.shared.button-answer\n    property: font-size\n    link: base.space.px-12\n    reason: because\n';
  const longer = candidate(t);
  rewrite(longer, allowed, '\nscopes:\n', `\nscopes:\n${row}`);
  rewrite(longer, card, 'font-size: "{base.type.size.px-13}"', 'font-size: "{base.space.px-12}"');
  refused(longer, /recipes\/allowed\.yaml:\d+: controls\.shared\.button-answer font-size -> base\.space\.px-12 was added to "scopes"; the list may only shrink/);
  const shorter = candidate(t, { before: (base) => rewrite(base, allowed, '\nscopes:\n', `\nscopes:\n${row}`) });
  rewrite(shorter, allowed, row, '');
  passes(shorter);
});

test('the list of values written by hand is empty, and it may not grow and never go away', (t) => {
  const none = '\nwritten-by-hand: []\n';
  const now = readFileSync(path.join(root, allowed), 'utf8');
  const before = now.replace(none, '\n');
  assert.notEqual(before, now);
  const arrives = candidate(t, { before: (base) => base.write(allowed, before) });
  arrives.write(allowed, now);
  passes(arrives);
  assert.match(arrives.run().text, /Values that are written by hand: 0 \(recipes\/allowed\.yaml\)\./);

  const gone = candidate(t);
  gone.write(allowed, before);
  refused(gone, /recipes\/allowed\.yaml:\d+: the list "written-by-hand" is missing; restore it/);

  const row = '  - card: controls.shared.button\n    line: "fixed anatomy root padding: 13px"\n    reason: because\n';
  const longer = candidate(t);
  rewrite(longer, allowed, none, `\nwritten-by-hand:\n${row}`);
  refused(longer, /recipes\/allowed\.yaml:\d+: controls\.shared\.button fixed anatomy root padding: 13px was added to "written-by-hand"; the list may only shrink/);

  // A second copy of an entry would allow the same line a second time.
  const twice = candidate(t, { before: (base) => rewrite(base, allowed, none, `\nwritten-by-hand:\n${row}`) });
  rewrite(twice, allowed, row, `${row}${row}`);
  refused(twice, /was added to "written-by-hand"; the list may only shrink/);
});

test('a value in a place that it is not made for is refused with the next step, and with a near value when there is one', (t) => {
  const words = 'font-size: "{base.type.size.px-13}"';
  const made = 'is made for the space between things, and font-size takes the size of text \\(base\\.type\\.size\\)';
  const last = 'Link the value that is made for this place\\. If none is right, do not bend another one: name the missing value to Daniel';
  for (const [from, to, expected] of [
    [words, 'font-size: "{base.space.px-12}"', `font-size: base\\.space\\.px-12 ${made}\\. base\\.type\\.size\\.px-12 has the same number\\. ${last}`],
    [words, 'font-size: "{base.space.px-24}"', `font-size: base\\.space\\.px-24 ${made}\\. The nearest number is base\\.type\\.size\\.px-28\\. ${last}`],
    // No number of the group is near 240px, and a strength is not a length.
    [words, 'font-size: "{base.size.px-240}"', `font-size: base\\.size\\.px-240 is made for a width or a height, and font-size takes the size of text \\(base\\.type\\.size\\)\\. ${last}`],
    [words, 'font-size: "{base.opacity.fraction-0-5}"', `takes the size of text \\(base\\.type\\.size\\)\\. ${last}`],
    ['border-radius: "{base.radius.px-10}"', 'border-radius: "{base.type.size.px-12}"', `takes a round corner \\(base\\.radius\\)\\. base\\.radius\\.md has the same number\\. ${last}`],
    ['gap: "{base.space.px-15}"', 'gap: "{base.space}"', 'gap: base\\.space is a group of values, and gap takes the space between things \\(base\\.space\\)\\. Link one value of a group'],
    ['height: auto', 'height: "color-mix(in srgb, {base.color.ready} {base.opacity.fraction-0-5}, transparent)"', 'height does not take color-mix\\(\\)\\. It takes a width or a height \\(base\\.size\\), the space between things \\(base\\.space\\) or a share of a size \\(base\\.ratio\\)\\. Write one of those'],
    ['height: auto', 'height: auto\n      rotate: "{base.angle.degrees-100}"', "rotate: recipes/scopes\\.yaml does not say which values rotate takes\\. Check that rotate is the right property\\. When it is, it needs a line in recipes/scopes\\.yaml, and that needs Daniel's yes"],
  ]) {
    const fixture = candidate(t);
    rewrite(fixture, card, from, to);
    refused(fixture, new RegExp(`recipes/controls\\.shared\\.button-answer\\.yaml:\\d+: controls\\.shared\\.button-answer: .*${expected}\\.\\n`));
  }
});

test('a value of a component that is wrong in the catalog has its own next step', () => {
  const values = new Map([['controls.shared.own', { t: 'dimension', v: { value: 13, unit: 'px' } }], ['base.type.size.px-13', { t: 'dimension', v: { value: 13, unit: 'px' } }]]);
  const step = (message) => nextStep(`a: font-size: controls.shared.own ${message}`, { catalog: { values } });
  assert.match(step('has a value of its own and no foundation, and font-size takes the size of text (base.type.size)'),
    /^\. base\.type\.size\.px-13 has the same number\. Link the value that is made for this place\./);
  assert.match(step('is a number in the catalog, and base.type.size.px-13, which it stands for, is a dimension'), /^\. Give both the same \$type in token_catalog\/$/);
});

test('a missing file of the format says what to do, also on a branch from before that file', (t) => {
  const fixture = candidate(t);
  renameSync(fixture.file('recipes/scopes.yaml'), fixture.file('scopes.yaml'));
  refused(fixture, /recipes\/scopes\.yaml: this file of the format is missing\. Restore it\. When you did not take it away, the branch is old: bring the branch up to date with main/);
});

test('a candidate from before the cards passes, unless it adds an older recipe', (t) => {
  const fixture = candidate(t, {
    before: (base) => {
      renameSync(base.file('recipes'), path.join(base.cwd, '.git/recipes-moved'));
      renameSync(base.file(list), path.join(base.cwd, '.git/list-moved'));
      renameSync(base.file(notBuilt), path.join(base.cwd, '.git/not-built-moved'));
    },
  });
  passes(fixture);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').slots = {}; });
  refused(fixture, /controls\.shared\.chip .*slots/);
});

const readme = 'recipes/README.md';
const primitives = 'token_catalog/01-primitives.tokens.json';
const words = 'recipes/words.yaml';
const allowed = 'recipes/allowed.yaml';
const rewrite = (fixture, name, from, to) => {
  const text = readFileSync(fixture.file(name), 'utf8');
  assert.ok(from instanceof RegExp ? from.test(text) : text.includes(from), `${name} holds ${from}`);
  writeFileSync(fixture.file(name), text.replace(from, to));
};
const allowing = (entries) => ({ before: (base) => base.write(allowances, `${JSON.stringify(entries)}\n`) });
const value = (extension) => ({ $type: 'number', $value: 0.5, $extensions: { 'app.caelos': extension } });

test('the review mark in the README never causes a refusal, any other change does', (t) => {
  const fixture = candidate(t);
  rewrite(fixture, readme, /^\*\*Daniel reviewed:\*\*.*$/m, '**Daniel reviewed:** yes, 2026-12-26 (read it all)');
  passes(fixture);
  rewrite(fixture, readme, 'A card links only to its own tier or lower.', 'A card links to any tier.');
  refused(fixture, /recipes\/README\.md:1: the rule file changed/);

  const second = candidate(t);
  appendFileSync(second.file(readme), '**Daniel reviewed:** yes. A card links to any tier.\n');
  refused(second, /recipes\/README\.md:1: the rule file changed/);
});

test('an allowed README change still passes after the review mark changes', (t) => {
  const changed = readFileSync(path.join(root, readme), 'utf8').replace(/^\*\*Daniel reviewed:\*\*.*$/m, '');
  const sha256 = createHash('sha256').update(`${changed}One more rule.\n`).digest('hex');
  const fixture = candidate(t, allowing([{ file: readme, sha256, words: 'Yes.', date: '2026-12-25' }]));
  appendFileSync(fixture.file(readme), 'One more rule.\n');
  rewrite(fixture, readme, /^\*\*Daniel reviewed:\*\*.*$/m, '**Daniel reviewed:** yes');
  passes(fixture);
});

// The value exactly as gap-repair writes it: the real plan, then the real landing.
function landedValue() {
  const project = 'sketch';
  const platform = 'mobile';
  const leaf = ($value, meta) => ({ $type: 'color', $value,
    $extensions: { 'app.caelos': { platform, status: 'canon', lifecycle: 'promoted', ...meta } } });
  const use = { part: 'label', purpose: 'selected label', state: 'selected', variant: 'compact', property: 'color' };
  const tiers = {
    '00-semantic.dark.tokens.json': { sys: { color: { ink: leaf('#123456', { tier: 0 }), light: leaf('#789abc', { tier: 0 }) } } },
    '01-primitives.tokens.json': { primitives: { mobile: { tab: {
      idle: leaf('{sys.color.light}', { tier: 1, ...use, purpose: 'idle label', state: 'idle' }) } } } },
  };
  const recipe = { name: '@example/design', entry: 'mobile', component: 'Tab', platform, selector: '.tab',
    version: '1.0.0', input: 'primitives.mobile.tab.selected', purpose: use.purpose };
  const draft = { version: 1, places: [{ occurrence: 'a', raw: '#123456', ...use }], gaps: [] };
  const request = { base: hash(tiers), draft, job: 'job-1', evidence: hash(draft),
    addition: { occurrence: 'a', value: '#123456', path: recipe.input, reference: '{sys.color.ink}',
      rationale: 'Restore documented selection.' } };
  const { scope, operation } = planRepair({ project, platform, recipe, tiers, dependency: hash('pin'), ...request });
  const landed = landToken(tiers, scope.change, { project, operation, draftedBy: request.job,
    draftedAt: new Date().toISOString(), owner: recipe.component, evidence: request.evidence, base: request.base,
    provisional: ['$value'], rationale: request.addition.rationale });
  return landed['01-primitives.tokens.json'].primitives.mobile.tab.selected;
}

test('a value that gap-repair lands is a value, not a recipe', (t) => {
  const landed = landedValue();
  const fields = Object.keys(landed.$extensions['app.caelos']);
  for (const field of ['siblings', 'dependencies', 'state', 'variant', 'condition']) assert.ok(fields.includes(field), field);
  const fixture = candidate(t);
  fixture.edit(primitives, (data) => { data.primitives.shared.landed = { one: landed }; });
  passes(fixture);
});

test('the fields of a landed value still count on a node without a value', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').variant = ['a']; });
  refused(fixture, /controls\.shared\.chip holds variant/);
});

test('a made-up word is refused unless the base allows it', (t) => {
  const row = '  fanciness: { where: prop name, source: me, status: "ours: I like it" }\n';
  const added = candidate(t);
  appendFileSync(added.file(words), row);
  refused(added, /recipes\/words\.yaml:\d+: "fanciness" is a word of our own/);

  const changed = candidate(t);
  rewrite(changed, words, '  id: { where: "top", source: "Tokens Studio; Adobe", status: "standard" }', '  id: { where: "top", source: "Tokens Studio; Adobe", status: "ours: mine now" }');
  refused(changed, /recipes\/words\.yaml:\d+: "id" is a word of our own/);

  const allowedByBase = candidate(t, allowing([{ word: 'fanciness', words: 'Yes, that word.', date: '2026-12-25' }]));
  appendFileSync(allowedByBase.file(words), row);
  passes(allowedByBase);

  const standard = candidate(t);
  appendFileSync(standard.file(words), '  fanciness: { where: prop name, source: ARIA, status: standard }\n');
  passes(standard);
});

test('the list of owed links may only shrink', (t) => {
  const extra = '  - card: controls.shared.button-answer\n    link: overlays.shared.alert.icon-gap\n    reason: because\n';
  const fixture = candidate(t);
  rewrite(fixture, allowed, 'owed:\n', `owed:\n${extra}`);
  refused(fixture, /recipes\/allowed\.yaml:\d+: controls\.shared\.button-answer .*overlays\.shared\.alert\.icon-gap.*may only shrink/);

  const smaller = candidate(t, { before: (base) => rewrite(base, allowed, 'owed:\n', `owed:\n${extra}`) });
  rewrite(smaller, allowed, extra, '');
  passes(smaller);
});

test('an older recipe inside a plain field is refused when it is new or changed', (t) => {
  for (const [field, content] of [['note', { slots: { a: 1 }, kind: 'button' }], ['rules', [{ deep: [{ states: { on: {} , off: { a: 1 } } }] }]]]) {
    const fixture = candidate(t);
    fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip')[field] = content; });
    refused(fixture, new RegExp(`02-controls\\.tokens\\.json: controls\\.shared\\.chip ${field}.*older-shape recipe`));
  }
  const onValue = candidate(t);
  onValue.edit(primitives, (data) => { data.primitives.shared.hidden = { one: value({ state: { slots: { a: 1 } } }) }; });
  refused(onValue, /primitives\.shared\.hidden\.one state\.slots/);

  const inDescription = candidate(t);
  inDescription.edit(controls, (data) => { data.controls.shared.chip.$description = { kind: 'button' }; });
  refused(inDescription, /controls\.shared\.chip \$description\.kind/);
});

test('a hidden recipe that the base already holds stays allowed until it changes', (t) => {
  const fixture = candidate(t, {
    before: (base) => base.edit(controls, (data) => { appOf(data, 'controls.shared.chip').note = { slots: { a: 1 } }; }),
  });
  passes(fixture);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').note.text = 'beside it'; });
  passes(fixture);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').note.slots.a = 2; });
  refused(fixture, /controls\.shared\.chip note\.slots/);
});

test('an older recipe in a JSON file with another name is refused', (t) => {
  for (const content of [{ x: { $extensions: { 'app.caelos': { kind: 'button', slots: { a: 1 } } } } },
    { x: { $extensions: { 'app.caelos': { anatomy: { root: 1 } } } } }, { recipe: { variants: { size: ['sm'] } } }]) {
    const fixture = candidate(t);
    fixture.write('token_catalog/more/extra-recipes.json', JSON.stringify(content));
    refused(fixture, /token_catalog\/more\/extra-recipes\.json: .*older-shape recipe/);
  }
});

test('the schema of the older recipes may change; it describes them and holds none', (t) => {
  const fixture = candidate(t);
  fixture.edit('token_catalog/recipe.schema.json', (schema) => {
    schema.properties = { ...schema.properties, kind: { type: 'string', description: 'changed' } };
    delete schema.properties.madeOf;
  });
  passes(fixture);
});

test('the version lock may hold new fingerprints', (t) => {
  const fixture = candidate(t);
  fixture.edit('token_catalog/versions.lock.json', (data) => {
    data.entries['controls.shared.new'] = { variants: { sm: hash('a') }, variantContentFingerprints: {} };
  });
  passes(fixture);
});

test('an unused catalog value says what to do next', (t) => {
  const fixture = candidate(t);
  fixture.edit(primitives, (data) => { data.primitives.shared.icon.spare = value({ lifecycle: 'draft' }); });
  refused(fixture, /primitives\.shared\.icon: the catalog value spare is not used\. Use it on a card, or name it in recipes\/allowed\.yaml with the reason/);
});

// The older checks tell an agent how to complete an older recipe, so the words of check:cards come first.
test('check:catalog runs check:cards before every other recipe check', () => {
  const { checks } = JSON.parse(readFileSync(path.join(root, 'scripts/catalog-checks.json'), 'utf8'));
  assert.equal(checks.find(({ npm }) => npm).npm, 'check:cards');
});
