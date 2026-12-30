// The format check of the recipes folder, built from recipes/README.md. In the trial it judges the cards only.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ARIA_NAMES, CSS_NAMES, LISTS, loadCatalog, WORDS } from '../lib/recipe.mjs';
import { checkCard } from './card.mjs';
import { entries, get, itemsOf, lineAt, readDocument, scalar } from './document.mjs';

const LOOKS_FILE = 'layerStyles.yaml';
const LOOKS = 'primitives.shared.layerStyles.';

function load(folder, file) {
  const absolute = path.join(folder, file);
  if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) return { root: null, problems: [] };
  return readDocument(readFileSync(absolute, 'utf8'));
}

// The things under one heading of a list file: the names of a map, or the items of a list.
function listed(folder, file, heading) {
  const node = get(load(folder, file).root, heading);
  return node?.kind === 'map' ? [...node.entries.keys()] : itemsOf(node).map(scalar);
}

// Each finding is { rule, file, line, what, fix }. `draft` lets `undecided` pass, for the drafts of the engine.
export function checkFormat(folder, { draft = false, catalog = loadCatalog(path.join(folder, '..', 'token_catalog')) } = {}) {
  const findings = [];
  const files = [];
  const cards = new Map();
  const pieces = new Set();
  const looks = new Set();

  const names = readdirSync(folder).filter((file) => file.endsWith('.yaml') && !LISTS.includes(file)).sort();
  for (const file of names) {
    const { root, problems } = load(folder, file);
    for (const { line, message } of problems) {
      findings.push({ rule: 'not-readable', file, line, what: message, fix: 'Correct the YAML of this file.' });
    }
    if (!root) continue;
    const id = scalar(get(root, 'id'));
    if (file === LOOKS_FILE && [...entries(root).values()].every((look) => look.kind === 'map')) {
      for (const name of entries(root).keys()) looks.add(`${LOOKS}${name}`);
    } else if (entries(root).has('styles') && !entries(root).has('fixed')) pieces.add(id);
    else {
      files.push({ file, root });
      if (typeof id === 'string') cards.set(id, root);
    }
  }

  const context = {
    cards,
    styles: new Set([...looks, ...pieces]),
    recipeIds: new Set([...cards.keys(), ...pieces, ...[...catalog.groups].filter((name) => name.split('.').length === 3)]),
    words: new Set(listed(folder, WORDS, 'words')),
    css: new Set(listed(folder, CSS_NAMES, 'properties')),
    aria: new Set([...listed(folder, ARIA_NAMES, 'names'), ...listed(folder, ARIA_NAMES, 'roles').map((role) => `role ${role}`)]),
    glyphs: catalog.glyphs,
  };
  for (const { file, root } of files) {
    const report = (rule, steps, what, fix) => findings.push({ rule, file, line: lineAt(root, steps), what, fix });
    checkCard(root, context, report, { draft });
  }
  return findings;
}
