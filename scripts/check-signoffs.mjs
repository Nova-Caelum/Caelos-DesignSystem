#!/usr/bin/env node
// A component is canon when Daniel signed it off. It can evolve like any other: a new version gets a new sign-off.
// `lifecycle: promoted` on a card means canon, and token_catalog/signoffs.json logs each sign-off. This check refuses:
//   a card that says promoted without a sign-off for each platform that it is built for, and one that says draft with all of them
//   a new version of a signed component that has no sign-off yet. atelier-engine/lib/card-signoffs.mjs says what that covers
//   an entry with a wrong field, or for a component that is not there
//   an entry of the base that is changed, moved or gone: the log only grows at its end
// On GitHub the log of main counts too, so that an old branch does not bring back what was there before a sign-off.
// No check can know that the words are really Daniel's. The candidate is read as data: no code of it runs.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

import { serves } from '../atelier-engine/lib/catalog-platform.mjs';
import {
  changesSince, componentFolders, lastSignoffs, notBuiltFile, readComponents, signoffsFile,
} from '../atelier-engine/lib/card-signoffs.mjs';
import { candidateFiles } from '../atelier-engine/lib/git-candidate.mjs';
import { withTree } from './check-landing.mjs';
import { baseTree, createContext, guardBaseNone, object, options, readCandidateJson, readTreeJson, treeFiles, trustedRoot } from './check-recipes.mjs';

export const PLATFORMS = ['desktop', 'mobile'];
const back = 'Only Daniel takes a sign-off back, and npm run signoff -- --withdraw logs that.';
const update = 'When this branch is older than that, bring it up to date with main: git merge origin/main. When you took it out, put it back: the log only grows.';

// ---------------------------------------------------------------- one entry

const text = (value) => typeof value === 'string' && value.trim() !== '';
const matches = (pattern) => (value) => typeof value === 'string' && pattern.test(value);
const day = (value) => matches(/^\d{4}-\d{2}-\d{2}$/)(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const only = (value, ...keys) => object(value) && Object.keys(value).sort().join() === keys.sort().join();
const sha256 = matches(/^[0-9a-f]{64}$/);
const hashes = (value) => object(value) && Object.values(value).every(sha256);
// An address, or a path from the top of a repository: a path on one computer shows nothing to anyone else.
const proof = (value) => only(value, 'where', 'shows') && matches(/^(?:https:\/\/\S+|[^\s/~:][^\n:]*)$/)(value.where) && text(value.shows);

// Each field of an entry: when it is right, and what it has to be.
export const FIELDS = {
  card: [text, 'the id of a card, such as overlays.shared.alert-permission'],
  platform: [(value) => PLATFORMS.includes(value), 'desktop or mobile'],
  lifecycle: [(value) => ['promoted', 'draft'].includes(value), 'promoted, or draft when Daniel takes his sign-off back'],
  date: [day, 'the day of his answer, YYYY-MM-DD'],
  words: [text, 'what Daniel said, letter for letter'],
  agent: [text, 'the name of the agent that he said it to'],
  session: [text, 'the id of the session in which he said it'],
  commit: [matches(/^[0-9a-f]{40}$/), 'the design system commit that he saw, with all of its 40 characters'],
  pull_request: [matches(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/),
    'the address of the pull request that built it, https://github.com/<owner>/<repository>/pull/<number>'],
  evidence: [(value) => Array.isArray(value) && value.length > 0 && value.every(proof),
    'a list with one thing or more, each { "where": "<an address or a path>", "shows": "<a few plain words>" }'],
  fingerprint: [(value) => only(value, 'card', 'files', 'drawings', 'values') && sha256(value.card) && sha256(value.values) &&
    hashes(value.files) && Object.keys(value.files).length > 0 && hashes(value.drawings), 'what npm run signoff writes. Nobody writes it by hand'],
};

const wrongFields = (entry) => [
  ...Object.entries(FIELDS).filter(([name]) => !Object.hasOwn(entry, name)).map(([name, [, says]]) => `"${name}" is missing. It has to be ${says}`),
  ...Object.entries(FIELDS).filter(([name, [right]]) => Object.hasOwn(entry, name) && !right(entry[name]))
    .map(([name, [, says]]) => `"${name}" is not right. It has to be ${says}`),
  ...Object.keys(entry).filter((name) => !Object.hasOwn(FIELDS, name)).map((name) => `"${name}" is not a field of a sign-off. Take it out`),
];

// ---------------------------------------------------------------- the log

const entryAt = ({ card, platform }, number) => `${signoffsFile}: entry ${number} (${card} on ${platform})`;

function wrongLog(log) {
  if (!Array.isArray(log)) return [`${signoffsFile}: it has to be a list of sign-offs, and [] when there is none.`];
  return log.flatMap((entry, index) => (object(entry) ? wrongFields(entry).map((wrong) => `${signoffsFile}: entry ${index + 1}: ${wrong}.`)
    : [`${signoffsFile}: entry ${index + 1} is not a sign-off. npm run signoff writes one.`]));
}

// The first entry that is not what it is at the base. The ones after it can only be wrong for the same reason.
function notGrown(log, before) {
  const index = before.findIndex((entry, place) => !isDeepStrictEqual(entry, log[place]));
  if (index < 0) return [];
  if (index < log.length) {
    return [`${entryAt(before[index], index + 1)} is not what it is at the base. The log only grows at its end. ` +
      'Put the entries of the base back as they were, and write a new one below them.'];
  }
  const { card, platform } = before[index];
  return [`${signoffsFile}: the last ${before.length - index} of the sign-offs of the base are not here, from entry ${index + 1} (${card} on ${platform}). ${update}`];
}

// ---------------------------------------------------------------- the entries and the components

// Why an entry cannot be for this component, or nothing.
export function wrongComponent({ card: id, platform }, { cards, isBuilt }) {
  if (!cards.has(id)) return `is a sign-off of a card that is not there. Put recipes/${id}.yaml back, or correct the id`;
  const card = cards.get(id);
  if (!serves(card.platform, platform)) {
    return `is a sign-off for a platform that the card does not serve: the card says platform: ${card.platform}. Correct the one that is wrong`;
  }
  return isBuilt(id, platform) ? undefined : `is a sign-off of a component that is not built: ${notBuiltFile} has it, with the reason. Build it first, then show it to Daniel`;
}

function wrongEntries(log, known, design) {
  const last = lastSignoffs(log);
  const signed = new Set();
  return log.flatMap((entry, index) => {
    const name = `${entry.card} on ${entry.platform}`;
    const at = entryAt(entry, index + 1);
    if (entry.lifecycle === 'draft') return signed.delete(name) ? [] : [`${at} takes back a sign-off that is not there. Take the entry out.`];
    signed.add(name);
    // An older entry can be about a component that is gone since then.
    const counts = index >= known || last.get(name).number === index + 1;
    const wrong = counts && wrongComponent(entry, design);
    return wrong ? [`${at} ${wrong}. ${back}`] : [];
  });
}

function wrongCards(last, { cards, isBuilt }) {
  return [...cards.values()].flatMap(({ id, lifecycle }) => {
    const built = PLATFORMS.filter((platform) => isBuilt(id, platform));
    const signed = built.filter((platform) => last.get(`${id} on ${platform}`)?.lifecycle === 'promoted');
    const say = (message) => `recipes/${id}.yaml: the card says ${lifecycle}, and ${message}`;
    if (lifecycle !== 'promoted') {
      if (!built.length || signed.length < built.length) return [];
      const when = signed.map((platform) => `for ${platform} on ${last.get(`${id} on ${platform}`).date}`);
      return [say(`Daniel signed it off ${when.join(' and ')}. Write lifecycle: promoted. ${back}`)];
    }
    if (!built.length) return [say('it is not built for any platform, so Daniel has not seen it. Write lifecycle: draft.')];
    return built.filter((platform) => !signed.includes(platform)).map((platform) => say(`Daniel has not signed it off for ${platform}. ` +
      'Write lifecycle: draft, and show it to him. When he says yes, npm run signoff logs it and writes the line.'));
  });
}

export function checkSignoffs(values, { trusted = trustedRoot } = {}) {
  guardBaseNone(values);
  const context = createContext(values);
  const tree = values.base === 'none' ? undefined : baseTree(values.base, context);
  const hasLog = tree && treeFiles(tree, signoffsFile, context).size > 0;
  const before = hasLog ? readTreeJson(signoffsFile, tree, context) : [];
  const here = candidateFiles(context, signoffsFile).length > 0;
  if (hasLog && !here) return { errors: [`${signoffsFile}: the log of the sign-offs is not here, and the base has it. ${update}`] };
  const log = here ? readCandidateJson(signoffsFile, context) : [];
  // The rest needs a log that can be read.
  const wrong = wrongLog(log);
  const errors = wrong.length ? wrong : notGrown(log, before);
  if (errors.length) return { errors };

  const design = readComponents(context.candidate);
  const last = lastSignoffs(log);
  errors.push(...wrongEntries(log, before.length, design), ...wrongCards(last, design));

  // What makes each component, here and at the base. A component that is not there has nothing.
  const partsOf = (entries, components) => entries.map((entry) => (wrongComponent(entry, components) ? undefined : components.parts(entry.card, entry.platform)));
  const atBase = (entries) => {
    try {
      return withTree(tree, componentFolders, context, (folder) => partsOf(entries, readComponents(folder)));
    } catch {
      return []; // Then a message says only that a value changed, and no component counts as the same as at the base.
    }
  };
  // The entries whose component is not what Daniel signed, each with what changed.
  const changed = (entries) => {
    const now = partsOf(entries, design);
    const found = entries.map((entry, index) => ({ entry, now: now[index] }))
      .filter(({ entry, now: parts }) => !parts || changesSince(entry.fingerprint, parts).length);
    const then = found.length ? atBase(found.map(({ entry }) => entry)) : [];
    return found.map(({ entry, now: parts }, index) => ({
      entry, changes: parts ? changesSince(entry.fingerprint, parts, then[index]) : ['the card is not there'],
      asAtBase: index in then && isDeepStrictEqual(parts, then[index]),
    }));
  };

  const signed = [...last.values()].filter((entry) => entry.lifecycle === 'promoted' && !wrongComponent(entry, design));
  const newVersions = changed(signed).map(({ entry: { card, platform, date }, changes }) => (
    `recipes/${card}.yaml: this component has a new version since Daniel signed it off for ${platform} on ${date}. What changed: ${changes.join('; ')}. ` +
      `The new version needs a new sign-off: show it to Daniel, and log his yes with npm run signoff -- --card ${card} --platform ${platform}. ` +
      'If nobody meant to change it, undo the change.'));
  errors.push(...newVersions);

  // Main can have a sign-off that an old branch does not know. A branch that leaves the component as it was at the base is
  // no danger to it. One that changes it is.
  if (realpathSync(trusted) !== realpathSync(context.candidate) && existsSync(path.join(trusted, signoffsFile))) {
    const main = readCandidateJson(signoffsFile, { candidate: trusted });
    const newer = [...lastSignoffs(main).values()].filter(({ lifecycle, number }) => lifecycle === 'promoted' && !log.some((entry) => isDeepStrictEqual(entry, main[number - 1])));
    for (const { entry: { card, platform, date }, changes } of changed(newer).filter(({ asAtBase }) => !asAtBase)) {
      errors.push(`recipes/${card}.yaml: main has a sign-off of this for ${platform}, of ${date}, that this branch does not have, ` +
        `and here the component is not what Daniel signed: ${changes.join('; ')}. Bring the branch up to date with main: git merge origin/main, then npm run build:all. ` +
        'If this check still names it then, the branch has a new version of it, and that needs a new sign-off.');
    }
  }
  return { errors, newVersions, signed: signed.length };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { errors, newVersions = [], signed } = checkSignoffs(options(process.argv.slice(2), ['--base', '--candidate', '--git-root']));
    // Daniel signs off a commit, so a new version is committed before his yes. Whoever commits it says what he will look at.
    // The workflows on GitHub never say it, so there it is refused until his yes is in the log.
    const show = process.env.CAELOS_SHOW_DANIEL?.trim();
    const waits = show && newVersions.length > 0 && errors.length === newVersions.length;
    if (waits) console.log(`check:signoffs: NOT SIGNED OFF. Daniel will look at: ${show}. Now run the skill component-canon-signoff and send him its page, in this same turn. GitHub refuses this until his yes is in the log.`);
    for (const error of errors) (waits ? console.log : console.error)(error);
    if (newVersions.length && !show) {
      console.error('To commit a new version so that Daniel can look at it: CAELOS_SHOW_DANIEL="<what he will look at>" git commit. Then run the skill component-canon-signoff and send him its page, in that same turn. GitHub refuses it until his yes is in the log.');
    }
    if (errors.length) process.exitCode = waits ? 0 : 1;
    else if (!signed) console.log('check:signoffs: no component is signed off yet.');
    else console.log(`check:signoffs: ${signed} ${signed === 1 ? 'sign-off holds' : 'sign-offs hold'}. Each signed component is still what Daniel signed.`);
  } catch (error) {
    console.error(`check:signoffs: ${error.message}`);
    process.exitCode = 1;
  }
}
