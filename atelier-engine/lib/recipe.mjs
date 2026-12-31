// The one reader of the recipe cards. It reads and judges nothing: the format check (card-format/) has the rules of
// recipes/README.md. `problems` says only why a thing cannot be read. Nothing here writes, runs or imports what it reads.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  closing, foundation, kindOf, loadCatalog, NAMES, parseYaml, README, SHAPES, splitOutsideBrackets, WORD_LIST,
} from './recipe-data.mjs';
import { expandShapes, shapeBook } from './recipe-shapes.mjs';

export { foundation, loadCatalog, parseYaml };

const LOOKS = 'primitives.shared.layerStyles.';
const HOST = /\{host\.([\w-]+)\}/g;

// ---------------------------------------------------------------- the folder

export function loadRecipes(folder, { catalog = loadCatalog(path.join(folder, '..', 'token_catalog')) } = {}) {
  const problems = [];
  const report = (file, message) => {
    if (!problems.some((problem) => problem.file === file && problem.message === message)) problems.push({ file, message });
  };
  const cards = new Map();
  const looks = new Map();
  const pieces = new Map();
  const files = new Map();
  let defaults;
  catalog.problems?.forEach((message) => report('token_catalog', message));

  let entries = [];
  try {
    if (!lstatSync(folder).isDirectory()) throw new Error('not a folder');
    entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    report('', 'no recipes folder here (a folder, not a symlink)');
  }
  const add = (map, id, file, value, what) => {
    if (cards.has(id) || pieces.has(id) || looks.has(id)) report(file, `two ${what} have the id ${id}: this file and ${files.get(id)}`);
    else { map.set(id, value); files.set(id, file); }
  };
  // The shapes and the CSS names come first: every other file may use them.
  const book = shapeBook(folder, { catalog, say: () => {} });
  for (const entry of entries) {
    const file = entry.name;
    if (file === '.DS_Store' || file === README) continue;
    if (!entry.isFile()) { report(file, `${entry.isSymbolicLink() ? 'a symlink' : 'a folder'} is not allowed in the recipes folder`); continue; }
    if (!file.endsWith('.yaml')) {
      report(file, 'not part of the recipe format; a card is one YAML file named <id>.yaml, and a list is YAML too');
      continue;
    }
    const parsed = parseYaml(readFileSync(path.join(folder, file), 'utf8'));
    if (parsed.problems.length) { parsed.problems.forEach((message) => report(file, message)); continue; }
    if (NAMES.includes(file) || file === SHAPES || file === WORD_LIST) continue;
    const data = expandShapes(parsed.data, book, (message) => report(file, message));
    const kind = kindOf(file, data);
    // Two lists of the format check. They are not cards.
    if (kind === 'allowed' || kind === 'scopes') continue;
    if (kind === 'defaults') { defaults = data; files.set('defaults', file); }
    else if (kind === 'looks') {
      for (const [name, look] of Object.entries(data)) add(looks, `${LOOKS}${name}`, file, { look }, 'looks');
    } else if (typeof data?.id !== 'string') report(file, `no id. A ${kind} is a map with an id`);
    else if (kind === 'piece') add(pieces, data.id, file, data, 'pieces');
    else add(cards, data.id, file, data, 'cards');
  }
  const lib = new Map([...cards, ...pieces, ...looks, ['defaults', defaults ?? {}]]);
  return { cards, looks, pieces, defaults, lib, files, context: { groups: catalog.groups }, catalog, problems };
}

// ---------------------------------------------------------------- numbers

// A catalog number has no unit. The place where it is used decides the unit (README, "Numbers").
const plain = (number) => String(Number(Number(number.toFixed(6)).toPrecision(6)));

// The numbers multiplied, as one figure with its unit. Null when one of them is not a number.
function workedOut(factors, unit, raw) {
  let number = 1;
  for (const factor of factors) {
    const text = factor.startsWith('{') ? raw(factor.slice(1, -1)) : factor;
    if (!/^-?[\d.]+(e-?\d+)?$/.test(text)) return null;
    number *= Number(text);
  }
  return `${plain(unit === '%' ? number * 100 : number)}${unit}`;
}

// One catalog number, or a multiplication of catalog numbers, in a place that has a unit.
function withUnit(word, unit, raw, number) {
  const match = /^(?:calc\()?((?:\{[\w.-]+\}|[\d.]+)(?: \* (?:\{[\w.-]+\}|[\d.]+))*)\)?$/.exec(word);
  return match && word.includes('{') ? number(match[1].split(' * '), unit, raw) : null;
}

function insideFunctions(text, raw, number) {
  let out = '';
  let index = 0;
  const opening = /(color-mix|linear-gradient|radial-gradient)\(/y;
  while (index < text.length) {
    opening.lastIndex = index;
    const match = opening.exec(text);
    if (!match) { out += text[index]; index += 1; continue; }
    const start = opening.lastIndex;
    const close = closing(text, start);
    if (close < 0) throw new Error(`unclosed bracket in ${text}`);
    const name = match[1];
    const inside = splitOutsideBrackets(text.slice(start, close), ',').map((argument, position) => {
      const words = splitOutsideBrackets(argument.trim(), ' ').filter(Boolean);
      const mix = name === 'color-mix';
      const unit = name === 'linear-gradient' && !position ? 'deg' : '%';
      // Kept as written: the first word of a later argument (its colour) and the colour space of a mix.
      const keep = (at) => (position ? at === 0 : mix);
      const converted = words.map((word, at) => (keep(at) ? word : withUnit(word, unit, raw, number) ?? word));
      return insideFunctions(converted.join(' '), raw, number);
    });
    out += `${name}(${inside.join(', ')})`;
    index = close + 1;
  }
  return out;
}

// The CSS text for one line of a card. `raw` gives the text of one catalog link, for one mode.
// `number` writes the numbers of a place that has a unit: worked out here, or kept live by the card writer.
export function cssValue(property, value, raw, number = workedOut) {
  const text = String(value);
  if (property === 'letter-spacing' || property === 'word-spacing') {
    const spaced = withUnit(text, 'em', raw, number);
    if (spaced !== null) return spaced;
  }
  const out = insideFunctions(text, raw, number).replace(/\{(?!host\.|aria-)([\w.-]+)\}/g, (_, link) => raw(link));
  if (out.replace(HOST, '').includes('{')) throw new Error(`left over in ${property}: ${out}`);
  return out;
}
