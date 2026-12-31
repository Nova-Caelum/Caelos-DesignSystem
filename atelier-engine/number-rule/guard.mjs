#!/usr/bin/env node
// Refuses a change that goes around Daniel's number rule (rule.mjs). It is one check of npm run check:catalog.
//   npm run check:numbers -- [--base <ref>] [--candidate <checkout>] [--git-root <repository>] [--json]
// README.md says what each refusal is about. The candidate is read as data: no code of it runs, and the rule and its limits
// come from this checkout.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { PLATFORMS, platformOf, serves } from '../lib/catalog-platform.mjs';
import { baseTree, candidateFiles, createContext, git, guardBaseNone, options, readCandidateJson, readTreeJson, regularCandidatePath, treeFiles } from '../lib/git-candidate.mjs';
import { has, isObject, kindOf, links, parseYaml, SCOPES, SHAPES } from '../lib/recipe-data.mjs';
import { decide, numberTokens } from './rule.mjs';
import { readJobs } from './worker.mjs';

const EXTENSION = 'app.caelos';
const FOUNDATION = 'token_catalog/00-foundations.tokens.json';
const LOG = 'token_catalog/new-values.json';

// ---------------------------------------------------------------- the words of a refusal

const PLACE = 'npm run numbers -- --card <id> --agent <name> --session <id>';
const signOff = (token, shared) => `the driver runs: npm run numbers -- --approve ${token}${shared ? ' --platform shared' : ''} --words-file <file> --agent <name> --session <id>`;
const servesOnly = (platform) => (platform === 'shared' ? 'for both platforms' : platform ? `for ${platform} only` : 'for no platform that it names');
const measured = ({ nearest, distance }) => (!nearest ? 'no token to measure from' : distance ? `${distance}% from ${nearest}` : `the same number as ${nearest}`);

// ---------------------------------------------------------------- the numbers

const textOf = ({ number, unit }) => `${number}${unit === 'none' ? '' : unit}`;

// Each value of the foundation, also one inside another value, which numberTokens does not see.
function* valuesOf(node, keys = []) {
  if (!isObject(node)) return;
  if (has(node, '$value')) yield { keys, name: keys.join('.'), node };
  for (const [key, child] of Object.entries(node)) if (!key.startsWith('$')) yield* valuesOf(child, [...keys, key]);
}

// The status of a token in words. The build reads the two fields apart, so each one counts.
function statusOf(node) {
  const { status = 'none', lifecycle = 'none' } = node.$extensions?.[EXTENSION] ?? {};
  return { 'canon promoted': 'approved', 'draft draft': 'a draft' }[`${status} ${lifecycle}`] ?? `a token with status ${status} and lifecycle ${lifecycle}`;
}

// The numbers of a foundation by name. `text` is what a number says, such as 16px. It is null where the rule cannot read it:
// a number that is written as text or as a link, that is inside another token, or that has a key with a point in it. So is all
// else in a group of numbers. `old` has the numbers of the base.
function numbersOf(foundations, jobs, old = new Map()) {
  const numbers = new Map(numberTokens(foundations, []).map((token) => [token.name, { ...token, text: textOf(token) }]));
  const groups = [...jobs.groups.map(({ group }) => group), ...[...old.keys()].map((name) => name.slice(0, name.lastIndexOf('.')))];
  for (const { keys, name, node } of valuesOf(foundations)) {
    if (numbers.has(name) && !keys.some((key) => key.includes('.'))) {
      numbers.get(name).status = statusOf(node);
      continue;
    }
    const { $value: value, $type: type } = node;
    const isNumber = typeof value === 'number' || has(value, 'unit') || ['dimension', 'number', 'fontWeight', 'duration'].includes(type);
    if (isNumber || groups.some((group) => name.startsWith(`${group}.`))) numbers.set(name, { name, raw: JSON.stringify(value), text: null });
  }
  return numbers;
}

// What this change does to a number, in words. Empty when it does nothing.
function changeOf(old, now) {
  if (!old) return 'is new';
  const said = ({ text, raw, status, platform }) => (text === null ? [raw] : [text, status, servesOnly(platform)]);
  const [before, after] = [said(old), said(now)];
  return after.flatMap((words, index) => (words === (before[index] ?? words) ? [] : [`was ${before[index]} and is ${words} now`])).join(', ');
}

// ---------------------------------------------------------------- the log

const FIELDS = ['date', 'decision', 'token', 'value', 'platform', 'from', 'nearest', 'distance', 'card', 'field', 'typed', 'agent', 'session'];
const ONE = ['mobile', 'desktop'];
// The same day as in worker.mjs.
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const isDay = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);
// A sign that nobody can see does not count.
const filled = (value) => typeof value === 'string' && /[^\s\p{C}]/u.test(value);

// What is wrong with the fields of one line, as a list of sentences without their point.
function faultsOf(line) {
  if (!isObject(line)) return ['it is no line of this log'];
  const { date, decision, platform, from, nearest, distance } = line;
  const [approve, open] = [decision === 'approve', decision === 'open'];
  const known = approve ? [...FIELDS, 'words'] : FIELDS;
  const names = [
    ...known.filter((name) => !has(line, name)).map((name) => `"${name}" is missing`),
    ...Object.keys(line).filter((name) => !known.includes(name)).map((name) => (name === 'words' ? 'only an approve line has "words"' : `no line has "${name}"`)),
  ];
  if (names.length) return names;
  // His words about a token, and not about a number on a card.
  const noCard = approve && ['card', 'field', 'typed'].every((name) => line[name] === null);
  const texts = ['token', 'value', 'agent', 'session', ...(approve ? ['words'] : []), ...(noCard ? [] : ['card', 'field', 'typed'])];
  return [
    ...texts.filter((name) => !filled(line[name])).map((name) => `"${name}" has to be a text that is not empty`),
    !['add', 'draft', 'open', 'approve'].includes(decision) && '"decision" has to be add, draft, open or approve',
    !isDay(date) ? '"date" has to be a day, YYYY-MM-DD' : date > today() && '"date" is after today',
    !(open ? ['shared'] : PLATFORMS).includes(platform) && `"platform" has to be ${open ? 'shared, because the line opens the token to both' : 'mobile, desktop or shared'}`,
    !(open ? ONE : approve ? [null, ...ONE] : [null]).includes(from) && `"from" has to be ${open ? 'the old platform' : approve ? 'the old platform or null' : 'null'}`,
    !(nearest === null ? distance === null && !open : filled(nearest) && Number.isFinite(distance) && !noCard) && '"nearest" and "distance" have to be a token and a number, or both null',
  ].filter(Boolean);
}

// ---------------------------------------------------------------- the judgment of the numbers

// The two lists that say which groups a place takes. They come from the candidate, and check:recipe-cards guards them.
function readLists(context) {
  const usable = {
    [SCOPES]: (data) => Array.isArray(data?.scopes) && data.scopes.every((entry) => Array.isArray(entry?.properties) && Array.isArray(entry.takes)),
    [SHAPES]: (data) => isObject(data?.shapes) && Object.values(data.shapes).every((shape) => Array.isArray(shape?.fields) && isObject(shape.slots)),
  };
  const [scopes, shapes] = [SCOPES, SHAPES].map((name) => {
    const data = readYaml(`recipes/${name}`, context);
    if (!usable[name](data)) throw new Error(`recipes/${name}: it is not the list that the number rule reads. Put the file of main back`);
    return data;
  });
  return { scopes, shapes };
}

// Puts the token of a line into a foundation, the way the line says it.
function putToken(foundations, { decision, token, platform }, { number, unit }) {
  const keys = token.split('.');
  const name = keys.pop();
  const holder = keys.reduce((node, key) => {
    // Only own keys, so that a name such as __proto__ reaches nothing else.
    if (!Object.hasOwn(node, key)) node[key] = {};
    // A token of the base that is a group now.
    delete node[key].$value;
    return node[key];
  }, foundations);
  holder[name] = { $value: unit === 'none' ? number : { value: number, unit }, $extensions: { [EXTENSION]: { status: decision === 'draft' ? 'draft' : 'canon', platform } } };
}

// A number that changed and that no new line is about. `added` is { line, index } for each new line of the log.
function refuseUnexplained({ added, old, now, changed }, refuse) {
  for (const name of changed) {
    if (added.some(({ line }) => line?.token === name)) continue;
    const { text, raw, approved } = now.get(name);
    const was = old.get(name);
    refuse('no-log-line', FOUNDATION, name.split('.'), name, `${name} (${text ?? raw}) ${changeOf(was, now.get(name))}, and no new line of ${LOG} says where that comes from.`,
      was && (text === null || (was.approved && !approved)) ? 'Put it back. The log has no line for a change like this one.'
        : text === null ? `Take it out. Write the number with its unit on the card, and run ${PLACE}.`
          : `${was ? 'Put it back' : `Take it out, write ${text} on the card, and run ${PLACE}`}. When Daniel asked for exactly this, ${signOff(name)}.`);
  }
}

// The new lines with a missing or a wrong field. It says whether there was one.
function refuseFaulty({ added }, refuse) {
  const faulty = added.map(({ line, index }) => ({ line, index, faults: faultsOf(line) })).filter(({ faults }) => faults.length);
  for (const { line, index, faults } of faulty) {
    refuse('bad-line', LOG, [index], filled(line?.token) ? line.token : null, `Entry ${index + 1} of the log is wrong: ${faults.join(', ')}.`, 'Take the entry out, and let npm run numbers write it.');
  }
  return faulty.length > 0;
}

// Does the rule again for each new line: from the numbers and the log of the base, with the lines before it put in.
function replay({ jobs, foundations, oldLog, added, old, now, changed, context }, refuse) {
  const linesAbout = (name) => added.filter(({ line }) => line.token === name);
  const lists = readLists(context);
  const state = structuredClone(foundations);
  const said = [...oldLog];
  const differing = new Set();
  const differs = ({ line: { token, decision }, index }, what) => {
    if (differing.has(index)) return;
    differing.add(index);
    refuse('log-differs', LOG, [index], token, `Entry ${index + 1} of the log, about ${token}: ${what}.`, decision === 'approve'
      ? `Take the entry out. When Daniel said yes to what the foundation says now, ${signOff(token)}.`
      : `Take the token and its entry out, write the number on the card again, and run ${PLACE}. The command writes both.`);
  };

  // What the rule says about the number of a line. `exact` asks for the token of exactly this number.
  const ask = ({ typed, field, platform }, exact) => {
    try {
      const found = decide({ typed, place: field, platform, exact }, { jobs, ...lists, foundations: state, log: said });
      return { ...found, distance: found.distance === null ? null : Number(found.distance.toFixed(2)) };
    } catch (error) { return { decision: 'stop', reason: error.message }; }
  };
  // What a line says wrong, or undefined. `here` is its token in the foundation of the candidate.
  const judgeLine = (line, here) => {
    const { decision, token, value, from, typed, field } = line;
    const isNew = ['add', 'draft'].includes(decision);
    const there = numberTokens(state, said).find(({ name }) => name === token);
    if (value !== here.text) return `it says ${value}, and the foundation says ${here.text}`;
    if (isNew && there) return `it says ${decision}, and the token was there before this line`;
    if (decision === 'open' && !there) return 'it says open, and the token was not there before this line';
    if (from !== null && from !== there?.platform) return `it says that the token was for ${from} only, and it was ${there ? servesOnly(there.platform) : 'not there'}`;
    // His words about a token, and not about a number on a card.
    if (typed === null) return undefined;

    const exact = ask(line, true);
    const rule = decision === 'approve' ? exact : ask(line, false);
    const isNear = ['link', 'open', 'wait'].includes(rule.decision) || rule.reason === 'blank-platform';
    if (rule.decision === 'stop' && !isNear) return `the rule adds no token for ${typed} in ${field} (${rule.reason})`;
    if (decision !== 'open' && exact.decision !== 'stop' && textOf(exact) !== value) return `the card had ${typed}, and that is not ${value}`;
    const inHisWords = linesAbout(token).some(({ line: other }) => other.decision === 'approve');
    if (isNew && !inHisWords) {
      const at = [FOUNDATION, token.split('.'), token];
      if (isNear) {
        refuse('near-token', ...at, `${token} (${value}) is ${measured(rule)}${now.has(rule.nearest) ? '' : ', which this change takes out'}. Up to ${jobs.link}% away, a card uses the token that is there.`,
          `Take ${token} and its entry in the log out, write ${typed} on the card again, and run ${PLACE}. The card then uses ${rule.nearest}. When Daniel wants exactly ${value}, ${signOff(token)}.`);
      } else if (rule.decision === 'draft' && here.approved) {
        refuse('too-far', ...at, `${token} (${value}) is approved and has ${rule.nearest ? `a distance of ${measured(rule)}, the nearest number that Daniel stands behind` : 'no number near it that Daniel stands behind'}. More than ${jobs.add}% away, he signs a number first.`,
          `Show ${value} to Daniel. After his yes, ${signOff(token)}.`);
      } else if (rule.token !== token) return `the rule gives ${typed} in ${field} the name ${rule.token}`;
      else if (rule.decision === 'add' && decision === 'draft') return 'it says draft, and the rule adds this number as an approved token';
    }
    if (!isNew && (rule.token !== token || (decision === 'open' && rule.decision !== 'open'))) return `the rule gives ${typed} in ${field} the token ${rule.token}${rule.token === token ? ', and does not open it' : ''}`;
    if (line.nearest !== rule.nearest || line.distance !== rule.distance) return `it says ${measured(line)}, and the rule finds ${measured(rule)}`;
    return undefined;
  };

  for (const entry of added) {
    const { line, index } = entry;
    const { decision, token, value } = line;
    const here = now.get(token);
    if (!here || (!changed.has(token) && decision !== 'approve')) {
      refuse('bad-line', LOG, [index], token, `Entry ${index + 1} of the log is about ${token}, and ${here ? 'this change does not touch that number' : 'no number of the foundation has that name'}.`, 'Take the entry out.');
      continue;
    }
    if (here.text === null) {
      differs(entry, `it says ${value}, and the foundation holds ${here.raw}, which is no plain number of its own`);
      continue;
    }
    const wrong = judgeLine(line, here);
    if (wrong) differs(entry, wrong);
    putToken(state, line, here);
    said.push(line);
  }

  // What the lines add up to, against what the foundation says.
  const end = new Map(numberTokens(state, []).map((token) => [token.name, token]));
  for (const name of new Set(added.map(({ line }) => line.token))) {
    const here = now.get(name);
    const lines = linesAbout(name).filter(({ line }) => changed.has(name) || line.decision === 'approve');
    if (!here || here.text === null || !lines.length) continue;
    const last = (decision) => lines.findLastIndex(({ line }) => line.decision === decision);
    if (changed.has(name) && (old.has(name) || last('open') >= 0) && last('approve') <= last('open')) {
      const opened = last('open') >= 0;
      refuse('not-signed', FOUNDATION, name.split('.'), name, `${name} (${here.text}) ${opened ? `was for ${lines[last('open')].line.from} only and is for both platforms now` : changeOf(old.get(name), here)}, and the log does not have Daniel's words about it.`,
        `Show it to Daniel. After his yes, ${signOff(name)}. Without it, put the token back.`);
    }
    const { approved, platform } = end.get(name);
    if (approved !== here.approved || platform !== here.platform) {
      const words = (token) => `${token.approved ? 'approved' : 'a draft'} and ${servesOnly(token.platform)}`;
      differs(lines.at(-1), `the token is ${words({ approved, platform })} there, and the foundation says ${words(here)}`);
    }
  }
}

// ---------------------------------------------------------------- the links

function readYaml(file, context) {
  const { absolute } = regularCandidatePath(context, file);
  if (!existsSync(absolute)) throw new Error(`${file}: it is not there. Put the file of main back`);
  const parsed = parseYaml(readFileSync(absolute, 'utf8'));
  if (parsed.problems.length) throw new Error(`${file}: ${parsed.problems[0]}`);
  return parsed.data;
}

// Each link in a file of the catalog or of recipes/, with the keys down to it. A note in a card is no link.
function* linksIn(node, keys = []) {
  if (typeof node === 'string') for (const link of links(node)) yield { link, keys };
  else if (node !== null && typeof node === 'object') for (const [key, child] of Object.entries(node)) yield* linksIn(child, [...keys, key]);
}
const cardPlatform = (file, data) => (file.endsWith('.yaml') && kindOf(path.basename(file), data) === 'card' ? data?.platform : undefined);

// The new links to a number that waits, and those of a card to a token that does not serve it. On a card, a link is of today
// when the base has it anywhere on the card, for the same platform. In every other file it has to be at the same place, or an
// old token could move to a draft that its file links already.
function judgeLinks({ context, tree, atBase, foundations, now, waiting }, refuse) {
  const files = [
    ...candidateFiles(context, 'recipes').filter((file) => file.endsWith('.yaml')).map((file) => ({
      file, data: readYaml(file, context), old: () => parseYaml(git(context, ['show', `${tree}:${file}`])).data })),
    ...candidateFiles(context, 'token_catalog').filter((file) => file.endsWith('.tokens.json') && file !== FOUNDATION).map((file) => ({
      file, data: readCandidateJson(file, context), old: () => readTreeJson(file, tree, context) })),
  ].map((one) => ({ ...one, found: [...linksIn(one.data)] }));

  // The links in the value of each token, so that a link can be followed down to the foundation.
  const below = new Map();
  for (const { link, keys } of [...linksIn(foundations), ...files.flatMap(({ found }) => found)]) {
    const end = keys.indexOf('$value');
    const name = keys.slice(0, end).join('.');
    if (end > 0) below.set(name, [...(below.get(name) ?? []), link]);
  }
  const reach = (link, seen = new Set()) => {
    if (!seen.has(link)) { seen.add(link); (below.get(link) ?? []).forEach((one) => reach(one, seen)); }
    return seen;
  };
  const waitingBelow = (link) => { const names = reach(link); return waiting.filter((name) => names.has(name)); };

  for (const { file, data, old, found } of files) {
    const platform = cardPlatform(file, data);
    const isWrong = (link) => PLATFORMS.includes(platform) && platformOf(foundations, link) !== undefined && !serves(platformOf(foundations, link), platform);
    const idOf = ({ link, keys }) => (platform ? link : JSON.stringify([keys, link]));
    // Each one time, where it is first.
    const suspect = new Map();
    for (const one of found) if (!suspect.has(idOf(one)) && (isWrong(one.link) || waitingBelow(one.link).length)) suspect.set(idOf(one), one);
    // The base is read only where it matters.
    if (!suspect.size) continue;
    const before = atBase.has(file) ? old() : undefined;
    if (cardPlatform(file, before) === platform) for (const one of linksIn(before)) suspect.delete(idOf(one));
    for (const { link, keys } of suspect.values()) {
      for (const name of waitingBelow(link)) {
        const { text, platform: own } = now.get(name);
        refuse('waiting-link', file, keys, name, `It links ${link}${link === name ? '' : `, which stands for ${name}`} (${text}), and that number waits for Daniel's yes.`,
          `Show ${text} to him. After his yes, ${signOff(name, platform && !serves(own, platform))}.`);
      }
      if (!isWrong(link)) continue;
      const own = platformOf(foundations, link);
      const needs = platform === 'shared' ? 'both platforms' : platform;
      refuse('wrong-platform', file, keys, link, `The card is for ${needs}, and ${link} ${own ? `is for ${own} only` : 'does not say its platform'}.`,
        `Link a token for ${needs}, or ask Daniel to open this one.${now.has(link) ? ` After his yes, ${signOff(link, true)}.` : ''}`);
    }
  }
}

// ---------------------------------------------------------------- the check

// { refusals: [{ code, file, line, token, say, next }], waiting: the tokens that wait for Daniel, count: the numbers that changed }
export function checkNumbers(values) {
  guardBaseNone(values);
  // The first commit of a repository has nothing to compare with.
  if (values.base === 'none') return { refusals: [], waiting: [], count: 0 };
  const context = createContext(values);
  const tree = baseTree(values.base, context);
  const atBase = treeFiles(tree, '', context);
  const jobs = readJobs();
  const [before, foundations] = [atBase.has(FOUNDATION) ? readTreeJson(FOUNDATION, tree, context) : {}, readCandidateJson(FOUNDATION, context)];
  if (!isObject(foundations)) throw new Error(`${FOUNDATION}: it has to hold the groups of the foundation. Put the file of main back`);
  const oldLog = atBase.has(LOG) ? readTreeJson(LOG, tree, context) : [];
  const isThere = candidateFiles(context, LOG).length > 0;
  const log = isThere ? readCandidateJson(LOG, context) : [];
  if (!Array.isArray(log)) throw new Error(`${LOG}: the log has to be a list of lines, and [] when it is empty. Put the log of main back`);

  const refusals = [];
  const parsed = new Map();
  // JSON is YAML too, and that reader knows the lines. It is slow, so it starts only for a refusal.
  const lineAt = (file, keys) => {
    if (!parsed.has(file)) parsed.set(file, parseYaml(readFileSync(path.join(context.candidate, file), 'utf8')));
    return parsed.get(file).lineAt(keys);
  };
  // `at` is a line, or the keys down to the place in the file.
  const refuse = (code, file, at, token, say, next) => refusals.push({ code, file, line: Array.isArray(at) ? lineAt(file, at) : at, token, say, next });

  const old = numbersOf(before, jobs);
  const now = numbersOf(foundations, jobs, old);
  const changed = new Set([...now.values()].filter((token) => changeOf(old.get(token.name), token)).map(({ name }) => name));

  const moved = oldLog.findIndex((line, index) => !isDeepStrictEqual(line, log[index]));
  if (atBase.has(LOG) && (!isThere || moved >= 0)) {
    refuse('log-changed', LOG, isThere ? [moved] : 1, null, isThere ? `Entry ${moved + 1} of the log is not the line that was there before: it is changed, moved or gone.` : 'The log is gone.',
      'Put the old lines back as they were, in the same order. New lines go after them.');
  } else {
    const added = log.slice(oldLog.length).map((line, index) => ({ line, index: index + oldLog.length }));
    const change = { jobs, foundations: before, oldLog, added, old, now, changed, context };
    refuseUnexplained(change, refuse);
    // The rule cannot run on a line with a fault, and each line is measured from the lines before it.
    if (!refuseFaulty(change, refuse) && added.length) replay(change, refuse);
  }

  // A token waits when it is not approved, or when it was opened and he did not say yes since then.
  const last = new Map(log.filter(isObject).map(({ token, decision }) => [token, decision]));
  const waiting = [...now.values()].filter(({ name, text, approved }) => text !== null && (!approved || last.get(name) === 'open')).map(({ name }) => name);
  judgeLinks({ context, tree, atBase, foundations, now, waiting }, refuse);
  return { refusals, waiting, count: changed.size };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  try {
    const { refusals, waiting, count } = checkNumbers(options(args.filter((arg) => arg !== '--json'), ['--base', '--candidate', '--git-root']));
    if (asJson) console.log(JSON.stringify({ refusals, waiting }, null, 2));
    else if (refusals.length) for (const { code, file, line, say, next } of refusals) console.error(`${file}:${line}: ${code}: ${say} ${next}`);
    else console.log(`check:numbers: New or changed numbers in the foundation: ${count}, each with its line in the log. Numbers that wait for Daniel's yes: ${waiting.join(', ') || 'none'}.`);
    if (refusals.length) process.exitCode = 1;
  } catch (error) {
    if (asJson) console.log(JSON.stringify({ refusals: [], waiting: [], error: `${error.message}.` }));
    else console.error(`check:numbers: ${error.message}.`);
    process.exitCode = 1;
  }
}
