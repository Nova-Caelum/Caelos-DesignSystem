// A card that a person adds lands by the rules of a card that the engine drafts. As GitHub runs it: the checker of this
// checkout reads a candidate as plain files, beside a base commit.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { droppedValues } from '../atelier-engine/lib/css-kept.mjs';
import { openBrowser } from '../atelier-engine/lib/draft-check.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-landing.mjs');
const allowances = 'token_catalog/card-rules.exceptions.json';
const ID = 'patterns.shared.TryPanel';
const YES = [{ component: ID, words: 'new:patterns.shared.TryPanel', date: '2026-12-26' }];
const GOOD = 'color: "{sys.color.danger}", padding: "{base.space.px-8}"';
const panel = (look = GOOD, { id = ID, platform = 'shared', tier = 4, lifecycle = 'draft' } = {}) => `id: ${id}
isVariantOf: none
description: A panel with a title.
tier: ${tier}
platform: ${platform}
lifecycle: ${lifecycle}
slots:
  title: { part: title, accepts: [text], min: 1, max: 1 }
props: none
examples:
  default: { title: Usage }
fixed:
  anatomy:
    root: { contains: [title], display: grid, ${look} }
    title: { font-weight: "{base.type.weight.medium}" }
  accessibility: { role: region, aria-labelledby: title }
`;
const card = (...more) => ({ [`recipes/${ID}.yaml`]: panel(...more) });
const yes = (entries = YES) => ({ [allowances]: `${JSON.stringify(entries, null, 2)}\n` });

// The base: this checkout as one commit, because the commit hook runs the tests on a copy without Git.
let work;
let base;
before(() => {
  work = mkdtempSync(path.join(tmpdir(), 'check-landing-'));
  base = path.join(work, 'base');
  const left = new Set(['.git', 'node_modules', path.join(root, 'viewer/dist')]);
  cpSync(root, base, { recursive: true, filter: (from) => !left.has(path.basename(from)) && !left.has(path.resolve(from)) });
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'base']]) {
    execFileSync('git', ['-C', base, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null',
      '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args]);
  }
});
after(() => rmSync(work, { recursive: true, force: true }));

function candidate(files, folders = ['recipes', 'token_catalog', 'assets', 'src', 'generated']) {
  const folder = mkdtempSync(path.join(work, 'candidate-'));
  for (const name of folders) cpSync(path.join(base, name), path.join(folder, name), { recursive: true, filter: (from) => path.basename(from) !== '.git' });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), text);
  }
  return folder;
}
const said = ({ status, stdout, stderr }) => ({ status, text: `${stdout}${stderr}` });
const check = (folder, { env = {}, from = 'HEAD' } = {}) => said(spawnSync(process.execPath, [
  checker, '--candidate', folder, '--base', from, '--git-root', base], { encoding: 'utf8', env: { ...process.env, ...env } }));
const linesAbout = (text) => text.split('\n').filter((line) => line.startsWith('recipes/'));
function passes(files) {
  const { status, text } = check(candidate(files));
  assert.equal(status, 0, text);
}
function refused(files, ...expected) {
  const { status, text } = check(candidate(files));
  assert.equal(status, 1, text);
  assert.ok(linesAbout(text).length, text);
  assert.deepEqual(linesAbout(text), expected);
}

// ---------------------------------------------------------------- the whole catalog check

const NOT_CSS = `recipes/${ID}.yaml: root: color: any is not a value that CSS has. Write a value that CSS has for this property.`;
const BY_HAND = (line) => `recipes/${ID}.yaml: ${line} is written by hand. Link the catalog value that says the same. When there is none, name the missing value to Daniel.`;
// The line of the root part in the card of panel(), where a test writes its values.
const ROOT_LINE = panel().split('\n').findIndex((line) => line.startsWith('    root:')) + 1;
// A value typed on a card is named two times: by check:typed-values with its line, then by check:landing (BY_HAND).
const TYPED = (field, value, takes) => `recipes/${ID}.yaml:${ROOT_LINE}: fixed > anatomy > root > ${field}: ${value} is typed by hand. ${field} takes one link, one shape or ${takes}`;
const NEW = `recipes/${ID}.yaml: ${ID} is new to the design system, and it has no yes from Daniel. Ask him. Then add his answer to ${allowances}: ` +
  `{ "component": "${ID}", "words": "<what Daniel said>", "date": "YYYY-MM-DD" }.`;

const NO_UNIT = 'height: "{base.ratio.fraction-0-56}"';

for (const [name, files, ...expected] of [
  ['a new card with good values and a yes passes', { ...card(), ...yes() }],
  // The link fits height, so no check before check:landing refuses it. A number with no unit is not a height.
  ['a value that CSS does not have is refused', { ...card(NO_UNIT), ...yes() }, NOT_CSS.replace('color: any', 'height: {base.ratio.fraction-0-56}')],
  ['a design value written by hand is refused', { ...card('padding: 13px, opacity: 0.37'), ...yes() },
    TYPED('padding', '13px', 'no plain word'), TYPED('opacity', '0.37', 'no plain word'),
    BY_HAND('fixed anatomy root padding: 13px'), BY_HAND('fixed anatomy root opacity: 0.37')],
  ['a component that is new, without a yes, is refused', card(), NEW],
]) {
  test(`check:catalog, as GitHub runs it: ${name}`, () => {
    const folder = candidate(files, ['.']);
    // A card that passes comes with the component files that it builds; check:generated compares them.
    if (!expected.length) {
      execFileSync(process.execPath, [path.join(root, 'scripts/generate-components.mjs'), '--catalog', path.join(folder, 'token_catalog'),
        '--out', path.join(folder, 'generated/components')], { cwd: root, stdio: 'pipe' });
    }
    const { status, text } = said(spawnSync('npm', ['run', 'check:catalog', '--', '--candidate', folder, '--base', 'HEAD', '--git-root', base], {
      cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CAELOS_CHECK_ENGINE_SKIP: 'this test is about the cards' },
    }));
    assert.equal(status, expected.length ? 1 : 0, text);
    assert.deepEqual(linesAbout(text), expected);
  });
}

test('check:catalog, as GitHub runs it: a value typed into a recipe of the repository is named with its file and line', () => {
  const defaults = readFileSync(path.join(base, 'recipes/defaults.yaml'), 'utf8');
  const changed = defaults.replace('  margin: "{base.space.px-0}"\n', '  margin: 3px\n');
  const line = changed.split('\n').indexOf('  margin: 3px') + 1;
  assert.ok(line, 'the test changed nothing in recipes/defaults.yaml');
  const folder = candidate({ 'recipes/defaults.yaml': changed });
  const { status, text } = said(spawnSync('npm', ['run', 'check:catalog', '--', '--candidate', folder, '--base', 'HEAD', '--git-root', base], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CAELOS_CHECK_ENGINE_SKIP: 'this test is about the cards' },
  }));
  assert.equal(status, 1, text);
  // The defaults are a rule file, so the lock names the change first.
  const [locked, ...found] = linesAbout(text);
  assert.match(locked, /^recipes\/defaults\.yaml:1: the rule file changed and the base does not allow it\./);
  assert.deepEqual(found, [
    `recipes/defaults.yaml:${line}: spacing > margin: 3px is typed by hand. margin takes one link, one shape or no plain word`,
    BY_HAND('defaults spacing margin: 3px').replace(`${ID}.yaml`, 'defaults.yaml'),
  ]);
});

// ---------------------------------------------------------------- values that CSS does not have

test('each card is tested on each platform that it serves, and a value that is wrong on both is said once', () => {
  const [desktop, mobile] = ['patterns.shared.TryDesk', 'patterns.shared.TryPhone'];
  const files = Object.fromEntries([[ID, 'shared'], [desktop, 'desktop'], [mobile, 'mobile']]
    .map(([id, platform]) => [`recipes/${id}.yaml`, panel(`color: ${id === ID ? 'any' : 'middle'}`, { id, platform })]));
  refused({ ...files, ...yes([ID, desktop, mobile].map((component) => ({ ...YES[0], component }))) },
    `recipes/${desktop}.yaml: root: color: middle is not a value that CSS has. Write a value that CSS has for this property.`,
    NOT_CSS, `recipes/${mobile}.yaml: root: color: middle is not a value that CSS has. Write a value that CSS has for this property.`);
});

test('a value cannot bring a second declaration with it', () => {
  refused({ ...card('color: "any; color: red"'), ...yes() }, NOT_CSS.replace('any', 'any; color: red'));
});

test('a catalog value counts with what it says in the tokens of the candidate', () => {
  // A length times a length: the scopes allow both links, and only the numbers in the tokens show that it is no width.
  const width = 'width: calc({base.size.px-20} * {base.size.px-20})';
  refused({ ...card(width.replace(/: (.*)/, ': "$1"')), ...yes() }, NOT_CSS.replace('color: any', width));
});

test('nothing in the text of the tokens runs in the browser', async () => {
  const browser = await openBrowser();
  try {
    const text = "</style><script>CSSStyleSheet.prototype.insertRule = () => 0; Object.defineProperty(CSSStyleSheet.prototype, 'cssRules', " +
      '{ get: () => [{ style: { length: 1, setProperty() {} } }] });</script>';
    const css = '.caelos-desktop-try-panel {\n  color: any;\n}\n';
    const dropped = await droppedValues(browser, [{ card: { id: ID, fixed: { anatomy: { root: {} } } }, css }], text);
    assert.deepEqual(dropped, [{ card: ID, part: 'root', property: 'color', value: 'any' }]);
  } finally { await browser.close(); }
});

test('without a browser the check fails, and it says what to do', () => {
  const { status, text } = check(candidate({}), { env: { PLAYWRIGHT_BROWSERS_PATH: path.join(work, 'no-browsers') } });
  assert.equal(status, 1, text);
  assert.match(text, /^check:landing: no browser starts here, .* Run npx playwright install chromium, then run this check again\./m);
});

test('a card that cannot be written is refused, because its values cannot be tested', () => {
  const icon = '[\n      icon, title]';
  const text = panel().replace('[title]', icon).replace('    title: {', '    icon: { component: primitives.shared.icon, props: { glyph: Plus } }\n    title: {');
  const files = { [`recipes/${ID}.yaml`]: text, ...yes() };
  assert.equal(check(candidate(files)).status, 0, check(candidate(files)).text);
  const folder = candidate(files);
  for (const profile of ['default', 'comfortable']) renameSync(path.join(folder, `assets/icons/${profile}/Plus.svg`), path.join(folder, `${profile}.svg`));
  const { status, text: words } = check(folder);
  assert.equal(status, 1, words);
  assert.ok(linesAbout(words).some((line) => line.startsWith(`recipes/${ID}.yaml: it cannot be written for desktop, so its CSS values are not tested: `)), words);
});

test('a card that cannot be read is no pass', () => {
  const { status, text } = check(candidate({ ...card('gapp: 0'), ...yes() }));
  assert.equal(status, 1, text);
  assert.match(text, /Run npm run check:recipe-cards/);
  assert.match(text, /^recipes\/patterns\.shared\.TryPanel\.yaml:\d+: "gapp" is not a CSS name\./m);
});

// ---------------------------------------------------------------- design values written by hand

const BUTTON = 'controls.shared.button';
const button = (change) => ({ [`recipes/${BUTTON}.yaml`]: change(readFileSync(path.join(root, 'recipes', `${BUTTON}.yaml`), 'utf8')) });

const ALERT = 'overlays.shared.alert-permission';
const recipeText = (name) => readFileSync(path.join(root, 'recipes', name), 'utf8');
const listed = (id, line) => `  - card: ${id}\n    line: "${line}"\n    reason: because\n`;
const allowedWith = (...rows) => ({ 'recipes/allowed.yaml': recipeText('allowed.yaml').replace('\nwritten-by-hand: []\n', `\nwritten-by-hand:\n${rows.join('')}`) });
const byHandIn = (id, line) => BY_HAND(line).replace(ID, id);
const NOT_THERE = (id, line) => `recipes/allowed.yaml: "written-by-hand" names a line that ${id} does not have: ${line}. Take the entry out, or correct it.`;

test('a value written by hand is refused in a card that was there too, and only the list allows one', () => {
  passes({});
  // Where the check did not look before: the condition of a rule, and a sentence.
  const alert = (from, to) => ({ [`recipes/${ALERT}.yaml`]: recipeText(`${ALERT}.yaml`).replace(from, to) });
  refused(alert('max: "{base.size.px-384}"', 'max: 384px'), byHandIn(ALERT, 'fixed rules when container max: 384px'));
  refused(alert('place: "{base.space.px-10} above', 'place: "10px above'),
    byHandIn(ALERT, 'fixed needs-from-host place: 10px above the message box, as wide as it, at most {base.size.px-780}'));
  refused(button((text) => text.replace('gap: "{base.space.px-8}"', 'gap: 8px')), byHandIn(BUTTON, 'fixed anatomy root gap: 8px'));
});

test('the list allows one value on one line, once', () => {
  const line = 'fixed rules icon width: 13px';
  const rules = (...ids) => button((text) => text.replace('\n  rules:\n', `\n  rules:\n${ids.map((id) => `    - { id: ${id}, when: { size: md }, icon: { width: 13px } }\n`).join('')}`));
  passes({ ...rules('one'), ...allowedWith(listed(BUTTON, line)) });
  const other = line.replace('13px', '14px');
  refused({ ...rules('one'), ...allowedWith(listed(BUTTON, other)) }, byHandIn(BUTTON, line), NOT_THERE(BUTTON, other));
  refused({ ...rules('one', 'two'), ...allowedWith(listed(BUTTON, line)) }, byHandIn(BUTTON, line));
});

test('an entry of the list that no card needs has to go', () => {
  const line = 'fixed anatomy root padding: 13px';
  refused(allowedWith(listed(BUTTON, line)), NOT_THERE(BUTTON, line));
  refused(allowedWith(listed('controls.shared.nobody', line)), NOT_THERE('controls.shared.nobody', line));
});

test('a part called description is read like every other part', () => {
  const id = 'overlays.shared.alert-permission';
  const text = readFileSync(path.join(root, 'recipes', `${id}.yaml`), 'utf8').replace(/^( *)description: +# slot$/m, '$&\n$1  padding: 13px');
  refused({ [`recipes/${id}.yaml`]: text }, BY_HAND('fixed anatomy description padding: 13px').replace(ID, id));
});

// ---------------------------------------------------------------- a new component

test('a card for a component that the catalog has needs no yes', () => {
  const id = 'controls.shared.chip';
  passes({ [`recipes/${id}.yaml`]: panel(GOOD, { id, tier: 2 }) });
});

test('the yes is for one component, and it says what Daniel said and when', () => {
  refused({ ...card(), ...yes([{ ...YES[0], component: `${ID}Two` }]) }, NEW);
  for (const entry of [{ component: ID, words: ' ', date: '2026-12-26' }, { component: ID, words: 'yes' }, { component: ID, words: 'yes', date: 'today' }]) {
    const { status, text } = check(candidate({ ...card(), ...yes([entry]) }));
    assert.equal(status, 1, text);
    assert.match(text, /card-rules\.exceptions\.json: each entry needs "words"/);
  }
});

test('a component that only the candidate puts in the catalog is still new', () => {
  const file = 'token_catalog/04-patterns.tokens.json';
  const catalog = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
  catalog.patterns.shared.TryPanel = { $description: 'A panel.' };
  refused({ ...card(), [file]: `${JSON.stringify(catalog, null, 2)}\n` }, NEW);
});

// ---------------------------------------------------------------- the first lines of a card

test('a new card is a draft, and a card that was there can be promoted', () => {
  refused({ ...card(GOOD, { lifecycle: 'promoted' }), ...yes() },
    `recipes/${ID}.yaml: lifecycle is promoted, and it has to be draft. Write lifecycle: draft.`);
  passes({ ...card(), ...yes() });
  passes(button((text) => text.replace('lifecycle: draft', 'lifecycle: promoted')));
});

test('the tier of a new card is the one that its id says', () => {
  // The format check refuses it first, at the line of the tier.
  const { status, text } = check(candidate({ ...card(GOOD, { tier: 6 }), ...yes() }));
  assert.equal(status, 1, text);
  assert.match(text, /^recipes\/patterns\.shared\.TryPanel\.yaml:4: The id starts with "patterns", and the tier is 6\./m);
});

test('the id of a new card has three parts, and its family is in the design system', () => {
  const said = (id, wrong) => new RegExp(`^recipes/${id}\\.yaml: ${id} is no id for a new component: ${wrong}.*\\. Give it an id with three parts`);
  // An id whose first word is no tier is refused by the format check, before this rule is asked.
  const bare = check(candidate({ 'recipes/TryPanel.yaml': panel(GOOD, { id: 'TryPanel' }), ...yes([{ ...YES[0], component: 'TryPanel' }]) }));
  assert.equal(bare.status, 1, bare.text);
  assert.match(bare.text, /^recipes\/TryPanel\.yaml:4: The id starts with "TryPanel", and the tier is 4\./m);
  for (const [id, wrong] of [['patterns.web.TryPanel', 'there is no patterns\\.web in the design system; it has ']]) {
    const { status, text } = check(candidate({ [`recipes/${id}.yaml`]: panel(GOOD, { id }), ...yes([{ ...YES[0], component: id }]) }));
    assert.equal(status, 1, text);
    assert.equal(linesAbout(text).length, 1, text);
    assert.match(linesAbout(text)[0], said(id, wrong));
  }
});

test('each card has a platform, because a card without one is not tested', () => {
  // The reader refuses `undecided` (check:recipe-cards says to ask Daniel), so this check reads no such card.
  const unread = (files) => {
    const { status, text } = check(candidate(files));
    assert.equal(status, 1, text);
    assert.match(text, /Run npm run check:recipe-cards/);
  };
  unread({ ...card('color: any', { platform: 'undecided' }), ...yes() });
  // A card that the base has, and that no other card uses.
  const menu = 'overlays.shared.flow-item-menu';
  const text = readFileSync(path.join(root, 'recipes', `${menu}.yaml`), 'utf8');
  unread({ [`recipes/${menu}.yaml`]: text.replace('platform: mobile', 'platform: undecided') });
});

// ---------------------------------------------------------------- the shared looks

test('a shared look has no design value that is written by hand', () => {
  const recipe = (name) => readFileSync(path.join(root, 'recipes', name), 'utf8');
  const look = (file, change, ...lines) => {
    assert.notEqual(change(recipe(file)), recipe(file), file);
    return { [`recipes/${file}`]: change(recipe(file)), 'recipes/pieces.yaml': lines.reduce((text, [piece, line]) =>
      text.replace(`  ${piece}:\n`, `  ${piece}:\n    - ${line}\n`), recipe('pieces.yaml')) };
  };
  const glass = (value) => look('glass.yaml', (text) => text.replace('styles:\n', `styles:\n  padding: ${value}\n`), ['primitives.shared.glass', 'styles > padding']);
  const ink = (value) => look('layerStyles.yaml', (text) => text.replace('ink-rest:\n', `ink-rest:\n  padding: ${value}\n`), ['primitives.shared.layerStyles.ink-rest', 'look > padding']);
  const margin = (value) => look('defaults.yaml', (text) => text.replace('  margin: "{base.space.px-0}"\n', `  margin: ${value}\n`));
  const byHand = (file, line) => `recipes/${file}: ${line} is written by hand. Link the catalog value that says the same. When there is none, name the missing value to Daniel.`;
  refused(glass('13px'), byHand('glass.yaml', 'primitives.shared.glass styles padding: 13px'));
  refused(ink('13px'), byHand('layerStyles.yaml', 'primitives.shared.layerStyles.ink-rest look padding: 13px'));
  refused(margin('3px'), byHand('defaults.yaml', 'defaults spacing margin: 3px'));
  for (const change of [glass, ink, margin]) passes(change('"{base.space.px-8}"'));
});

test('a candidate from before the cards has nothing to check', () => {
  const folder = candidate({}, ['token_catalog']);
  assert.deepEqual(check(folder), { status: 0, text: 'check:landing: there is no recipe card here.\n' });
});
