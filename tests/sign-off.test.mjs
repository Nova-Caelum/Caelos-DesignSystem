// npm run signoff, in a copy of this repository where nothing is signed off. Each test starts from the same commit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { changesSinceSeen, componentFolders, fingerprintOf, readComponents, signoffsFile } from '../atelier-engine/lib/card-signoffs.mjs';
import { BUTTON, FIELD, ICON, MENU, PERMISSION, QUESTION, draftDesign, env, filesOf, recipe } from './helpers/signed-design.mjs';

const WORDS = '  "I love it", he said.\nYes, both of them. \n';
const PULL = 'https://github.com/Nova-Caelum/Caelos-DesignSystem/pull/247';
const SESSION = '00000000-0000-4000-8000-000000000000';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

let design;
before(() => { design = draftDesign(); design.write('../words.txt', `${WORDS}\n`); design.write('../empty.txt', ' \n'); });
beforeEach(() => { design.git('reset', '-q', '--hard', design.first); design.git('clean', '-qfd'); });
after(() => design.done());

const given = { platform: 'desktop', 'words-file': '../words.txt', agent: 'chief-pm', session: SESSION, 'pull-request': PULL };
function signoff(cards, more = {}, ...flags) {
  const options = { ...given, commit: design.git('rev-parse', 'HEAD'), evidence: ['https://example.com/review the component on its review page'], ...more };
  const args = Object.entries(options).filter(([, value]) => value !== undefined).flatMap(([name, value]) => [value].flat().flatMap((item) => [`--${name}`, item]));
  const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/sign-off.mjs', ...cards.flatMap((card) => ['--card', card]), ...args, ...flags],
    { cwd: design.folder, encoding: 'utf8', env });
  return { status, stdout, stderr };
}
// It is refused with these lines, and it writes nothing.
function refused(result, ...lines) {
  assert.deepEqual(result, { status: 1, stdout: '', stderr: `signoff: nothing is written.\n${lines.map((line) => `- ${line}\n`).join('')}` });
}
const unchanged = () => assert.equal(design.git('status', '--porcelain'), '');
const changedLines = () => design.git('diff', '--unified=0', '--', 'recipes').split('\n').filter((line) => /^[+-](?![+-])/.test(line));

test('it logs each card, and it changes only the lifecycle line', () => {
  const commit = design.git('rev-parse', 'HEAD');
  const result = signoff([PERMISSION, QUESTION], { evidence: ['https://example.com/review the review page', 'docs/alerts.png both Alerts at full size'] });
  assert.deepEqual(result, { status: 0, stderr: '', stdout: [
    `recipes/${PERMISSION}.yaml: signed off for desktop on ${TODAY}. The card says lifecycle: promoted.`,
    `recipes/${QUESTION}.yaml: signed off for desktop on ${TODAY}. The card says lifecycle: promoted.`,
    `${signoffsFile}: 2 new entries. Commit it with the cards.`, ''].join('\n') });
  assert.deepEqual(design.log(), [PERMISSION, QUESTION].map((card) => ({
    card, platform: 'desktop', lifecycle: 'promoted', date: TODAY, words: WORDS, agent: 'chief-pm', session: SESSION, commit, pull_request: PULL,
    evidence: [{ where: 'https://example.com/review', shows: 'the review page' }, { where: 'docs/alerts.png', shows: 'both Alerts at full size' }],
    fingerprint: fingerprintOf(readComponents(design.folder).parts(card, 'desktop')),
  })));
  assert.deepEqual(changedLines(), ['-lifecycle: draft', '+lifecycle: promoted', '-lifecycle: draft', '+lifecycle: promoted']);
  assert.deepEqual(design.git('diff', '--name-only').split('\n'), [recipe(PERMISSION), recipe(QUESTION), signoffsFile]);
});

test('--date is the day of his answer, when that was not today', () => {
  assert.equal(signoff([FIELD], { date: '2026-12-24' }).stdout, `recipes/${FIELD}.yaml: signed off for desktop on 2026-12-24. The card says lifecycle: promoted.\n` +
    `${signoffsFile}: 1 new entry. Commit it with the cards.\n`);
  assert.equal(design.log()[0].date, '2026-12-24');
  for (const date of ['yesterday', '2999-01-01']) {
    refused(signoff([PERMISSION], { date }), '--date is not right. It has to be the day of his answer, YYYY-MM-DD, and not after today.');
  }
});

test('a comment on the lifecycle line stays', () => {
  design.edit(recipe(FIELD), (text) => text.replace(/^lifecycle: draft$/m, 'lifecycle: draft   # a comment'));
  design.commit('a comment');
  assert.equal(signoff([FIELD]).status, 0);
  assert.match(design.read(recipe(FIELD)), /^lifecycle: promoted {3}# a comment$/m);
});

test('a card on two platforms stays draft until each one has its sign-off, and it says what is open', () => {
  assert.equal(signoff([ICON]).stdout, `recipes/${ICON}.yaml: signed off for desktop on ${TODAY}. The card stays lifecycle: draft until mobile is signed off too.\n` +
    `${signoffsFile}: 1 new entry. Commit it with the cards.\n`);
  assert.deepEqual(changedLines(), []);
  assert.equal(signoff([ICON], { platform: 'mobile' }).stdout, `recipes/${ICON}.yaml: signed off for mobile on ${TODAY}. The card says lifecycle: promoted.\n` +
    `${signoffsFile}: 1 new entry. Commit it with the cards.\n`);
  assert.deepEqual(design.log().map(({ platform }) => platform), ['desktop', 'mobile']);
});

test('every missing field is named at once', () => {
  refused(signoff([], { platform: undefined, 'words-file': undefined, agent: undefined, session: undefined, commit: undefined, 'pull-request': undefined, evidence: undefined }),
    '--card is missing. It has to be the id of a card, such as overlays.shared.alert-permission.',
    '--platform is missing. It has to be desktop or mobile.',
    '--words-file is missing. It has to be a file with what Daniel said, letter for letter.',
    '--agent is missing. It has to be the name of the agent that he said it to.',
    '--session is missing. It has to be the id of the session in which he said it.',
    '--commit is missing. It has to be the design system commit that he saw.',
    '--pull-request is missing. It has to be the address of the pull request that built it, https://github.com/<owner>/<repository>/pull/<number>.',
    '--evidence is missing. It has to be "<an address or a path> <a few plain words of what it shows>", once for each.');
  unchanged();
});

test('empty words, a wrong field and evidence without words are refused', () => {
  refused(signoff([PERMISSION], { 'words-file': '../empty.txt' }), '--words-file is not right. It has to be a file with what Daniel said, letter for letter.');
  refused(signoff([PERMISSION], { 'words-file': '../nothing.txt' }), '--words-file is not right. It has to be a file with what Daniel said, letter for letter.');
  refused(signoff([PERMISSION], { platform: 'phone', evidence: ['https://example.com'] }), '--platform is not right. It has to be desktop or mobile.',
    '--evidence is not right. It has to be "<an address or a path> <a few plain words of what it shows>", once for each.');
  const unknown = signoff([PERMISSION], { mood: 'good' });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /^signoff: nothing is written\.\n- Unknown option '--mood'/);
  unchanged();
});

test('a card that is not there, or not built for the platform, is refused', () => {
  refused(signoff(['controls.shared.nothing']), 'controls.shared.nothing is not a card: recipes/controls.shared.nothing.yaml is not there. Correct the id.');
  refused(signoff([FIELD], { platform: 'mobile' }), `${FIELD} is not built for mobile. Build it first, then show it to Daniel.`);
  design.write('token_catalog/cards-not-built.json', JSON.stringify([{ card: MENU, platform: 'mobile', reason: 'a test' }]));
  refused(signoff([MENU], { platform: 'mobile' }), `${MENU} is not built for mobile. Build it first, then show it to Daniel.`);
  assert.deepEqual(design.log(), []);
});

test('built files that are not up to date are refused', () => {
  design.edit(recipe(PERMISSION), (text) => text.replace('margin-top: "{base.space.px-9}"', 'margin-top: "{base.space.px-8}"'));
  design.commit('the card, without its built files');
  const { status, stdout, stderr } = signoff([PERMISSION]);
  assert.deepEqual({ status, stdout }, { status: 1, stdout: '' });
  assert.match(stderr, /^signoff: nothing is written\.\n- The built files are not what the cards make\. Run npm run build:all, and show Daniel the result\.\n[^]*AlertPermission/);
  unchanged();
});

test('a component that is not the one that Daniel saw is refused, and so is a commit that is not here', () => {
  design.edit(`src/behavior/${QUESTION}.ts`, (text) => `${text}export const more = 1;\n`);
  const short = design.first.slice(0, 7);
  refused(signoff([PERMISSION, QUESTION], { commit: short }), `${QUESTION} on desktop is not what Daniel saw at ${short}. It has changed since then: ` +
    `src/behavior/${QUESTION}.ts. Show him this one, or give the commit that he saw.`);
  refused(signoff([PERMISSION], { commit: 'f'.repeat(40) }), `--commit ${'f'.repeat(40)} is not a commit of this checkout. Correct it, or get it with git fetch origin ${'f'.repeat(40)}.`);
  assert.deepEqual(design.log(), []);
});

test('a commit where the component was not built yet is refused', () => {
  const list = 'token_catalog/cards-not-built.json';
  const now = design.read(list);
  design.write(list, JSON.stringify([{ card: FIELD, platform: 'desktop', reason: 'a test' }]));
  const before = design.commit('before the text field is built');
  design.write(list, now);
  design.commit('the text field is built');
  refused(signoff([FIELD], { commit: before }), `${FIELD} on desktop is not built at ${before}, so Daniel did not see it there. Give the commit that he saw.`);
  unchanged();
});

test('a short commit is written with all of its characters', () => {
  assert.equal(signoff([PERMISSION], { commit: design.first.slice(0, 7) }).status, 0);
  assert.equal(design.log()[0].commit, design.first);
});

test('a component that is signed off as it is now is refused, and nothing else of the call is written', () => {
  assert.equal(signoff([PERMISSION]).status, 0);
  const signed = design.commit('signed');
  refused(signoff([PERMISSION, QUESTION]), `${PERMISSION} on desktop is signed off as it is now, on ${TODAY}. Take it out of the command.`);
  unchanged();
  assert.equal(design.git('rev-parse', 'HEAD'), signed);
});

test('a changed component gets a new sign-off below the old one, also while another one waits for his answer', () => {
  assert.equal(signoff([PERMISSION, QUESTION]).status, 0);
  design.edit('src/behavior/message-box.ts', (text) => `${text}export const more = 1;\n`);
  design.commit('both Alerts change');
  const { status, stdout } = signoff([QUESTION]);
  assert.equal(status, 0);
  assert.match(stdout, new RegExp(`^recipes/${QUESTION}\\.yaml: signed off for desktop on ${TODAY}\\. The card says lifecycle: promoted\\.\n.*1 new entry\\. Commit it with the cards\\.\n` +
    `Still open:\n- recipes/${PERMISSION}\\.yaml: this component has a new version since Daniel signed it off for desktop on ${TODAY}\\. What changed: src/behavior/message-box\\.ts\\.`));
  assert.deepEqual(design.log().map(({ card }) => card), [PERMISSION, QUESTION, QUESTION]);
});

test('a rule file that changed since he saw it, and changes how the old card reads, asks for nothing', () => {
  const list = 'recipes/shapes.yaml';
  const now = design.read(list);
  // The list of that day did not have the shape that the text field uses, so today's reader reads its card of that day in another way.
  design.edit(list, (text) => text.replace(/^  sides-2:$/m, '  sides-two:'));
  const seen = design.commit('the shapes of the day that he saw it');
  design.write(list, now);
  design.commit('the shapes of today');
  assert.deepEqual(signoff([FIELD], { commit: seen }), { status: 0, stderr: '', stdout:
    `recipes/${FIELD}.yaml: signed off for desktop on ${TODAY}. The card says lifecycle: promoted.\n${signoffsFile}: 1 new entry. Commit it with the cards.\n` });
  assert.deepEqual(design.log()[0].fingerprint, fingerprintOf(readComponents(design.folder).parts(FIELD, 'desktop')));
});

test('what changed since he saw it: what he could see counts, and what he could not does not', (t) => {
  const seen = mkdtempSync(path.join(tmpdir(), 'seen-'));
  t.after(() => rmSync(seen, { recursive: true, force: true }));
  for (const folder of componentFolders) cpSync(design.file(folder), path.join(seen, folder), { recursive: true });
  const then = filesOf(seen);
  const changes = (card, platform = 'desktop') => changesSinceSeen(seen, design.folder, card, platform);
  // One change to the design of today, and what it does to each component that is named. Then the design is as it was.
  const after = (change, expected) => {
    change();
    for (const [card, list] of expected) assert.deepEqual(changes(card), list, card);
    design.git('reset', '-q', '--hard', design.first);
    design.git('clean', '-qfd');
  };
  const addDrawing = () => design.edit('generated/components/desktop/Icon.tsx', (text) => text.replace('const drawings = {\n', "const drawings = {\n  MadeUp: { default: ['0 0 1 1', ''] },\n"));
  const foundations = 'token_catalog/00-foundations.tokens.json';

  after(() => {}, [[FIELD, []], [PERMISSION, []], [ICON, []]]);
  after(() => design.edit(recipe(FIELD), (text) => `# a comment\n${text.replace(/^lifecycle: draft$/m, 'lifecycle: promoted # another one')}`), [[FIELD, []]]);
  after(() => design.edit(recipe(FIELD), (text) => text.replace(/^description: /m, 'description: Now. ')), [[FIELD, [recipe(FIELD)]]]);
  after(() => design.edit('generated/components/desktop/Input.css', (text) => `${text} `), [[FIELD, ['generated/components/desktop/Input.css']]]);
  after(() => design.edit('src/behavior/message-box.ts', (text) => `${text}export const more = 1;\n`), [[PERMISSION, ['src/behavior/message-box.ts']], [FIELD, []]]);
  after(() => design.editJson(foundations, (data) => { data.base.type.tracking.ui.$value = 0.5; }),
    [[FIELD, ['the value --base-type-tracking-ui, 0.019 then and 0.5 now']]]);
  after(() => design.editJson(foundations, (data) => { data.base.madeUp = { $type: 'number', $value: 1 }; }), [[FIELD, []]]);
  after(addDrawing, [[PERMISSION, []], [ICON, []]]);
  after(() => design.edit('generated/components/desktop/Icon.tsx', (text) => text.replace(/^(  Command: \{ default: \['[^']*', ')/m, '$1<g/>')),
    [[PERMISSION, ['the drawing Command']], [FIELD, []]]);
  // It named a drawing that was not there when he saw it, so he saw it without that one.
  then.edit('generated/components/desktop/Icon.tsx', (text) => text.replace(/^  Command: .*\n/m, ''));
  assert.deepEqual(changes(PERMISSION), ['the drawing Command, which is new']);

  // Not built there: he did not see it. Not built today: it is not what he saw.
  const list = 'token_catalog/cards-not-built.json';
  const without = JSON.stringify([{ card: FIELD, platform: 'desktop', reason: 'a test' }]);
  after(() => design.write(list, without), [[FIELD, [`${recipe(FIELD)}, which is not built for desktop today`]]]);
  after(() => design.remove(recipe(FIELD)), [[FIELD, [`${recipe(FIELD)}, which is not built for desktop today`]]]);
  assert.equal(changes(FIELD, 'mobile'), undefined);
  then.write(list, without);
  assert.equal(changes(FIELD), undefined);
  then.remove(recipe(PERMISSION));
  assert.equal(changes(PERMISSION), undefined);
});

test('--withdraw logs that he takes it back, and the card is a draft', () => {
  refused(signoff([PERMISSION], {}, '--withdraw'), `${PERMISSION} on desktop is not signed off, so there is nothing to take back.`);
  assert.equal(signoff([PERMISSION]).status, 0);
  design.edit(`src/behavior/${PERMISSION}.ts`, (text) => `${text}export const more = 1;\n`);
  assert.deepEqual(signoff([PERMISSION], {}, '--withdraw'), { status: 0, stderr: '', stdout:
    `recipes/${PERMISSION}.yaml: the sign-off for desktop is taken back. The card says lifecycle: draft.\n${signoffsFile}: 1 new entry. Commit it with the cards.\n` });
  const [first, second] = design.log();
  assert.deepEqual(second, { ...first, lifecycle: 'draft' });
  assert.match(design.read(recipe(PERMISSION)), /^lifecycle: draft$/m);
});

test('a wrong entry is corrected below it: withdraw, then sign off again', () => {
  assert.equal(signoff([PERMISSION], { date: '2026-12-24' }).status, 0);
  design.commit('signed with the wrong day');
  assert.equal(signoff([PERMISSION], {}, '--withdraw').status, 0);
  assert.equal(signoff([PERMISSION], { date: '2026-12-23' }).status, 0);
  assert.deepEqual(design.log().map(({ lifecycle, date }) => [lifecycle, date]), [['promoted', '2026-12-24'], ['draft', TODAY], ['promoted', '2026-12-23']]);
  assert.match(design.read(recipe(PERMISSION)), /^lifecycle: promoted$/m);
});

test('--withdraw works for a card that is gone', () => {
  assert.equal(signoff([PERMISSION]).status, 0);
  design.commit('signed');
  design.remove(recipe(PERMISSION));
  assert.equal(signoff([PERMISSION], {}, '--withdraw').stdout,
    `recipes/${PERMISSION}.yaml: the sign-off for desktop is taken back. The card is not there.\n${signoffsFile}: 1 new entry. Commit it with the cards.\n`);
});

test('a log that the check refuses stays as it is', () => {
  design.write(signoffsFile, '[{ "card": "x" }]\n');
  const { status, stderr } = signoff([BUTTON]);
  assert.equal(status, 1);
  assert.match(stderr, /^signoff: nothing is written\.\n- token_catalog\/signoffs\.json: entry 1: "platform" is missing\./);
  assert.equal(design.read(signoffsFile), '[{ "card": "x" }]\n');
});

test('the viewer says that a signed component is canon, since when, and where the log is; a draft stays as it was', () => {
  assert.equal(signoff([PERMISSION, ICON]).status, 0);
  const commit = design.commit('signed');
  const { status, stderr } = spawnSync(process.execPath, ['viewer/build.mjs', '--catalog', 'token_catalog', '--out', '../viewer',
    '--repository', 'https://github.com/Nova-Caelum/Caelos-DesignSystem'], { cwd: design.folder, encoding: 'utf8', env });
  assert.equal(status, 0, stderr);
  const html = design.read('../viewer/index.html');
  const identity = (id) => {
    const from = html.indexOf(`data-family="desktop.${id}`);
    return html.slice(html.indexOf('<h3>', from), html.indexOf('<details', from)).replace(/<h3>.*?<\/code>|<!-- -->/g, '');
  };
  const log = `https://github.com/Nova-Caelum/Caelos-DesignSystem/blob/${commit}/${signoffsFile}`;
  assert.equal(identity(PERMISSION), `<p data-lifecycle="promoted">Canon since ${TODAY} · <a href="${log}">Sign-off log</a></p>`);
  assert.equal(identity(QUESTION), '<p data-lifecycle="draft">Lifecycle: draft</p>');
  // The icon waits for its sign-off on the phone.
  assert.match(identity(ICON), /^<p data-lifecycle="draft">Lifecycle: draft<\/p>/);
});
