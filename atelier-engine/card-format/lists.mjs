// A name that a list does not know does nothing, so it is refused. One table says what each list holds.
import { ALLOWED, ARIA_NAMES, CSS_NAMES, PIECES, SCOPES, SHAPES, WORD_LIST, WORDS } from '../lib/recipe-data.mjs';
import { CARD_WORDS } from './card.mjs';
import { entries, get, listed, nearest, scalar } from './document.mjs';
import { ALLOWED_ROWS } from './folder.mjs';
import { SHAPE_LINES } from './shapes.mjs';
import { FUNCTION_PARTS, SCOPE_ROW } from './values.mjs';

// What a map takes. `known` are its names, and without them any name goes. `under(name)` is what a name holds.
const map = (known, thing, advice, under = () => undefined) => ({ known: known && new Set(known), thing, advice, under });
// A map with these names and no other, each with what it holds.
const fields = (thing, holds) => map(Object.keys(holds), thing, `It has: ${Object.keys(holds).join(', ')}.`, (name) => holds[name]);
const plain = (names) => Object.fromEntries(names.map((name) => [name, undefined]));
const rows = (row) => ({ row });

// defaults.yaml is not here: a heading of it can be added, and pieces.yaml names each line of it.
function table({ css, catalog, scopes }) {
  // A catalog or a CSS list that cannot be read has its own finding, and then no name is judged against it.
  const groups = catalog.problems?.length ? undefined : catalog.groups;
  const cssField = map(css, 'a CSS name', 'Use a CSS name, or take the line out.');
  const row = (name, names) => rows(fields(`a field of an entry of "${name}"`, plain(names)));
  // The functions that a row, or a part of a function, takes.
  const taken = [...listed(get(scopes, 'scopes')), ...entries(get(scopes, 'functions')).values()]
    .flatMap((holder) => [...entries(holder).values()].flatMap(listed)).map(scalar).filter((name) => String(name).endsWith('()'));
  const family = (name) => map(catalog.problems?.length ? undefined : [...catalog.values.keys()].filter((value) => value.startsWith(`${name}.`)).map((value) => value.slice(name.length + 1)),
    `a value of the catalog under ${name}`, 'Name a value of that family.');
  const headings = (file, holds) => [file, fields(`a heading of ${file}`, holds)];
  return new Map([
    headings(SHAPES, { ceiling: undefined, shapes: map(undefined, '', '', () => fields('a line of a shape', plain(SHAPE_LINES))) }),
    headings(WORD_LIST, { words: cssField, 'layout-numbers-not-ruled': cssField }),
    headings(SCOPES, {
      'made-for': map(groups, 'a group of the token catalog', 'Write a group of the catalog.'),
      scopes: rows(fields('a field of a row of "scopes"', plain(SCOPE_ROW))),
      functions: map(taken, 'a function that a row takes', 'Write a function that "takes" names.', () => fields('a part of a function', plain(FUNCTION_PARTS))),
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
export function checkListNames({ lists, css, words, catalog }, findings, say) {
  for (const [file, holds] of table({ css, catalog, scopes: lists.get(SCOPES) })) {
    if (!lists.has(file)) continue;
    const report = say(file);
    const before = findings.filter((finding) => finding.file === file);
    const walk = (node, spec, steps) => {
      if (!spec) return;
      if (node.kind === 'list') node.items.forEach((item, index) => walk(item, spec.row, [...steps, index]));
      if (node.kind !== 'map' || spec.row) return;
      for (const [name, item] of node.entries) {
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
