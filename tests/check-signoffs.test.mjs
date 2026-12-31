// A component that Daniel signed off has an entry in the log, and a new version of it needs a new one. As GitHub runs it: the checker reads a candidate as plain
// files, beside a base commit. `main` is the design system that the checker belongs to.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { fingerprintOf, readComponents, signoffsFile } from '../atelier-engine/lib/card-signoffs.mjs';
import { checkSignoffs } from '../scripts/check-signoffs.mjs';
import { BUTTON, FIELD, ICON, MENU, PERMISSION, QUESTION, SIGNED, draftDesign, entryOf, env, filesOf, recipe, root } from './helpers/signed-design.mjs';

const FOLDERS = ['recipes', 'token_catalog', 'generated/components', 'src', 'assets', 'tests/behavior'];
const built = (name) => `generated/components/desktop/${name}`;
const foundations = 'token_catalog/00-foundations.tokens.json';
const notBuilt = 'token_catalog/cards-not-built.json';
const REPOSITORY = 'https://github.com/Nova-Caelum/Caelos-DesignSystem';

let main;
let unsigned;
let signed;
before(() => {
  main = draftDesign();
  unsigned = main.first;
  main.write(signoffsFile, `${JSON.stringify(SIGNED.map((id) => entryOf(main.folder, id)), null, 2)}\n`);
  SIGNED.forEach((id) => main.lifecycle(id, 'promoted'));
  signed = main.commit('both Alerts and the text field are signed off');
});
after(() => main.done());

// A branch from the commit `from`, with its files as `change` leaves them.
function branch(change = () => {}, from = signed) {
  const folder = mkdtempSync(path.join(main.work, 'branch-'));
  main.git('--work-tree', folder, 'checkout', '-q', from, '--', ...FOLDERS);
  main.git('reset', '-q');
  change(filesOf(folder));
  return folder;
}
const check = (folder, { from = signed, trusted = main.folder } = {}) =>
  checkSignoffs({ base: from, candidate: folder, gitRoot: main.folder }, { trusted });
const refused = (change, expected, options) => assert.deepEqual(check(branch(change, options?.from), options).errors, expected);
const passes = (change, options) => refused(change, [], options);
const more = (files, ...entries) => files.write(signoffsFile, JSON.stringify([...files.log(), ...entries]));

const CHANGED = (id, ...what) => `recipes/${id}.yaml: this component has a new version since Daniel signed it off for desktop on 2026-12-26. ` +
  `What changed: ${what.join('; ')}. The new version needs a new sign-off: show it to Daniel, and log his yes with npm run signoff -- --card ${id} --platform desktop. ` +
  'If nobody meant to change it, undo the change.';
const onPhone = (text) => text.replace('for desktop on', 'for mobile on').replace('--platform desktop', '--platform mobile');

// ---------------------------------------------------------------- what the fingerprint covers

const parts = (folder, id, platform = 'desktop') => fingerprintOf(readComponents(folder).parts(id, platform));

test('the fingerprint names every file that makes a component, at every depth, and nothing else', () => {
  const files = (id) => Object.keys(parts(main.folder, id).files);
  const both = (...names) => names.flatMap((name) => [built(`${name}.css`), built(`${name}.tsx`)]);
  assert.deepEqual(files(PERMISSION), [...both('AlertPermission', 'Button', 'Icon', 'Input'),
    'src/behavior/message-box.ts', `src/behavior/${PERMISSION}.ts`]);
  assert.deepEqual(files(QUESTION), [...both('AlertQuestion', 'Button', 'ButtonAnswer', 'Icon', 'Input'),
    'src/behavior/message-box.ts', `src/behavior/${QUESTION}.ts`]);
  assert.deepEqual(files(FIELD), both('Input'));
});

test('a component names its own drawings, at every depth, and the icon names all of them', () => {
  const drawings = (id, platform) => Object.keys(parts(main.folder, id, platform).drawings);
  assert.deepEqual(drawings(PERMISSION), ['Command', 'CornerDownLeft', 'KeyRound']);
  assert.deepEqual(drawings(QUESTION), ['Check', 'ChevronLeft', 'ChevronRight', 'MessageCircleQuestion']);
  assert.deepEqual(drawings(FIELD), []);
  assert.deepEqual(drawings(BUTTON), []);
  for (const platform of ['desktop', 'mobile']) {
    const inFile = [...main.read(`generated/components/${platform}/Icon.tsx`).matchAll(/^ {2}(\w+): \{ default: /gm)].map(([, name]) => name).sort();
    assert.ok(inFile.length > 90, String(inFile.length));
    assert.deepEqual(drawings(ICON, platform), inFile);
  }
});

test('the values are the final ones of the dark theme, as the browser gets them', () => {
  const css = new Map([...readFileSync(path.join(root, 'generated/tokens.css'), 'utf8').matchAll(/^\s*(--[\w-]+):\s*(.*?);/gm)].map(([, name, value]) => [name, value]));
  const final = (value) => value.replace(/var\((--[\w-]+)\)/g, (_, name) => final(css.get(name)));
  const text = (value) => (value.unit ? `${value.value}${value.unit}` : String(value)).toLowerCase();
  const { values } = readComponents(main.folder).parts(QUESTION, 'desktop');
  assert.ok(Object.keys(values).length > 100, String(Object.keys(values).length));
  for (const [name, value] of Object.entries(values)) assert.equal(text(value), final(css.get(name)).replaceAll("'", '').toLowerCase(), name);
});

test('the same input gives the same fingerprint, and signed components that did not change pass', () => {
  const folder = branch();
  for (const id of SIGNED) assert.equal(JSON.stringify(parts(folder, id)), JSON.stringify(parts(main.folder, id)));
  assert.deepEqual(check(folder), { errors: [], newVersions: [], signed: 3 });
});

test('a comment on a card, and the order of its lines, change nothing', () => {
  passes((files) => {
    files.edit(recipe(PERMISSION), (text) => `# A comment.\n${text.replace('white-space: nowrap', 'white-space: nowrap   # one line')}`);
    files.edit(recipe(PERMISSION), (text) => text.replace(/^(tier: 3)\n(platform: desktop)$/m, '$2\n$1'));
  });
});

test('a new value on a card needs a new sign-off', () => {
  refused((files) => {
    files.edit(recipe(PERMISSION), (text) => text.replace('margin-top: "{base.space.px-9}"', 'margin-top: "{base.space.px-8}"'));
    files.build();
  }, [CHANGED(PERMISSION, recipe(PERMISSION), built('AlertPermission.css'))]);
});

test('a new line on the card that no built file shows needs one too', () => {
  refused((files) => files.edit(recipe(PERMISSION), (text) => text.replace('as wide as it, at most', 'at most')), [CHANGED(PERMISSION, recipe(PERMISSION))]);
});

test('a line of defaults.yaml: every component that it reaches needs a new sign-off', () => {
  const sheets = (...names) => names.map((name) => built(`${name}.css`));
  refused((files) => {
    files.edit('recipes/defaults.yaml', (text) => text.replace('  margin: "{base.space.px-0}"\n', '  margin: "{base.space.px-8}"\n'));
    files.build();
  }, [
    CHANGED(PERMISSION, ...sheets('AlertPermission', 'Button', 'Icon', 'Input')),
    CHANGED(QUESTION, ...sheets('AlertQuestion', 'Button', 'ButtonAnswer', 'Icon', 'Input')),
    CHANGED(FIELD, ...sheets('Input')),
  ]);
});

test('a shared look: the components that use it need a new sign-off', () => {
  refused((files) => {
    files.edit('recipes/overlays.shared.alert.yaml', (text) => text.replace('right: "{primitives.shared.spacing.inset.compact}"', 'right: "{base.space.px-24}"'));
    files.build();
  }, [CHANGED(PERMISSION, built('AlertPermission.css')), CHANGED(QUESTION, built('AlertQuestion.css'))]);
});

// A value that no component shows.
const wider = (files) => files.editJson(foundations, (data) => { data.base.size['px-460'].$value.value += 1; });
const peach = (hex, components) => (files) => files.editJson(foundations, (data) => { Object.assign(data.base.color['peach-gold'].$value, { components, hex }); });

test('a catalog value: the components that show it need a new sign-off, and the message says the value', () => {
  refused(peach('#FF0000', [1, 0, 0]), [CHANGED(PERMISSION, 'the value --overlays-shared-alert-progress-color, #E8B67A then and #FF0000 now')]);
  refused((files) => files.editJson(foundations, (data) => { data.base.radius.xl.$value.value += 1; }), [PERMISSION, QUESTION].map((id) =>
    CHANGED(id, 'the value --overlays-shared-alert-radius, 18.23px then and 19.23px now')));
});

test('when the base is not what Daniel signed either, the message says only that a value changed', () => {
  const folder = branch(peach('#FF0000', [1, 0, 0]));
  main.git('--work-tree', folder, 'add', '--', foundations);
  const broken = main.git('commit-tree', main.git('write-tree'), '-m', 'broken');
  main.git('reset', '-q');
  peach('#00FF00', [0, 1, 0])(filesOf(folder));
  assert.deepEqual(check(folder, { from: broken }).errors, [CHANGED(PERMISSION, 'a value of the token catalog')]);
});

test('the Button inside an Alert: the Alert needs a new sign-off', () => {
  refused((files) => {
    files.edit(recipe(BUTTON), (text) => text.replace(/border:\n +shape: border-clear\n +width: "\{base\.border\.px-1\}"/, 'border: none'));
    files.build();
  }, [CHANGED(PERMISSION, built('Button.css')), CHANGED(QUESTION, built('Button.css'))]);
});

test('a behavior file: its component needs a new sign-off, and both do for a shared one', () => {
  const longer = (text) => `${text}export const more = 1;\n`;
  refused((files) => files.edit(`src/behavior/${QUESTION}.ts`, longer), [CHANGED(QUESTION, `src/behavior/${QUESTION}.ts`)]);
  refused((files) => files.edit('src/behavior/message-box.ts', longer), [PERMISSION, QUESTION].map((id) => CHANGED(id, 'src/behavior/message-box.ts')));
});

test('a file that a behavior file starts to import counts, and one that it no longer imports too', () => {
  const file = `src/behavior/${QUESTION}.ts`;
  refused((files) => {
    files.write('src/behavior/timer.ts', 'export const wait = 1;\n');
    files.edit(file, (text) => `export { wait } from './timer';\n${text}`);
  }, [CHANGED(QUESTION, file, 'src/behavior/timer.ts, which is new')]);
  refused((files) => files.edit(file, (text) => text.replace(/^import .* from '\.\/message-box';\n/m, '')),
    [CHANGED(QUESTION, 'src/behavior/message-box.ts, which is gone', file)]);
});

test('a hand edit of a built file: each component that holds it needs a new sign-off', () => {
  refused((files) => files.edit(built('Input.css'), (text) => text.replace('width: 100%', 'width: 99%')),
    SIGNED.map((id) => CHANGED(id, built('Input.css'))));
});

test('what is not in a component changes nothing', () => {
  passes((files) => {
    files.edit(recipe(MENU), (text) => text.replace(/^description: .*$/m, 'description: Other words.'));
    files.edit('generated/components/mobile/Icon.css', (text) => `${text}/* the phone */\n`);
    files.edit('token_catalog/00-semantic.light.tokens.json', (text) => text.replaceAll('{base.color.light-ground}', '{base.color.danger}'));
    wider(files);
  });
});

test('after a sign-off of the Button, the Alerts that hold it need no new one', () => {
  passes((files) => {
    more(files, entryOf(files.folder, BUTTON));
    files.lifecycle(BUTTON, 'promoted');
  });
});

test('a built file that is not there, or is a link, stops the check, and it says what to do', () => {
  const sheet = built('Button.css');
  const error = { message: `${built('Button.tsx')} uses ./Button.css, and that is no file here. Run npm run build:all, and commit the result` };
  assert.throws(() => check(branch((files) => files.remove(sheet))), error);
  assert.throws(() => check(branch((files) => { files.remove(sheet); symlinkSync(main.file(sheet), files.file(sheet)); })), error);
});

test('a CSS variable that the catalog does not have stops the check', () => {
  assert.throws(() => check(branch((files) => files.edit(built('Input.css'), (text) => text.replace('--controls-shared-input-family', '--not-there')))),
    { message: `${built('Input.css')} uses the CSS variable --not-there, and the token catalog has no value for it. Run npm run build:all, and commit the result` });
});

test('a card that cannot be read is no pass', () => {
  assert.throws(() => check(branch((files) => files.edit(recipe(FIELD), (text) => `${text}: [\n`))),
    { message: `${recipe(FIELD)} cannot be read. Run npm run check:recipe-cards, and correct what it says` });
});

// The card format grows: a new checker asks for files and rules that an older commit does not have. check:recipe-cards judges that.
test('a card that breaks a rule of the format, or a missing file of the format, does not stop the check', () => {
  passes((files) => files.remove('recipes/words.yaml'));
  refused((files) => files.edit(recipe(FIELD), (text) => `${text}colour: red\n`), [CHANGED(FIELD, recipe(FIELD))]);
});

// ---------------------------------------------------------------- the drawings

const ICONS = ['desktop', 'mobile'].map((platform) => `generated/components/${platform}/Icon.tsx`);
const line = (name) => new RegExp(`^  ${name}: .*\\n`, 'm');
// Both Alerts, the text field, and the icon on both of its platforms are signed.
const withIcon = (files) => {
  more(files, entryOf(files.folder, ICON), entryOf(files.folder, ICON, { platform: 'mobile' }));
  files.lifecycle(ICON, 'promoted');
};
const inIcons = (change) => (files) => { withIcon(files); ICONS.forEach((file) => files.edit(file, change)); };

test('after a new icon, neither the Alerts nor the icon need a new sign-off', () => {
  passes((files) => {
    withIcon(files);
    files.editJson('token_catalog/01-primitives.tokens.json', (data) => {
      data.primitives.shared.icon.$extensions['app.caelos'].glossary.tryNew = { glyph: 'TryNew', action: 'A test', meaning: 'A new drawing.' };
    });
    for (const profile of ['default', 'comfortable']) files.write(`assets/icons/${profile}/TryNew.svg`, files.read(`assets/icons/${profile}/KeyRound.svg`));
    files.build();
    for (const file of ICONS) assert.match(files.read(file), line('TryNew'));
  });
});

test('a changed drawing: the component that names it and the icon need a new sign-off, and no other', () => {
  const what = 'the drawing KeyRound';
  refused(inIcons((text) => text.replace(line('KeyRound'), (drawing) => drawing.replace('<path d="M', '<path d="M 1'))),
    [CHANGED(PERMISSION, what), CHANGED(ICON, what), onPhone(CHANGED(ICON, what))]);
});

test('a drawing that is gone: the icon needs a new sign-off', () => {
  const what = 'the drawing Drone, which is gone';
  refused(inIcons((text) => text.replace(line('Drone'), '')), [CHANGED(ICON, what), onPhone(CHANGED(ICON, what))]);
});

// A drawing can use a catalog value, such as MainChat, which is not built yet.
const withValue = (drawing) => drawing.replace('<path ', '<path stroke-width="var(--base-size-px-460)" ');

test('after a new drawing that uses a catalog value, no component needs a new sign-off', () => {
  passes(inIcons((text) => text.replace(line('KeyRound'), (drawing) => `${drawing}${withValue(drawing).replace('KeyRound', 'TryNew')}`)));
});

test('a catalog value that a drawing uses: the component that names it needs a new sign-off', () => {
  refused((files) => {
    files.edit(ICONS[0], (text) => text.replace(line('KeyRound'), withValue));
    more(files, entryOf(files.folder, PERMISSION));
    wider(files);
  }, [CHANGED(PERMISSION, 'the drawing KeyRound')]);
});

test('a changed line of the code of the icon: everything that holds it needs a new sign-off', () => {
  refused(inIcons((text) => text.replace('aria-hidden={true}', 'aria-hidden={false}')),
    [CHANGED(PERMISSION, ICONS[0]), CHANGED(QUESTION, ICONS[0]), CHANGED(ICON, ICONS[0]), onPhone(CHANGED(ICON, ICONS[1]))]);
});

test('a list of drawings that is not plain data stops the check, so nothing in it can hide', () => {
  const change = (text) => text.replace(line('Drone'), (drawing) => `${drawing}  ...{ KeyRound: 1 },\n`);
  assert.throws(() => check(branch((files) => files.edit(ICONS[0], change))),
    { message: `${ICONS[0]}: the list of drawings has a line that is not a name with its drawing. Run npm run build:all, and commit the result` });
});

// ---------------------------------------------------------------- the card and its log agree

const BACK = 'Only Daniel takes a sign-off back, and npm run signoff -- --withdraw logs that.';
const NOT_SIGNED = (id, platform) => `recipes/${id}.yaml: the card says promoted, and Daniel has not signed it off for ${platform}. ` +
  'Write lifecycle: draft, and show it to him. When he says yes, npm run signoff logs it and writes the line.';
const SAYS_DRAFT = (id) => `recipes/${id}.yaml: the card says draft, and Daniel signed it off for desktop on 2026-12-26. Write lifecycle: promoted. ${BACK}`;
const at = (number, id, platform = 'desktop') => `${signoffsFile}: entry ${number} (${id} on ${platform})`;
const GONE = (number, id) => `${at(number, id)} is a sign-off of a card that is not there. Put recipes/${id}.yaml back, or correct the id. ${BACK}`;

test('a card that says promoted without a sign-off is refused', () => {
  refused((files) => files.lifecycle(BUTTON, 'promoted'), [NOT_SIGNED(BUTTON, 'desktop')]);
});

test('a card on two platforms needs a sign-off for each one that it is built for', () => {
  refused((files) => files.lifecycle(ICON, 'promoted'), [NOT_SIGNED(ICON, 'desktop'), NOT_SIGNED(ICON, 'mobile')]);
  refused((files) => { more(files, entryOf(files.folder, ICON)); files.lifecycle(ICON, 'promoted'); }, [NOT_SIGNED(ICON, 'mobile')]);
  passes(withIcon);
});

test('a card stays draft while one of its platforms is open, and a new version of the signed one needs a new sign-off', () => {
  const half = (files) => more(files, entryOf(files.folder, ICON));
  passes(half);
  refused((files) => { half(files); files.edit(built('Icon.css'), (text) => text.replace('display: block', 'display: flex')); },
    [PERMISSION, QUESTION, ICON].map((id) => CHANGED(id, built('Icon.css'))));
});

test('a platform on the not-built list needs no sign-off, and it needs one when it is built', () => {
  const button = (files) => { more(files, entryOf(files.folder, BUTTON)); files.lifecycle(BUTTON, 'promoted'); };
  const phone = ({ card, platform }) => card === BUTTON && platform === 'mobile';
  // The Button waits on the phone. The test says so itself, so that it stays true when the Button is built there.
  passes((files) => {
    button(files);
    files.write(notBuilt, JSON.stringify([...JSON.parse(files.read(notBuilt)).filter((entry) => !phone(entry)), { card: BUTTON, platform: 'mobile', reason: 'a test' }]));
  });
  refused((files) => { button(files); files.write(notBuilt, JSON.stringify(JSON.parse(files.read(notBuilt)).filter((entry) => !phone(entry)))); },
    [NOT_SIGNED(BUTTON, 'mobile')]);
});

test('a card that is built for no platform cannot be promoted', () => {
  refused((files) => {
    files.write(notBuilt, JSON.stringify([...JSON.parse(files.read(notBuilt)).filter(({ card }) => card !== MENU), { card: MENU, platform: 'mobile', reason: 'a test' }]));
    files.lifecycle(MENU, 'promoted');
  }, [`recipes/${MENU}.yaml: the card says promoted, and it is not built for any platform, so Daniel has not seen it. Write lifecycle: draft.`]);
});

test('a signed card that says draft is refused', () => {
  refused((files) => files.lifecycle(FIELD, 'draft'), [SAYS_DRAFT(FIELD)]);
});

test('a signed card that is gone is refused, and so is an entry for a card that never was', () => {
  refused((files) => files.remove(recipe(PERMISSION)), [GONE(1, PERMISSION)]);
  refused((files) => more(files, { ...files.log()[2], card: 'controls.shared.nothing' }), [GONE(4, 'controls.shared.nothing')]);
});

test('an entry for a platform that the card does not serve, or is not built for, is refused', () => {
  const phone = (files, card) => more(files, { ...files.log()[2], card, platform: 'mobile' });
  refused((files) => phone(files, FIELD),
    [`${at(4, FIELD, 'mobile')} is a sign-off for a platform that the card does not serve: the card says platform: desktop. Correct the one that is wrong. ${BACK}`]);
  refused((files) => {
    phone(files, MENU);
    files.write(notBuilt, JSON.stringify([...JSON.parse(files.read(notBuilt)).filter(({ card }) => card !== MENU), { card: MENU, platform: 'mobile', reason: 'a test' }]));
  }, [`${at(4, MENU, 'mobile')} is a sign-off of a component that is not built: ${notBuilt} has it, with the reason. Build it first, then show it to Daniel. ${BACK}`]);
});

test('when Daniel takes a sign-off back, the card is in flux again: a new version needs no sign-off, and the card can go', () => {
  const back = (files) => { more(files, { ...files.log()[0], lifecycle: 'draft' }); files.lifecycle(PERMISSION, 'draft'); };
  passes(back);
  passes((files) => { back(files); files.edit(built('AlertPermission.css'), (text) => text.replace('display: flex', 'display: grid')); });
  passes((files) => { back(files); files.remove(recipe(PERMISSION)); });
  refused((files) => more(files, { ...files.log()[0], lifecycle: 'draft' }), [NOT_SIGNED(PERMISSION, 'desktop')]);
});

test('only a sign-off can be taken back', () => {
  refused((files) => more(files, entryOf(files.folder, BUTTON, { lifecycle: 'draft' })),
    [`${at(4, BUTTON)} takes back a sign-off that is not there. Take the entry out.`]);
});

test('after its new sign-off, a new version passes', () => {
  passes((files) => {
    files.edit(`src/behavior/${QUESTION}.ts`, (text) => `${text}export const more = 1;\n`);
    more(files, entryOf(files.folder, QUESTION));
  });
});

// ---------------------------------------------------------------- one entry

const FIELDS = {
  card: 'the id of a card, such as overlays.shared.alert-permission',
  platform: 'desktop or mobile',
  lifecycle: 'promoted, or draft when Daniel takes his sign-off back',
  date: 'the day of his answer, YYYY-MM-DD',
  words: 'what Daniel said, letter for letter',
  agent: 'the name of the agent that he said it to',
  session: 'the id of the session in which he said it',
  commit: 'the design system commit that he saw, with all of its 40 characters',
  pull_request: 'the address of the pull request that built it, https://github.com/<owner>/<repository>/pull/<number>',
  evidence: 'a list with one thing or more, each { "where": "<an address or a path>", "shows": "<a few plain words>" }',
  fingerprint: 'what npm run signoff writes. Nobody writes it by hand',
};

test('a missing field is refused, for each field', () => {
  for (const [name, says] of Object.entries(FIELDS)) {
    refused((files) => { const { [name]: _, ...rest } = files.log()[2]; more(files, rest); },
      [`${signoffsFile}: entry 4: "${name}" is missing. It has to be ${says}.`]);
  }
});

test('an empty or wrong field is refused, and the message says what it has to be', () => {
  const { fingerprint } = main.log()[0];
  const evidence = (...list) => ['evidence', list];
  for (const [name, value] of [
    ['card', ''], ['platform', 'phone'], ['words', ' '], ['agent', ''], ['session', 7], ['lifecycle', 'canon'], ['date', '2026-02-30'], ['date', 'today'],
    ['commit', 'c4f05f0'], ['pull_request', `${REPOSITORY}/issues/247`], ['pull_request', '#247'],
    evidence(), evidence('a page'), evidence({ where: 'https://example.com', shows: '' }), evidence({ where: '/Users/me/page.png', shows: 'the page' }),
    evidence({ where: 'page.png', shows: 'the page', more: 1 }), evidence({ where: 'file:///Users/me/page.png', shows: 'the page' }),
    ['fingerprint', 'abc'], ['fingerprint', { ...fingerprint, files: {} }], ['fingerprint', { ...fingerprint, more: 1 }],
    ['fingerprint', { ...fingerprint, drawings: { KeyRound: 'abc' } }],
  ]) {
    refused((files) => more(files, { ...files.log()[2], [name]: value }), [`${signoffsFile}: entry 4: "${name}" is not right. It has to be ${FIELDS[name]}.`]);
  }
});

test('an unknown field, an entry that is no sign-off and a log that is no list are refused', () => {
  refused((files) => more(files, { ...files.log()[2], mood: 'good' }), [`${signoffsFile}: entry 4: "mood" is not a field of a sign-off. Take it out.`]);
  refused((files) => more(files, 'signed'), [`${signoffsFile}: entry 4 is not a sign-off. npm run signoff writes one.`]);
  refused((files) => files.write(signoffsFile, '{}'), [`${signoffsFile}: it has to be a list of sign-offs, and [] when there is none.`]);
  assert.throws(() => check(branch((files) => files.write(signoffsFile, '['))), /signoffs\.json: invalid JSON/);
});

// ---------------------------------------------------------------- the log only grows

const GROWS = (number, id) => `${at(number, id)} is not what it is at the base. The log only grows at its end. ` +
  'Put the entries of the base back as they were, and write a new one below them.';

test('an entry of the base that is changed, moved or taken out is refused', () => {
  refused((files) => files.editJson(signoffsFile, (log) => { log[1].words = 'other words'; }), [GROWS(2, QUESTION)]);
  refused((files) => files.editJson(signoffsFile, (log) => [log[1], log[0], log[2]]), [GROWS(1, PERMISSION)]);
  refused((files) => files.editJson(signoffsFile, (log) => [entryOf(files.folder, BUTTON), ...log]), [GROWS(1, PERMISSION)]);
  refused((files) => files.editJson(signoffsFile, (log) => log.slice(1)), [GROWS(1, PERMISSION)]);
});

const UPDATE = 'When this branch is older than that, bring it up to date with main: git merge origin/main. When you took it out, put it back: the log only grows.';

test('entries of the base that are not here are refused, and the message says how to bring an old branch up to date', () => {
  const missing = (count, number, id) => `${signoffsFile}: the last ${count} of the sign-offs of the base are not here, from entry ${number} (${id} on desktop). ${UPDATE}`;
  refused((files) => files.editJson(signoffsFile, (log) => log.slice(0, 2)), [missing(1, 3, FIELD)]);
  refused((files) => files.editJson(signoffsFile, () => []), [missing(3, 1, PERMISSION)]);
});

test('the first log is accepted, a branch from before it passes, and a log that is taken away is refused', () => {
  const noLog = (files) => files.remove(signoffsFile);
  const trusted = branch(() => {}, unsigned);
  main.git('read-tree', unsigned);
  main.git('rm', '-q', '-f', '--cached', signoffsFile);
  const older = main.git('commit-tree', main.git('write-tree'), '-m', 'before the log');
  main.git('reset', '-q');
  const errors = (change, from) => check(branch(change, unsigned), { from, trusted }).errors;
  assert.deepEqual(errors(() => {}, older), []);
  assert.deepEqual(errors(noLog, older), []);
  assert.deepEqual(errors((files) => { noLog(files); files.lifecycle(FIELD, 'promoted'); }, older), [NOT_SIGNED(FIELD, 'desktop')]);
  assert.deepEqual(errors(noLog, unsigned), [`${signoffsFile}: the log of the sign-offs is not here, and the base has it. ${UPDATE}`]);
});

// ---------------------------------------------------------------- a branch that is older than a sign-off on main

test('an old branch passes while each signed component in it is what Daniel signed', () => {
  passes(() => {}, { from: unsigned });
  passes((files) => files.edit(recipe(MENU), (text) => text.replace(/^description: .*$/m, 'description: Other words.')), { from: unsigned });
});

test('an old branch passes when main got a newer sign-off, or a new card, and the branch does not touch them', () => {
  const later = branch((files) => {
    files.edit(`src/behavior/${QUESTION}.ts`, (text) => `${text}export const more = 1;\n`);
    more(files, entryOf(files.folder, QUESTION));
  });
  passes(() => {}, { trusted: later });
  // A branch from before the Permission Alert was a card.
  const folder = branch((files) => files.remove(recipe(PERMISSION)), unsigned);
  main.git('read-tree', unsigned);
  main.git('rm', '-q', '-f', '--cached', recipe(PERMISSION));
  const before = main.git('commit-tree', main.git('write-tree'), '-m', 'before the card');
  main.git('reset', '-q');
  assert.deepEqual(check(folder, { from: before }).errors, []);
});

test('an old branch that changes a signed component is refused, and the message says to bring it up to date', () => {
  const BEHIND = (id, ...what) => `recipes/${id}.yaml: main has a sign-off of this for desktop, of 2026-12-26, that this branch does not have, ` +
    `and here the component is not what Daniel signed: ${what.join('; ')}. Bring the branch up to date with main: git merge origin/main, then npm run build:all. ` +
    'If this check still names it then, the branch has a new version of it, and that needs a new sign-off.';
  refused((files) => files.edit(`src/behavior/${QUESTION}.ts`, (text) => `${text}export const more = 1;\n`),
    [BEHIND(QUESTION, `src/behavior/${QUESTION}.ts`)], { from: unsigned });
  refused((files) => files.remove(recipe(PERMISSION)), [BEHIND(PERMISSION, 'the card is not there')], { from: unsigned });
});

// ---------------------------------------------------------------- this repository

// GitHub judges a pull request with the checker of main. So a change of the checker itself, that gives another fingerprint
// for the same component, shows only here.
test('the sign-offs of this repository hold with the checker of this repository', () => {
  assert.deepEqual(checkSignoffs({ base: 'HEAD', candidate: root, gitRoot: process.env.CAELOS_CATALOG_GIT_ROOT ?? root }).errors, []);
});

// ---------------------------------------------------------------- the command

const command = (change, words = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [main.file('scripts/check-signoffs.mjs'),
    '--candidate', branch(change), '--base', signed, '--git-root', main.folder], { encoding: 'utf8', env: { ...env, ...words } });
  return { status, stdout, stderr };
};

// Daniel can only sign off a commit, so a new version has to be committed before he signs it off.
test('a commit can hold a new version that waits for Daniel, when it says what he will look at, and nothing else gets through with it', () => {
  const newVersion = (files) => {
    files.edit(recipe(PERMISSION), (text) => text.replace('margin-top: "{base.space.px-9}"', 'margin-top: "{base.space.px-8}"'));
    files.build();
  };
  const words = `${CHANGED(PERMISSION, recipe(PERMISSION), built('AlertPermission.css'))}\n`;
  const how = 'To commit a new version so that Daniel can look at it: CAELOS_SHOW_DANIEL="<what he will look at>" git commit. Then run the skill component-canon-signoff and send him its page, in that same turn. GitHub refuses it until his yes is in the log.\n';
  const show = { CAELOS_SHOW_DANIEL: 'the Alert with less room' };
  for (const none of [{}, { CAELOS_SHOW_DANIEL: ' ' }]) assert.deepEqual(command(newVersion, none), { status: 1, stdout: '', stderr: `${words}${how}` });
  assert.deepEqual(command(newVersion, show), {
    status: 0, stdout: `check:signoffs: NOT SIGNED OFF. Daniel will look at: the Alert with less room. Now run the skill component-canon-signoff and send him its page, in this same turn. GitHub refuses this until his yes is in the log.\n${words}`, stderr: '',
  });
  assert.deepEqual(command((files) => { newVersion(files); files.lifecycle(FIELD, 'draft'); }, show), { status: 1, stdout: '', stderr: `${SAYS_DRAFT(FIELD)}\n${words}` });
  assert.deepEqual(command(() => {}, show), command(() => {}));
});

test('no file of this repository says that by itself, so GitHub never does', () => {
  const workflows = readdirSync(path.join(root, '.github/workflows')).map((name) => `.github/workflows/${name}`);
  for (const name of ['.commit-checks', 'package.json', ...workflows]) assert.doesNotMatch(readFileSync(path.join(root, name), 'utf8'), /CAELOS_SHOW_DANIEL/, name);
});

test('the command prints each refusal and fails, and it says what holds when it passes', () => {
  assert.deepEqual(command(() => {}), { status: 0, stdout: 'check:signoffs: 3 sign-offs hold. Each signed component is still what Daniel signed.\n', stderr: '' });
  assert.deepEqual(command((files) => files.lifecycle(FIELD, 'draft')), { status: 1, stdout: '', stderr: `${SAYS_DRAFT(FIELD)}\n` });
  const { status, stderr } = command((files) => files.remove(built('Button.css')));
  assert.equal(status, 1);
  assert.match(stderr, /^check:signoffs: generated\/components\/desktop\/Button\.tsx uses .* Run npm run build:all/);
});

test('check:catalog runs it after the check of the built files, and every other check accepts a log with real entries', () => {
  const { scripts } = JSON.parse(main.read('package.json'));
  assert.equal(scripts['check:signoffs'], 'node scripts/check-signoffs.mjs');
  const names = JSON.parse(main.read('scripts/catalog-checks.json')).checks.map(({ npm }) => npm);
  assert.equal(names[names.indexOf('check:generated') + 1], 'check:signoffs');
  const whole = path.join(main.work, 'whole');
  cpSync(main.folder, whole, { recursive: true, filter: (from) => path.basename(from) !== '.git' });
  // Every component that is built, on each platform, so that each kind of entry is in the log.
  const files = filesOf(whole);
  const { cards, isBuilt } = readComponents(whole);
  const open = [...cards.keys()].flatMap((id) => ['desktop', 'mobile'].filter((platform) => isBuilt(id, platform)).map((platform) => ({ id, platform })))
    .filter(({ id }) => !SIGNED.includes(id));
  more(files, ...open.map(({ id, platform }) => entryOf(whole, id, { platform })));
  for (const id of new Set(open.map((item) => item.id))) files.lifecycle(id, 'promoted');
  const { status, stdout, stderr } = spawnSync('npm', ['run', 'check:catalog', '--', '--candidate', whole, '--base', unsigned, '--git-root', main.folder], {
    cwd: main.folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...env, CAELOS_CHECK_ENGINE_SKIP: 'this test is about the sign-offs' } });
  assert.equal(status, 0, `${stdout}${stderr}`);
  assert.match(stdout, new RegExp(`check:signoffs: ${3 + open.length} sign-offs hold`));
});
