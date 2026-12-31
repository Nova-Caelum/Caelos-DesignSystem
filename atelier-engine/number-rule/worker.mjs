#!/usr/bin/env node
// Places the typed numbers of one recipe card by Daniel's number rule (rule.mjs), and logs his yes on a token.
//   npm run numbers -- --card <id> --agent <name> --session <id> [--json] [--candidate <checkout>] [--date YYYY-MM-DD]
//   npm run numbers -- --card <id> --line <n> --words-file <file> --agent <name> --session <id>
//   npm run numbers -- --approve <token> [--platform shared] --words-file <file> --agent <name> --session <id>
// README.md says what each one does. It never commits, and a refusal changes no file.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { declarationFor, PLATFORMS, platformOf, serves } from '../lib/catalog-platform.mjs';
import { readCandidateJson, regularCandidatePath } from '../lib/git-candidate.mjs';
import { CSS_NAMES, has, isObject, kindOf, parseYaml, SCOPES, SHAPES, WORD_LIST } from '../lib/recipe-data.mjs';
import { typedValues } from '../lib/typed-values.mjs';
import { decide, numberTokens } from './rule.mjs';

const { isMap, isScalar, isSeq } = createRequire(import.meta.url)('yaml');

const EXTENSION = 'app.caelos';
export const FOUNDATION = 'token_catalog/00-foundations.tokens.json';
export const LOG = 'token_catalog/new-values.json';
const TYPES = { px: 'dimension', ms: 'duration', none: 'number' };

function readYaml(file, name) {
  const text = readFileSync(file, 'utf8');
  const parsed = parseYaml(text);
  if (parsed.problems.length) throw new Error(`${name}: ${parsed.problems[0]}`);
  return { ...parsed, text };
}
// The limits and the groups of the rule, from this checkout. A change of them in a candidate does not count.
export const readJobs = () => readYaml(new URL('jobs.yaml', import.meta.url), 'jobs.yaml').data;
function readLists(recipes) {
  const [scopes, shapes] = [SCOPES, SHAPES].map((name) => readYaml(path.join(recipes, name), `recipes/${name}`).data);
  return { scopes, shapes };
}

// ---------------------------------------------------------------- the typed numbers of a card

const named = (steps) => steps.filter((step) => typeof step === 'string').join(' > ');
// Each line of a card that has a value: its node, its steps, and the shape block that it is a slot of.
function* linesOf(node, steps = []) {
  if (isSeq(node)) for (const [index, item] of node.items.entries()) yield* linesOf(item, [...steps, index]);
  if (!isMap(node)) return;
  for (const { key, value } of node.items) {
    const at = [...steps, String(key.value ?? key)];
    if (isScalar(value) || isSeq(value)) yield { node: value, steps: at, inShape: node.has('shape') };
    yield* linesOf(value, at);
  }
}
// The place of a line for the rule: a CSS field, <field>.<slot>, or needs-from-host.<name>, which takes no number.
function placeOf(steps, inShape) {
  if (steps[1] === 'needs-from-host') return steps.slice(1).join('.');
  if (steps.at(-2) === 'container') return `${steps.at(-1)}-width`;
  return steps.slice(inShape ? -2 : -1).join('.');
}
// A colour with digits is no number, and neither is a link.
const NO_NUMBER = /\{[^}]*\}|#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)/gi;
const hasNumber = (text) => /(?<![\w-])[+-]?\.?\d/.test(text.replace(NO_NUMBER, ' '));

// Each typed number of a card: { line, place, typed, range }. The value check says which values are typed, so that nothing
// passes there and is changed here. It names the path of a line, or the path of a shape block and the slot.
function typedNumbers(folder, id, { document, lineAt, text }) {
  const findings = typedValues(folder);
  const fault = findings.find(({ file }) => ['token_catalog', SHAPES, WORD_LIST, CSS_NAMES].includes(file));
  if (fault) throw new Error(`${fault.file === 'token_catalog' ? '' : 'recipes/'}${fault.file}: ${fault.message}`);
  const mine = findings.filter(({ file }) => file === `${id}.yaml`);
  const numbers = [];
  for (const { node, steps, inShape } of linesOf(document.contents)) {
    const at = steps[1] === 'needs-from-host' ? steps.slice(0, 3) : steps;
    const starts = [`${named(at)}: `, ...(inShape ? [`${named(at.slice(0, -1))}: ${at.at(-1)} of the shape `] : [])];
    if (!mine.some(({ line, message }) => line === lineAt(at) && starts.some((start) => message.startsWith(start)))) continue;
    const typed = (typeof node.value === 'string' ? node.value : text.slice(...node.range)).trim();
    if (hasNumber(typed)) numbers.push({ line: lineAt(steps), place: placeOf(steps, inShape), typed, range: node.range });
  }
  return numbers;
}

// ---------------------------------------------------------------- what a person reads

const rounded = (distance) => Number(distance.toFixed(2));
const away = ({ distance }) => (distance ? `${distance}% away` : 'the same number');
const noNumber = ({ place }) => `${place} takes no number from the catalog. Remove the line, or ask Daniel`;
// A 0 is zero in every unit, so a 0% needs no shape and no other unit.
const PLAIN_ZERO = 'a zero needs no unit. Write a plain 0, then run this command again';
const isZeroShare = (typed) => typed.endsWith('%') && Number(typed.slice(0, -1)) === 0;
const WHY = {
  'needs-shape': ({ typed }) => (isZeroShare(typed) ? PLAIN_ZERO : 'it is not one single number, or it is a share of a size. Write it as a shape of recipes/shapes.yaml with one value in each slot, then run this command again'),
  shadow: () => 'a person names a shadow. Link a shadow of the catalog, or ask Daniel',
  negative: () => 'it is below zero, and a person decides about that. Ask Daniel',
  unit({ typed, place, takes }) {
    if (!takes.length) return noNumber({ place });
    if (isZeroShare(typed)) return PLAIN_ZERO;
    return `${place} takes ${takes.map((unit) => (unit === 'none' ? 'a number with no unit' : unit)).join(' or ')} here. Write it that way, then run this command again`;
  },
  'no-job': noNumber,
  'blank-platform': ({ token }) => declarationFor(token),
  'named-group': () => 'the values of this group have words for names, so a person names a new one. Link a value that is there, or ask Daniel',
};
const SAY = {
  link: (number) => `links ${number.token}, ${away(number)}`,
  open: (number) => `links ${number.token}, ${away(number)}, which was for ${number.from} only and is now for both platforms`,
  add: ({ token, nearest, distance }) => `gets the new token ${token}, ${nearest ? `${distance}% from ${nearest}` : 'the first one of its kind'}, and the card can use it`,
  draft: ({ token, nearest, distance }) => `gets the draft token ${token}, ${nearest ? `${distance}% from ${nearest}` : 'with no approved token to measure from'}, and the card waits for Daniel's yes`,
  wait: (number) => `links the draft token ${number.token}, ${away(number)}, and the card waits for Daniel's yes`,
  stop: (number) => `stays typed: ${WHY[number.reason](number)}`,
};

// ---------------------------------------------------------------- the changes

// The group that holds a token, and the name of the token in it.
function holderOf(foundations, token) {
  const keys = token.split('.');
  const name = keys.pop();
  return [keys.reduce((node, key) => (node[key] ??= {}), foundations), name];
}
const setInfo = (node, more) => { node.$extensions = { ...node.$extensions, [EXTENSION]: { ...node.$extensions?.[EXTENSION], ...more } }; };
const SIGNED = { lifecycle: 'promoted', status: 'canon' };
export const valueText = ({ number, unit }) => `${number}${unit === 'none' ? '' : unit}`;

function newToken(name, { number, unit }, state, platform) {
  return {
    $type: TYPES[unit],
    $value: unit === 'none' ? number : { value: number, unit },
    $extensions: { [EXTENSION]: {
      ...state, platform, decision: `Daniel's number rule of 2026-12-27. ${LOG} says where this value comes from`,
      family: name.split('.').slice(0, -1).join('.'), figmaName: name.split('.').slice(1).join('/'), formerPaths: [],
    } },
  };
}
// The text of a link in the place of a number. A quoted number keeps its quotes, and a block of text its empty lines.
function linkFor(source, token) {
  const quote = source.startsWith("'") ? "'" : '"';
  return `${quote}{${token}}${quote}${/\s*$/.exec(source)[0]}`;
}

// Places the typed numbers of the card `id` in the folder `recipes`. It writes no file: the new tokens go into `foundations`,
// their lines at the end of `log`, and the new text of the card is in the result. `by` is { date, agent, session }.
// `only` is { line, words }: the one number that Daniel wants exactly, and his words.
export function placeNumbers({ recipes, id, foundations, log, by, only, jobs = readJobs() }) {
  const file = `recipes/${id}.yaml`;
  const card = readYaml(path.join(recipes, `${id}.yaml`), file);
  if (kindOf(`${id}.yaml`, card.data) !== 'card' || !has(card.data, 'fixed')) throw new Error(`${file} is not a card. Correct --card`);
  const { platform, lifecycle } = card.data;
  if (lifecycle === 'promoted') throw new Error(`${file} is promoted: Daniel signed that look, and this command does not change it. A new version starts as a draft`);
  if (!PLATFORMS.includes(platform)) throw new Error(`${file} does not say its platform. Write platform: mobile, desktop or shared`);
  const lists = readLists(recipes);

  let numbers = typedNumbers(recipes, id, card);
  if (only) {
    const lines = [...new Set(numbers.map(({ line }) => line))];
    numbers = numbers.filter(({ line }) => line === only.line);
    if (!numbers.length) throw new Error(`line ${only.line} of ${file} has no typed number. The lines with one: ${lines.join(', ') || 'none'}`);
    if (numbers.length > 1) throw new Error(`line ${only.line} of ${file} has ${numbers.length} typed numbers, and his words are for one. Put each number on its own line`);
  }

  const placed = numbers.map(({ line, place, typed, range }) => {
    const { number, unit, takes, ...found } = decide({ typed, place, platform, exact: Boolean(only) }, { jobs, ...lists, foundations, log });
    const { decision, reason, token, nearest, from } = found;
    const distance = found.distance === null ? null : rounded(found.distance);
    let next = null;
    if (decision !== 'stop') {
      const [holder, name] = holderOf(foundations, token);
      holder[name] ??= newToken(token, { number, unit }, decision === 'draft' ? { lifecycle: 'draft', status: 'draft' } : SIGNED, platform);
      if (decision === 'open') setInfo(holder[name], { platform: 'shared' });
      if (only) setInfo(holder[name], SIGNED);
      const serving = platformOf(foundations, token);
      if (only || ['open', 'add', 'draft'].includes(decision)) {
        log.push({ date: by.date, decision: only ? 'approve' : decision, token, value: valueText({ number, unit }), platform: serving, from, nearest, distance,
          card: id, field: place, typed, agent: by.agent, session: by.session, ...(only && { words: only.words }) });
      }
      const opens = decision === 'open' || !serves(serving, platform);
      if (!only && ['open', 'draft', 'wait'].includes(decision)) next = `npm run numbers -- --approve ${token}${opens ? ' --platform shared' : ''} --words-file <file> --agent <name> --session <id>`;
    }
    const say = `${file}:${line} ${place} ${typed} ${SAY[decision]({ reason, token, nearest, distance, from, takes, place, typed })}.`;
    return { range, said: { file, line, field: place, typed, decision, reason, token, distance, nearest, from, say, next } };
  });
  const text = placed.filter(({ said }) => said.decision !== 'stop').sort((a, b) => b.range[0] - a.range[0])
    .reduce((whole, { range: [from, to], said }) => whole.slice(0, from) + linkFor(whole.slice(from, to), said.token) + whole.slice(to), card.text);
  return { card: id, platform, numbers: placed.map(({ said }) => said), text };
}

// Logs Daniel's yes on one token of the foundation, and makes it canon. `platform` is shared when he opened it for both.
export function approveToken({ token, platform, words, foundations, log, by }) {
  const found = numberTokens(foundations, []).find((one) => one.name === token);
  if (!found) throw new Error(`${token} is not a number in ${FOUNDATION}. Correct --approve`);
  const on = platform ?? found.platform;
  if (!on) throw new Error(`${declarationFor(token)}. Or add --platform shared, when Daniel said that it is for both`);
  const [holder, name] = holderOf(foundations, token);
  setInfo(holder[name], { ...SIGNED, platform: on });
  log.push({ date: by.date, decision: 'approve', token, value: valueText(found), platform: on, from: on === found.platform ? null : found.platform,
    nearest: null, distance: null, card: null, field: null, typed: null, agent: by.agent, session: by.session, words });
  return { token, platform: on, decision: 'approve', say: `${token} (${valueText(found)}) is approved for ${on === 'shared' ? 'both platforms' : on}, in his words.` };
}

// The near token that a landed card has in the place of a typed number: { token, value, distance }, from the rule as it answers
// now in the checkout of the card. Undefined when the rule gives no near token, or when the card does not have that one there.
// The three texts come from a file of a job, so they can be anything.
export function nearToken({ id, field, typed }, checkout = fileURLToPath(new URL('../..', import.meta.url))) {
  if (![id, field, typed].every((text) => typeof text === 'string')) return undefined;
  const context = { candidate: path.resolve(checkout) };
  const file = regularCandidatePath(context, `recipes/${id}.yaml`).absolute;
  if (!existsSync(file)) return undefined;
  const { data, document } = readYaml(file, `recipes/${id}.yaml`);
  if (!PLATFORMS.includes(data?.platform)) return undefined;
  const { decision, token, distance, ...found } = decide({ typed, place: field, platform: data.platform },
    { jobs: readJobs(), ...readLists(path.dirname(file)), ...readCatalog(context) });
  if (decision !== 'link' || !(distance > 0)) return undefined;
  // Fields that take the same tokens get the same answer, so the card says which one of them has it.
  const there = [...linesOf(document.contents)].some(({ node, steps, inShape }) => placeOf(steps, inShape) === field && node.value === `{${token}}`);
  return there ? { token, value: valueText(found), distance: rounded(distance) } : undefined;
}

// ---------------------------------------------------------------- the command

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
export const isDay = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);

function readLog(context) {
  const log = readCandidateJson(LOG, context);
  if (!Array.isArray(log) || !log.every((line) => isObject(line) && typeof line.token === 'string' && typeof line.decision === 'string')) {
    throw new Error(`${LOG}: the log is a list of lines, and each one has a token and a decision. Put the log of main back`);
  }
  return log;
}
const readCatalog = (context) => ({ foundations: readCandidateJson(FOUNDATION, context), log: readLog(context) });
// Writes all files, or none: when one cannot be written, the ones before it get their old text back.
function writeAll(files) {
  const old = files.map(({ file }) => readFileSync(file));
  try {
    for (const { file, text } of files) writeFileSync(file, text);
  } catch (error) {
    files.forEach(({ file }, index) => { try { writeFileSync(file, old[index]); } catch { /* It did not change. The first fault is the one to say. */ } });
    throw error;
  }
}

function main(args) {
  const { values } = parseArgs({ args, options: {
    card: { type: 'string' }, line: { type: 'string' }, approve: { type: 'string' }, platform: { type: 'string' }, 'words-file': { type: 'string' },
    agent: { type: 'string' }, session: { type: 'string' }, date: { type: 'string', default: today() }, candidate: { type: 'string', default: '.' }, json: { type: 'boolean' },
  } });
  const { card, approve, platform, line, agent, session, date } = values;
  if (!card === !approve) throw new Error('give --card <id>, or --approve <token>');
  for (const name of ['agent', 'session']) if (!values[name]?.trim()) throw new Error(`--${name} is missing. The log says who did it`);
  if (!isDay(date) || date > today()) throw new Error('--date is a day, YYYY-MM-DD, and not after today');
  if (platform !== undefined && !approve) throw new Error('--platform goes with --approve. A card says its own platform');
  if (platform !== undefined && platform !== 'shared') throw new Error('--platform takes only shared. It opens a token to both platforms');
  if (approve ? line !== undefined : (line === undefined) !== (values['words-file'] === undefined)) throw new Error('--line and --words-file go together, with --card: his words are for one number, never for a whole card');
  if (line !== undefined && !/^[1-9]\d*$/.test(line)) throw new Error('--line is the number of a line in the card');
  const wordsFile = values['words-file'];
  const words = wordsFile && existsSync(wordsFile) ? readFileSync(wordsFile, 'utf8').replace(/\r?\n$/, '') : '';
  if ((approve || wordsFile !== undefined) && !words.trim()) throw new Error('--words-file has to be a file with what Daniel said, letter for letter');

  const context = { candidate: path.resolve(values.candidate) };
  const at = (file) => regularCandidatePath(context, file).absolute;
  const cardFile = card && at(`recipes/${card}.yaml`);
  if (card && !existsSync(cardFile)) throw new Error(`recipes/${card}.yaml is not there. Correct --card`);
  const catalog = readCatalog(context);
  const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
  const before = { foundations: json(catalog.foundations), log: json(catalog.log) };
  const rest = { ...catalog, by: { date, agent, session } };
  const { text, ...said } = approve ? approveToken({ token: approve, platform, words, ...rest })
    : placeNumbers({ recipes: path.dirname(cardFile), id: card, only: line && { line: Number(line), words }, ...rest });
  // A file is written only when what it says changed, so that a link leaves the catalog as it is.
  writeAll([
    ...(said.numbers?.some(({ decision }) => decision !== 'stop') ? [{ file: cardFile, text }] : []),
    ...[['foundations', FOUNDATION], ['log', LOG]].filter(([name]) => json(catalog[name]) !== before[name]).map(([name, file]) => ({ file: at(file), text: json(catalog[name]) })),
  ]);
  return said;
}

// What a run says without --json.
function linesFor({ card, numbers, say }) {
  if (!numbers) return [say];
  if (!numbers.length) return [`No typed number is on recipes/${card}.yaml.`];
  return numbers.flatMap(({ decision, token, say: sentence, next }) => [
    sentence,
    ...(decision === 'add' ? [`  Tell Daniel at the end of your turn that ${token} is a new token, and why.`] : []),
    ...(next ? [`  Ask Daniel at the end of your turn to sign off ${token}. After his yes, the driver runs: ${next}`] : []),
  ]);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  try {
    const said = main(args);
    console.log(asJson ? JSON.stringify(said, null, 2) : linesFor(said).join('\n'));
  } catch (error) {
    if (asJson) console.log(JSON.stringify({ error: `${error.message}.` }));
    else console.error(`numbers: ${error.message}.`);
    process.exitCode = 1;
  }
}
