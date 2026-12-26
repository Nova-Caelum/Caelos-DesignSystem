// After Verify-diff: a component whose measured style differs from the source screen, with no written reason, stops the
// run for a person. The answer belongs to one platform, component, property, source value and built value, in every place
// that has them.
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NONE } from '../lib/card-needs.mjs';
import {
  LOW_CONFIDENCE, answerTo, askPerson, keptAnswers, readJson, runAskingStep,
} from '../lib/confirm.mjs';

const ACCEPT = /^accept:\s*(\S[\s\S]*)$/u;
const COUNTS = ['unexplained', 'vanished', 'unrealised', 'changedUnmeasured'];
const read = (jobFolder, name) => readJson(path.join(jobFolder, name));

// The component of each place. A place has none where Match found none and no answer gave it a name.
function componentOf(jobFolder) {
  const named = new Map();
  const rows = (name, field) => (existsSync(path.join(jobFolder, name)) ? read(jobFolder, name)[field] : []);
  for (const { need, match } of rows('match.json', 'matches')) if (!match.startsWith('none')) named.set(need, match);
  for (const { id, needs } of rows('card-decisions.json', 'rows')) if (id !== NONE) needs.forEach((need) => named.set(need, id));
  return (need) => named.get(need);
}

// Every difference that Verify-diff could not explain, once for each component, property, source value and built value.
// Where a place has no component, the place stands for it, and `place` is true.
function differences(jobFolder) {
  const result = read(jobFolder, 'verify-diff.json');
  if (!COUNTS.every((name) => Number.isInteger(result[name])) || result.differences?.length !== result.unexplained) {
    throw new Error('verify-diff.json does not list every unexplained difference; rewind to verify-diff and run it again');
  }
  const failed = COUNTS.slice(1).filter((name) => result[name]);
  if (failed.length) throw new Error(`verify-diff.json counts ${failed.map((name) => `${result[name]} ${name}`).join(', ')}; no answer allows that`);
  const { platform } = read(jobFolder, 'job.json');
  const component = componentOf(jobFolder);
  const sets = new Map();
  for (const { need, property, original, rebuilt } of result.differences) {
    const found = component(need);
    const id = found ?? need;
    // The phone and the desktop are two interfaces: an answer for one never holds for the other.
    const key = JSON.stringify(['difference', platform, id, property, original, rebuilt]);
    if (!sets.has(key)) sets.set(key, { key, place: !found, component: id, property, original, rebuilt, needs: [] });
    const { needs } = sets.get(key);
    if (!needs.includes(need)) needs.push(need);
  }
  return [...sets.values()];
}

const line = ({ property, original, rebuilt }) => `${property}: the source screen has ${original}, the built screen has ${rebuilt}`;
const many = (count, one, more) => `${count} ${count === 1 ? one : more}`;

// One question for each component, about the differences that nobody accepted yet.
export function questions(jobFolder) {
  const kept = keptAnswers(jobFolder);
  const byComponent = Map.groupBy(differences(jobFolder), ({ component }) => component);
  return [...byComponent].map(([component, all]) => {
    const open = all.filter(({ key }) => !ACCEPT.test(kept.get(key) ?? ''));
    const about = open.length ? open : all;
    const needs = [...new Set(about.flatMap((set) => set.needs))];
    return {
      keys: about.map(({ key }) => key),
      text: [
        `${component} does not look like the source screen: ${many(new Set(about.map(({ property }) => property)).size, 'property', 'properties')} in ${many(needs.length, 'place', 'places')}`,
        ...about.map((set) => `- ${line(set)}`),
        `Places: ${needs.join(', ')}`,
      ],
      choices: 'accept:<reason> | stop',
      check: (answer) => (answer === 'stop' || ACCEPT.test(answer) ? undefined : 'accept needs a reason in words, and there is no other answer than these two'),
      // Another screen can use the same id for another place, so an answer about a place stays in its own job.
      shared: (answer) => answer !== 'stop' && !about.some(({ place }) => place),
    };
  });
}

// The differences that a person accepted, with the reason. Finish reports them. They are no decision about the design.
export function acceptedDifferences(jobFolder) {
  if (!existsSync(path.join(jobFolder, 'verify-diff.json'))) return [];
  const kept = keptAnswers(jobFolder);
  return differences(jobFolder).flatMap(({ key, place, ...set }) => {
    const [, reason] = ACCEPT.exec(kept.get(key) ?? '') ?? [];
    return reason ? [{ ...set, reason: reason.trim() }] : [];
  });
}

// Throws while one difference has no accepted answer. Finish and the end of every run ask this, whatever the chain is.
export function requireFaithfulCopy(jobFolder) {
  if (!existsSync(path.join(jobFolder, 'verify-diff.json'))) return;
  const kept = keptAnswers(jobFolder);
  const open = differences(jobFolder).filter(({ key }) => !ACCEPT.test(kept.get(key) ?? ''));
  if (open.length) {
    throw new Error(`the built screen differs from the source screen, and nobody accepted it:\n${open
      .map((set) => `- ${set.component}, ${line(set)} (${set.needs.join(', ')})`).join('\n')}`);
  }
}

export async function faithfulCopy(jobFolder) {
  const asked = questions(jobFolder);
  const message = askPerson(jobFolder, 'faithful-copy', LOW_CONFIDENCE, asked);
  if (message) return { paused: true, message };
  const kept = keptAnswers(jobFolder);
  const stopped = asked.filter((question) => answerTo(question, kept) === 'stop');
  if (stopped.length) {
    throw new Error(`you answered stop. ${stopped.map(({ text }) => text.join('\n')).join('\n')}\n`
      + 'Next: change the card or the decision, and rewind to the step that reads it. Or accept it: ae confirm --job '
      + `${path.resolve(jobFolder)} <n>='accept:<reason>'`);
  }
  writeFileSync(path.join(jobFolder, 'faithful-copy.json'), `${JSON.stringify({ accepted: acceptedDifferences(jobFolder) }, null, 2)}\n`);
  return { paused: false };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await runAskingStep('faithful-copy', faithfulCopy);
}
