// The shapes of recipes/shapes.yaml, read and written into their places. The engine's reader and the value checker use
// these; the format checker has its own rules of a shape.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  cssNames, foundation, has, isObject, list, ONE_LINK, or, parseYaml, placeOf, SHAPES, show, typedInShape,
} from './recipe-data.mjs';

// A formula in a recipe is a block in a CSS field: `shape: <name>` and one link for each slot of that shape.
// This checks the block and writes the formula of recipes/shapes.yaml in its place, so that every later check and the builder read one text.
const SLOT = /\{([a-z][a-z0-9-]*)\}/g;
const slotsOf = (text) => [...new Set([...text.matchAll(SLOT)].map(([, name]) => name).filter((name) => !name.startsWith('aria-')))];

// Each fault of one shape block. `slot` is the line of the block that is wrong, or null when it is the block itself.
export function shapeFaults(data, book, field) {
  const shape = book.shapes.get(data.shape);
  if (!shape) return [{ slot: 'shape', message: `no shape named ${show(data.shape)} in recipes/${SHAPES}. The shapes are: ${[...book.shapes.keys()].join(', ')}` }];
  const faults = [];
  const say = (slot, message) => faults.push({ slot, message });
  if (!list(shape.fields).includes(field)) say(null, `${field} does not take the shape ${data.shape}. recipes/${SHAPES} gives it: ${list(shape.fields).join(', ')}`);
  const slots = Object.keys(shape.slots);
  for (const slot of slots) {
    const link = data[slot];
    if (!has(data, slot)) say(null, `the shape ${data.shape} needs ${slot}`);
    else if (typeof link !== 'string' || !ONE_LINK.test(link)) say(slot, `${slot} of the shape ${data.shape} takes one link, and ${show(link, true)} is typed by hand${link === 'undecided' ? '. Ask Daniel for the value' : ''}`);
    else {
      const kind = book.kindOf(link.slice(1, -1));
      if (kind && !list(shape.slots[slot]).some((group) => kind === group || kind.startsWith(`${group}.`))) {
        say(slot, `${slot} of the shape ${data.shape} takes ${shape.slots[slot].join(' or ')}, and ${link} is ${kind}`);
      }
    }
  }
  for (const name of Object.keys(data)) if (name !== 'shape' && !slots.includes(name)) say(name, `the shape ${data.shape} has no slot named ${name}`);
  return faults;
}

// A wrong block is named and becomes `undecided`, so that the rest of its file is still read.
export function expandShapes(data, book, say, path = [], key = null) {
  if (Array.isArray(data)) return data.map((item, index) => expandShapes(item, book, say, [...path, index], key));
  if (!isObject(data)) return data;
  // `shape` is also a prop name of the format. It names a formula only as the value of a CSS field.
  if (!has(data, 'shape') || !book.css.has(key)) {
    return Object.fromEntries(Object.entries(data).map(([name, item]) => [name, expandShapes(item, book, say, [...path, name], name)]));
  }
  const faults = shapeFaults(data, book, key);
  const where = path.filter((step) => typeof step === 'string').join(' > ');
  for (const { slot, message } of faults) say(`${where}: ${message}`, slot === null ? path : [...path, slot]);
  if (faults.length) return 'undecided';
  book.used.add(data.shape);
  const shape = book.shapes.get(data.shape);
  return shape.text.replace(SLOT, (whole, name) => (Object.hasOwn(shape.slots, name) ? data[name] : whole));
}

// The shapes file: a ceiling that Daniel sets, and the shapes. Each fault of the file has its own message.
// `say` also gets the name of the shape, when the fault is in one. `isKind` says if a slot can take that kind.
export function readShapes(data, say, isKind, css) {
  const shapes = new Map();
  const ceiling = data?.ceiling;
  if (!Number.isInteger(ceiling)) say('ceiling is missing. It is the largest number of shapes, and Daniel sets it');
  const seen = new Map();
  for (const [name, shape] of Object.entries(or(data?.shapes, {}))) {
    const fault = (message) => say(`${name}: ${message}`, name);
    if (typeof shape?.text !== 'string' || !isObject(shape.slots) || typeof shape['made-for'] !== 'string') { fault('a shape has made-for, text and slots'); continue; }
    // Neither fault stops the other checks of the shape.
    if (!Array.isArray(shape.fields) || !shape.fields.length) fault('the shape does not list its fields. Write fields: [the CSS fields that take it]');
    else for (const field of shape.fields) if (!css.has(field)) fault(`fields holds ${show(field)}, which is not a CSS name`);
    if (/\bvar\s*\(/i.test(shape.text)) fault('var() is typed in the text. It takes a value from outside the catalog, also with a fallback. A value is a slot');
    const inText = slotsOf(shape.text);
    for (const slot of inText) if (!Array.isArray(shape.slots[slot]) || !shape.slots[slot].length) fault(`the slot ${slot} does not say which kind of token it takes`);
    for (const [slot, kinds] of Object.entries(shape.slots)) {
      if (!inText.includes(slot)) fault(`the slot ${slot} is not in the text`);
      for (const kind of list(or(kinds, []))) if (!isKind(kind)) fault(`the slot ${slot} takes ${show(kind)}, which is not a group of the catalog or host`);
    }
    if (!inText.length) fault('a shape with no slot is a fixed value. It belongs in the catalog or in the words of a field');
    const bare = shape.text.replace(SLOT, '{}');
    if (/(?<![\w.%-])0(?![\w.%])/.test(bare)) fault('a zero is typed in the text. A zero is a slot that takes {base.space.px-0}');
    for (const value of typedInShape(bare)) fault(`${value} is typed in the text. A design value is a slot`);
    if (seen.has(bare)) fault(`the same formula as ${seen.get(bare)}`); else seen.set(bare, name);
    shapes.set(name, shape);
  }
  if (Number.isInteger(ceiling) && shapes.size > ceiling) say(`${shapes.size} shapes, and the ceiling is ${ceiling}. Only Daniel raises the ceiling`);
  return shapes;
}

// What a shape block is judged by: the CSS names, the shapes of `file` and the catalog. `say` gets each fault of the file and its line.
export function shapeBook(folder, { catalog, file = path.join(folder, SHAPES), say }) {
  const read = (name) => (lstatSync(name, { throwIfNoEntry: false })?.isFile() ? readFileSync(name, 'utf8') : null);
  const book = {
    css: cssNames(folder),
    shapes: new Map(),
    used: new Set(),
    kindOf: (link) => (link.startsWith('host.') ? 'host'
      : catalog.groups.has(link) && !catalog.values.has(link) ? link : foundation(link, catalog.values)),
  };
  const text = read(file);
  if (text === null) return book;
  const parsed = parseYaml(text);
  parsed.problems.forEach((message, index) => say(message, parsed.problemLines[index]));
  book.lineOf = (name) => parsed.lineAt(['shapes', name]);
  if (!parsed.problems.length) {
    // A fault that is in no one shape is about the ceiling.
    const fault = (message, name) => {
      const { line, near } = name === undefined ? placeOf(parsed, ['ceiling']) : { line: book.lineOf(name) };
      say(message, line, near);
    };
    book.shapes = readShapes(parsed.data, fault,
      (kind) => kind === 'host' || catalog.groups.has(kind), book.css);
  }
  return book;
}
