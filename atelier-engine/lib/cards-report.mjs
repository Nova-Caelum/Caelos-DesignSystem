// What a run did with its recipe cards, in plain words. Finish and the scratch run write the same report.
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { onScreen, reasonLine } from '../steps/generate.mjs';
import { acceptedDifferences } from '../steps/faithful-copy.mjs';
import { inWords, isLow, readJson } from './confirm.mjs';

const VALUES = ['decision', 'approval', 'catalog'];
const sentence = (text) => `${text.replace(/\.$/u, '')}.`;
const count = (number, one, more) => (number ? [`${number} ${number === 1 ? one : more}`] : []);
const and = (parts) => [parts.slice(0, -1).join(', '), parts.at(-1)].filter(Boolean).join(' and ');
const places = (needs) => `In: ${needs.join(', ')}`;
const section = (title, lines, intro) => (lines.length
  ? ['', `## ${title} (${lines.filter((line) => line.startsWith('- ')).length})`, '', ...(intro ? [intro, ''] : []), ...lines] : []);

// The lines of the report, or none when the job has no step that makes components.
export function cardsReport(jobFolder) {
  const file = path.join(jobFolder, 'generated-components.json');
  if (!existsSync(file)) return [];
  const { platform, landed, drafts, gaps, needComponents, numbers = [] } = readJson(file);
  const page = path.join(jobFolder, 'assemble.json');
  const componentFor = new Map(needComponents.filter(({ component }) => component).map(({ need, id }) => [need, id]));
  const unused = existsSync(page) ? readJson(page).keptMarkup.filter(({ need }) => componentFor.has(need)) : [];
  const waiting = (kinds) => drafts.flatMap(({ id, reasons }) => reasons.filter(({ waitsFor }) => kinds.includes(waitsFor)).map((reason) => `- ${id}, ${reasonLine(reason)}`));
  const draftLines = drafts.flatMap(({ id, file: draft, needs, reasons, confidence }) => {
    const [values, code] = [VALUES, ['code']].map((kinds) => reasons.filter(({ waitsFor }) => kinds.includes(waitsFor)).length);
    const others = reasons.filter(({ waitsFor }) => ![...VALUES, 'code'].includes(waitsFor));
    const what = and([...count(values, 'value', 'values'), ...count(code, 'behavior', 'behaviors'), ...count(others.length, 'other thing', 'other things')]);
    // The reason of a card that no person has read says its score already.
    const score = isLow(confidence) && !reasons.some(({ waitsFor }) => waitsFor === 'reading') ? [`  - ${sentence(inWords(confidence).sentence)}`] : [];
    return [`- ${id} waits for ${what}. The card: ${draft}. ${places(needs)}`, ...others.map((reason) => `  - ${reasonLine(reason)}`), ...score];
  });
  // A line that waits for a value already has what the screen shows.
  const told = new Set(drafts.flatMap(({ id, reasons }) => reasons.flatMap(({ shown }) => (shown ? [`${id} ${shown}`] : []))));
  const notes = [...landed, ...drafts].flatMap(({ id, gaps: noted }) => noted.filter(({ shown }) => !told.has(`${id} ${shown}`)).map(({ line, detail, shown, source }) => (
    `- ${id}, ${line}: ${sentence(detail)}${onScreen({ shown, source })}`)));
  // What the number rule did to a number of a card that landed.
  const ruled = (title, kind, say) => section(title, numbers.filter(({ decision }) => decision === kind).map((number) => (
    `- ${number.id}, ${number.field}: the screen has ${number.typed}. ${say(number)}.`)), 'Tell Daniel about these at the end of your turn.');
  return [
    `The platform is ${platform}.`,
    ...section('Cards that landed', landed.map(({ id, component, needs }) => `- ${id}, as the component ${component}. ${places(needs)}`)),
    ...ruled('New values in the catalog', 'add', ({ token, nearest, distance }) => `It is the new token ${token}${nearest ? `, ${distance}% away from ${nearest}` : ''}`),
    ...ruled('Numbers that took a near value', 'link', ({ token, distance }) => `The card has ${token}, ${distance}% away`),
    ...section('Cards that are still drafts', draftLines),
    ...section('Values that wait for a decision', waiting(VALUES)),
    ...section('Behavior that waits for code', waiting(['code'])),
    ...section('Components that are not there yet', gaps.map(({ reason, next, needs }) => `- ${sentence(reason.replace(/\s+/gu, ' '))} Next: ${sentence(next)} ${places(needs)}`)),
    ...section('Components that the page does not use yet', unused.map(({ need, reason }) => `- ${componentFor.get(need)}: ${sentence(reason)} ${places([need])}`)),
    ...section('What the cards do not say', notes),
    ...section('Differences from the source screen that a person accepted', acceptedDifferences(jobFolder).map(({ component, property, original, rebuilt, reason, needs }) => (
      `- ${component}, ${property}: the source screen has ${original}, the built screen has ${rebuilt}. Reason: ${sentence(reason)} ${places(needs)}`))),
  ];
}

export function writeCardsReport(jobFolder) {
  const lines = cardsReport(jobFolder);
  if (!lines.length) return undefined;
  const file = path.join(jobFolder, 'cards-report.md');
  const { id } = readJson(path.join(jobFolder, 'job.json'));
  writeFileSync(file, `${[`# Recipe cards of job ${id}`, '', '**Daniel reviewed:** no', '', ...lines].join('\n')}\n`);
  return file;
}
