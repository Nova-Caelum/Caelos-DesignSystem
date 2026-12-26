// The pause before a potential new component (Daniel, 2026-12-25): one question for each component that Match found
// nothing for, before a card is drafted. A known component without a card is not a question.
import { realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decided, exists, knownComponents, wrongNewId } from '../lib/card-needs.mjs';
import { NEW_COMPONENT, answerTo, askPerson, keptAnswers, keptDays, readJson, runAskingStep } from '../lib/confirm.mjs';

const ANSWER = /^(new|reuse):(\S+)$/u;

function checkAnswer(answer, design, kept) {
  if (answer === 'not-now') return undefined;
  const [, word, id] = ANSWER.exec(answer) ?? [];
  if (!word) return 'it is none of the three answers';
  // A kept answer made this component, so by now it can exist.
  if (word === 'new') return exists(id, design) ? (kept ? undefined : `it exists; answer reuse:${id}`) : wrongNewId(id, design);
  return exists(id, design) ? undefined : `there is no ${id} in the design system`;
}

// One question for each new component on a platform.
const keyOf = (platform, name) => JSON.stringify(['new', platform, name]);
const read = (jobFolder) => readJson(path.join(jobFolder, 'card-needs.json'));
const ask = ({ rows, platform }, design) => rows.filter(({ status }) => status === 'new').map(({ name, what, needs, inside }) => ({
  keys: [keyOf(platform, name)],
  text: [
    `${name}: Match found no component for it`, what, `Places: ${needs.join(', ')}`,
    ...(inside.length ? [`Inside it: ${inside.map(({ need }) => need).join(', ')}`] : []),
  ],
  choices: 'new:<id>, a full id such as controls.shared.stepper | reuse:<id>, an id that exists | not-now',
  check: (answer, kept) => checkAnswer(answer, design, kept),
  shared: () => true,
}));

export const questions = (jobFolder) => ask(read(jobFolder), knownComponents());

export function kindGate(jobFolder) {
  const needs = read(jobFolder);
  const design = knownComponents();
  const asked = ask(needs, design);
  const message = askPerson(jobFolder, 'kind-gate', NEW_COMPONENT, asked);
  if (message) return { paused: true, message };
  const kept = keptAnswers(jobFolder);
  const days = keptDays(jobFolder);
  const answers = new Map(asked.map((question) => {
    const [key] = question.keys;
    const [words, word, id] = ANSWER.exec(answerTo(question, kept)) ?? [];
    return [key, { id, ...(word === 'new' && { yes: { words, date: days.get(key) } }) }];
  }));
  const rows = decided(needs.rows, needs.platform, design, ({ name }) => answers.get(keyOf(needs.platform, name)));
  writeFileSync(path.join(jobFolder, 'card-decisions.json'), `${JSON.stringify({ ...needs, rows }, null, 2)}\n`);
  return { paused: false };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await runAskingStep('kind-gate', kindGate);
}
