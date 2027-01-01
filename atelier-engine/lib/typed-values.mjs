// One rule: a CSS field of a recipe holds one link, one shape block, or one entry of the word list of that field.
// Everything else is typed by hand. It reads the files as they are typed, before a shape is written into its place.
// The words are data: recipes/field-words.yaml. No word of that list is written here.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { CSS_NAMES, isLineGroup, kindOf, loadCatalog, NAMES, ONE_LINK, parseYaml, SHAPES, WORD_LIST } from './recipe-data.mjs';
import { shapeBook, shapeFaults } from './recipe-shapes.mjs';
import { writtenByHand } from './written-by-hand.mjs';

const { isMap, isScalar, isSeq } = createRequire(import.meta.url)('yaml');

// The lines of a part that are not looks or layout.
const PART_LINES = new Set(['component', 'layerStyle', 'contains', 'slots', 'props', 'textContent', 'when']);

const pairs = (node) => (isMap(node) ? node.items.map((pair) => [String(pair.key?.value ?? pair.key), pair.key, pair.value]) : []);
const child = (node, name) => pairs(node).find(([key]) => key === name)?.[2];
// A scalar as it is typed: the words of a string, and the source of a number, so that 0.0 is not read as 0.
const typed = (node) => (typeof node?.value === 'string' ? node.value : node?.source ?? '');

// The word list: `words`, and the entries that wait for Daniel's ruling and pass until then.
function readWords(file, say) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    say(`no word list at ${file}`);
    return new Map();
  }
  const { data, problems, problemLines } = parseYaml(readFileSync(file, 'utf8'));
  problems.forEach((message, index) => say(message, problemLines[index]));
  const words = new Map();
  for (const section of [data?.words, data?.['layout-numbers-not-ruled']]) {
    for (const [field, entries] of Object.entries(section ?? {})) {
      if (!Array.isArray(entries) || !entries.every((entry) => typeof entry === 'string')) say(`${field}: a list of words, each written as text`);
      else words.set(field, new Set([...(words.get(field) ?? []), ...entries]));
    }
  }
  if (!problems.length && !data?.words) say('no `words` in the word list');
  return words;
}

// Every problem of one parsed recipe file. `say` gets the path of the line and the message.
function judgeFile(kind, root, book, words, say) {
  const judge = (field, value, steps) => {
    const where = steps.filter((step) => typeof step === 'string').join(' > ');
    const tell = (message, at = steps) => say(at, `${where}: ${message}`);
    if (isMap(value)) {
      const block = value.toJSON();
      if (!Object.hasOwn(block, 'shape')) { tell('a block with no shape. A block names its shape'); return; }
      for (const { slot, message } of shapeFaults(block, book, field)) tell(message, slot === null ? steps : [...steps, slot]);
      return;
    }
    if (isSeq(value)) { tell('a list is typed by hand. A field takes one link, one shape or one word of its list'); return; }
    const text = isScalar(value) ? typed(value) : '';
    if (ONE_LINK.test(text) || words.get(field)?.has(text)) return;
    const list = [...(words.get(field) ?? [])];
    tell(`${text || 'an empty value'} is typed by hand. ${field} takes one link, one shape or ${list.length ? `one of: ${list.join(', ')}` : 'no plain word'}`);
  };

  // A map of CSS fields. A key that is no CSS name and holds a map is a block of fields, such as ::before or @media.
  // Any other value under such a name is judged too, as a field with no word list.
  // `mark` is a line of the node itself that is no CSS field.
  const fields = (node, steps, mark) => {
    for (const [name, , value] of pairs(node)) {
      if (PART_LINES.has(name) || name === mark) continue;
      if (!book.css.has(name) && isMap(value)) fields(value, [...steps, name]);
      else judge(name, value, [...steps, name]);
    }
  };
  const each = (node, steps, run) => pairs(node).forEach(([name, , value]) => run(value, [...steps, name], name));
  // A rule of a card. `max` of the space around the card is a max-width, and `min` a min-width.
  const conditions = (node, steps) => {
    each(child(node, 'container'), [...steps, 'container'], (value, at, edge) => judge(`${edge}-width`, value, at));
  };
  const hostValues = (node, steps) => each(node, steps, (value, at, name) => {
    const data = value?.toJSON?.() ?? value;
    if (typeof data === 'number' || [...writtenByHand(data)].length) {
      say(at, `${at.join(' > ')}: ${typed(value) || name} is typed by hand. A value that the app gives today is a link`);
    }
  });

  if (kind === 'card') {
    const fixed = child(root, 'fixed');
    each(child(fixed, 'anatomy'), ['fixed', 'anatomy'], fields);
    const states = child(fixed, 'states');
    const rows = child(states, 'default') ? [[states, ['fixed', 'states']]] : pairs(states).map(([name, , value]) => [value, ['fixed', 'states', name]]);
    for (const [row, steps] of rows) each(row, steps, fields);
    const rules = child(fixed, 'rules');
    (isSeq(rules) ? rules.items : []).forEach((rule, index) => {
      each(rule, ['fixed', 'rules', index], (value, steps, name) => {
        if (name === 'when') conditions(value, steps);
        else if (name !== 'id') fields(value, steps);
      });
    });
    hostValues(child(fixed, 'needs-from-host'), ['fixed', 'needs-from-host']);
  } else if (kind === 'piece') {
    fields(child(root, 'styles'), ['styles']);
    hostValues(child(root, 'needs-from-host'), ['needs-from-host']);
  } else if (kind === 'looks') {
    each(root, [], fields);
  } else if (kind === 'defaults') {
    const groups = pairs(root).map(([name]) => name).filter(isLineGroup);
    // The format check judges the platform of a group.
    for (const group of groups) fields(child(root, group), [group], 'platform');
    const rules = child(root, 'rules');
    (isSeq(rules) ? rules.items : []).forEach((rule, index) => {
      for (const group of groups) fields(child(rule, group), ['rules', index, group]);
    });
  }
}

// Every typed value in the recipes of `folder`: { file, line, message }, in the order of the files and their lines.
// `words` and `shapes` name other files than the ones in the folder.
export function typedValues(folder, {
  catalog = loadCatalog(path.join(folder, '..', 'token_catalog')), words = path.join(folder, WORD_LIST), shapes = path.join(folder, SHAPES),
} = {}) {
  const problems = [];
  const report = (file, message, line) => problems.push({ file, line, message });
  // Without the catalog a link cannot be judged by its kind.
  catalog.problems?.forEach((message) => report('token_catalog', message));
  const book = shapeBook(folder, { catalog, file: shapes, say: (message, line) => report(SHAPES, message, line) });
  if (!book.css.size) report(CSS_NAMES, 'the list of CSS names is missing or empty, so no field can be told from another line');
  if (!lstatSync(shapes, { throwIfNoEntry: false })?.isFile()) report(SHAPES, `no shapes file at ${shapes}`);
  const list = readWords(words, (message, line) => report(WORD_LIST, message, line));
  if (problems.some(({ file }) => file === WORD_LIST)) return problems;

  const skipped = new Set([SHAPES, WORD_LIST, ...NAMES]);
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.yaml') && !skipped.has(name)).sort()) {
    if (!lstatSync(path.join(folder, file)).isFile()) { report(file, 'not a plain file, so it cannot be read'); continue; }
    const parsed = parseYaml(readFileSync(path.join(folder, file), 'utf8'));
    // A file that cannot be read cannot pass.
    if (parsed.problems.length) { parsed.problems.forEach((message, index) => report(file, message, parsed.problemLines[index])); continue; }
    const found = [];
    judgeFile(kindOf(file, parsed.data), parsed.document.contents, book, list, (steps, message) => found.push({ file, line: parsed.lineAt(steps), message }));
    problems.push(...found.sort((a, b) => a.line - b.line));
  }
  return problems;
}
