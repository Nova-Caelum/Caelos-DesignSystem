// The report of a run in plain words: what landed, what waits, and for what.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { cardsReport, writeCardsReport } from '../atelier-engine/lib/cards-report.mjs';
import { write } from './helpers/real-job.mjs';

const NOTE = { id: 'patterns.shared.note', line: 'props.variant', shown: 'All of them are filled.', source: 'app/note.css:4', detail: 'The underline variant is not on this screen.' };
const generated = {
  jobId: 'report', platform: 'mobile',
  landed: [{ id: 'patterns.shared.note', needs: ['one', 'two'], gaps: [NOTE], component: 'Note' }],
  drafts: [{ id: 'controls.shared.tab', file: 'drafts/controls.shared.tab.yaml', needs: ['tabs'], gaps: [], reasons: [
    { message: 'root: width is undecided', next: 'Decide this value', waitsFor: 'decision', shown: 'nine pixels', source: 'app/tab.css:9' },
    { message: 'value {a.b}: draft on mobile', next: 'Approve a.b for mobile', waitsFor: 'approval' },
    { message: 'behavior: no test for "close"', next: 'Write the behavior "close" and its test: src/behavior/x.ts', waitsFor: 'code' },
    { message: 'root holds {x}, which has no card yet', next: 'Land the card of x first', waitsFor: 'card' }] }],
  gaps: [{ id: 'none', name: 'meter', needs: ['usage-meter'], reason: 'meter is not in the design system, and the answer was not now', next: 'Answer new:<id>' }],
  components: [], needComponents: [],
};
function job(t, files = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'cards-report-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  write(folder, 'job.json', { id: 'report', platform: 'mobile' });
  for (const [name, value] of Object.entries(files)) write(folder, name, value);
  return folder;
}
const section = (text, title) => text.split(/^## /mu).find((part) => part.startsWith(title));

test('it says what landed, what is a draft, which values wait and which behavior waits', (t) => {
  const folder = job(t, { 'generated-components.json': generated });
  const text = cardsReport(folder).join('\n');
  assert.match(section(text, 'Cards that landed (1)'), /patterns\.shared\.note, as the component Note.*In: one, two/u);
  const draft = section(text, 'Cards that are still drafts (1)');
  assert.match(draft, /controls\.shared\.tab.*waits for 2 values, 1 behavior and 1 other thing/u);
  assert.match(draft, /root holds \{x\}, which has no card yet\. Next: Land the card of x first\./u);
  const values = section(text, 'Values that wait for a decision (2)');
  assert.match(values, /controls\.shared\.tab, root: width is undecided\. On the screen: nine pixels \(app\/tab\.css:9\)\. Next: Decide this value\./u);
  assert.match(values, /Next: Approve a\.b for mobile\./u);
  assert.match(section(text, 'Behavior that waits for code (1)'), /controls\.shared\.tab, .*"close"/u);
  assert.match(section(text, 'Components that are not there yet (1)'), /meter is not in the design system.*Next: Answer new:<id>\. In: usage-meter/u);
  assert.match(section(text, 'What the cards do not say (1)'), /patterns\.shared\.note, props\.variant: The underline variant is not on this screen\. On the screen: All of them are filled \(app\/note\.css:4\)\./u);
  // Each reason is said once.
  assert.equal(text.split('width is undecided').length, 2);
});

test('each low draft has its score and the reason of the model, once', (t) => {
  const [draft] = generated.drafts;
  const low = (id, score, reasons = []) => ({ ...draft, id, confidence: { score, reason: `Reason of ${id}.`, unsure: [] }, reasons: [...draft.reasons, ...reasons] });
  const drafts = [
    low('a.unread', 4, [{ message: "No person has read this card. The model's confidence is 4 of 10: Reason of a.unread.", next: 'Read the card', waitsFor: 'reading' }]),
    low('b.answered', 6), low('c.sure', 7), { ...draft, id: 'd.none', confidence: null },
  ];
  const text = section(cardsReport(job(t, { 'generated-components.json': { ...generated, drafts } })).join('\n'), 'Cards that are still drafts (4)');
  const lines = text.split('\n');
  const under = (id) => lines.slice(lines.findIndex((line) => line.startsWith(`- ${id} `)) + 1).join('\n').split('\n- ')[0];
  assert.match(under('a.unread'), /^  - No person has read this card\. The model's confidence is 4 of 10: Reason of a\.unread\. Next: Read the card\.$/mu);
  assert.match(under('b.answered'), /^  - The model's confidence is 6 of 10: Reason of b\.answered\.$/mu);
  assert.match(under('d.none'), /^  - The model's confidence is no whole number from 0 to 10: The model gave no reason\.$/mu);
  assert.equal(text.split("The model's confidence").length, 4, text);
});

test('each new value of the catalog and each number that took a near one has its card, the screen, the token and the distance', (t) => {
  const number = { id: 'patterns.shared.note', field: 'gap', typed: '35px', decision: 'add', token: 'base.space.px-35', nearest: 'base.space.px-30', distance: 14.29 };
  const near = { ...number, field: 'padding.block', typed: '8.5px', decision: 'link', token: 'base.space.px-8', nearest: 'base.space.px-8', distance: 5.88 };
  // The first number of its kind has nothing near.
  const first = { ...number, field: 'width', typed: '900px', token: 'base.size.px-900', nearest: null, distance: null };
  const text = cardsReport(job(t, { 'generated-components.json': { ...generated, numbers: [number, first, near] } })).join('\n');
  assert.equal(section(text, 'New values in the catalog (2)').trim(), ['New values in the catalog (2)', '',
    'Tell Daniel about these at the end of your turn.', '',
    '- patterns.shared.note, gap: the screen has 35px. It is the new token base.space.px-35, 14.29% away from base.space.px-30.',
    '- patterns.shared.note, width: the screen has 900px. It is the new token base.size.px-900.'].join('\n'));
  assert.equal(section(text, 'Numbers that took a near value (1)').trim(), ['Numbers that took a near value (1)', '',
    'Tell Daniel about these at the end of your turn.', '',
    '- patterns.shared.note, padding.block: the screen has 8.5px. The card has base.space.px-8, 5.88% away.'].join('\n'));
  // A job without such a number, and a file from before the rule, say nothing about it.
  assert.doesNotMatch(cardsReport(job(t, { 'generated-components.json': generated })).join('\n'), /New values|near value/u);
});

test('a number that waits for a yes reads well', (t) => {
  const reason = { message: "line 14: gap 60px is 50% away from base.space.px-30, so it becomes the token base.space.px-60 only with Daniel's yes",
    next: 'Add the card as recipes/controls.shared.tab.yaml and run the command', waitsFor: 'approval' };
  const [draft] = generated.drafts;
  const text = cardsReport(job(t, { 'generated-components.json': { ...generated, numbers: [], drafts: [{ ...draft, reasons: [reason] }] } })).join('\n');
  assert.match(section(text, 'Values that wait for a decision (1)'),
    /^- controls\.shared\.tab, line 14: gap 60px is 50% away from base\.space\.px-30, so it becomes the token base\.space\.px-60 only with Daniel's yes\. Next: Add the card as recipes\/controls\.shared\.tab\.yaml and run the command\.$/mu);
});

test('a component that the page could not use is there with what the app has to give', (t) => {
  const id = 'overlays.shared.alert-permission';
  const folder = job(t, {
    'generated-components.json': { ...generated, needComponents: [{ need: 'permission', id, component: 'AlertPermission' }, { need: 'plain', id: 'controls.shared.tab' }] },
    'assemble.json': { keptMarkup: [{ need: 'permission', reason: 'The app has to give messageBox first' }, { need: 'plain', reason: 'No component.' }] },
  });
  const text = section(cardsReport(folder).join('\n'), 'Components that the page does not use yet (1)');
  assert.match(text, /^- overlays\.shared\.alert-permission: The app has to give messageBox first\. In: permission$/mu);
});

test('it lists each accepted difference with its reason', (t) => {
  const difference = { need: 'send', state: 'rest', property: 'color', category: 'colour', original: 'old', rebuilt: 'new' };
  const folder = job(t, {
    'generated-components.json': { ...generated, landed: [], drafts: [], gaps: [] },
    'match.json': { matches: [{ need: 'send', match: 'controls.shared.button' }] },
    'verify-diff.json': { unexplained: 1, vanished: 0, unrealised: 0, changedUnmeasured: 0, differences: [difference] },
    'kind-confirm.json': { step: 'faithful-copy', answers: { [JSON.stringify(['difference', 'mobile', 'controls.shared.button', 'color', 'old', 'new'])]: { answer: 'accept: the new blue is right', at: new Date(0).toISOString() } } },
  });
  assert.match(section(cardsReport(folder).join('\n'), 'Differences from the source screen that a person accepted (1)'),
    /controls\.shared\.button, color: the source screen has old, the built screen has new\. Reason: the new blue is right\. In: send/u);
});

test('a chain without cards has no report', (t) => {
  const folder = job(t);
  assert.deepEqual(cardsReport(folder), []);
  assert.equal(writeCardsReport(folder), undefined);
  assert.equal(existsSync(path.join(folder, 'cards-report.md')), false);
});

test('the file has a review line and the report', (t) => {
  const folder = job(t, { 'generated-components.json': generated });
  const text = readFileSync(writeCardsReport(folder), 'utf8');
  assert.match(text, /^# Recipe cards of job report\n\n\*\*Daniel reviewed:\*\* no\n/u);
  assert.match(text, /The platform is mobile/u);
});
