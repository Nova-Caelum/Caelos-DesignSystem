#!/usr/bin/env node
// Refuses every recipe format but the recipe card (recipes/README.md). The candidate is read as data.
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkAgainstBase } from '../atelier-engine/card-format/base.mjs';
import { allowancesFile, olderFile } from '../atelier-engine/lib/catalog-files.mjs';
import { baseTree, candidateFiles, createContext, guardBaseNone, options, treeFiles } from '../atelier-engine/lib/git-candidate.mjs';
import { checkNotBuilt } from '../atelier-engine/lib/not-built.mjs';
import { attempt, checkOlderRecipes } from '../atelier-engine/lib/older-recipes.mjs';
import { CARD_LINES, cssNames, foundation, LISTS, loadCatalog, loadRecipes, parseYaml, WORDS } from '../atelier-engine/lib/recipe.mjs';

const catalog = 'token_catalog';
const wordsFile = `recipes/${WORDS}`;
const allowedFile = 'recipes/allowed.yaml';
const scopesFile = 'recipes/scopes.yaml';
const rules = 'The rules are in recipes/README.md.';

// The names nearest to a wrong one, so that a slip is quick to correct. Nothing when no name is near.
function nearest(wrong, names) {
  const distance = (a, b) => {
    let row = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i += 1) {
      const next = [i];
      for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
      row = next;
    }
    return row[b.length];
  };
  const all = [...new Set(names)].map((name) => [distance(wrong, name), name]).sort(([a], [b]) => a - b);
  const limit = Math.min(Math.max(2, Math.floor(wrong.length / 5)), (all[0]?.[0] ?? 0) + 1);
  const near = all.filter(([far]) => far <= limit).slice(0, 3).map(([, name]) => name);
  return near.length ? `. Did you mean ${near.join(' or ')}?` : '.';
}

// The value with the nearest number in the groups that a place takes. Nothing when no number is within a quarter of it.
function nearNumber(link, groups, { values }) {
  const number = (name) => {
    const { t, v } = values.get(name);
    return t === 'dimension' ? { size: v.value, unit: v.unit } : { size: v, unit: t };
  };
  const base = foundation(link, values);
  const wrong = number(base ?? link);
  if (typeof wrong.size !== 'number') return '';
  const [near] = groups.flatMap((group) => [...values.keys()].filter((name) => name.startsWith(`${group}.`)))
    .map((name) => ({ name, ...number(name) }))
    .filter(({ size, unit }) => unit === wrong.unit && Math.abs(size - wrong.size) <= Math.abs(wrong.size) / 4)
    .sort((a, b) => Math.abs(a.size - wrong.size) - Math.abs(b.size - wrong.size));
  if (!near) return '';
  return near.size === wrong.size ? ` ${near.name} has the same number.` : ` The nearest number is ${near.name}.`;
}

// `undecided` is for motion only: the `motion` line of the defaults, and the CSS fields of a transition or an animation.
// This is a rule of the gate, not of the reader: the engine reads its drafts with that word in them.
// The files are read as they are typed, so the word that the reader puts for a wrong shape block is not seen.
function undecidedLines(folder) {
  const out = [];
  // A missing list has its refusal from the reader. With no list, no field is a CSS field.
  const css = cssNames(folder);
  const skipped = LISTS.filter((name) => name !== 'defaults.yaml');
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.yaml') && !skipped.includes(name)).sort()) {
    if (!lstatSync(path.join(folder, file)).isFile()) continue;
    const { data, problems, lineAt } = parseYaml(readFileSync(path.join(folder, file), 'utf8'));
    if (problems.length) continue;
    const walk = (value, key, steps) => {
      if (typeof value === 'string') {
        const motion = (css.has(key) && /^(transition|animation)/.test(key)) || (file === 'defaults.yaml' && steps.join() === 'motion');
        // The reader has its own refusal for the platform line.
        if (value.trim() === 'undecided' && !motion && steps.join() !== 'platform') {
          const where = steps.filter((step) => typeof step === 'string').join(' > ');
          out.push(`recipes/${file}:${lineAt(steps)}: ${where}: undecided is for motion only. Ask Daniel for the value`);
        }
      } else if (Array.isArray(value)) value.forEach((item, index) => walk(item, key, [...steps, index]));
      // A slot of a shape block has its refusal from the reader.
      else if (value && typeof value === 'object' && !(css.has(key) && Object.hasOwn(value, 'shape'))) {
        for (const [name, item] of Object.entries(value)) walk(item, name, [...steps, name]);
      }
    };
    walk(data, null, []);
  }
  return out;
}

// What to do about a message of the reader. The reader says where and what is wrong; the first line that fits says the next step.
const STEPS = [
  [/([^\s:]+):? (?:is )?not a word in our list$/, ([, word], { context }) => `${nearest(word, [...CARD_LINES, ...context.words])} ` +
    `The lines of a card are in recipes/README.md; the words for its parts, slots and props are in ${wordsFile}. Use one of those. A new word needs Daniel's yes`],
  [/([^\s:]+) is not a CSS name$/, ([, word], { context }) => `${nearest(word, context.css)} Use a property from recipes/css-properties.yaml`],
  [/no value named (\S+)$/, ([, name], { catalog: { values } }) => `${nearest(name, values.keys())} Link a value that ${catalog}/ has. ` +
    'If none is right, do not make one up: name the missing value to Daniel'],
  [/no recipe named (\S+)$/, ([, name], { context }) => `${nearest(name, [...context.recipeIds, ...context.styles])} ` +
    'A card is a file in recipes/, and a look is a line in recipes/layerStyles.yaml or a shared piece'],
  [/glyph (\S+) is not in the catalog$/, ([, name], { context }) => `${nearest(name, context.glyphs)} The glyphs are in assets/icons/manifest.json`],
  [/: contains (\S+), which is not a part$/, () => '. Each name under contains needs its own part under anatomy. Correct the name, or add the part'],
  [/part \S+: in no other part$/, () => '. Every part but root is named under contains of exactly one part'],
  [/is not a W3C (?:role|ARIA name)$/, () => '. Use a name from recipes/aria-names.yaml'],
  [/^this file of the format is missing$/, () => '. Restore it. When you did not take it away, the branch is old: bring the branch up to date with main'],
  [/: missing$/, () => '. Every card has all of its lines. Copy the shape of a card that passes, such as recipes/controls.shared.button.yaml'],
  [/ is empty$/, () => '. Write a value or none'],
  [/states [^:]+: \S+ is missing$/, () => '. A card names a look for every state that it has. Name one from recipes/layerStyles.yaml'],
  [/is not a state of this card$/, () => '. The states are default, hover, focus and pressed, and one for each on and off prop, such as disabled'],
  [/links up a tier, to .*$/, () => '. A card links only to its own tier or a lower one. Link the lower value that it is made of'],
  [/is new, and is not in pieces\.yaml$/, () => '. A line on a shared look changes every card that uses it. Add it to recipes/pieces.yaml, or put it on the card'],
  [/the line ".*" is gone$/, () => '. Put it back, or take its line out of recipes/pieces.yaml'],
  [/(\S+) (?:is (?:\S+, )?made for|has a value of its own and no foundation,) .* takes (.*)$/, ([, link, takes], { catalog: { values } }) =>
    `.${nearNumber(link, [...takes.matchAll(/\((base\.[\w.-]+)\)/g)].map(([, group]) => group), { values })} ` +
    'Link the value that is made for this place. If none is right, do not bend another one: name the missing value to Daniel'],
  [/\{.* is not a link$/, () => '. Write a link as {name}, with no space in it'],
  [/ is a group of values, and .* takes .*$/, () => '. Link one value of a group'],
  [/ does not take \S+\(\)\. It takes .*$/, () => '. Write one of those'],
  [/ in the catalog, and \S+, which it stands for, is a \S+$/, () => `. Give both the same $type in ${catalog}/`],
  [/ does not say which values (.*) takes$/, ([, place]) => `. Check that ${place} is the right property. When it is, it needs a line in ${scopesFile}, ` +
    "and that needs Daniel's yes"],
  [/: the catalog value .* is not used$/, () => `. Use it on a card, or name it in ${allowedFile} with the reason`],
];
export const nextStep = (message, read) => {
  for (const [pattern, step] of STEPS) {
    const match = pattern.exec(message);
    if (match) return step(match, read);
  }
  return '';
};

export function checkCards(values) {
  guardBaseNone(values);
  const context = createContext(values);
  const tree = values.base === 'none' ? undefined : baseTree(values.base, context);
  const atBase = tree ? treeFiles(tree, '', context) : new Set();
  const errors = [];

  // A branch from before the cards existed has no recipes folder and no list, at its base or in itself.
  const hasCards = candidateFiles(context, 'recipes').length > 0;
  const cardsExpected = hasCards || [...atBase].some((file) => file.startsWith('recipes/'));
  let cards = new Map();
  let owed = 0;
  let outside = 0;
  let byHand = 0;
  if (cardsExpected) {
    const read = loadRecipes(path.join(context.candidate, 'recipes'), { catalog: loadCatalog(path.join(context.candidate, catalog)) });
    cards = read.cards;
    owed = read.context.owed.size;
    outside = read.context.outside.size;
    byHand = [...read.context.byHand.values()].flat().length;
    for (const { file, message, line, near } of read.problems) {
      const where = file === 'token_catalog' ? file : `recipes/${file}${line ? `:${line}` : ''}`;
      errors.push(`${where}: ${message}${nextStep(message, read)}${near ? ` (${near})` : ''}`);
    }
    errors.push(...undecidedLines(path.join(context.candidate, 'recipes')));
  }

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
  return { errors, older, owed, outside, byHand, cards: cards.size };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { errors, older, owed, outside, byHand, cards } = checkCards(options(process.argv.slice(2), ['--base', '--candidate', '--git-root']));
    console.log(`Older recipes left: ${older.entries} catalog entries, ${older.fields} fields (${olderFile}).`);
    console.log(`Links that still point up a tier: ${owed} (${allowedFile}).`);
    console.log(`Values in a place that they are not made for: ${outside} (${allowedFile}).`);
    console.log(`Values that are written by hand: ${byHand} (${allowedFile}).`);
    if (errors.length) throw new Error([...errors.map((error) => `${error}.`), rules].join('\n'));
    console.log(`Recipe cards passed: ${cards} cards.`);
  } catch (error) {
    console.error(error.message.includes(rules) ? error.message : `${error.message} ${rules}`);
    process.exitCode = 1;
  }
}
