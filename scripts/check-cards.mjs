#!/usr/bin/env node
// Refuses every recipe format but the recipe card (recipes/README.md). The candidate is read as data.
import path from 'node:path';

import { checkAgainstBase } from '../atelier-engine/card-format/base.mjs';
import { checkFormat, findingLine, readFacts } from '../atelier-engine/card-format/index.mjs';
import { allowancesFile, catalog, olderFile } from '../atelier-engine/lib/catalog-files.mjs';
import { baseTree, candidateFiles, createContext, guardBaseNone, options, treeFiles } from '../atelier-engine/lib/git-candidate.mjs';
import { checkNotBuilt } from '../atelier-engine/lib/not-built.mjs';
import { attempt, checkOlderRecipes } from '../atelier-engine/lib/older-recipes.mjs';
import { ALLOWED, loadCatalog } from '../atelier-engine/lib/recipe-data.mjs';

const allowedFile = `recipes/${ALLOWED}`;
const rules = 'The rules are in recipes/README.md.';

function checkCards(values) {
  guardBaseNone(values);
  const context = createContext(values);
  const tree = values.base === 'none' ? undefined : baseTree(values.base, context);
  const atBase = tree ? treeFiles(tree, '', context) : new Set();

  // A branch from before the cards existed has no recipes folder and no list, at its base or in itself.
  const cardsExpected = candidateFiles(context, 'recipes').length > 0 || [...atBase].some((file) => file.startsWith('recipes/'));
  const folder = path.join(context.candidate, 'recipes');
  const findings = cardsExpected ? checkFormat(folder, { catalog: loadCatalog(path.join(context.candidate, catalog)) }) : [];
  const facts = cardsExpected ? readFacts(folder) : { cards: new Map(), owed: new Set(), scopes: new Set(), byHand: new Map() };
  const { cards } = facts;

  const errors = [];
  const older = checkOlderRecipes({
    context, tree, atBase, requireList: cardsExpected || atBase.has(olderFile), cards,
  }, errors);

  for (const file of candidateFiles(context, 'openeasel')) errors.push(`${file}: openeasel/ is an older recipe format; write a recipe card`);
  if (tree) {
    for (const file of candidateFiles(context, 'templates')) {
      if (!atBase.has(file)) errors.push(`${file}: a new template is an older recipe format; write a recipe card`);
    }
  }
  attempt(errors, () => checkAgainstBase({ context, tree, atBase }, errors));
  attempt(errors, () => checkNotBuilt({ context, tree, atBase, cards }, errors));
  return { lines: [...findings.map(findingLine), ...errors.map((error) => `${error}.`)], older, facts };
}

try {
  const { lines, older, facts } = checkCards(options(process.argv.slice(2), ['--base', '--candidate', '--git-root']));
  console.log(`Older recipes left: ${older.entries} catalog entries, ${older.fields} fields (${olderFile}).`);
  console.log(`Links that still point up a tier: ${facts.owed.size} (${allowedFile}).`);
  console.log(`Values in a place that they are not made for: ${facts.scopes.size} (${allowedFile}).`);
  console.log(`Values that are written by hand: ${[...facts.byHand.values()].flat().length} (${allowedFile}).`);
  if (lines.length) throw new Error([...lines, rules].join('\n'));
  console.log(`Recipe cards passed: ${facts.cards.size} cards.`);
} catch (error) {
  console.error(error.message.includes(rules) ? error.message : `${error.message} ${rules}`);
  process.exitCode = 1;
}
