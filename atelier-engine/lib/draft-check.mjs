#!/usr/bin/env node
// The card check for a drafted card. The model runs it while it writes, and the engine runs it on the answer:
//   node atelier-engine/lib/draft-check.mjs <design system checkout> <integrate.json> <platform>
// FORMAT is a message of the reader, a card that is not the one asked for, or a value that CSS does not have. RAW is a
// design value written by hand. BUILD is why the writer or the strict audit does not build the card.
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { nextStep } from '../../scripts/check-cards.mjs';
import { cardAudit } from './card-audit.mjs';
import { isMap } from './card-parts.mjs';
import { writeCard } from './card-writer.mjs';
import { droppedValues } from './css-kept.mjs';
import { loadCatalog, loadRecipes } from './recipe.mjs';
import { readCatalog } from '../steps/openeasel-template.mjs';

// What a refused card waits for, and the next step in plain words. The messages of the reader have their own table (STEPS).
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

// The lines at the top of a card that are not what they have to be: `asked` is { name: value }. The reader names a line
// that is not there.
export const wrongTop = (card, asked) => Object.entries(asked)
  .filter(([name, value]) => card[name] !== undefined && card[name] !== value)
  .map(([name, value]) => ({ message: `${name} is ${card[name]}, and it has to be ${value}`, next: `Write ${name}: ${value}` }));

// A person decides the design values. So a new card links each one, and writes only plain layout by hand.
// The whole, the half and nothing (100%, 100vh, 50%, 0) are plain layout, and so is -1 in front of a link.
const RAW = /(?<![\w.{-])(?!(?:0(?:px|ms|s|em|rem|deg|%)?|(?:50|100)%|100[dsl]?v[hw])(?![\w.%]))-?\d*\.?\d+(?:px|r?em|ms|s|deg|lh|ch|[dsl]?v[hw]|vmin|vmax|cq\w+|%)(?!\w)|[*/] *\d|#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|cubic-bezier)a?\(/i;
const BARE = new Set(['z-index', 'opacity', 'font-weight', 'line-height']);
// What the component is, an example, and the words on it.
const WORDS = ['examples', 'description', 'textContent'];
// Here a key is the name of a part or of a state, and a part can be called description.
const NAMES = ['fixed anatomy', 'fixed states', 'fixed rules'];
const wordsAt = (where) => (NAMES.includes(where.join(' ')) ? [] : WORDS);
export function* writtenByHand(node, where = []) {
  if (Array.isArray(node)) for (const item of node) yield* writtenByHand(item, where);
  else if (isMap(node)) {
    for (const [key, item] of Object.entries(node)) if (!wordsAt(where).includes(key)) yield* writtenByHand(item, [...where, key]);
  } else {
    const text = String(node).replace(/\{[^}]*\}/g, '{}');
    if (RAW.test(text) || (BARE.has(where.at(-1)) && /^-?\d/.test(text) && text !== '0')) yield `${where.join(' ')}: ${node}`;
  }
}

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

// The cards of `root` with `drafts` beside them. The reader sees a copy, so the checkout stays as it is.
function readWithDrafts(root, drafts) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'caelos-drafts-'));
  try {
    const folder = path.join(temporary, 'recipes');
    cpSync(path.join(root, 'recipes'), folder, { recursive: true });
    for (const { id, card } of drafts) writeFileSync(path.join(folder, `${id}.yaml`), card);
    return loadRecipes(folder, { catalog: loadCatalog(path.join(root, 'token_catalog')) });
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

export const openBrowser = () => createRequire(import.meta.url)('playwright').chromium.launch();

// `drafts` are { id, card, tier? }, where `card` is the text of the file. `builds` names the ones with nothing left to say.
// Without a browser `tested` is false, and only then can a value that CSS does not have pass.
// `beside` are the ids of cards that are drafted at the same time: a card that names one of them waits for it.
export async function checkDrafts({ root, platform, drafts, browser, beside = [] }) {
  const lines = [];
  const wrong = (kind, id, message, next, waitsFor = 'correction') => lines.push({ kind, id, message, next, waitsFor, wrong: true });
  const recipes = readWithDrafts(root, drafts);
  const mine = new Map(drafts.map(({ id }) => [`${id}.yaml`, id]));
  for (const { file, message } of recipes.problems) {
    const id = mine.get(file) ?? `(${file || 'the whole folder'})`;
    const other = beside.find((name) => message.replaceAll('"', '').endsWith(`no recipe named ${name}`) || message.includes(`accepts component:${name}, which`));
    if (other) {
      if (!lines.some((line) => line.id === id && line.other === other)) {
        lines.push({ kind: 'BUILD', id, other, message: `it holds ${other}, which has no card yet`, next: `Land the card of ${other} first`, waitsFor: 'card', wrong: false });
      }
      continue;
    }
    const next = nextStep(message, recipes).replace(/^\.\s*/, '') || 'Correct the card';
    wrong('FORMAT', id, message.replace(`${id}: `, ''), next, /not a word in our list$/.test(message) ? 'word' : 'correction');
  }
  const catalog = readCatalog(root);
  const audit = cardAudit({ root, catalog });
  const sheets = [];
  const builds = [];
  for (const { id, tier } of drafts) {
    const card = recipes.cards.get(id);
    if (!card) continue;
    const asked = { platform, lifecycle: 'draft', ...(tier !== undefined && { tier }) };
    for (const { message, next } of wrongTop(card, asked)) wrong('FORMAT', id, message, next);
    for (const line of writtenByHand(card)) {
      wrong('RAW', id, `${line} is written by hand`, 'Link the catalog value that says the same. When there is none, do not guess and do not write undecided (it is for motion only): leave the line out and add a gap that asks Daniel');
    }
  }
  const unread = new Set(lines.filter(({ kind }) => kind === 'FORMAT').map(({ id }) => id));
  for (const { id } of drafts) {
    // The writer reads a card that the reader accepts, so a card with a FORMAT line has no BUILD lines yet.
    if (unread.has(id) || !recipes.cards.has(id)) continue;
    const card = recipes.cards.get(id);
    const { status, reasons = [] } = writeCard(card, { recipes, platform, audit });
    lines.push(...reasons.map((reason) => refusal(id, reason)));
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
  return { lines, builds: builds.filter((id) => !failed.has(id)), tested: Boolean(browser) };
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
    const { lines, builds, tested } = await checkDrafts({ root: path.resolve(root), platform, drafts: cards, browser });
    for (const line of lines) console.log(printLine(line));
    for (const id of builds) console.log(`OK ${id}: builds`);
    if (!tested) console.log('NOTE no browser starts here, so the CSS values are not tested yet. The engine tests them on your answer.');
    process.exitCode = lines.length ? 1 : 0;
  } catch (error) {
    console.error(`draft-check: ${error.message}`);
    process.exitCode = 1;
  } finally { await browser?.close(); }
}
