// A name that a list does not know does nothing, so it is refused. One table says what each list holds.
import { ALLOWED, ARIA_NAMES, CSS_NAMES, PIECES, SCOPES, SHAPES, WORD_LIST, WORDS } from '../lib/recipe-data.mjs';
import { CARD_WORDS } from './card.mjs';
import { blank, entries, get, listed, nearest, scalar } from './document.mjs';
import { ALLOWED_ROWS } from './folder.mjs';
import { KIND_NAMES } from './kinds.mjs';
import { SHAPE_LINES } from './shapes.mjs';
import { FUNCTION_PARTS } from './values.mjs';

// Each spec says which shape its node has: a map, a list, or one name (`value`).
// What a map takes. `known` are its names, and without them any name goes. `under(name)` is what a name holds.
const map = (known, thing, advice, under = () => undefined) => ({ shape: 'map', known: known && new Set(known), thing, advice, under });
// A map with these names and no other, each with what it holds.
const fields = (thing, holds) => map(Object.keys(holds), thing, `It has: ${Object.keys(holds).join(', ')}.`, (name) => holds[name]);
const plain = (names) => Object.fromEntries(names.map((name) => [name, undefined]));
const rows = (row) => ({ shape: 'list', row });
// What a list of names takes. `passes` lets a name go that is not in `known`.
const each = (known, thing, advice, passes = () => false) => rows(known && { shape: 'value', known: new Set(known), thing, advice, passes });

// No source, no judgement: a list or a catalog that cannot be read, or holds nothing, has its own findings, and no
// name is judged against it.
const source = (names) => (names && [...names].length ? names : undefined);

// Each function in a "takes", and in a part of a function, is one that the heading "functions" lists. When many places
// take a name that is near a heading that no place takes, the heading is misspelled, and its own finding says so.
function takenSpec(root) {
  const functions = entries(get(root, 'functions'));
  const taking = [...listed(get(root, 'scopes')).map((row) => get(row, 'takes')), ...[...functions.values()].flatMap((parts) => [...entries(parts).values()])]
    .flatMap(listed).map(scalar);
  const unused = [...functions.keys()].filter((name) => !taking.includes(name));
  const passes = (name) => !name.endsWith('()')
    || (taking.filter((other) => other === name).length > 1 && unused.some((other) => nearest(name, [other])));
  return each(source([...functions.keys()]), 'a function that "functions" lists', 'Write a function of "functions".', passes);
}

// defaults.yaml is not here: a heading of it can be added, and pieces.yaml names each line of it.
function table({ css, catalog, scopes, root }) {
  const readable = !catalog.problems?.length;
  const groups = source(readable && catalog.groups);
  const values = source(readable && [...catalog.values.keys()]);
  css = source(css);
  const cssField = map(css, 'a CSS name', 'Use a CSS name, or take the line out.');
  const takesSpec = takenSpec(root);
  // Each field of field-words.yaml holds a list of words, and any word goes.
  const wordFields = { ...cssField, under: () => each() };
  const row = (name, names) => rows(fields(`a field of an entry of "${name}"`, plain(names)));
  // The functions that a row, or a part of a function, takes. Without rows, the parts alone do not say them all.
  const taken = source(scopes?.rows && [...scopes.takes.values()].flat().filter((name) => name.endsWith('()')));
  const family = (name) => map(values?.filter((value) => value.startsWith(`${name}.`)).map((value) => value.slice(name.length + 1)),
    `a value of the catalog under ${name}`, 'Name a value of that family.');
  const headings = (file, holds) => [file, fields(`a heading of ${file}`, holds)];
  return new Map([
    headings(SHAPES, { ceiling: undefined, shapes: map(undefined, '', '', () => fields('a line of a shape', plain(SHAPE_LINES))) }),
    headings(WORD_LIST, { words: wordFields, 'layout-numbers-not-ruled': wordFields }),
    headings(SCOPES, {
      'made-for': map(groups, 'a group of the token catalog', 'Write a group of the catalog.'),
      scopes: rows(fields('a field of a row of "scopes"', { properties: each(css, 'a CSS name', 'Write a CSS name.'), takes: takesSpec })),
      functions: map(taken, 'a function that a row takes', 'Write a function that "takes" names.', () => fields('a part of a function', Object.fromEntries(FUNCTION_PARTS.map((part) => [part, takesSpec])))),
    }),
    headings(ALLOWED, {
      ...Object.fromEntries(Object.entries(ALLOWED_ROWS).map(([name, names]) => [name, row(name, names)])),
      families: map(groups, 'a group of the token catalog', 'Write a group of the catalog.', family),
    }),
    headings(PIECES, { pieces: undefined }),
    headings(WORDS, { words: undefined }),
    headings(ARIA_NAMES, { names: undefined, roles: undefined }),
    headings(CSS_NAMES, { properties: undefined }),
  ]);
}

const same = (steps, others) => steps.length === others.length && others.every((step, at) => steps[at] === String(step));

// The findings that say that a heading is missing.
const NO_HEADING = ['list-heading-missing', 'shapes-ceiling'];

// True when a finding of `before` is this same mistake: it stands at the name, or it misses the name that this one is
// a wrong spelling of. While a heading of a list is missing, an unknown heading is taken to be that one.
function named(before, present, known, steps, name) {
  if (!steps.length && before.some((finding) => NO_HEADING.includes(finding.rule) && !present.has(finding.steps[0]))) return true;
  const missed = [...known].filter((other) => !present.has(other) && nearest(name, [other]));
  return before.some((finding) => same(finding.steps, [...steps, name])
    || missed.some((other) => same(finding.steps, [...steps, other]) || (same(finding.steps, steps) && finding.what.includes(other))));
}

// `findings` are those of every other rule: a mistake that one of them names gets no second finding here.
export function checkListNames({ lists, css, words, catalog, scopes }, findings, say) {
  for (const [file, holds] of table({ css, catalog, scopes, root: lists.get(SCOPES) })) {
    if (!lists.has(file)) continue;
    const report = say(file);
    const before = findings.filter((finding) => finding.file === file);
    const walk = (node, spec, steps) => {
      // An empty node is left alone: a list of exceptions can be empty.
      if (!spec || blank(node) || (node.kind === 'map' && !node.entries.size)) return;
      if (node.kind !== spec.shape) {
        // A finding of another rule at this node, or under it, names the mistake, and this one would hide it.
        if (before.some((finding) => same(finding.steps.slice(0, steps.length), steps))) return;
        const wanted = KIND_NAMES[spec.shape];
        report('wrong-kind', steps, `${steps.join(' > ') || 'the file'} is ${KIND_NAMES[node.kind]}, and ${wanted} belongs here.`, `Write ${wanted} here.`);
      } else if (node.kind === 'list') node.items.forEach((child, index) => walk(child, spec.row, [...steps, index]));
      else if (node.kind === 'value') {
        const name = node.value;
        if (typeof name !== 'string' || spec.known.has(name) || spec.passes(name) || before.some((finding) => same(finding.steps, steps))) return;
        report('list-name-unknown', steps, `"${name}" is not ${spec.thing}.`, `${nearest(name, spec.known)}${spec.advice}`);
      } else for (const [name, item] of node.entries) {
        if (!spec.known || spec.known.has(name)) walk(item, spec.under(name), [...steps, name]);
        else if (!named(before, node.entries, spec.known, steps, name)) {
          report('list-name-unknown', [...steps, name], `"${name}" is not ${spec.thing}.`, `${nearest(name, spec.known)}${spec.advice}`);
        }
      }
    };
    walk(lists.get(file), holds, []);
  }
  // words.yaml is open, so no word of it is wrong. Turned round: each word that the format check reads is in it.
  if (!words) return;
  const others = [...words.keys()].filter((word) => !CARD_WORDS.has(word));
  for (const word of CARD_WORDS) {
    if (!words.has(word)) say(WORDS)('word-missing', ['words', word], `"${word}" is not in words.yaml, and the format check reads it.`, `${nearest(word, others)}Add "${word}" with where, source and status.`);
  }
}
