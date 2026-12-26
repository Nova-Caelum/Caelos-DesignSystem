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
const panel = (look = GOOD, { id = ID, platform = 'shared' } = {}) => `id: ${id}
isVariantOf: none
description: A panel with a title.
tier: 4
platform: ${platform}
lifecycle: draft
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
function refused(files, ...expected) {
  const { status, text } = check(candidate(files));
  assert.equal(status, 1, text);
  assert.deepEqual(linesAbout(text), expected);
}

// ---------------------------------------------------------------- the whole catalog check

const NOT_CSS = `recipes/${ID}.yaml: root: color: any is not a value that CSS has. Write a value that CSS has for this property.`;
const BY_HAND = (line) => `recipes/${ID}.yaml: ${line} is written by hand. Link the catalog value that says the same. When there is none, name the missing value to Daniel.`;
const NEW = `recipes/${ID}.yaml: ${ID} is new to the design system, and it has no yes from Daniel. Ask him. Then add his answer to ${allowances}: ` +
  `{ "component": "${ID}", "words": "<what Daniel said>", "date": "YYYY-MM-DD" }.`;

for (const [name, files, ...expected] of [
  ['a new card with good values and a yes passes', { ...card(), ...yes() }],
  ['a value that CSS does not have is refused', { ...card('color: any'), ...yes() }, NOT_CSS],
  ['a design value written by hand is refused', { ...card('padding: 13px, opacity: 0.37'), ...yes() },
    BY_HAND('fixed anatomy root padding: 13px'), BY_HAND('fixed anatomy root opacity: 0.37')],
  ['a component that is new, without a yes, is refused', card(), NEW],
]) {
  test(`check:catalog, as GitHub runs it: ${name}`, () => {
    const { status, text } = said(spawnSync('npm', ['run', 'check:catalog', '--', '--candidate', candidate(files, ['.']), '--base', 'HEAD', '--git-root', base], {
      cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CAELOS_CHECK_ENGINE_SKIP: 'this test is about the cards' },
    }));
    assert.equal(status, expected.length ? 1 : 0, text);
    assert.deepEqual(linesAbout(text), expected);
  });
}

// ---------------------------------------------------------------- values that CSS does not have

test('each card is tested on each platform that it serves, and a value that is wrong on both is said once', () => {
  const [desktop, mobile] = ['patterns.desktop.TryDesk', 'patterns.mobile.TryPhone'];
  const files = Object.fromEntries([ID, desktop, mobile].map((id) => [`recipes/${id}.yaml`, panel(`color: ${id === ID ? 'any' : 'middle'}`, { id, platform: id.split('.')[1] })]));
  refused({ ...files, ...yes([ID, desktop, mobile].map((component) => ({ ...YES[0], component }))) },
    `recipes/${desktop}.yaml: root: color: middle is not a value that CSS has. Write a value that CSS has for this property.`,
    `recipes/${mobile}.yaml: root: color: middle is not a value that CSS has. Write a value that CSS has for this property.`, NOT_CSS);
});

test('a value cannot bring a second declaration with it', () => {
  refused({ ...card('color: "any; color: red"'), ...yes() }, NOT_CSS.replace('any', 'any; color: red'));
});

test('a catalog value counts with what it says in the tokens of the candidate', () => {
  refused({ ...card('width: "calc({sys.color.danger} + 100%)"'), ...yes() }, NOT_CSS.replace('color: any', 'width: calc({sys.color.danger} + 100%)'));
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
  assert.match(text, /cannot be read\. Run npm run check:cards/);
});

// ---------------------------------------------------------------- design values written by hand

const BUTTON = 'controls.shared.button';
const button = (change) => ({ [`recipes/${BUTTON}.yaml`]: change(readFileSync(path.join(root, 'recipes', `${BUTTON}.yaml`), 'utf8')) });

test('a card that was there keeps the lines that it had, and gains none', () => {
  assert.match(button((text) => text)[`recipes/${BUTTON}.yaml`], /border: 1px solid transparent/);
  assert.equal(check(candidate({})).status, 0);
  const byHand = (line) => `recipes/${BUTTON}.yaml: ${line} is written by hand. Link the catalog value that says the same. When there is none, name the missing value to Daniel.`;
  refused(button((text) => text.replace('border: 1px solid transparent', 'border: 2px solid transparent')), byHand('fixed anatomy root border: 2px solid transparent'));
  refused(button((text) => text.replace(/^( *)border: 1px solid transparent$/m, '$&\n$1margin: 3px')), byHand('fixed anatomy root margin: 3px'));
});

test('the same line a second time is a new line', () => {
  const again = (text) => text.replace(/^( *)(- \{ id: .*width: 15px.*\})$/m, (line, space, rule) => `${line}\n${space}${rule.replace(/id: [\w-]+/, 'id: again')}`);
  const text = button(again)[`recipes/${BUTTON}.yaml`];
  assert.equal(text.split('width: 15px').length, 3, 'the test wrote the rule twice');
  const { status, text: words } = check(candidate({ [`recipes/${BUTTON}.yaml`]: text }));
  assert.equal(status, 1, words);
  assert.ok(linesAbout(words).some((line) => line.includes('icon width: 15px is written by hand')), words);
});

// ---------------------------------------------------------------- a new component

test('a card for a component that the catalog has needs no yes', () => {
  const id = 'controls.shared.chip';
  const { status, text } = check(candidate({ [`recipes/${id}.yaml`]: panel(GOOD, { id }).replace('tier: 4', 'tier: 2') }));
  assert.equal(status, 0, text);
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

test('a candidate from before the cards has nothing to check', () => {
  const folder = candidate({}, ['token_catalog']);
  assert.deepEqual(check(folder), { status: 0, text: 'check:landing: there is no recipe card here.\n' });
});
