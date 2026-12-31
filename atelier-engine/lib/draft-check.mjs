#!/usr/bin/env node
// The card check for a drafted card. The model runs it while it writes, and the engine runs it on the answer:
//   node atelier-engine/lib/draft-check.mjs <design system checkout> <integrate.json> <platform>
// FORMAT is a finding of the format check, a card that is not the one asked for, or a value that CSS does not have. RAW is a
// value written by hand. BUILD is why the writer or the strict audit does not build the card, or a number that needs Daniel's
// yes. NUMBER is no fault: it tells which token the number rule (atelier-engine/number-rule/) gives to a number of the card.
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkFormat } from '../card-format/index.mjs';
import { cardAudit } from './card-audit.mjs';
import { isMap } from './card-parts.mjs';
import { writeCard } from './card-writer.mjs';
import { droppedValues } from './css-kept.mjs';
import { has, kindOf, parseYaml } from './recipe-data.mjs';
import { loadCatalog, loadRecipes } from './recipe.mjs';
import { typedValues } from './typed-values.mjs';
import { writtenByHand } from './written-by-hand.mjs';
import { FOUNDATION, LOG, placeNumbers, today } from '../number-rule/worker.mjs';
import { readCatalog } from '../steps/openeasel-template.mjs';

export { writtenByHand };

// The rules of the format check for a card that waits for another card, and for a word that is not in the list.
const WAITS_FOR_CARD = new Set(['component-unknown', 'family-unknown']);
const WAITS_FOR_WORD = new Set(['name-unknown', 'part-name-unknown', 'card-line-unknown', 'fixed-line-unknown', 'slot-line-unknown',
  'prop-line-unknown', 'piece-line-unknown']);

// What a card that the writer refuses waits for, and the next step in plain words.
const REFUSED = [
  [/^(.*) is undecided\. Decide it, then build the card\.$/, 'decision', () => 'Decide this value'],
  [/^value \{([^}]+)\}: (?:draft|unverified-status|unknown-platform|platform-mismatch|conflicting-platform) on (\w+), at \{?([^}\s]+?)\}?\. /, 'approval',
    ([, link, platform, at]) => `Approve ${at}${at === link ? '' : `, which ${link} uses,`} for ${platform}`],
  [/^behavior of (\S+): no test for "([^"]+)"$/, 'code', ([, id, key]) => (
    `Write the behavior "${key}" and its test: src/behavior/${id}.ts and tests/behavior/${id}.check.mjs`)],
  [/ has a behavior file, so (\S+) needs one /, 'code', ([, id]) => `Write src/behavior/${id}.ts and its test`],
  [/^glyph (\S+): no drawing at (\S+)$/, 'drawing', ([, glyph, file]) => `Add the drawing of ${glyph}, ${file}, or name another glyph`],
  [/^value \{/, 'catalog', () => 'Correct this value in the catalog'],
  [/^(\S+) is a \w+ card, not a (\w+) one$/, 'decision', ([, id, platform]) => `Decide if ${id} serves ${platform} too, or if ${platform} gets a component with its own id`],
  [/ a slot draws only one component today$/, 'engine', () => 'Keep the draft. A card cannot say yet which component each thing is, and Daniel decides how it says that'],
];
// `wrong` is what the model can put right. The other lines wait for a person or for code.
function refusal(id, reason) {
  for (const [pattern, waitsFor, next] of REFUSED) {
    const match = pattern.exec(reason);
    if (!match) continue;
    const message = reason.replace(/\. Decide it, then build the card\.$/, '').replace(`behavior of ${id}: `, 'behavior: ');
    return { kind: 'BUILD', id, message, next: next(match), waitsFor, wrong: false };
  }
  return { kind: 'BUILD', id, message: reason, next: 'Correct the card', waitsFor: 'correction', wrong: true };
}

// The lines at the top of a card that are not what they have to be: `asked` is { name: value }. The format check names a
// line that is not there.
export const wrongTop = (card, asked) => Object.entries(asked)
  .filter(([name, value]) => card[name] !== undefined && card[name] !== value)
  .map(([name, value]) => ({ message: `${name} is ${card[name]}, and it has to be ${value}`, next: `Write ${name}: ${value}` }));

// The card without its open lines. It is only for the browser: a wrong value counts also while another line is open.
const settled = (node) => {
  if (Array.isArray(node)) return node.map(settled);
  if (!isMap(node)) return node;
  return Object.fromEntries(Object.entries(node).filter(([, value]) => !(typeof value === 'string' && /\bundecided\b/.test(value)))
    .map(([key, value]) => [key, settled(value)]));
};
// The style sheet of a card for the browser, or the `reasons` why there is none. A value that waits for approval is CSS too.
export function sheetOf(card, { recipes, platform, audit }) {
  const accepting = { ...audit, value: () => [], sentence: () => [] };
  const { name, files, reasons } = writeCard(settled(card), { recipes, platform, audit: accepting });
  return files ? { card, css: files[`${name}.css`] } : { reasons };
}
// Each value on those sheets that CSS does not have. `tokens` is the text of tokens.css.
export const wrongValues = async (browser, sheets, tokens) => (await droppedValues(browser, sheets, tokens))
  .map(({ card: id, part, property, value }) => ({
    id, message: `${part}: ${property}: ${value} is not a value that CSS has`, next: 'Write a value that CSS has for this property',
  }));

// ---------------------------------------------------------------- the number rule

// The name of the engine in the log of new values.
export const ENGINE = 'atelier-engine';
const TOLD = new Set(['link', 'add']);
// Why a number needs Daniel's yes, in words that are true while the card is a draft: nothing of it is in the catalog yet.
const away = ({ nearest, distance }) => (!nearest ? 'has no approved token to measure from' : `is ${distance}% away from ${nearest}`);
const linked = ({ token, distance }) => `links ${token}, ${distance ? `${distance}% away` : 'the same number'}`;
const NEEDS_YES = {
  draft: (number) => `${away(number)}, so it becomes the token ${number.token} only with Daniel's yes`,
  wait: (number) => `${linked(number)}, and that token waits for Daniel's yes`,
  open: (number) => `${linked(number)}, and that token is for ${number.from} only until Daniel opens it`,
};
function needsYes(id, number) {
  const { line, field, typed, decision, next } = number;
  return {
    kind: 'BUILD', id, message: `line ${line}: ${field} ${typed} ${NEEDS_YES[decision](number)}`, waitsFor: 'approval', wrong: false,
    next: `Add the card as recipes/${id}.yaml and run npm run numbers -- --card ${id} --agent <name> --session <id>. `
      + `Show Daniel the number${decision === 'open' ? ' on the built card' : ''}. After his yes, the driver runs ${next}`,
  };
}

const RAW_NEXT = 'Link the catalog value that says the same, or write a shape or a word that the field takes. When there is none, do not guess and '
  + 'do not write undecided (it is for motion only): leave the line out and add a gap that asks Daniel';
const STOP_NEXT = 'When that is not possible, leave the line out and add a gap that asks Daniel';
const plain = (text) => text.toLowerCase().replace(/["'.]/g, '');
// Is this finding of the value check about the number that stopped? `field` is <field>, <field>.<slot> or needs-from-host.<name>.
function isAbout({ line, message }, { line: at, field, typed }) {
  const [name, part] = field.split('.');
  const colon = message.indexOf(': ');
  const [steps, said] = [message.slice(0, colon).split(' > '), message.slice(colon + 2)];
  if (name === 'needs-from-host') return steps[1] === name && steps[2] === part;
  if (line !== at) return false;
  if (part) return steps.at(-1) === name && said.startsWith(`${part} of the shape `);
  return [steps.at(-1), `${steps.at(-1)}-width`].includes(name) && (said.startsWith(typed) || said.startsWith('a list '));
}

// The numbers of a draft get their tokens in the scratch copy `folder`. A card that cannot be read, that is no draft or that is
// for the other platform keeps its numbers: its FORMAT line comes first.
function placeDraft(folder, { id, card }, platform, by) {
  const { data, problems } = parseYaml(card);
  if (problems.length || kindOf(`${id}.yaml`, data) !== 'card' || !has(data, 'fixed') || data.platform !== platform || data.lifecycle !== 'draft') return undefined;
  const files = [`recipes/${id}.yaml`, FOUNDATION, LOG];
  const old = files.map((file) => readFileSync(path.join(folder, file), 'utf8'));
  const [foundations, log] = old.slice(1).map((text) => JSON.parse(text));
  const { numbers, text } = placeNumbers({ recipes: path.join(folder, 'recipes'), id, foundations, log, by });
  const now = [text, ...[foundations, log].map((value) => `${JSON.stringify(value, null, 2)}\n`)];
  const writes = files.map((file, index) => ({ file, text: now[index] })).filter((write, index) => index === 0 || write.text !== old[index]);
  for (const write of writes) writeFileSync(path.join(folder, write.file), write.text);
  return { numbers, writes };
}

// The cards of `root` with `drafts` beside them, their numbers in place, and what each check finds in them. All of it is in a
// copy, so the checkout stays as it is. A draft can leave a value open, and `leftOpen` are the ones that the commit hook refuses.
function readWithDrafts(root, drafts, platform, by) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'caelos-drafts-'));
  try {
    const folder = path.join(temporary, 'recipes');
    for (const name of ['recipes', 'token_catalog']) cpSync(path.join(root, name), path.join(temporary, name), { recursive: true });
    for (const { id, card } of drafts) writeFileSync(path.join(folder, `${id}.yaml`), card);
    const placed = new Map(drafts.map((draft) => [draft.id, placeDraft(temporary, draft, platform, by)]));
    const catalog = loadCatalog(path.join(temporary, 'token_catalog'));
    return {
      placed, findings: checkFormat(folder, { draft: true, catalog }), typed: typedValues(folder, { catalog }),
      leftOpen: checkFormat(folder, { catalog }).filter(({ rule }) => rule === 'undecided-outside-motion'),
      recipes: loadRecipes(folder, { catalog }), catalog: readCatalog(temporary),
    };
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

export const openBrowser = () => createRequire(import.meta.url)('playwright').chromium.launch();

// `drafts` are { id, card, tier? }, where `card` is the text of the file. `builds` names the ones with nothing left to say.
// Without a browser `tested` is false, and only then can a value that CSS does not have pass.
// `beside` are the ids of cards that are drafted at the same time: a card that names one of them waits for it.
// `numbers` are the numbers that got a token with no question, in the words of the worker. `writes` are the files of a card that
// lands: { file, text } of the card with its links, and of the catalog and its log when they have a new token. `session` is the
// id of the job for that log. The numbers of a draft are measured from the catalog with the tokens of the drafts before it.
export async function checkDrafts({ root, platform, drafts, browser, beside = [], session = 'draft-check' }) {
  const lines = [];
  const wrong = (kind, id, message, next, waitsFor = 'correction') => lines.push({ kind, id, message, next, waitsFor, wrong: true });
  const { findings, typed, leftOpen, recipes, catalog, placed } = readWithDrafts(root, drafts, platform, { date: today(), agent: ENGINE, session });
  const mine = new Map(drafts.map(({ id }) => [`${id}.yaml`, id]));
  const numbersOf = (id, wanted) => (placed.get(id)?.numbers ?? []).filter(({ decision }) => wanted(decision));
  const stopsOf = (id) => numbersOf(id, (decision) => decision === 'stop');
  for (const { rule, file, line, what, fix } of findings) {
    const id = mine.get(file) ?? `(${file || 'the whole folder'})`;
    const other = WAITS_FOR_CARD.has(rule) && beside.find((name) => what.includes(`"${name}"`));
    if (other) {
      if (!lines.some((said) => said.id === id && said.other === other)) {
        lines.push({ kind: 'BUILD', id, other, message: `it holds ${other}, which has no card yet`, next: `Land the card of ${other} first`, waitsFor: 'card', wrong: false });
      }
      continue;
    }
    // The sentence of the worker about a number in a slot says more.
    if (stopsOf(id).some((stop) => stop.line === line && stop.field.includes('.') && what.startsWith(`"${stop.field.split('.')[1]}" of the shape `))) continue;
    wrong('FORMAT', id, `line ${line}: ${what}`, fix, WAITS_FOR_WORD.has(rule) ? 'word' : 'correction');
  }
  const audit = cardAudit({ root, catalog });
  const sheets = [];
  const builds = [];
  for (const { id, tier } of drafts) {
    const card = recipes.cards.get(id);
    if (!card) continue;
    const asked = { platform, lifecycle: 'draft', ...(tier !== undefined && { tier }) };
    for (const { message, next } of wrongTop(card, asked)) wrong('FORMAT', id, message, next);
    if (!placed.get(id)) continue;
    const stops = stopsOf(id);
    for (const { file, line, say } of stops) wrong('RAW', id, `line ${line}: ${say.slice(`${file}:${line} `.length)}`, STOP_NEXT);
    // The value check that the commit hook runs. A value that is left open has its own line from the writer.
    const values = typed.filter(({ file }) => file === `${id}.yaml`);
    const format = findings.filter(({ file }) => file === `${id}.yaml`);
    for (const finding of values) {
      const { line, message } = finding;
      const said = /\bundecided\b.* is typed by hand/.test(message) || stops.some((stop) => isAbout(finding, stop))
        || format.some((other) => other.line === line && plain(message).includes(plain(other.what)));
      if (!said) wrong('RAW', id, `line ${line}: ${message}`, RAW_NEXT);
    }
    // It also reads what the value check does not: a sentence, a condition, a prop.
    const paths = values.map(({ message }) => message.slice(0, message.indexOf(': ')).replaceAll(' > ', ' '));
    for (const line of writtenByHand(card)) {
      if (!paths.some((steps) => line.startsWith(`${steps}: `) || line.startsWith(`${steps} `))) wrong('RAW', id, `${line} is written by hand`, RAW_NEXT);
    }
    lines.push(...numbersOf(id, (decision) => Object.hasOwn(NEEDS_YES, decision)).map((number) => needsYes(id, number)));
  }
  // The writer reads a card that the reader accepts, so a card with a FORMAT line has no BUILD lines of the writer yet. Nor has
  // one with a number that stops in a slot: the reader leaves that whole shape open.
  const unread = new Set([...lines.filter(({ kind }) => kind === 'FORMAT').map(({ id }) => id),
    ...drafts.map(({ id }) => id).filter((id) => stopsOf(id).some(({ field }) => field.includes('.')))]);
  for (const { id } of drafts) {
    if (unread.has(id) || !recipes.cards.has(id)) continue;
    const card = recipes.cards.get(id);
    const { status, reasons = [] } = writeCard(card, { recipes, platform, audit });
    // A number that waits for a yes has its line already.
    const waiting = numbersOf(id, (decision) => decision === 'draft' || decision === 'wait').map(({ token }) => `value {${token}}: `);
    lines.push(...reasons.filter((reason) => !waiting.some((start) => reason.startsWith(start))).map((reason) => refusal(id, reason)));
    // The writer looks at the look of a card. A value that is open in another place, such as an example, waits too.
    for (const { file, what } of leftOpen) {
      const place = what.replace(/ is left open\.$/, '');
      if (file !== `${id}.yaml` || reasons.some((reason) => reason.includes(`: ${place.split(' > ').at(-1)} is undecided`))) continue;
      lines.push({ kind: 'BUILD', id, message: `${place} is undecided`, next: 'Decide this value', waitsFor: 'decision', wrong: false });
    }
    if (status === 'clean') builds.push(id);
    try {
      const sheet = sheetOf(card, { recipes, platform, audit });
      if (!sheet.reasons) sheets.push(sheet);
    } catch { /* An open line that the writer cannot do without. The card is refused, and it is checked again when that is decided. */ }
  }
  if (browser && sheets.length) {
    const tokens = readFileSync(path.join(root, 'generated/tokens.css'), 'utf8');
    for (const { id, message, next } of await wrongValues(browser, sheets, tokens)) wrong('FORMAT', id, message, next);
  }
  const failed = new Set(lines.map(({ id }) => id));
  return {
    lines, builds: builds.filter((id) => !failed.has(id)), tested: Boolean(browser),
    numbers: drafts.flatMap(({ id }) => numbersOf(id, (decision) => TOLD.has(decision)).map((number) => ({ id, ...number }))),
    writes: drafts.flatMap(({ id }) => placed.get(id)?.writes ?? []),
  };
}

export const printLine = ({ kind, id, message, next }) => `${kind} ${id}: ${message.replace(/\.$/, '')}${next ? `. ${next}` : ''}`;

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  let browser;
  try {
    const [root, file, platform] = process.argv.slice(2);
    if (!platform) throw new Error('use draft-check.mjs <design system checkout> <integrate.json> <platform>');
    const { cards } = JSON.parse(readFileSync(file, 'utf8'));
    if (!cards?.length) throw new Error(`${file} has no card`);
    browser = await openBrowser().catch(() => undefined);
    const { lines, builds, tested, numbers } = await checkDrafts({ root: path.resolve(root), platform, drafts: cards, browser });
    for (const line of lines) console.log(printLine(line));
    for (const { id, say } of numbers) console.log(`NUMBER ${id}: ${say}`);
    for (const id of builds) console.log(`OK ${id}: builds`);
    if (!tested) console.log('NOTE no browser starts here, so the CSS values are not tested yet. The engine tests them on your answer.');
    process.exitCode = lines.length ? 1 : 0;
  } catch (error) {
    console.error(`draft-check: ${error.message}`);
    process.exitCode = 1;
  } finally { await browser?.close(); }
}
