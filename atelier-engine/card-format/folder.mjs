// The files of the recipes folder: what each one is, and the rules that no one recipe can see.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { LISTS, WORD_LIST } from '../lib/recipe-data.mjs';
import { entries, get, names, readDocument, scalar, show } from './document.mjs';
import { rankOf, TIER } from './values.mjs';

export const LOOKS_FILE = 'layerStyles.yaml';
export const LOOKS = 'primitives.shared.layerStyles.';
export const stemOf = (file) => file.slice(0, -'.yaml'.length);
const README = 'README.md';
// The lines of a card that no shared piece has. A file with none of them, and no `fixed`, is no card either.
const CARD_ONLY = ['isVariantOf', 'platform', 'lifecycle', 'slots', 'props', 'examples'];

// A file with `fixed` is a card, one with `styles` a piece, and layerStyles.yaml holds the looks.
function kindOf(file, root) {
  const lines = entries(root);
  if (lines.has('fixed')) return 'card';
  if (lines.has('styles')) return 'piece';
  if (file === LOOKS_FILE && root.kind === 'map' && root.entries.size) return 'looks';
  return root.kind === 'map' && CARD_ONLY.some((name) => lines.has(name)) ? 'card' : null;
}

// Reads the folder. `report(file, root)` gives the report function of one file.
export function readFolder(folder, report) {
  // `documents` are the recipes, `lists` the reference lists that can be read, `broken` the files that cannot.
  // `notRecipes` are the YAML files that are no card, no piece and no list.
  const found = { documents: [], lists: new Map(), broken: new Set(), notRecipes: new Set(), files: new Set() };
  const whole = (file, rule, what, fix) => report(file, null)(rule, [], what, fix, 1);
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    whole('', 'not-a-file', 'There is no recipes folder here (a folder, not a symlink).', 'Run the check on the folder "recipes".');
    return null;
  }
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = entry.name;
    if (file === '.DS_Store') continue;
    found.files.add(file);
    if (!entry.isFile()) {
      whole(file, 'not-a-file', `${entry.isSymbolicLink() ? 'A symlink' : 'A folder'} is not allowed in the recipes folder.`, 'Take it out of the folder.');
      continue;
    }
    if (file === README) continue;
    if (!file.endsWith('.yaml')) {
      whole(file, 'file-type', 'This file is not YAML, and it is not part of the recipe format.', 'A card and a list are YAML files.');
      continue;
    }
    const text = readFileSync(path.join(folder, file), 'utf8');
    const { root, problems } = readDocument(text);
    // One finding for each line: a second error of the parser on a line comes from the first.
    for (const [index, { line, message }] of problems.entries()) {
      if (problems.findIndex((problem) => problem.line === line) === index) report(file, null)('not-readable', [], message, 'Correct the YAML of this file.', line);
    }
    if (!root) { found.broken.add(file); continue; }
    if (LISTS.includes(file)) {
      found.lists.set(file, root);
      const top = /^(?:#.*(?:\n|$))*/.exec(text)[0];
      const wrong = !top ? 'does not start with a comment' : !/\b(?:Daniel|anyone)\b/i.test(top) ? 'has a comment that does not say who can change it'
        : !entries(root).size ? 'does not have its entries under named headings' : null;
      if (wrong) whole(file, 'list-layout', `The list ${wrong}.`, 'Start with a comment that says what the list is for and who can change it (Daniel, or anyone). Then the entries, under named headings.');
      continue;
    }
    const kind = kindOf(file, root);
    if (!kind) {
      whole(file, 'file-kind', 'This file is no card, no shared piece and no list.', 'A card has "fixed", and a shared piece has "styles".');
      found.notRecipes.add(file);
    } else if (kind === 'looks') {
      for (const [name, node] of root.entries) found.documents.push({ file, root, kind: 'look', id: `${LOOKS}${name}`, node });
    } else {
      if (kind === 'card' && entries(root).has('styles')) report(file, root)('fixed-and-styles', ['styles'], 'The file has both "fixed" and "styles".', 'A card has "fixed", a shared piece has "styles", and no file has both.');
      const own = scalar(get(root, 'id'));
      found.documents.push({ file, root, kind, id: typeof own === 'string' ? own : stemOf(file), node: root });
    }
  }
  for (const file of [README, ...LISTS]) {
    if (!found.files.has(file)) report(file, null)('file-missing', [], `${file} is not there.`, 'Every list, and the README, must be in the recipes folder.', null);
  }
  return found;
}

// The id, the file name and the tier of each card and piece, and no id two times.
export function checkIds(documents, report) {
  const seen = new Map();
  for (const { file, root, kind, id, node } of documents) {
    const say = report(file, root);
    if (seen.has(id)) say('id-twice', kind === 'look' ? node.steps : ['id'], `Two recipes have the id "${id}": this file and ${seen.get(id)}.`, 'Give each card, piece and look its own id.');
    else seen.set(id, file);
    if (kind === 'look') continue;
    const own = get(root, 'id');
    const tier = get(root, 'tier');
    // No line and an empty line have their own findings.
    const sound = own && own.kind !== 'empty' && typeof own.value === 'string' && own.value.trim() && !/\s/.test(own.value);
    // No `id` line is a missing line, which has its own finding.
    if (own && !sound && own.kind !== 'empty') say('id-not-a-name', ['id'], `"${show(own)}" is not an id.`, 'An id is one word, such as controls.shared.button.');
    else if (sound && kind === 'card' && file !== `${own.value}.yaml`) say('file-name', ['id'], `The file must be named ${own.value}.yaml, after the id on the card.`, 'Name the file after the id, or correct the id.');
    if (!tier || tier.kind === 'empty') continue;
    if (tier.kind !== 'value' || !Number.isInteger(tier.value) || tier.value < 0 || tier.value > 6) say('tier-number', ['tier'], `"${show(tier)}" is not a tier.`, 'Write a number from 0 to 6.');
    // With a wrong id, the file name still says which tier this is.
    else if (sound && rankOf(id) !== tier.value && rankOf(stemOf(file)) !== tier.value) {
      const made = say('tier-word', ['tier'], `The id starts with "${id.split('.')[0]}", and the tier is ${tier.value}.`, `The first word of the id matches the tier: ${[...TIER.keys()].slice(2).map((word) => `${word} ${TIER.get(word)}`).join(', ')}.`);
      // A file name that is no id cannot say so. Then the fault can be a wrong id. See `follows`.
      made.idMayBeWrong = rankOf(stemOf(file)) === undefined;
    }
  }
}

// The things under one heading of a list: the names of a map, or the values of a list. Null when the list cannot be
// read, so that nothing is looked up in it.
export function heading(lists, file, name, kind, report) {
  const root = lists.get(file);
  if (!root) return null;
  const node = get(root, name);
  if (node?.kind !== kind) {
    report(file, root)('list-heading-missing', [name], `${file} has no ${kind} under "${name}".`, `Write the entries under "${name}:".`);
    return null;
  }
  // With an entry that cannot be read, the list is not known in full, so nothing is looked up in it. An entry of a
  // list is a name. An entry of pieces.yaml or field-words.yaml is a list of them. Other maps have their own rules.
  const isName = (item) => typeof scalar(item) === 'string' && item.value.trim() !== '';
  const isNames = (entry) => entry.kind === 'list' && entry.items.every((item) => typeof scalar(item) === 'string');
  const bad = kind === 'list' ? node.items.filter((item) => !isName(item))
    : name === 'pieces' || file === WORD_LIST ? [...node.entries.values()].filter((entry) => !isNames(entry)) : [];
  for (const item of bad) report(file, root)('list-entry', item.steps, `An entry under "${name}" is not ${kind === 'list' ? 'a name' : 'a list of names'}.`, 'Write one name, or take the line out.');
  if (bad.length) return null;
  return kind === 'map' ? node.entries : new Set(node.items.map(scalar));
}

// An entry of words.yaml says where the word is used, its source and its status. Any other entry could hide a word of ours.
export function checkWords(words, say) {
  for (const about of words?.values() ?? []) {
    const lines = names(about);
    const clear = lines?.size === 3 && ['where', 'source', 'status'].every((line) => typeof scalar(lines.get(line)) === 'string' && lines.get(line).value.trim())
      && /^\s*(?:standard|ours)\b/i.test(lines.get('status').value);
    if (!clear) say('word-entry', about.steps, `The entry "${about.steps.at(-1)}" is not { where, source, status }.`, 'Write where, source and status. The status is standard or ours.');
  }
}

// The fields of an entry of each list of exceptions in allowed.yaml.
export const ALLOWED_ROWS = {
  owed: ['card', 'link', 'reason'],
  scopes: ['card', 'property', 'link', 'reason'],
  'written-by-hand': ['card', 'line', 'reason'],
};

// allowed.yaml: each exception has its reason. Gives the exceptions.
export function readAllowed(root, say) {
  const owed = new Set();
  const outside = new Set();
  const families = new Map();
  const rows = (name, take) => {
    const lines = ALLOWED_ROWS[name];
    const list = get(root, name);
    if (list && list.kind !== 'list' && list.kind !== 'empty') say('wrong-kind', [name], `${name} is not a list.`, 'Write a list of exceptions.');
    for (const row of list?.kind === 'list' ? list.items : []) {
      const given = lines.map((line) => scalar(get(row, line)));
      if (given.every(Boolean)) take?.(given);
      else say('allowed-entry', row.steps, `Each entry of "${name}" needs: ${lines.join(', ')}.`, 'Write each of them, with the reason.');
    }
  };
  if (!root) return { owed, outside, families };
  rows('owed', ([card, link]) => owed.add(`${card} ${link}`));
  rows('scopes', ([card, property, link]) => outside.add(`${card} ${property} ${link}`));
  rows('written-by-hand');
  const byFamily = get(root, 'families');
  if (byFamily && byFamily.kind !== 'map' && byFamily.kind !== 'empty') say('wrong-kind', ['families'], 'families is not a map.', 'Write each family with its values and reasons.');
  for (const [family, reasons] of entries(byFamily)) {
    const unexplained = reasons.kind === 'map' ? [...reasons.entries.values()].find((reason) => !scalar(reason)) : reasons;
    if (unexplained) say('allowed-entry', unexplained.steps, `${family}: each value that no card uses needs a reason.`, 'Write the reason.');
    families.set(family, { node: reasons, short: names(reasons) ?? new Map() });
  }
  return { owed, outside, families };
}
