// npm run numbers (atelier-engine/number-rule/worker.mjs): it places the typed numbers of one card, and logs Daniel's yes.
// Each test starts the command on a scratch checkout: the lists of this repository, and a foundation with numbers made up here.
// The words in these tests are test text. Nobody said them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { typedValues } from '../atelier-engine/lib/typed-values.mjs';
import { bytesOf, cleanEnv } from './helpers/clone.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const worker = path.join(root, 'atelier-engine/number-rule/worker.mjs');
const FOUNDATION = 'token_catalog/00-foundations.tokens.json';
const LOG = 'token_catalog/new-values.json';
const ID = 'controls.shared.sample';
const CARD = `recipes/${ID}.yaml`;
const WORDS = 'TEST TEXT, not a message:  "keep"\nsecond line';

const px = (value) => ({ value, unit: 'px' });
const made = ($value, platform = 'shared', status = 'canon') => (
  { $value, $extensions: { 'app.caelos': { status, lifecycle: status === 'canon' ? 'promoted' : 'draft', platform, note: 'kept' } } });
const NUMBERS = {
  size: { 'px-54': made(px(54)), 'px-200': made(px(200), 'desktop') },
  space: { 'px-0': made(px(0)), 'px-8': made(px(8)) },
  radius: { 'px-44': made(px(44), 'mobile', 'draft') },
  opacity: { 'fraction-0-23': made(0.23) },
};

// A scratch checkout. `card` is the text of the card after its top lines, which are 5 lines.
function scratch(t, card, { platform = 'desktop', lifecycle = 'draft', numbers = {}, log = [] } = {}) {
  const top = mkdtempSync(path.join(realpathSync(tmpdir()), 'number-worker-'));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const checkout = path.join(top, 'checkout');
  mkdirSync(path.join(checkout, 'recipes'), { recursive: true });
  for (const name of ['css-properties.yaml', 'shapes.yaml', 'scopes.yaml', 'field-words.yaml']) copyFileSync(path.join(root, 'recipes', name), path.join(checkout, 'recipes', name));
  cpSync(path.join(root, 'token_catalog'), path.join(checkout, 'token_catalog'), { recursive: true });
  const at = (file) => path.join(checkout, file);
  const text = (file) => readFileSync(at(file), 'utf8');
  const json = (file) => JSON.parse(text(file));
  const foundation = json(FOUNDATION);
  Object.assign(foundation.base, NUMBERS, numbers);
  writeFileSync(at(FOUNDATION), `${JSON.stringify(foundation, null, 2)}\n`);
  writeFileSync(at(LOG), `${JSON.stringify(log, null, 2)}\n`);
  writeFileSync(at(CARD), `id: ${ID}\ntier: 2\nplatform: ${platform}\nlifecycle: ${lifecycle}\nfixed:\n${card}`);
  const words = path.join(top, 'words.txt');
  writeFileSync(words, `${WORDS}\n`);
  const run = (...args) => spawnSync(process.execPath, [worker, '--candidate', checkout, '--agent', 'tester', '--session', 'test-1', '--date', '2026-12-31', ...args], { cwd: root, env: cleanEnv, encoding: 'utf8' });
  const state = () => bytesOf(checkout, ['recipes', 'token_catalog']);
  return {
    checkout, words, run, text, json, state,
    // The command with --json, after a run that finished.
    place(...args) {
      const { status, stdout, stderr } = run(...args, '--json');
      assert.equal(status, 0, stdout + stderr);
      return JSON.parse(stdout);
    },
    // The command has to say no, and no byte changes.
    refuses(pattern, ...args) {
      const before = state();
      const plain = run(...args);
      assert.equal(plain.status, 1, plain.stdout + plain.stderr);
      assert.match(plain.stderr, pattern);
      const { status, stdout } = run(...args, '--json');
      assert.equal(status, 1);
      const said = JSON.parse(stdout);
      assert.deepEqual(Object.keys(said), ['error']);
      assert.match(said.error, pattern);
      assert.deepEqual(state(), before);
    },
    info: (name) => name.split('.').reduce((node, key) => node[key], json(FOUNDATION))?.$extensions['app.caelos'],
    typed: () => typedValues(at('recipes')).filter(({ file }) => file === `${ID}.yaml`),
  };
}
const anatomy = (lines) => `  anatomy:\n    root:\n${lines.map((line) => `      ${line}\n`).join('')}`;
const brief = ({ numbers }) => numbers.map(({ line, field, typed, decision, reason, token: name }) => [line, field, typed, decision, reason ?? name]);

test('a card with several numbers: each decision, its link, its token and its line in the log', (t) => {
  const kit = scratch(t, anatomy(['width: 55px   # near', 'height:   70px', 'min-width: 72px', 'max-width: 900px', 'opacity: 23%', 'border-radius: 44px', 'line-height: 1rem']));
  const before = kit.text(CARD);
  const said = kit.place('--card', ID);
  assert.deepEqual(Object.keys(said), ['card', 'platform', 'numbers']);
  assert.deepEqual([said.card, said.platform], [ID, 'desktop']);
  assert.deepEqual(brief(said), [
    [8, 'width', '55px', 'link', 'base.size.px-54'],
    [9, 'height', '70px', 'add', 'base.size.px-70'],
    [10, 'min-width', '72px', 'link', 'base.size.px-70'],
    [11, 'max-width', '900px', 'draft', 'base.size.px-900'],
    [12, 'opacity', '23%', 'link', 'base.opacity.fraction-0-23'],
    [13, 'border-radius', '44px', 'wait', 'base.radius.px-44'],
    [14, 'line-height', '1rem', 'stop', 'unit'],
  ]);
  const { say, next, ...added } = said.numbers[1];
  assert.deepEqual(added, { file: CARD, line: 9, field: 'height', typed: '70px', decision: 'add', reason: null, token: 'base.size.px-70', distance: 22.86, nearest: 'base.size.px-54', from: null });
  assert.equal(next, null);
  assert.match(say, /^recipes\/controls\.shared\.sample\.yaml:9 height 70px .*base\.size\.px-70.*22\.86% from base\.size\.px-54/);
  assert.equal(said.numbers[3].next, 'npm run numbers -- --approve base.size.px-900 --words-file <file> --agent <name> --session <id>');
  assert.equal(said.numbers[5].next, 'npm run numbers -- --approve base.radius.px-44 --platform shared --words-file <file> --agent <name> --session <id>', 'the draft is for the phone only');

  // Only the numbers changed, and the spaces and the comment are still there.
  assert.equal(kit.text(CARD), before.replace('55px', '"{base.size.px-54}"').replace('70px', '"{base.size.px-70}"').replace('72px', '"{base.size.px-70}"')
    .replace('900px', '"{base.size.px-900}"').replace('23%', '"{base.opacity.fraction-0-23}"').replace('44px', '"{base.radius.px-44}"'));
  assert.deepEqual(kit.typed().map(({ line }) => line), [14], 'the value check names only the number that stopped');

  const { size, radius } = kit.json(FOUNDATION).base;
  assert.deepEqual([size['px-70'].$type, size['px-70'].$value, size['px-900'].$value], ['dimension', px(70), px(900)]);
  const states = ['base.size.px-70', 'base.size.px-900'].map((name) => { const { status, lifecycle, platform } = kit.info(name); return [status, lifecycle, platform]; });
  assert.deepEqual(states, [['canon', 'promoted', 'desktop'], ['draft', 'draft', 'desktop']]);
  assert.deepEqual(radius, NUMBERS.radius);
  const line = { date: '2026-12-31', platform: 'desktop', from: null, card: ID, agent: 'tester', session: 'test-1' };
  assert.deepEqual(kit.json(LOG), [
    { ...line, decision: 'add', token: 'base.size.px-70', value: '70px', nearest: 'base.size.px-54', distance: 22.86, field: 'height', typed: '70px' },
    { ...line, decision: 'draft', token: 'base.size.px-900', value: '900px', nearest: 'base.size.px-200', distance: 77.78, field: 'max-width', typed: '900px' },
  ]);
  assert.deepEqual(Object.keys(kit.json(LOG)[0]), ['date', 'decision', 'token', 'value', 'platform', 'from', 'nearest', 'distance', 'card', 'field', 'typed', 'agent', 'session']);
});

test('a card for both platforms opens the token of one platform, and an old line of the log stays', (t) => {
  const old = { date: '2026-01-01', decision: 'approve', token: 'base.space.px-8', words: 'TEST TEXT' };
  const kit = scratch(t, anatomy(['width: 199px']), { platform: 'shared', log: [old] });
  const [number] = kit.place('--card', ID).numbers;
  assert.deepEqual([number.decision, number.token, number.nearest, number.distance, number.from], ['open', 'base.size.px-200', 'base.size.px-200', 0.5, 'desktop']);
  assert.match(number.next, /--approve base\.size\.px-200 --platform shared /);
  assert.deepEqual(kit.info('base.size.px-200'), { status: 'canon', lifecycle: 'promoted', platform: 'shared', note: 'kept' });
  assert.deepEqual(kit.json(LOG), [old, { date: '2026-12-31', decision: 'open', token: 'base.size.px-200', value: '200px', platform: 'shared', from: 'desktop',
    nearest: 'base.size.px-200', distance: 0.5, card: ID, field: 'width', typed: '199px', agent: 'tester', session: 'test-1' }]);

  // It waits: a second card for both platforms opens it again. With his yes, it is a token like the others.
  const again = kit.text(CARD).replace('width: "{base.size.px-200}"', 'width: "{base.size.px-200}"\n      height: 200px');
  writeFileSync(path.join(kit.checkout, CARD), again);
  assert.deepEqual(brief(kit.place('--card', ID)), [[9, 'height', '200px', 'open', 'base.size.px-200']]);
  assert.equal(kit.run('--approve', 'base.size.px-200', '--words-file', kit.words).status, 0);
  writeFileSync(path.join(kit.checkout, CARD), again);
  assert.deepEqual(brief(kit.place('--card', ID)), [[9, 'height', '200px', 'link', 'base.size.px-200']]);
});

test('a run that only links leaves the bytes of the catalog alone', (t) => {
  const kit = scratch(t, anatomy(['width: 54px']));
  const [foundation, log] = [JSON.stringify(kit.json(FOUNDATION)), '[ ]'];
  writeFileSync(path.join(kit.checkout, FOUNDATION), foundation);
  writeFileSync(path.join(kit.checkout, LOG), log);
  assert.deepEqual(brief(kit.place('--card', ID)), [[8, 'width', '54px', 'link', 'base.size.px-54']]);
  assert.deepEqual([kit.text(FOUNDATION), kit.text(LOG)], [foundation, log]);
});

test('each way to write a number in YAML keeps every other byte', (t) => {
  const kit = scratch(t, [
    '  anatomy:',
    '    root: { width: 54px, height: \'54px\', "min-width": "54px" }   # one line',
    '    label:',
    '      padding: { shape: sides-2, block: 8px, inline: "{base.space.px-8}" }',
    '      margin:',
    '        shape: sides-2',
    '        block:   8px # above',
    '        inline: 0',
    '      max-width: >-',
    '        54px',
    '',
    '      "::before": { opacity: 0.23 }',
    '  states:',
    '    default: { root: { opacity: .23 } }',
    '  rules:',
    '    - { id: a, when: { container: { max: 200px } }, root: { gap: 8px } }',
    '    - id: b',
    '      when: { state: hover }',
    '      root:',
    '        gap: 0  # no space',
    '',
  ].join('\n'));
  const before = kit.text(CARD);
  const [size, space, opacity] = ['"{base.size.px-54}"', '"{base.space.px-8}"', '"{base.opacity.fraction-0-23}"'];
  const said = kit.place('--card', ID);
  assert.deepEqual(brief(said).map(([line, field]) => [line, field]), [
    [7, 'width'], [7, 'height'], [7, 'min-width'], [9, 'padding.block'], [12, 'margin.block'], [13, 'margin.inline'], [14, 'max-width'],
    [17, 'opacity'], [19, 'opacity'], [21, 'max-width'], [21, 'gap'], [25, 'gap'],
  ]);
  assert.ok(said.numbers.every(({ decision }) => decision === 'link'));
  assert.equal(kit.text(CARD), before
    .replace('width: 54px, height: \'54px\', "min-width": "54px"', `width: ${size}, height: '{base.size.px-54}', "min-width": ${size}`)
    .replace('block: 8px,', `block: ${space},`).replace('block:   8px #', `block:   ${space} #`).replace('inline: 0', 'inline: "{base.space.px-0}"')
    .replace('>-\n        54px\n', `${size}\n`).replace('opacity: 0.23', `opacity: ${opacity}`).replace('opacity: .23', `opacity: ${opacity}`)
    .replace('max: 200px', 'max: "{base.size.px-200}"').replace('gap: 8px', `gap: ${space}`).replace('gap: 0  #', 'gap: "{base.space.px-0}"  #'));
  assert.deepEqual(kit.typed(), []);
  assert.deepEqual(kit.json(LOG), []);
});

test('what is no single number stays, and what is no number is not named', (t) => {
  const kit = scratch(t, `${anatomy([
    'padding: 8px 12px', 'margin: [8px, 8px]', 'width: 50%', 'height: "calc({base.size.px-54} + 8px)"', 'margin-left: -8px', 'box-shadow: { shape: shadow, x: 0, y: 8px, blur: 8px, colour: "#ffffff", strength: 23% }',
    'font-weight: 900', 'flex-grow: 2', 'color: "#123456"', 'background-color: rgba(0, 0, 0, 0.5)', 'display: blok', 'flex-shrink: 0', 'max-width: 100%',
  ])}  needs-from-host: { text-size: 14px }\n  rules:\n    - { id: a, when: { state: hover }, root: { max-width: 50% } }\n    - { id: b, when: { state: focus }, root: { max-width: 100% } }\n`);
  const before = kit.state();
  const said = kit.place('--card', ID);
  assert.deepEqual(brief(said), [
    [8, 'padding', '8px 12px', 'stop', 'needs-shape'], [9, 'margin', '[8px, 8px]', 'stop', 'needs-shape'], [10, 'width', '50%', 'stop', 'needs-shape'],
    [11, 'height', 'calc({base.size.px-54} + 8px)', 'stop', 'needs-shape'], [12, 'margin-left', '-8px', 'stop', 'negative'],
    [13, 'box-shadow.x', '0', 'stop', 'shadow'], [13, 'box-shadow.y', '8px', 'stop', 'shadow'], [13, 'box-shadow.blur', '8px', 'stop', 'shadow'], [13, 'box-shadow.strength', '23%', 'stop', 'shadow'],
    [14, 'font-weight', '900', 'stop', 'named-group'], [15, 'flex-grow', '2', 'stop', 'no-job'], [21, 'needs-from-host.text-size', '14px', 'stop', 'unit'],
    [23, 'max-width', '50%', 'stop', 'needs-shape'],
  ], 'a 100% is no typed number, also when the same field of another rule has one');
  for (const { token: name, nearest, distance, from, say } of said.numbers) {
    assert.deepEqual([name, nearest, distance, from], [null, null, null, null]);
    assert.match(say, /^recipes\/controls\.shared\.sample\.yaml:\d+ .* stays typed: .+\.$/);
  }
  assert.match(said.numbers.find(({ line }) => line === 21).say, /needs-from-host\.text-size takes no number from the catalog/);
  assert.deepEqual(kit.state(), before, 'a run with no link writes nothing');
});

test('the advice for a 0% is a plain 0, and that 0 links where a number can be', (t) => {
  const at = (zero) => anatomy([`width: ${zero}`, `gap: ${zero}`, `padding: { shape: sides-2, block: ${zero}, inline: 8px }`, `flex-grow: ${zero}`]);
  const said = scratch(t, at('0%')).place('--card', ID).numbers;
  assert.deepEqual(said.map(({ field, reason }) => [field, reason]), [
    ['width', 'needs-shape'], ['gap', 'unit'], ['padding.block', 'unit'], ['padding.inline', null], ['flex-grow', 'unit']]);
  for (const { field, say } of said.slice(0, 3)) assert.match(say, new RegExp(`:\\d+ ${field} 0% stays typed: .*Write a plain 0, then run this command again\\.$`));
  assert.match(said.at(-1).say, /flex-grow takes no number from the catalog/, 'a place with no number takes no 0 too');
  assert.deepEqual(scratch(t, at('0')).place('--card', ID).numbers.slice(0, 3).map(({ decision }) => decision), ['link', 'link', 'link']);
  // A share that is not zero keeps its advice.
  assert.match(scratch(t, anatomy(['width: 50%'])).place('--card', ID).numbers[0].say, /Write it as a shape/);
});

test('a card that Daniel signed is refused, and no file changes', (t) => {
  const kit = scratch(t, anatomy(['width: 54px', 'height: 70px']), { lifecycle: 'promoted' });
  kit.refuses(/recipes\/controls\.shared\.sample\.yaml is promoted/, '--card', ID);
  kit.refuses(/recipes\/controls\.shared\.sample\.yaml is promoted/, '--card', ID, '--line', '9', '--words-file', kit.words);
});

test('when the last file cannot be written, the files before it get their old text back', (t) => {
  const kit = scratch(t, anatomy(['height: 70px']));
  chmodSync(path.join(kit.checkout, LOG), 0o444);
  kit.refuses(/new-values\.json/, '--card', ID);
});

test('one number that Daniel wants exactly becomes a token in his words', (t) => {
  const kit = scratch(t, anatomy(['width: 55px', 'height: 55px', 'gap: 8px', 'padding: { shape: sides-2, block: 8px, inline: 8px }', 'color: red']));
  const said = kit.place('--card', ID, '--line', '9', '--words-file', kit.words);
  assert.deepEqual(brief(said), [[9, 'height', '55px', 'add', 'base.size.px-55']]);
  assert.equal(said.numbers[0].next, null);
  assert.match(kit.text(CARD), /width: 55px\n {6}height: "\{base\.size\.px-55\}"\n {6}gap: 8px\n/);
  assert.equal(kit.info('base.size.px-55').status, 'canon');
  assert.deepEqual(kit.json(LOG), [{ date: '2026-12-31', decision: 'approve', token: 'base.size.px-55', value: '55px', platform: 'desktop', from: null,
    nearest: 'base.size.px-54', distance: 1.82, card: ID, field: 'height', typed: '55px', agent: 'tester', session: 'test-1', words: WORDS }]);

  kit.refuses(/line 11 of recipes\/controls\.shared\.sample\.yaml has 2 typed numbers/, '--card', ID, '--line', '11', '--words-file', kit.words);
  kit.refuses(/line 12 of recipes\/controls\.shared\.sample\.yaml has no typed number.*8, 10, 11/, '--card', ID, '--line', '12', '--words-file', kit.words);
  kit.refuses(/--line and --words-file go together/, '--card', ID, '--words-file', kit.words);
  kit.refuses(/--line and --words-file go together/, '--card', ID, '--line', '8');
});

test('his words on one number also approve a draft and open a token that is there', (t) => {
  const kit = scratch(t, anatomy(['border-radius: 44px', 'width: 200px', 'font-weight: 900']), { platform: 'shared' });
  assert.deepEqual(brief(kit.place('--card', ID, '--line', '8', '--words-file', kit.words)), [[8, 'border-radius', '44px', 'open', 'base.radius.px-44']]);
  assert.deepEqual(brief(kit.place('--card', ID, '--line', '9', '--words-file', kit.words)), [[9, 'width', '200px', 'open', 'base.size.px-200']]);
  for (const name of ['base.radius.px-44', 'base.size.px-200']) assert.deepEqual(kit.info(name), { status: 'canon', lifecycle: 'promoted', platform: 'shared', note: 'kept' });
  assert.deepEqual(kit.json(LOG).map(({ decision, token: name, from, words }) => [decision, name, from, words]), [
    ['approve', 'base.radius.px-44', 'mobile', WORDS], ['approve', 'base.size.px-200', 'desktop', WORDS]]);
  // A stop writes nothing, also with his words.
  const before = kit.state();
  assert.deepEqual(brief(kit.place('--card', ID, '--line', '10', '--words-file', kit.words)), [[10, 'font-weight', '900', 'stop', 'named-group']]);
  assert.deepEqual(kit.state(), before);
});

test('--approve logs his yes, with and without --platform shared', (t) => {
  const kit = scratch(t, anatomy(['width: 54px']));
  const approve = (name, ...more) => kit.place('--approve', name, '--words-file', kit.words, ...more);
  const line = { date: '2026-12-31', decision: 'approve', from: null, nearest: null, distance: null, card: null, field: null, typed: null, agent: 'tester', session: 'test-1', words: WORDS };
  approve('base.radius.px-44');
  assert.deepEqual(kit.info('base.radius.px-44'), { status: 'canon', lifecycle: 'promoted', platform: 'mobile', note: 'kept' });
  approve('base.size.px-200', '--platform', 'shared');
  assert.deepEqual(kit.info('base.size.px-200'), { status: 'canon', lifecycle: 'promoted', platform: 'shared', note: 'kept' });
  assert.deepEqual(kit.json(LOG), [
    { ...line, token: 'base.radius.px-44', value: '44px', platform: 'mobile' }, { ...line, token: 'base.size.px-200', value: '200px', platform: 'shared', from: 'desktop' }]);
  kit.refuses(/base\.size\.px-201 is not a number in token_catalog\/00-foundations/, '--approve', 'base.size.px-201', '--words-file', kit.words);
  kit.refuses(/base\.type\.family\.ui is not a number/, '--approve', 'base.type.family.ui', '--words-file', kit.words);
  kit.refuses(/--platform takes only shared/, '--approve', 'base.size.px-54', '--platform', 'mobile', '--words-file', kit.words);
  kit.refuses(/--words-file/, '--approve', 'base.size.px-54');
  writeFileSync(kit.words, ' \n');
  kit.refuses(/--words-file/, '--approve', 'base.size.px-54', '--words-file', kit.words);
});

test('a token with no platform is named, and it is approved only with a platform', (t) => {
  const kit = scratch(t, anatomy(['gap: 8px']), { numbers: { space: { 'px-8': made(px(8), undefined) } } });
  const foundation = kit.json(FOUNDATION);
  delete foundation.base.space['px-8'].$extensions['app.caelos'].platform;
  writeFileSync(path.join(kit.checkout, FOUNDATION), `${JSON.stringify(foundation, null, 2)}\n`);
  const [number] = kit.place('--card', ID).numbers;
  assert.deepEqual([number.decision, number.reason, number.token], ['stop', 'blank-platform', 'base.space.px-8']);
  assert.match(number.say, /base\.space\.px-8 has no platform/);
  kit.refuses(/base\.space\.px-8 has no platform/, '--approve', 'base.space.px-8', '--words-file', kit.words);
  assert.equal(kit.run('--approve', 'base.space.px-8', '--platform', 'shared', '--words-file', kit.words).status, 0);
  assert.equal(kit.info('base.space.px-8').platform, 'shared');
});

test('without --json it says each number, what Daniel has to hear, and the command for his yes', (t) => {
  const kit = scratch(t, anatomy(['width: 54px', 'height: 70px', 'max-width: 900px']));
  const { status, stdout } = kit.run('--card', ID);
  assert.equal(status, 0);
  const lines = stdout.trimEnd().split('\n');
  assert.equal(lines.length, 5);
  assert.match(lines[0], /:8 width 54px links base\.size\.px-54, the same number\.$/);
  assert.match(lines[1], /:9 height 70px gets the new token base\.size\.px-70/);
  assert.match(lines[2], /Tell Daniel at the end of your turn.*base\.size\.px-70/);
  assert.match(lines[3], /:10 max-width 900px gets the draft token base\.size\.px-900/);
  assert.match(lines[4], /Ask Daniel.*base\.size\.px-900.*: npm run numbers -- --approve base\.size\.px-900 --words-file <file> --agent <name> --session <id>$/);
  assert.match(kit.run('--card', ID).stdout, /^No typed number .*recipes\/controls\.shared\.sample\.yaml/);

  // A token in his words is new to the catalog too. One that was there is not.
  const exact = scratch(t, anatomy(['width: 55px', 'height: 54px']));
  const words = (line) => exact.run('--card', ID, '--line', line, '--words-file', exact.words).stdout.trimEnd().split('\n');
  const [, tell, ...rest] = words('8');
  assert.match(tell, /^ {2}Tell Daniel at the end of your turn that base\.size\.px-55 is a new token/);
  assert.deepEqual(rest, []);
  assert.equal(words('9').length, 1);
});

test('a wrong command or a wrong file is a refusal that says what to correct', (t) => {
  const kit = scratch(t, anatomy(['width: 54px', 'height: 70px']));
  kit.refuses(/recipes\/controls\.shared\.nothing\.yaml is not there/, '--card', 'controls.shared.nothing');
  kit.refuses(/recipes\/scopes\.yaml is not a card/, '--card', 'scopes');
  kit.refuses(/stay inside the candidate/, '--card', '../../outside');
  kit.refuses(/--card <id>, or --approve <token>/);
  kit.refuses(/--card <id>, or --approve <token>/, '--card', ID, '--approve', 'base.size.px-54');
  kit.refuses(/--platform goes with --approve/, '--card', ID, '--platform', 'shared');
  kit.refuses(/--agent/, '--card', ID, '--agent', ' ');
  for (const date of ['31-12-2026', '2026-02-30', '2999-01-01']) kit.refuses(/--date/, '--card', ID, '--date', date);
  kit.refuses(/--what/, '--card', ID, '--what');
  const file = (name) => path.join(kit.checkout, name);
  const [card, log] = [kit.text(CARD), kit.text(LOG)];
  for (const [name, text, pattern] of [
    [LOG, '{}', /new-values\.json: .*a list/], [LOG, '[1]', /new-values\.json: .*a list/], [LOG, '[', /new-values\.json: invalid JSON/],
    [CARD, card.replace('platform: desktop', 'platform: tablet'), /sample\.yaml does not say its platform/],
    [CARD, `${card}\tx: [`, /sample\.yaml: not readable YAML/],
    ['recipes/field-words.yaml', 'x: 1\n', /recipes\/field-words\.yaml: no `words`/],
    ['recipes/scopes.yaml', 'scopes: [', /recipes\/scopes\.yaml: not readable YAML/],
  ]) {
    const was = kit.text(name);
    writeFileSync(file(name), text);
    kit.refuses(pattern, '--card', ID);
    writeFileSync(file(name), was);
  }
  assert.equal(kit.text(LOG), log);
  rmSync(file(LOG));
  kit.refuses(/new-values\.json: cannot read input/, '--card', ID);
});

test('npm run numbers starts the worker, and the log of this repository is a list', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(scripts.numbers, 'node atelier-engine/number-rule/worker.mjs');
  assert.ok(Array.isArray(JSON.parse(readFileSync(path.join(root, LOG), 'utf8'))));
});
