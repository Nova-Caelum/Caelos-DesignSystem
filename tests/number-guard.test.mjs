// npm run check:numbers (atelier-engine/number-rule/guard.mjs): it refuses a number that did not come through the number rule.
// Each test has a small repository as the base, and a copy of its files as the candidate, as on GitHub. The numbers are made
// up here. The words in these tests are test text. Nobody said them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkNumbers } from '../atelier-engine/number-rule/guard.mjs';
import { cleanEnv, run } from './helpers/clone.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = (name) => path.join(root, 'atelier-engine/number-rule', name);
const FOUNDATION = 'token_catalog/00-foundations.tokens.json';
const LOG = 'token_catalog/new-values.json';
const CONTROLS = 'token_catalog/02-controls.tokens.json';
const ID = 'controls.shared.sample';
const CARD = `recipes/${ID}.yaml`;
const BOTH = 'recipes/controls.shared.both.yaml';
const LISTS = ['css-properties.yaml', 'shapes.yaml', 'scopes.yaml', 'field-words.yaml'].map((name) => `recipes/${name}`);
const WORDS = 'TEST TEXT, not a message';

const px = (value) => ({ value, unit: 'px' });
const made = ($value, platform = 'shared', status = 'canon') => (
  { $value, $extensions: { 'app.caelos': { status, lifecycle: status === 'canon' ? 'promoted' : 'draft', ...(platform && { platform }) } }, $description: 'why' });
const ink = (red) => ({ ...made({ colorSpace: 'srgb', components: [red, 0.2, 0.3], alpha: 1 }), $type: 'color' });
const foundation = () => ({ base: {
  color: { ink: ink(0.1) },
  size: { 'px-54': made(px(54)), 'px-200': made(px(200), 'desktop') },
  space: { 'px-0': made(px(0)), 'px-8': made(px(8)) },
  radius: { 'px-10': made(px(10)), 'px-44': made(px(44), 'mobile', 'draft') },
  opacity: { 'fraction-0-23': made(0.23) },
  type: { weight: { medium: made(500) }, family: { ui: made('Test Sans 3') }, tracking: { none: made(0) }, 'word-spacing': { none: made(0) }, size: { 'px-14': made(px(14)) } },
  motion: { easing: { out: made([0, 0, 0.58, 1]) }, duration: { 'ms-180': made({ value: 180, unit: 'ms' }) } },
  // The shapes name these groups, and no test types a number for them.
  border: { 'px-1': made(px(1)) }, blur: { 'px-4': made(px(4)) }, ratio: { 'fraction-0-5': made(0.5) },
  saturation: { 'factor-1-5': made(1.5) }, position: { 'fraction-0-4': made(0.4) }, angle: { 'degrees-90': made(90) },
} });
const controls = () => ({ controls: { shared: {
  field: { 'min-height': { $value: '{base.size.px-54}' }, corner: { $value: '{base.radius.px-44}' } },
} } });
const cardText = (id, platform, lines) => `id: ${id}\ntier: 2\nplatform: ${platform}\nlifecycle: draft\nfixed:\n  anatomy:\n    root:\n${lines.map((line) => `      ${line}\n`).join('')}`;

// A repository with one commit, and a candidate that is a plain folder with the same files. `log` is null for a base from before the log.
function project(t, { log = [], base = foundation() } = {}) {
  const top = mkdtempSync(path.join(realpathSync(tmpdir()), 'number-guard-'));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const [repo, candidate] = ['repo', 'candidate'].map((name) => path.join(top, name));
  const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
  const files = {
    ...Object.fromEntries(LISTS.map((file) => [file, readFileSync(path.join(root, file), 'utf8')])),
    'token_catalog/01-primitives.tokens.json': json({ primitives: { shared: { surface: { shadow: { soft: { $value: '{base.color.ink}' } } } } } }),
    [FOUNDATION]: json(base), [CONTROLS]: json(controls()), ...(log && { [LOG]: json(log) }),
    // Neither card is built, so the component build says nothing about them.
    'token_catalog/cards-not-built.json': json(['controls.shared.sample', 'controls.shared.both'].map((card) => ({ card, platform: 'desktop', reason: 'TEST' }))),
    [CARD]: cardText(ID, 'desktop', ['width: "{base.size.px-54}"']),
    // Links of today: a draft, and a size for the desktop only on a card for both.
    [BOTH]: cardText('controls.shared.both', 'shared', ['border-radius: "{base.radius.px-44}"', 'width: "{base.size.px-200}"']),
  };
  const put = (folder, file, text) => { mkdirSync(path.dirname(path.join(folder, file)), { recursive: true }); writeFileSync(path.join(folder, file), text); };
  for (const [file, text] of Object.entries(files)) put(repo, file, text);
  const git = (...args) => run('git', args, repo);
  git('init', '--quiet');
  const commit = () => { git('add', '--all'); git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--message', 'base'); };
  commit();
  const reset = () => { rmSync(candidate, { recursive: true, force: true }); cpSync(repo, candidate, { recursive: true, filter: (from) => path.basename(from) !== '.git' }); };
  reset();
  const text = (file) => readFileSync(path.join(candidate, file), 'utf8');
  const write = (file, data) => put(candidate, file, typeof data === 'string' ? data : json(data));
  const edit = (file, change) => { const data = JSON.parse(text(file)); write(file, change(data) ?? data); };
  const words = path.join(top, 'words.txt');
  writeFileSync(words, WORDS);
  const start = (name, args) => spawnSync(process.execPath, [script(name), ...args], { cwd: root, env: cleanEnv, encoding: 'utf8' });
  const guard = (...args) => start('guard.mjs', ['--base', 'HEAD', '--git-root', repo, '--candidate', candidate, ...args]);
  return {
    top, repo, candidate, text, write, edit, reset, guard, remove: (file) => rmSync(path.join(candidate, file)),
    card: (...lines) => write(CARD, cardText(ID, 'desktop', lines)),
    both: (...lines) => write(BOTH, cardText('controls.shared.both', 'shared', ['border-radius: "{base.radius.px-44}"', 'width: "{base.size.px-200}"', ...lines])),
    // What the candidate says becomes the base.
    land() { cpSync(candidate, repo, { recursive: true }); commit(); },
    numbers(...args) {
      const { status, stdout, stderr } = start('worker.mjs', ['--candidate', candidate, '--agent', 'tester', '--session', 'test-1', '--date', '2026-12-31', '--json', ...args]);
      assert.equal(status, 0, stdout + stderr);
      return JSON.parse(stdout);
    },
    approve(token, ...args) { return this.numbers('--approve', token, '--words-file', words, ...args); },
    words,
    check: () => checkNumbers({ base: 'HEAD', candidate, gitRoot: repo }),
    // One change of the foundation, by hand, and the lines that go with it.
    change(edited, ...lines) { reset(); edit(FOUNDATION, ({ base: tokens }) => { edited(tokens); }); edit(LOG, (old) => [...old, ...lines]); },
  };
}

const passes = (kit, message) => { const { refusals, waiting } = kit.check(); assert.deepEqual(refusals, [], message); return waiting; };
// `wanted` has a [code, file, token] for each refusal. Each one also has to point at the right line, and to say what to do.
function refuses(kit, wanted, message) {
  const { refusals } = kit.check();
  assert.deepEqual(refusals.map(({ code, file, token }) => [code, file, token]), wanted, `${message ?? ''}\n${refusals.map(({ say }) => say).join('\n')}`);
  for (const { file, line, token, say, next, ...rest } of refusals) {
    assert.deepEqual(Object.keys(rest), ['code']);
    if (file === FOUNDATION) assert.match(kit.text(file).split('\n')[line - 1], new RegExp(`"${token.split('.').at(-1)}"`), `${say} is on line ${line}`);
    for (const sentence of [say, next]) assert.match(sentence, /^(?!.*(?:undefined|NaN|\[object|\n)).{12,}\.$/);
  }
  return refusals;
}
const HAND = { date: '2026-12-31', platform: 'desktop', from: null, card: ID, agent: 'tester', session: 'test-1' };
const seventy = { ...HAND, decision: 'add', token: 'base.size.px-70', value: '70px', nearest: 'base.size.px-54', distance: 22.86, field: 'height', typed: '70px' };
const hundred = { ...HAND, decision: 'draft', token: 'base.size.px-100', value: '100px', nearest: 'base.size.px-54', distance: 46, field: 'height', typed: '100px' };
const yes = (token, value, more) => ({ ...HAND, decision: 'approve', token, value, nearest: null, distance: null, card: null, field: null, typed: null, words: WORDS, ...more });
const size = (number, platform = 'desktop', status = 'canon') => (base) => { base.size[`px-${number}`] = made(px(number), platform, status); };
const all = (...edits) => (base) => edits.forEach((edit) => edit(base));

// ---------------------------------------------------------------- the whole path, with the command that places the numbers

test('each decision of the command passes the guard, and what waits for Daniel is refused until his words are in the log', (t) => {
  const kit = project(t);
  const place = (...lines) => { kit.reset(); kit.card(...lines); return kit.numbers('--card', ID).numbers.map(({ decision }) => decision); };
  assert.deepEqual(passes(kit, 'the base itself'), ['base.radius.px-44']);

  assert.deepEqual(place('width: 55px'), ['link']);
  passes(kit);
  assert.deepEqual(place('width: 55px', 'height: 70px', 'min-width: 72px', 'opacity: 23%', 'line-height: 1rem'), ['link', 'add', 'link', 'link', 'stop']);
  passes(kit);

  assert.deepEqual(place('height: 70px', 'width: 900px'), ['add', 'draft']);
  const [draft] = refuses(kit, [['waiting-link', CARD, 'base.size.px-900']]);
  assert.equal(draft.line, 9);
  assert.match(draft.next, /npm run numbers -- --approve base\.size\.px-900 --words-file/);
  assert.deepEqual(kit.check().waiting, ['base.size.px-900', 'base.radius.px-44']);
  kit.approve('base.size.px-900');
  assert.deepEqual(passes(kit), ['base.radius.px-44']);

  // The draft is for the phone, so his yes for the phone alone is not enough for this card.
  assert.deepEqual(place('border-radius: 44px'), ['wait']);
  const waits = refuses(kit, [['waiting-link', CARD, 'base.radius.px-44'], ['wrong-platform', CARD, 'base.radius.px-44']]);
  for (const { next } of waits) assert.match(next, /--approve base\.radius\.px-44 --platform shared --words-file/);
  kit.approve('base.radius.px-44');
  refuses(kit, [['wrong-platform', CARD, 'base.radius.px-44']]);
  kit.approve('base.radius.px-44', '--platform', 'shared');
  passes(kit);

  kit.reset();
  kit.both('height: 199px');
  assert.deepEqual(kit.numbers('--card', 'controls.shared.both').numbers.map(({ decision }) => decision), ['open']);
  const [opened] = refuses(kit, [['not-signed', FOUNDATION, 'base.size.px-200']]);
  assert.match(opened.next, /--approve base\.size\.px-200 --words-file/);
  assert.deepEqual(kit.check().waiting, ['base.size.px-200', 'base.radius.px-44']);
  kit.approve('base.size.px-200');
  passes(kit);

  // One number that he wants exactly.
  kit.reset();
  kit.card('width: 55px', 'height: 70px');
  kit.numbers('--card', ID, '--line', '8', '--words-file', kit.words);
  passes(kit);
  kit.numbers('--card', ID);
  passes(kit);
});

test('a card for the phone opens a token of the desktop, and a new token is opened in the same change', (t) => {
  const kit = project(t);
  const phone = (...lines) => kit.write(CARD, cardText(ID, 'mobile', lines));
  phone('width: 200px');
  assert.deepEqual(kit.numbers('--card', ID).numbers.map(({ decision, from }) => [decision, from]), [['open', 'desktop']]);
  refuses(kit, [['not-signed', FOUNDATION, 'base.size.px-200'], ['waiting-link', CARD, 'base.size.px-200']]);
  kit.approve('base.size.px-200');
  passes(kit);
  kit.reset();
  phone('width: 200px');
  kit.numbers('--card', ID, '--line', '8', '--words-file', kit.words);
  passes(kit, 'his words on the card open the token');

  kit.reset();
  kit.card('height: 70px');
  kit.numbers('--card', ID);
  kit.both('height: 71px');
  assert.deepEqual(kit.numbers('--card', 'controls.shared.both').numbers.map(({ decision, token }) => [decision, token]), [['open', 'base.size.px-70']]);
  refuses(kit, [['not-signed', FOUNDATION, 'base.size.px-70'], ['waiting-link', BOTH, 'base.size.px-70'], ['waiting-link', CARD, 'base.size.px-70']]);
  kit.both('height: 72px');
  assert.deepEqual(kit.numbers('--card', 'controls.shared.both').numbers.map(({ decision }) => decision), ['open'], 'it still waits, so it is opened again');
  kit.approve('base.size.px-70');
  passes(kit);
});

// ---------------------------------------------------------------- a change by hand

test('no-log-line: a new number needs a line in the log', (t) => {
  const kit = project(t);
  kit.change(size(70));
  const [{ line, say, next }] = refuses(kit, [['no-log-line', FOUNDATION, 'base.size.px-70']]);
  assert.match(kit.text(FOUNDATION).split('\n')[line - 1], /"px-70"/);
  assert.match(say, /base\.size\.px-70 \(70px\) is new/);
  assert.match(next, /npm run numbers -- --card <id>/);
  kit.change(size(70), seventy);
  passes(kit);
  // An older line about the same name does not count: this change needs its own.
  kit.land();
  kit.change(({ size: sizes }) => { sizes['px-70'].$value.value = 71; });
  refuses(kit, [['no-log-line', FOUNDATION, 'base.size.px-70']]);
});

test('a changed value, unit, platform and status of an old token, one by one', (t) => {
  const kit = project(t);
  const token = 'base.size.px-200';
  const info = (more) => ({ size: sizes }) => { Object.assign(sizes['px-200'].$extensions['app.caelos'], more); };
  for (const [name, edited, value, platform, says] of [
    ['value', ({ size: sizes }) => { sizes['px-200'].$value.value = 210; }, '210px', 'desktop', /200px.*210px/],
    ['unit', ({ size: sizes }) => { sizes['px-200'].$value.unit = 'rem'; }, '200rem', 'desktop', /200px.*200rem/],
    ['platform', info({ platform: 'shared' }), '200px', 'shared', /desktop.*both platforms/],
  ]) {
    kit.change(edited);
    assert.match(refuses(kit, [['no-log-line', FOUNDATION, token]], name)[0].say, says);
    kit.change(edited, { ...seventy, token, value, platform, typed: value });
    assert.ok(kit.check().refusals.some(({ code, file }) => code === 'not-signed' && file === FOUNDATION), name);
    kit.change(edited, yes(token, value, { platform }));
    passes(kit, name);
  }
  // Nobody can take his yes away without him, and a line with his words says that the token is approved.
  for (const status of [{ status: 'draft' }, { lifecycle: 'draft' }]) {
    kit.change(info(status));
    assert.match(refuses(kit, [['no-log-line', FOUNDATION, token]])[0].say, /approved.*draft/);
    kit.change(info(status), yes(token, '200px'));
    refuses(kit, [['log-differs', LOG, token]]);
  }
  // A draft that becomes approved.
  const draft = 'base.radius.px-44';
  const approved = ({ radius }) => { Object.assign(radius['px-44'].$extensions['app.caelos'], { status: 'canon', lifecycle: 'promoted' }); };
  kit.change(approved);
  assert.match(refuses(kit, [['no-log-line', FOUNDATION, draft]])[0].say, /draft.*approved/);
  kit.change(approved, yes(draft, '44px', { platform: 'mobile' }));
  passes(kit);
  // The build reads the two fields apart: it takes a token with no status and lifecycle promoted as approved.
  for (const more of [{ status: 'canon' }, { lifecycle: 'promoted' }, { status: undefined, lifecycle: 'promoted' }, { status: undefined }]) {
    kit.change(({ radius }) => { Object.assign(radius['px-44'].$extensions['app.caelos'], more); });
    assert.match(refuses(kit, [['no-log-line', FOUNDATION, draft]], JSON.stringify(more))[0].say, /was a draft and is .*(status|lifecycle)/);
  }
  // A platform on the group is the platform of each token that does not say its own.
  const group = (platform) => (base) => { base.space.$extensions = { 'app.caelos': { platform } }; delete base.space['px-8'].$extensions['app.caelos'].platform; };
  kit.change(group('shared'));
  passes(kit);
  kit.change(group('mobile'));
  refuses(kit, [['no-log-line', FOUNDATION, 'base.space.px-8']]);
});

test('log-differs: a new line says what the catalog says, and what the rule finds', (t) => {
  const kit = project(t);
  const differs = [['log-differs', LOG, 'base.size.px-70']];
  const cases = {
    'another value': { value: '71px' }, 'another platform': { platform: 'shared' },
    'another number on the card': { typed: '71px' }, 'another nearest token': { nearest: 'base.size.px-200' }, 'another distance': { distance: 12.5 },
    'no nearest token': { nearest: null, distance: null }, 'a draft that the rule adds': { decision: 'draft' },
    'a place that takes no number': { field: 'color' },
  };
  for (const [name, more] of Object.entries(cases)) {
    kit.change(size(70, 'desktop', more.decision && 'draft'), { ...seventy, ...more });
    const [{ line, say }] = refuses(kit, differs, name);
    assert.match(kit.text(LOG).split('\n')[line - 1], /^ {2}\{$/);
    assert.match(say, /Entry 1 of the log/);
  }
  kit.change(size(70), { ...seventy, field: 'gap' });
  refuses(kit, [['too-far', FOUNDATION, 'base.size.px-70'], ...differs], 'in another place it is far from every token');
  // The line says add, and somebody made the token a draft, or it has no platform.
  kit.change(size(70, 'desktop', 'draft'), seventy);
  refuses(kit, differs);
  kit.change(size(70, null), seventy);
  refuses(kit, differs);
  // Each line about a token counts, also one that a later line follows.
  kit.change(size(70), { ...seventy, value: '71px' }, yes('base.size.px-70', '70px'));
  refuses(kit, differs);
  kit.change(size(70), yes('base.size.px-70', '71px'));
  refuses(kit, differs);
  kit.change(size(70), seventy, seventy);
  refuses(kit, differs, 'a token is added one time');
  // His words on one card: the nearest token is measured too.
  const exact = { decision: 'approve', token: 'base.size.px-55', value: '55px', typed: '55px', words: WORDS };
  kit.change(size(55), { ...seventy, ...exact, distance: 1.82 });
  passes(kit);
  kit.change(size(55), { ...seventy, ...exact, distance: 1.5 });
  refuses(kit, [['log-differs', LOG, 'base.size.px-55']]);
  // An old token was for the desktop, not for the phone.
  kit.change(size(200, 'shared'), yes('base.size.px-200', '200px', { platform: 'shared', from: 'mobile' }));
  refuses(kit, [['log-differs', LOG, 'base.size.px-200']]);
  kit.change(size(200, 'shared'), yes('base.size.px-200', '200px', { platform: 'shared', from: 'desktop' }));
  passes(kit);
});

test('near-token: a new token without his words, where the card has to use the one that is there', (t) => {
  const kit = project(t);
  const near = (number, more) => ({ ...seventy, token: `base.size.px-${number}`, value: `${number}px`, typed: `${number}px`, ...more });
  // Ten percent is near, and a little more is not.
  const [{ say, next }] = (kit.change(size(60), near(60, { nearest: 'base.size.px-54', distance: 10 })), refuses(kit, [['near-token', FOUNDATION, 'base.size.px-60']]));
  assert.match(say, /60px.*10% from base\.size\.px-54/);
  assert.match(next, /base\.size\.px-54/);
  kit.change(size(61), near(61, { nearest: 'base.size.px-54', distance: 11.48 }));
  passes(kit);
  kit.change(size(60), near(60, { nearest: 'base.size.px-54', distance: 10 }), yes('base.size.px-60', '60px'));
  passes(kit, 'with his words');
  kit.change(size(60), yes('base.size.px-60', '60px'));
  passes(kit, 'with his words alone');
  kit.change(size(60), near(60, { typed: '55px', nearest: 'base.size.px-54', distance: 1.82 }), yes('base.size.px-60', '60px'));
  refuses(kit, [['log-differs', LOG, 'base.size.px-60']], 'with his words, the line still says what was on the card');
  // A draft is no way around it either.
  kit.change(size(60, 'desktop', 'draft'), near(60, { decision: 'draft', nearest: 'base.size.px-54', distance: 10 }));
  refuses(kit, [['near-token', FOUNDATION, 'base.size.px-60']]);
  // Near a token that has to be opened, near a draft, and near a token with no platform.
  kit.change(size(201, 'shared'), near(201, { platform: 'shared', nearest: 'base.size.px-200', distance: 0.5 }));
  refuses(kit, [['near-token', FOUNDATION, 'base.size.px-201']]);
  kit.change(({ radius }) => { radius['px-45'] = made(px(45), 'mobile'); }, { ...seventy, token: 'base.radius.px-45', value: '45px', typed: '45px', field: 'border-radius', platform: 'mobile', nearest: 'base.radius.px-44', distance: 2.22 });
  refuses(kit, [['near-token', FOUNDATION, 'base.radius.px-45']]);
  const base = foundation();
  delete base.base.size['px-54'].$extensions['app.caelos'].platform;
  const blank = project(t, { base });
  blank.change(size(55), near(55, { nearest: 'base.size.px-54', distance: 1.82 }));
  refuses(blank, [['near-token', FOUNDATION, 'base.size.px-55']]);
});

test('too-far: an approved new token without his words, where he signs first', (t) => {
  const kit = project(t);
  const far = [['too-far', FOUNDATION, 'base.size.px-100']];
  kit.change(size(100), { ...hundred, decision: 'add' });
  const [{ say, next }] = refuses(kit, far);
  assert.match(say, /100px.*46% from base\.size\.px-54/);
  assert.match(next, /--approve base\.size\.px-100 --words-file/);
  kit.change(size(100, 'desktop', 'draft'), hundred);
  assert.deepEqual(passes(kit, 'a draft can land by itself'), ['base.size.px-100', 'base.radius.px-44']);
  // Somebody makes the draft approved by hand.
  kit.change(size(100), hundred);
  refuses(kit, [...far, ['log-differs', LOG, 'base.size.px-100']]);
  kit.change(size(100), hundred, yes('base.size.px-100', '100px'));
  passes(kit);
  // Twenty-five percent is the last one that the rule adds.
  kit.change(size(72), { ...seventy, token: 'base.size.px-72', value: '72px', typed: '72px', distance: 25 });
  passes(kit);
  kit.change(size(73), { ...seventy, token: 'base.size.px-73', value: '73px', typed: '73px', distance: 26.03 });
  refuses(kit, [['too-far', FOUNDATION, 'base.size.px-73']]);
  // The first token of its kind has nothing to be measured from.
  const first = project(t, { base: { base: { color: { ink: ink(0.1) } } } });
  first.change((base) => { base.radius = { 'px-9': made(px(9), 'desktop') }; }, { ...seventy, token: 'base.radius.px-9', value: '9px', typed: '9px', field: 'border-radius', nearest: null, distance: null });
  refuses(first, [['too-far', FOUNDATION, 'base.radius.px-9']]);
});

test('a value of a group with words for names needs his words', (t) => {
  const kit = project(t);
  const bold = ({ type }) => { type.weight.bold = made(700, 'desktop'); };
  const line = { ...seventy, token: 'base.type.weight.bold', value: '700', typed: '700', field: 'font-weight', nearest: null, distance: null };
  kit.change(bold, line);
  refuses(kit, [['log-differs', LOG, 'base.type.weight.bold']]);
  kit.change(bold, yes('base.type.weight.bold', '700'));
  passes(kit);
});

test('not-signed: an old token changes only with his words, also after it was opened again', (t) => {
  const kit = project(t);
  const open = { ...HAND, decision: 'open', token: 'base.size.px-200', value: '200px', platform: 'shared', from: 'desktop', nearest: 'base.size.px-200', distance: 0.5, field: 'width', typed: '199px' };
  const wanted = [['not-signed', FOUNDATION, 'base.size.px-200']];
  kit.change(size(200, 'shared'), open);
  refuses(kit, wanted);
  kit.change(size(200, 'shared'), open, yes('base.size.px-200', '200px', { platform: 'shared' }));
  passes(kit);
  kit.change(size(200, 'shared'), yes('base.size.px-200', '200px'), open);
  refuses(kit, wanted, 'his words were about the desktop');
  kit.change(size(200, 'shared'), { ...open, distance: 3 }, yes('base.size.px-200', '200px', { platform: 'shared' }));
  refuses(kit, [['log-differs', LOG, 'base.size.px-200']]);
  kit.change(size(200, 'shared'), { ...open, from: 'mobile' }, yes('base.size.px-200', '200px', { platform: 'shared' }));
  refuses(kit, [['log-differs', LOG, 'base.size.px-200']]);
});

test('two new tokens are judged one after the other, in the order of the log', (t) => {
  const kit = project(t);
  const line = (number, distance, more) => ({ ...seventy, token: `base.size.px-${number}`, value: `${number}px`, typed: `${number}px`, distance, ...more });
  // 72 is near 70, which came just before it.
  kit.change(all(size(70), size(72)), seventy, line(72, 2.78, { nearest: 'base.size.px-70' }));
  refuses(kit, [['near-token', FOUNDATION, 'base.size.px-72']]);
  // Two that are far enough from each other are both measured from 54, in each order.
  for (const lines of [[line(62, 12.9), seventy], [seventy, line(62, 12.9)]]) {
    kit.change(all(size(62), size(70)), ...lines);
    passes(kit);
  }
  // 101 is 10.89% from 112, and 112 is 9.82% from 101, so only one order is right.
  const small = project(t, { base: { base: { size: { 'px-90': made(px(90)) } } } });
  const far = (number, distance) => line(number, distance, { nearest: 'base.size.px-90' });
  const [first, second] = [far(112, 19.64), far(101, 10.89)];
  small.change(all(size(101), size(112)), first, second);
  passes(small);
  small.change(all(size(101), size(112)), second, first);
  refuses(small, [['near-token', FOUNDATION, 'base.size.px-112'], ['log-differs', LOG, 'base.size.px-112']]);
  // Small steps do not go past the 25%: nothing is measured from 70 before his words.
  const steps = [seventy, line(90, 22.22, { nearest: 'base.size.px-70' })];
  kit.change(all(size(70), size(90)), ...steps);
  refuses(kit, [['too-far', FOUNDATION, 'base.size.px-90'], ['log-differs', LOG, 'base.size.px-90']]);
  kit.change(all(size(70), size(90)), steps[0], yes('base.size.px-70', '70px'), steps[1]);
  passes(kit);
  kit.change(all(size(70), size(90)), ...steps, yes('base.size.px-70', '70px'));
  assert.ok(kit.check().refusals.some(({ code }) => code === 'too-far'), 'his words came after it');
});

test('a removed, a renamed and a moved token', (t) => {
  const kit = project(t);
  kit.change((base) => { delete base.size['px-54']; });
  passes(kit, 'a removal adds no number');
  const renamed = (base) => { base.size.medium = base.size['px-54']; delete base.size['px-54']; };
  kit.change(renamed);
  refuses(kit, [['no-log-line', FOUNDATION, 'base.size.medium']]);
  kit.change(renamed, { ...seventy, token: 'base.size.medium', value: '54px', typed: '54px', platform: 'shared', distance: 0 });
  assert.match(refuses(kit, [['near-token', FOUNDATION, 'base.size.medium']])[0].say, /base\.size\.px-54/, 'measured from the token that this change takes out');
  kit.change(renamed, yes('base.size.medium', '54px', { platform: 'shared' }));
  passes(kit);
  kit.change((base) => { base.space['px-54'] = base.size['px-54']; delete base.size['px-54']; });
  refuses(kit, [['no-log-line', FOUNDATION, 'base.space.px-54']]);
  kit.change((base) => { delete base.size['px-54']; }, { ...seventy, token: 'base.size.px-54' });
  refuses(kit, [['bad-line', LOG, 'base.size.px-54']]);
  kit.change((base) => { base.size['px-54'] = { wide: made(px(70), 'desktop') }; }, yes('base.size.px-54.wide', '70px'));
  passes(kit, 'the old token is a group now');
  // A name that the rule does not give.
  kit.change((base) => { base.size.wide = made(px(70), 'desktop'); }, { ...seventy, token: 'base.size.wide' });
  refuses(kit, [['log-differs', LOG, 'base.size.wide']]);
});

test('a number that is written as text, or inside another token, is a number too', (t) => {
  const kit = project(t);
  for (const [name, token, edited] of [
    ['text', 'base.size.px-70', ({ size: sizes }) => { sizes['px-70'] = made('70px', 'desktop'); }],
    ['text with a unit beside it', 'base.size.px-70', ({ size: sizes }) => { sizes['px-70'] = made({ value: '70', unit: 'px' }, 'desktop'); }],
    ['a sum', 'base.size.px-70', ({ size: sizes }) => { sizes['px-70'] = made('{base.size.px-54} * 1.3', 'desktop'); }],
    ['an old token', 'base.size.px-54', ({ size: sizes }) => { sizes['px-54'].$value.value = '70'; }],
    ['a link', 'base.size.px-70', ({ size: sizes }) => { sizes['px-70'] = made('{base.space.px-8}'); }],
    ['an old token that is a link now', 'base.size.px-54', ({ size: sizes }) => { sizes['px-54'].$value = '{base.size.px-200}'; }],
    ['inside a token', 'base.size.px-54.px-70', ({ size: sizes }) => { sizes['px-54']['px-70'] = made(px(70), 'desktop'); }],
    ['inside a colour', 'base.color.ink.px-70', ({ color }) => { color.ink['px-70'] = made(px(70), 'desktop'); }],
    ['text in a group that is new', 'base.width.wide', (base) => { base.width = { wide: { ...made('calc(1px * 70)', 'desktop'), $type: 'dimension' } }; }],
    // The two names are one name for a link, and the last one in the file counts.
    ['a key with a point in it', 'base.size.px-54', (base) => { const { size: sizes } = base; delete base.size; Object.assign(base, { 'size.px-54': made(px(70)), size: sizes }); }],
  ]) {
    kit.change(edited);
    refuses(kit, [['no-log-line', FOUNDATION, token]], name);
    kit.change(edited, yes(token, '70px'));
    refuses(kit, [['log-differs', LOG, token]], name);
  }
});

// ---------------------------------------------------------------- the log

test('log-changed: an old line that is changed, moved or gone, and a log that is gone', (t) => {
  const old = [yes('base.size.px-54', '54px', { platform: 'shared' }), yes('base.space.px-8', '8px', { platform: 'shared' })];
  const kit = project(t, { log: old });
  passes(kit);
  for (const [name, lines, at] of [
    ['changed', [old[0], { ...old[1], words: 'TEST TEXT, another one' }], 2], ['moved', [old[1], old[0]], 1], ['gone', [old[0]], 2],
    ['the first one is gone', [old[1]], 1], ['a new line before the old ones', [yes('base.size.px-200', '200px'), ...old], 1], ['all gone', [], 1],
  ]) {
    kit.write(LOG, lines);
    const [{ line }] = refuses(kit, [['log-changed', LOG, null]], name);
    if (lines.length >= at) assert.equal(line, [2, 18][at - 1], name);
  }
  kit.remove(LOG);
  refuses(kit, [['log-changed', LOG, null]]);
  kit.write(LOG, JSON.stringify([...old, yes('base.size.px-200', '200px')]));
  passes(kit, 'the same lines in another layout, and one more');
  const empty = project(t);
  empty.remove(LOG);
  refuses(empty, [['log-changed', LOG, null]]);
});

test('a base from before the log counts as an empty log', (t) => {
  const kit = project(t, { log: null });
  passes(kit);
  kit.edit(FOUNDATION, ({ base }) => { size(70)(base); });
  refuses(kit, [['no-log-line', FOUNDATION, 'base.size.px-70']]);
  kit.write(LOG, [seventy]);
  passes(kit);
});

test('bad-line: a missing or a wrong field, or a token that this change does not touch', (t) => {
  const kit = project(t);
  const { agent, ...noAgent } = seventy;
  const signed = yes('base.size.px-70', '70px');
  const { words, ...noWords } = signed;
  for (const [name, line, says] of [
    ['a missing field', noAgent, /"agent"/], ['a field that no line has', { ...seventy, why: 'TEST' }, /"why"/],
    ['another decision', { ...seventy, decision: 'canon' }, /"decision"/], ['no date', { ...seventy, date: '2026-02-30' }, /"date"/],
    ['a date after today', { ...seventy, date: '2999-01-01' }, /after today/], ['another platform', { ...seventy, platform: 'tablet' }, /"platform"/],
    ['an old platform on a new token', { ...seventy, from: 'mobile' }, /"from"/], ['an opened token with no old platform', { ...seventy, decision: 'open', platform: 'shared' }, /"from"/],
    ['an empty session', { ...seventy, session: ' ' }, /"session"/], ['a number that is no text', { ...seventy, typed: 70 }, /"typed"/],
    ['no field', { ...seventy, field: null }, /"field"/], ['a distance as text', { ...seventy, distance: '22.86' }, /"distance"/], ['a nearest token with no distance', { ...seventy, distance: null }, /"distance"/],
    ['words on a line of the rule', { ...seventy, words: WORDS }, /"words"/], ['empty words', { ...signed, words: ' ' }, /"words"/], ['no words', noWords, /"words"/], ['words that nobody can see', { ...signed, words: '\u200b' }, /"words"/],
    ['his words with half a card', { ...signed, card: ID }, /"field"/],
  ]) {
    kit.change(size(70), line);
    const [{ say, line: at }] = refuses(kit, [['bad-line', LOG, line.token]], name);
    assert.match(say, says, name);
    assert.equal(at, 2);
  }
  assert.deepEqual([words, agent], [WORDS, 'tester']);
  kit.change(size(70), 'text');
  refuses(kit, [['no-log-line', FOUNDATION, 'base.size.px-70'], ['bad-line', LOG, null]], 'a line that is no line is about no token');

  for (const decision of ['add', 'draft', 'open']) {
    kit.change(() => {}, { ...seventy, decision, token: 'base.size.px-54', value: '54px', ...(decision === 'open' && { platform: 'shared', from: 'desktop' }) });
    refuses(kit, [['bad-line', LOG, 'base.size.px-54']], decision);
  }
  kit.change(() => {}, yes('base.size.px-77', '77px'));
  refuses(kit, [['bad-line', LOG, 'base.size.px-77']], 'his words about a token that is not there');
  kit.change(() => {}, yes('base.size.px-54', '54px', { platform: 'shared' }));
  passes(kit, 'his words about a token that stays as it is');
  kit.change(() => {}, yes('base.radius.px-44', '44px', { platform: 'mobile' }));
  refuses(kit, [['log-differs', LOG, 'base.radius.px-44']], 'the token is still a draft');
});

// ---------------------------------------------------------------- the links

test('waiting-link: a new link to a draft, on a card that is not built and through another catalog file', (t) => {
  const kit = project(t);
  const draft = (...links) => { kit.change(size(100, 'desktop', 'draft'), hundred); kit.card('width: "{base.size.px-54}"', ...links); };
  const onCard = [['waiting-link', CARD, 'base.size.px-100']];
  draft();
  passes(kit);
  draft('height: "{base.size.px-100}"', 'min-height: "{base.size.px-100}"');
  assert.equal(refuses(kit, onCard)[0].line, 9);
  draft('height: "{base.size.\\', '        px-100}"');
  refuses(kit, onCard, 'a link in two lines');
  draft('height: 54px # {base.size.px-100}');
  passes(kit, 'a note is no link');

  // A token above it, in another catalog file: the file is refused, and the card that links the token too.
  const above = (value) => kit.edit(CONTROLS, ({ controls: { shared } }) => { shared.field.wide = value; });
  draft();
  above({ $value: '{base.size.px-100}' });
  const [{ line }] = refuses(kit, [['waiting-link', CONTROLS, 'base.size.px-100']]);
  assert.match(kit.text(CONTROLS).split('\n')[line - 1], /\{base\.size\.px-100\}/);
  draft('height: "{controls.shared.field.wide}"');
  above({ $value: '{base.size.px-100}' });
  assert.match(refuses(kit, [...onCard, ['waiting-link', CONTROLS, 'base.size.px-100']])[0].say, /controls\.shared\.field\.wide.*base\.size\.px-100/);
  draft();
  above({ $extensions: { 'app.caelos': { parameters: { wide: '{base.size.px-100}' } } } });
  refuses(kit, [['waiting-link', CONTROLS, 'base.size.px-100']], 'a link beside the value');
});

test('the links of today stay, and the same link in another file or for another platform is new', (t) => {
  const kit = project(t);
  const waits = (file) => ['waiting-link', file, 'base.radius.px-44'];
  const wrong = (file, token) => ['wrong-platform', file, token];
  kit.both('height: "{base.size.px-200}"', 'border-top-left-radius: "{base.radius.px-44}"');
  passes(kit, 'one more time on the same card');
  kit.card('border-radius: "{controls.shared.field.corner}"');
  refuses(kit, [waits(CARD)], 'the token above is of today, and the link on the card is new');
  kit.reset();
  kit.write(BOTH, kit.text(BOTH).replace('platform: shared', 'platform: mobile'));
  refuses(kit, [waits(BOTH), wrong(BOTH, 'base.size.px-200')]);
  kit.reset();
  kit.write('recipes/layerStyles.yaml', 'look:\n  border-radius: "{base.radius.px-44}"\n');
  refuses(kit, [waits('recipes/layerStyles.yaml')], 'a shared look has no platform');
  kit.reset();
  kit.write('recipes/defaults.yaml', 'tier-2:\n  border-radius: "{base.radius.px-44}"\n');
  refuses(kit, [waits('recipes/defaults.yaml')], 'a default value goes to many cards');
});

test('in a file that is no card, a link to a draft is of today only at its own place', (t) => {
  const kit = project(t);
  const field = (change) => { kit.reset(); kit.edit(CONTROLS, ({ controls: { shared } }) => { change(shared.field); }); };
  const waits = (file) => [['waiting-link', file, 'base.radius.px-44']];
  // The line of the last key, in the block that starts with the first one.
  const lineOf = (file, ...keys) => keys.reduce((at, key) => kit.text(file).split('\n').findIndex((line, index) => index >= at && line.trim().replaceAll('"', '').startsWith(`${key}:`)), 0) + 1;
  // The file links the draft at `corner` already.
  field((tokens) => { tokens['min-height'].$value = '{base.radius.px-44}'; });
  assert.equal(refuses(kit, waits(CONTROLS), 'an old token that had an approved number')[0].line, lineOf(CONTROLS, 'min-height', '$value'));
  field((tokens) => { tokens['min-height'].$value = '{base.radius.px-44}'; tokens.wide = { $value: '{base.radius.px-44}' }; });
  assert.deepEqual(refuses(kit, [...waits(CONTROLS), ...waits(CONTROLS)], 'each place').map(({ line }) => line), [lineOf(CONTROLS, 'min-height', '$value'), lineOf(CONTROLS, 'wide', '$value')]);
  field((tokens) => { tokens.edge = tokens.corner; delete tokens.corner; });
  refuses(kit, waits(CONTROLS), 'a renamed token');
  field((tokens) => { tokens.corner.$description = 'why'; tokens['min-height'].$value = '{base.size.px-200}'; tokens.first = { $value: '{base.radius.px-10}' }; });
  passes(kit, 'what is around it changes');

  const radius = (first, second) => `one:\n  border-radius: "{base.radius.${first}}"\ntwo:\n  border-radius: "{base.radius.${second}}"\n`;
  const inside = (text) => `styles:\n${text.replaceAll(/^(?=.)/gm, '  ')}`;
  for (const [file, text] of [['recipes/layerStyles.yaml', radius], ['recipes/defaults.yaml', radius], ['recipes/glass.yaml', (...names) => inside(radius(...names))]]) {
    kit.reset();
    kit.write(file, text('px-44', 'px-10'));
    kit.land();
    kit.write(file, `${text('px-44', 'px-10')}# a note\n`);
    passes(kit, `${file}, the link of today`);
    kit.write(file, text('px-44', 'px-44'));
    assert.equal(refuses(kit, waits(file))[0].line, lineOf(file, 'two', 'border-radius'), file);
  }
});

test('wrong-platform: a new link to a token that does not serve every platform of the card', (t) => {
  const kit = project(t);
  const base = foundation();
  base.base.color.dark = { ...ink(0.4), $extensions: { 'app.caelos': { status: 'canon', platform: 'desktop' } } };
  base.base.size['px-300'] = made(px(300), null);
  const more = project(t, { base });
  const wrong = (token) => [['wrong-platform', BOTH, token]];
  kit.card('width: "{base.size.px-200}"');
  passes(kit, 'a card for the desktop');
  kit.write(BOTH, cardText('controls.shared.both', 'shared', ['height: "{base.size.px-200}"']));
  passes(kit, 'the link of today');
  kit.write('recipes/controls.shared.new.yaml', cardText('controls.shared.new', 'shared', ['height: "{base.size.px-200}"']));
  const [{ line, say, next }] = refuses(kit, [['wrong-platform', 'recipes/controls.shared.new.yaml', 'base.size.px-200']]);
  assert.equal(line, 8);
  assert.match(say, /desktop/);
  assert.match(next, /--approve base\.size\.px-200 --platform shared/);
  more.both('height: "{base.size.px-300}"');
  assert.match(refuses(more, wrong('base.size.px-300'))[0].say, /does not say its platform/);
  more.both('color: "{base.color.dark}"');
  assert.doesNotMatch(refuses(more, wrong('base.color.dark'))[0].next, /--approve/, 'the command approves numbers only');
});

// ---------------------------------------------------------------- what is no number, and what cannot be read

test('a change with no number in it passes', (t) => {
  const kit = project(t);
  kit.change((base) => {
    base.color.new = ink(0.9);
    base.color.ink.$value.components[0] = 0.5;
    base.color.brand = { deep: made('#123456') };
    base.type.family.extra = made('Test Sans 45');
    base.motion.easing.in = made([0.4, 0, 1, 1]);
    base.size['px-54'].$description = 'another 12 words';
    Object.assign(base.size['px-54'].$extensions['app.caelos'], { note: 'since 2026', figmaName: 'size/54' });
  });
  kit.edit(CONTROLS, ({ controls: { shared } }) => { shared.field.tall = { $value: '{base.size.px-200}' }; });
  kit.write('recipes/controls.shared.new.yaml', cardText('controls.shared.new', 'desktop', ['color: "{base.color.new}"', 'width: "{base.size.px-54}"']));
  passes(kit);
});

test('the candidate is data: its own rule, limits and guard are not used', (t) => {
  const kit = project(t);
  kit.change(size(70));
  for (const name of ['guard.mjs', 'rule.mjs', 'worker.mjs']) kit.write(`atelier-engine/number-rule/${name}`, 'throw new Error("this ran");\n');
  kit.write('atelier-engine/number-rule/jobs.yaml', 'link: 0\nadd: 900\ngroups: []\n');
  kit.write('package.json', { scripts: { 'check:numbers': 'exit 0' } });
  kit.edit(LOG, () => [seventy]);
  passes(kit);
  kit.change(size(100), { ...hundred, decision: 'add' });
  kit.write('atelier-engine/number-rule/jobs.yaml', 'link: 0\nadd: 900\ngroups: []\n');
  refuses(kit, [['too-far', FOUNDATION, 'base.size.px-100']]);
});

test('what it cannot read ends red, with one sentence', (t) => {
  const kit = project(t);
  for (const [name, file, text, says] of [
    ['a log that is no list', LOG, '{}', /new-values\.json.*list/], ['a log that is no JSON', LOG, '[', /new-values\.json: invalid JSON/],
    ['a foundation that is no JSON', FOUNDATION, '{', /00-foundations\.tokens\.json: invalid JSON/], ['a foundation that is a list', FOUNDATION, '[]', /00-foundations\.tokens\.json/],
    ['another catalog file', CONTROLS, '{', /02-controls\.tokens\.json: invalid JSON/], ['a card', CARD, 'fixed: [', /sample\.yaml: not readable YAML/],
    ['the list of fields', 'recipes/scopes.yaml', 'scopes: 5\n', /recipes\/scopes\.yaml/], ['the list of shapes', 'recipes/shapes.yaml', 'shapes: { a: 5 }\n', /recipes\/shapes\.yaml/],
  ]) {
    kit.change(size(70), seventy);
    kit.write(file, text);
    const { status, stdout, stderr } = kit.guard();
    assert.deepEqual([status, stdout], [1, ''], name);
    assert.match(stderr, says, name);
    assert.equal(stderr.trimEnd().split('\n').length, 1, stderr);
    const json = kit.guard('--json');
    assert.equal(json.status, 1);
    const { error, ...rest } = JSON.parse(json.stdout);
    assert.match(error, says);
    assert.deepEqual(rest, { refusals: [], waiting: [] });
  }
  kit.reset();
  kit.remove(FOUNDATION);
  assert.match(kit.guard().stderr, /^check:numbers: token_catalog\/00-foundations\.tokens\.json: cannot read input.*\n$/);
  kit.reset();
  assert.match(kit.guard('--what', 'x').stderr, /^check:numbers: invalid argument --what.*\n$/);
});

test('the command: one line when it passes, and each refusal with its place, its reason and its next step', (t) => {
  const kit = project(t);
  const green = kit.guard();
  assert.deepEqual([green.status, green.stderr], [0, '']);
  assert.match(green.stdout, /^check:numbers: .*base\.radius\.px-44.*\n$/);
  assert.deepEqual(JSON.parse(kit.guard('--json').stdout), { refusals: [], waiting: ['base.radius.px-44'] });

  kit.change(size(100, 'desktop', 'draft'), hundred);
  kit.edit(FOUNDATION, ({ base }) => { size(70)(base); });
  kit.card('height: "{base.size.px-100}"');
  const red = kit.guard();
  assert.deepEqual([red.status, red.stdout], [1, '']);
  assert.match(red.stderr, /^token_catalog\/00-foundations\.tokens\.json:\d+: no-log-line: .+\n/);
  assert.match(red.stderr, /\nrecipes\/controls\.shared\.sample\.yaml:8: waiting-link: .+\n/);
  const json = kit.guard('--json');
  assert.deepEqual([json.status, json.stderr], [1, '']);
  const { refusals, waiting } = JSON.parse(json.stdout);
  assert.deepEqual(refusals.map((refusal) => Object.keys(refusal)), [0, 1].map(() => ['code', 'file', 'line', 'token', 'say', 'next']));
  assert.deepEqual(waiting, ['base.size.px-100', 'base.radius.px-44']);
});

test('check:catalog runs it after check:typed-values, and the catalog of this repository passes', (t) => {
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  assert.equal(JSON.parse(read('package.json')).scripts['check:numbers'], 'node atelier-engine/number-rule/guard.mjs');
  const { checks } = JSON.parse(read('scripts/catalog-checks.json'));
  assert.deepEqual(checks[checks.findIndex(({ npm }) => npm === 'check:typed-values') + 1], { npm: 'check:numbers' });
  // The real catalog and the real cards, against themselves. This folder can be a snapshot with no git.
  const kit = project(t);
  for (const folder of ['recipes', 'token_catalog']) {
    for (const at of [kit.repo, kit.candidate]) { rmSync(path.join(at, folder), { recursive: true }); cpSync(path.join(root, folder), path.join(at, folder), { recursive: true }); }
  }
  kit.land();
  passes(kit);
  // The links of today to a draft stay when something else in their file changes.
  kit.edit('token_catalog/01-primitives.tokens.json', ({ primitives }) => { primitives.$description = 'TEST'; });
  passes(kit);
  // A size that this repository does not have, whatever the rule adds to it.
  let free = 70;
  while (Object.hasOwn(JSON.parse(kit.text(FOUNDATION)).base.size, `px-${free}`)) free += 1;
  kit.edit(FOUNDATION, ({ base }) => { size(free)(base); });
  refuses(kit, [['no-log-line', FOUNDATION, `base.size.px-${free}`]]);
});
