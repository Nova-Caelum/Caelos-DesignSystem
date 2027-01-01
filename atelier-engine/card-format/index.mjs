// The format check of the recipes folder, built from recipes/README.md.
import path from 'node:path';

import { ALLOWED, ARIA_NAMES, CSS_NAMES, DEFAULTS, foundation, loadCatalog, PIECES, SCOPES, SHAPES, WORD_LIST, WORDS } from '../lib/recipe-data.mjs';
import { checkCard, hostNames } from './card.mjs';
import { entries, get, lineAt, nearest, scalar, show, unreadable } from './document.mjs';
import { checkIds, checkWords, heading, LOOKS_FILE, readAllowed, readFolder, stemOf } from './folder.mjs';
import { checkDefaults, checkLook, checkPiece, emptyValues, listedLines, undecided } from './pieces.mjs';
import { checkListNames } from './lists.mjs';
import { checkDefaultsKinds, checkLookKinds, checkPieceKinds } from './kinds.mjs';
import { checkShapes } from './shapes.mjs';
import { checkValues, LINK, rankOf, readScopes } from './values.mjs';

export { readFacts } from './facts.mjs';
export { findingLine } from './line.mjs';

// How strong a finding is. It can be hidden only by a stronger one, so two findings never hide each other.
const STRENGTH = new Map([
  // The line has to go, so nothing else about it or under it is a question.
  ...['card', 'fixed', 'slot', 'prop', 'piece'].map((part) => [`${part}-line-unknown`, 0]),
  // A thing of the wrong kind. An empty value inside it follows from the wrong kind.
  ['wrong-kind', 1], ['empty-value', 1.5],
  // A thing that is left open.
  ['undecided-outside-motion', 2],
  // A value for another place, and a wrong first word of an id: after each finding that can hide it.
  ['scope', 3.4], ['tier-word', 3.5],
  // A line of pieces.yaml that is gone or new follows from any other fault of that line.
  ['pieces-line-gone', 4], ['pieces-line-new', 4],
]);
const strength = (finding) => STRENGTH.get(finding.rule) ?? 3;

// True when `other` names the fault that `finding` comes from.
function hides(other, finding) {
  if (other.file !== finding.file) return false;
  // A wrong id gives a wrong first word too. The file name, pieces.yaml or `undecided` names the id.
  if (finding.rule === 'tier-word' && finding.idMayBeWrong && (other.rule === 'file-name' || other.rule === 'pieces-entry-missing'
    || (other.rule === 'undecided-outside-motion' && other.steps.join() === 'id'))) return true;
  // The same place, or under it.
  if (!other.steps.length || !other.steps.every((step, at) => finding.steps[at] === step)) return false;
  // What a field takes is no question when the field is no CSS name, or no line of the defaults.
  if (finding.rule === 'scope' && ['not-a-css-name', 'defaults-rule-line'].includes(other.rule)) return true;
  // A rule with no strength of its own hides only a line of pieces.yaml.
  return strength(other) < strength(finding) && (strength(other) !== 3 || strength(finding) === 4);
}

// The findings that stay. Each is judged against those that stay and are stronger, so a hidden finding always has a
// finding that is shown in its place.
export function visible(findings) {
  const kept = [];
  for (const finding of [...findings].sort((a, b) => strength(a) - strength(b))) {
    if (!kept.some((other) => hides(other, finding))) kept.push(finding);
  }
  return kept;
}

// The cards and looks that a document links to, with the line of each link. Examples are not followed.
function* targets(node) {
  if (node.kind === 'list') for (const item of node.items) yield* targets(item);
  if (node.kind !== 'map') return;
  for (const [name, item] of node.entries) {
    if (name === 'component' || name === 'layerStyle') {
      for (const target of item.kind === 'list' ? item.items : [item]) yield { name: String(scalar(target)), line: name, node: target };
    } else if (name !== 'examples') yield* targets(item);
  }
}

// The catalog values that are linked under `node` and the shapes that it names, the examples of a card apart.
function uses(node, links, shapes) {
  if (node.kind === 'list') node.items.forEach((item) => uses(item, links, shapes));
  else if (node.kind === 'map') {
    if (node.entries.has('shape')) shapes.add(scalar(node.entries.get('shape')));
    for (const [name, item] of node.entries) if (name !== 'examples') uses(item, links, shapes);
  } else if (typeof node.value === 'string') for (const [, link] of node.value.matchAll(LINK)) links.add(link);
}

// Each finding is { rule, file, line, what, fix }. `draft` lets `undecided` pass, for the drafts of the engine.
export function checkFormat(folder, { draft = false, catalog = loadCatalog(path.join(folder, '..', 'token_catalog')) } = {}) {
  const findings = [];
  const said = new Set();
  // The report function of one file. A thing that is there gives its line, a thing that is missing its parent's.
  const report = (file, root) => (rule, steps, what, fix, line) => {
    // `null`: a file that is not there has no line.
    const finding = { rule, file, line: line === undefined ? (root ? lineAt(root, steps) : 1) : line, what, fix };
    const key = `${rule} ${file} ${finding.line} ${what}`;
    if (!said.has(key)) findings.push(Object.defineProperty(finding, 'steps', { value: steps.map(String) }));
    said.add(key);
    return finding;
  };
  for (const message of catalog.problems ?? []) report('token_catalog', null)('token-catalog', [], message, 'Correct the token catalog.');
  const found = readFolder(folder, report);
  if (!found) return findings;
  const { documents, lists, broken, notRecipes } = found;
  const list = (file, name, kind) => heading(lists, file, name, kind, report);
  const say = (file) => report(file, lists.get(file) ?? null);

  // ---- the lists
  const css = list(CSS_NAMES, 'properties', 'list');
  const words = list(WORDS, 'words', 'map');
  checkWords(words, say(WORDS));
  const ariaNames = list(ARIA_NAMES, 'names', 'list');
  const ariaRoles = list(ARIA_NAMES, 'roles', 'list');
  const pieceLines = list(PIECES, 'pieces', 'map');
  // The CSS fields that can be left open: the ones with the word `undecided`.
  const fieldWords = list(WORD_LIST, 'words', 'map');
  const openFields = fieldWords && new Set([...fieldWords.keys()].filter((field) => (
    fieldWords.get(field).items.some((word) => scalar(word) === 'undecided'))));
  const lineLists = { lists: pieceLines, css };
  const shapes = lists.has(SHAPES) ? checkShapes(lists.get(SHAPES), { css, groups: catalog.groups }, say(SHAPES)) : null;
  // Without the CSS names, no line is known to be a CSS field, so no rule of a field is judged.
  const scopes = css && lists.has(SCOPES) ? readScopes(lists.get(SCOPES), catalog.groups, say(SCOPES)) : null;
  const { owed, outside, families } = readAllowed(lists.get(ALLOWED), say(ALLOWED));
  // While allowed.yaml has a fault, no exception is sure, so no value and no tier is judged against one.
  const exceptions = lists.has(ALLOWED) && !findings.some((finding) => finding.file === ALLOWED);

  // ---- what can be linked to
  checkIds(documents, report);
  const cards = new Map();
  const styles = new Set();
  for (const { file, kind, id, node } of documents) {
    // A card or a piece with a wrong id is still found under the name of its file, so that the fault is named once.
    const known = kind === 'look' ? [id] : [id, stemOf(file)];
    for (const name of known) {
      if (kind !== 'card') styles.add(name);
      else if (!cards.has(name)) cards.set(name, node);
    }
  }
  const whyNot = (id) => {
    if (broken.has(`${id}.yaml`)) return 'the file of that card cannot be read.';
    if (found.files.has(`${id}.yaml`)) return 'that file is not a card.';
    const near = nearest(id, cards.keys());
    return near ? `no card has that name. ${near.trim()}` : 'that card is not there.';
  };
  // A look can stand in a file that cannot be read. Then no name of a look is known to be wrong.
  const unsure = [...broken, ...notRecipes].some((file) => file === LOOKS_FILE || rankOf(file) === undefined);
  // An approved name can be that of a shared piece whose id is now wrong: pieces.yaml names that fault.
  const renamed = pieceLines && documents.some(({ kind, id }) => kind === 'piece' && !pieceLines.has(id));
  const look = (sayHere, item, steps) => {
    const name = String(scalar(item));
    if (renamed && pieceLines.has(name)) return;
    if (styles.has(name) || unsure || broken.has(`${name}.yaml`)) return;
    sayHere('look-unknown', steps, `There is no look or shared piece named "${show(item)}".`, `${nearest(name, styles)}Name a look of layerStyles.yaml or a shared piece.`);
  };
  const context = {
    cards, whyNot, look, css, openFields,
    recipeIds: new Set([...cards.keys(), ...styles, ...[...broken].map(stemOf),
      ...[...catalog.groups].filter((name) => name.split('.').length === 3)]),
    words: words && new Set(words.keys()),
    aria: ariaNames && ariaRoles && new Set([...ariaNames, ...[...ariaRoles].map((role) => `role ${role}`)]),
    glyphs: catalog.glyphs,
    values: catalog.values, groups: catalog.groups, exceptions, owed, outside, scopes, shapes,
    kindOf: (link) => (link.startsWith('host.') ? 'host'
      : catalog.groups.has(link) && !catalog.values.has(link) ? link : foundation(link, catalog.values)),
  };

  // ---- each recipe
  for (const document of documents) {
    const { file, root, kind, id, node } = document;
    const sayHere = report(file, root);
    const here = { ...context, report: sayHere };
    // With a wrong id, the file name still says which card this is: its tier and its exceptions go by that name too.
    const stem = kind === 'look' ? id : stemOf(file);
    const tier = Number.isInteger(scalar(get(root, 'tier'))) ? root.entries.get('tier').value : undefined;
    const name = tier !== undefined && rankOf(id) !== tier && rankOf(stem) === tier ? stem : id;
    const rank = rankOf(name) ?? tier;
    if (kind === 'card') checkCard(root, context, sayHere, { draft, alsoStyles: entries(root).has('styles') });
    else if (kind === 'look') { checkLookKinds(node, css ?? new Set(), sayHere); checkLook(node, context, sayHere); }
    else { checkPieceKinds(root, css ?? new Set(), sayHere); checkPiece(root, context, sayHere); }
    if (kind !== 'card') {
      emptyValues(node, sayHere);
      if (!draft) undecided(node, context, sayHere);
      // An id that is no id has its own finding. The lines of that piece are then found under its file name.
      const own = kind === 'look' ? id : scalar(get(root, 'id'));
      const usable = typeof own === 'string' && own.trim() !== '' && own !== 'undecided';
      const known = usable ? id : stem;
      if (pieceLines && css && (usable || pieceLines.has(known))) listedLines({ id: known, node, prefix: kind === 'look' ? 'look' : '' }, lineLists, sayHere);
    }
    if (kind === 'piece' && get(root, 'styles') && !unreadable(get(root, 'needs-from-host'))) {
      hostNames(get(root, 'styles'), entries(get(root, 'needs-from-host')), sayHere);
    }
    checkValues({ id, stem, rank: kind === 'look' ? 1 : rank, node, card: kind === 'card' }, here);
    // A card links only to its own tier or lower, cards too. The tier of a card is the first word of its id.
    if (kind !== 'card') continue;
    for (const target of targets(root)) {
      if (target.line === 'component' && cards.has(target.name) && rankOf(target.name) > rankOf(name)) {
        sayHere('card-up-tier', target.node.steps, `The card links up a tier, to the card ${target.name}.`, 'Hold only cards of your own tier or lower.');
      }
    }
  }

  // ---- the defaults
  const defaults = lists.get(DEFAULTS);
  if (defaults) {
    const sayHere = say(DEFAULTS);
    checkDefaultsKinds(defaults, css ?? new Set(), sayHere);
    checkDefaults(defaults, context, sayHere);
    for (const { node } of targets(defaults)) look(sayHere, node, node.steps);
    emptyValues(defaults, sayHere);
    if (!draft) undecided(defaults, context, sayHere, 'motion');
    if (pieceLines && css) listedLines({ id: 'defaults', node: defaults }, lineLists, sayHere);
    checkValues({ id: 'defaults', node: defaults }, { ...context, report: sayHere });
  }

  // ---- what nothing uses. Not judged while a recipe, allowed.yaml or shapes.yaml has a fault: that fault can be why
  // nothing uses it, or why it looks unused.
  const recipeFiles = new Set([...documents.map(({ file }) => file), ...broken, ...notRecipes, DEFAULTS, ALLOWED, SHAPES]);
  if (!findings.some((finding) => recipeFiles.has(finding.file))) unused({ documents, defaults, cards, families, shapes, catalog }, say);
  // Last: it says nothing of a mistake that is named, and its findings silence no other rule.
  checkListNames({ lists, css, words, catalog, scopes }, findings, say);
  return visible(findings).sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
}

function unused({ documents, defaults, cards, families, shapes, catalog }, say) {
  const byId = new Map(documents.map((document) => [document.id, document.node]));
  const open = documents.filter((document) => document.kind === 'card').map((document) => document.node);
  if (defaults) open.push(defaults);
  const seen = new Set(open);
  const used = new Set();
  const usedShapes = new Set();
  for (let at = 0; at < open.length; at += 1) {
    uses(open[at], used, usedShapes);
    for (const { name } of targets(open[at])) {
      const node = cards.get(name) ?? byId.get(name);
      if (node && !seen.has(node)) { seen.add(node); open.push(node); }
    }
  }
  for (const [family, { node, short }] of families) {
    for (const name of catalog.values.keys()) {
      const rest = name.slice(family.length + 1);
      if (name.startsWith(`${family}.`) && !used.has(name) && !short.has(rest)) {
        say(ALLOWED)('value-unused', node.steps, `${family}: no card uses the catalog value ${rest}.`, 'Use it, or write the reason under "families".');
      }
    }
  }
  for (const name of shapes?.keys() ?? []) {
    if (!usedShapes.has(name)) say(SHAPES)('shape-unused', ['shapes', name], `${name}: no recipe uses this shape.`, 'Use it, or take it out.');
  }
}
