#!/usr/bin/env node
// Refuses every recipe format but the recipe card (recipes/README.md). The candidate is read as data.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

import { serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { csvRows, loadCatalog, loadRecipes, parseYaml } from '../atelier-engine/lib/recipe.mjs';
import {
  baseTree, createContext, guardBaseNone, object, options, readCandidateJson, readTreeJson, schemaFile, treeFiles,
} from './check-recipes.mjs';

const catalog = 'token_catalog';
const olderFile = `${catalog}/older-recipes.json`;
const allowancesFile = `${catalog}/card-rules.exceptions.json`;
const notBuiltFile = `${catalog}/cards-not-built.json`;
const readmeFile = 'recipes/README.md';
const wordsFile = 'recipes/words.csv';
const allowedFile = 'recipes/allowed.yaml';
const ruleFiles = [readmeFile, 'recipes/aria-names.txt', 'recipes/css-properties.txt'];
const rules = 'The rules are in recipes/README.md.';

// The catalog fields that are status, provenance or plain values. Every other field on a catalog node
// says how a component looks or is built. A new plain field is added here, in review.
const PLAIN = new Set([
  'status', 'statusBefore', 'statusRuling', 'lifecycle', 'draftedBy', 'draftedAt', 'platform', 'productionReady',
  'gapFill', 'gaps', 'valueKind', 'part', 'property', 'owner', 'afterColor', 'shared', 'naming', 'family',
  'figma', 'figmaId', 'figmaName', 'figmaPreviousNames', 'figmaComponent', 'figmaLimit', 'figmaSpecimen',
  'inventoryName', 'formerPaths', 'displayName', 'displayNameSource', 'paletteRole', 'movedFromTier', 'tier',
  'mode', 'modes', 'modeEvidence', 'recipeInStaging', 'note', 'decision', 'decisions', 'evidence', 'provenance',
  'source', 'reference', 'review', 'reviewNotes', 'darkReview', 'loadingReview', 'candidateReview', 'open',
  'openRequirements', 'codeSyntax', 'rules', 'scope', 'organization', 'consolidation', 'glossary',
]);
// Plain only on a node with a $value: what gap-repair writes on a value it lands.
const VALUE_PLAIN = new Set([
  'siblings', 'dependencies', 'state', 'variant', 'condition', 'purpose', 'project', 'operation', 'base',
  'provisional', 'rationale',
]);
const TOKEN_KEYS = new Set(['$value', '$type', '$description', '$extensions', '$schema', '$deprecated']);
// Field names of older recipes that are looked for inside plain fields, beside every name the base catalog uses.
const RECIPE_NAMES = [
  'kind', 'slots', 'madeOf', 'contents', 'variants', 'defaultVariants', 'states', 'statePaints', 'layerOrder',
  'layers', 'sharedConstruction', 'shapeRadii', 'stateDecorations',
];

// Walks token files. Each field of a node goes to `recipe` or to `plain`, with the entry name of the node.
function walkCatalog(files, { recipe = () => {}, plain = () => {} }) {
  const walk = (file, node, entry) => {
    const isValue = Object.hasOwn(node, '$value');
    for (const [key, child] of Object.entries(node)) {
      if (key === '$extensions' && object(child)) {
        for (const [namespace, record] of Object.entries(child)) {
          if (namespace !== 'app.caelos' || !object(record)) recipe(file, entry, `$extensions.${namespace}`, record);
          else {
            for (const [field, value] of Object.entries(record)) {
              (PLAIN.has(field) || (isValue && VALUE_PLAIN.has(field)) ? plain : recipe)(file, entry, field, value);
            }
          }
        }
      } else if (key.startsWith('$')) (TOKEN_KEYS.has(key) ? plain : recipe)(file, entry, key, child);
      else if (object(child)) walk(file, child, entry ? `${entry}.${key}` : key);
      else recipe(file, entry, key, child);
    }
  };
  for (const [file, data] of files) if (object(data)) walk(file, data, '');
}

// Every older-recipe field in the catalog: entry name -> field -> { file, values }.
export function olderRecipeFields(files) {
  const found = new Map();
  walkCatalog(files, {
    recipe: (file, entry, field, value) => {
      if (!found.has(entry)) found.set(entry, new Map());
      const fields = found.get(entry);
      if (!fields.has(field)) fields.set(field, { file, values: [] });
      fields.get(field).values.push(value);
    },
  });
  return found;
}

// A lock file maps names such as "variants" to fingerprints. Fingerprints, or nothing, are not a recipe.
const onlyFingerprints = (value) => (value !== null && typeof value === 'object'
  ? Object.values(value).every(onlyFingerprints) : typeof value === 'string' && /^[0-9a-f]{64}$/.test(value));

// Older recipes that sit where no recipe field is expected: inside a plain field of a token file,
// or anywhere in another JSON file of the catalog. Place -> { file, value }.
function hiddenRecipes(files, names) {
  const found = new Map();
  const add = (file, place, value) => {
    if (!onlyFingerprints(value)) found.set(place, { file, value });
  };
  const search = (file, value, place, root) => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const at = `${place}${root ? ' ' : '.'}${key}`;
      if (!Array.isArray(value) && names.has(key)) add(file, at, child);
      else if (!root && key === 'app.caelos' && object(child)) {
        for (const [field, inner] of Object.entries(child)) if (!PLAIN.has(field)) add(file, `${at}.${field}`, inner);
      } else search(file, child, at);
    }
  };
  walkCatalog(files.filter(([file]) => isTokenFile(file)), {
    plain: (file, entry, field, value) => search(file, value, `${entry || 'the file itself'} ${field}`),
  });
  for (const [file, data] of files) if (!isTokenFile(file)) search(file, data, `${file}:`, true);
  return found;
}

const isTokenFile = (file) => file.endsWith('.tokens.json');
// The catalog's JSON files, without this check's own three lists and the schema, which describes older recipes and holds none.
const isCatalogJson = (file) => file.startsWith(`${catalog}/`) && /\.json$/i.test(file) &&
  ![olderFile, allowancesFile, notBuiltFile, schemaFile].includes(file);

// Every file under a candidate folder. A symlink counts as a file and is never followed.
function candidateFiles(context, folder) {
  const out = [];
  const walk = (relative) => {
    let stat;
    try {
      stat = lstatSync(path.join(context.candidate, relative));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (!stat.isDirectory()) out.push(relative);
    else {
      for (const name of readdirSync(path.join(context.candidate, relative)).sort()) {
        if (name !== '.DS_Store') walk(`${relative}/${name}`);
      }
    }
  };
  walk(folder);
  return out;
}

function parseList(data, label) {
  const fail = () => {
    throw new Error(`${label}: expected { "entries": { "<id>": { "fields": [...], "card": "<reason>" } } }; "card" is optional`);
  };
  if (!object(data) || !object(data.entries)) fail();
  const entries = new Map();
  for (const [name, entry] of Object.entries(data.entries)) {
    const { fields, card, ...rest } = object(entry) ? entry : fail();
    if (Object.keys(rest).length || !Array.isArray(fields) || !fields.length || new Set(fields).size !== fields.length ||
        !fields.every((field) => typeof field === 'string') || (card !== undefined && !(typeof card === 'string' && card.trim()))) fail();
    entries.set(name, { fields: new Set(fields), card });
  }
  return entries;
}

const filled = (value) => typeof value === 'string' && value.trim();

function parseAllowances(data, label) {
  const valid = Array.isArray(data) && data.every((entry) => {
    if (!object(entry) || !filled(entry.words) || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return false;
    const keys = Object.keys(entry).sort().join();
    if (keys === 'date,word,words') return Boolean(filled(entry.word));
    return keys === 'date,file,sha256,words' && ruleFiles.includes(entry.file) && /^[0-9a-f]{64}$/.test(entry.sha256);
  });
  if (!valid) {
    throw new Error(`${label}: each entry needs "words" (what Daniel said), "date" (YYYY-MM-DD) and either "word" ` +
      `(a word of our own) or "file" (${ruleFiles.join(', ')}) with "sha256" of the new file`);
  }
  return data;
}

// The cards that are not built for a platform yet: "<card> on <platform>" -> the entry.
export function parseNotBuilt(data, label) {
  const valid = Array.isArray(data) && data.every((entry) => object(entry) &&
    Object.keys(entry).sort().join() === 'card,platform,reason' && filled(entry.card) && filled(entry.reason) &&
    ['desktop', 'mobile'].includes(entry.platform));
  const entries = new Map(valid ? data.map((entry) => [`${entry.card} on ${entry.platform}`, entry]) : []);
  if (!valid || entries.size !== data.length) {
    throw new Error(`${label}: expected a list of { "card", "platform", "reason" }, with platform desktop or mobile, ` +
      'and each card once for a platform');
  }
  return entries;
}

// The build may leave out a card only when this list names it. With no list at the base, this is the first one.
function checkNotBuilt({ context, tree, atBase, cards }, errors) {
  if (!candidateFiles(context, notBuiltFile).length) return;
  const listed = parseNotBuilt(readCandidateJson(notBuiltFile, context), notBuiltFile);
  const before = atBase.has(notBuiltFile)
    ? parseNotBuilt(readTreeJson(notBuiltFile, tree, context), `${notBuiltFile} at base ${tree}`) : undefined;
  for (const [name, { card, platform }] of listed) {
    if (!cards.has(card) || !serves(cards.get(card).platform, platform)) {
      errors.push(`${notBuiltFile}: there is no card ${card} for ${platform}; remove it`);
    }
    if (before && !before.has(name)) errors.push(`${notBuiltFile}: ${name} was added; the list may only shrink`);
  }
}

// A file that cannot be read is one more refusal, so that the rest of the report still prints.
function attempt(errors, run) {
  try {
    return run();
  } catch (error) {
    errors.push(error.message);
    return undefined;
  }
}

function checkOlderRecipes({ context, tree, atBase, requireList, cards }, errors) {
  const read = (file) => readCandidateJson(file, context);
  const files = candidateFiles(context, catalog).filter(isCatalogJson).map((file) => [file, read(file)]);
  const actual = olderRecipeFields(files.filter(([file]) => isTokenFile(file)));
  const filesBefore = tree && [...atBase].filter(isCatalogJson).sort()
    .map((file) => [file, readTreeJson(file, tree, context)]);
  const before = tree && olderRecipeFields(filesBefore.filter(([file]) => isTokenFile(file)));
  if (tree) {
    const names = new Set([...RECIPE_NAMES, ...[...before.values()].flatMap((fields) => [...fields.keys()])]);
    const old = hiddenRecipes(filesBefore, names);
    for (const [place, { file, value }] of hiddenRecipes(files, names)) {
      if (!old.has(place) || !isDeepStrictEqual(old.get(place).value, value)) {
        errors.push(`${file}: ${place.replace(`${file}: `, '')} is an older-shape recipe inside a field or file ` +
          'that holds plain data, and it is new or changed. Write a recipe card instead');
      }
    }
  }

  let listed = new Map();
  if (candidateFiles(context, olderFile).length) listed = attempt(errors, () => parseList(read(olderFile), olderFile)) ?? listed;
  else if (requireList) errors.push(`${olderFile}: the list of older recipes is missing; restore it`);
  const listedBefore = atBase.has(olderFile)
    ? parseList(readTreeJson(olderFile, tree, context), `${olderFile} at base ${tree}`) : undefined;

  for (const [name, fields] of actual) {
    for (const [field, { file, values }] of fields) {
      const at = `${file}: ${name || 'the file itself'} holds ${field}`;
      if (requireList && !listed.get(name)?.fields.has(field)) {
        errors.push(`${at}, a new older-shape recipe field. Write a recipe card instead`);
      }
      if (!before) continue;
      const old = before.get(name)?.get(field);
      if (!old) errors.push(`${at}, which is new. No older-shape recipe may be added`);
      else if (!isDeepStrictEqual(old.values, values)) errors.push(`${at}, which changed. An older recipe may only leave the catalog`);
    }
  }
  for (const [name, { fields, card }] of listed) {
    for (const field of fields) {
      if (!actual.get(name)?.has(field)) errors.push(`${olderFile}: ${name} lists ${field}, which the catalog no longer has; remove it`);
      if (listedBefore && !listedBefore.get(name)?.fields.has(field)) errors.push(`${olderFile}: ${name} ${field} was added; the list may only shrink`);
    }
    // By file as well as by card: a card that does not parse is still there.
    const hasCard = cards.has(name) || candidateFiles(context, `recipes/${name}.yaml`).length > 0;
    if (card && !(hasCard && actual.get(name)?.has('kind'))) {
      errors.push(`${olderFile}: ${name} no longer has both a card and a "kind"; remove its "card" reason`);
    }
    if (card && listedBefore && !listedBefore.get(name)?.card) {
      errors.push(`${olderFile}: ${name} gained a "card" reason; the list may only shrink`);
    }
  }
  for (const name of cards.keys()) {
    if (actual.get(name)?.has('kind') && !listed.get(name)?.card) {
      errors.push(`recipes/${name}.yaml: ${name} has both a card and an older recipe that builds a component ` +
        `("kind" in ${actual.get(name).get('kind').file}); a component exists once`);
    }
  }
  return { entries: actual.size, fields: [...actual.values()].reduce((sum, fields) => sum + fields.size, 0) };
}

// What a rule file says. The review mark in the README is Daniel's to write at any time.
const ruleText = (file, bytes) => {
  const text = bytes.toString('latin1');
  return file === readmeFile ? text.replace(/^\*\*Daniel reviewed:\*\*.*$/m, '') : text;
};

// The words that no published format has: the last column of words.csv starts with "ours".
const ownWords = (text) => new Set(csvRows(text).slice(1)
  .filter((row) => /^\s*ours/i.test(row.at(-1))).map(([word]) => word));

const owedLinks = (text) => {
  const { data } = parseYaml(text);
  return new Set((Array.isArray(data?.owed) ? data.owed : []).map((entry) => `${entry?.card} -> ${entry?.link}`));
};

// What may only change with the base's permission, or only shrink against it.
function checkAgainstBase({ context, tree, atBase }, errors) {
  const present = (file) => candidateFiles(context, file).length > 0;
  const isFile = (file) => present(file) && lstatSync(path.join(context.candidate, file)).isFile();
  const current = (file) => readFileSync(path.join(context.candidate, file));
  const old = (file) => execFileSync('git', ['-C', context.gitRoot, 'show', `${tree}:${file}`]);
  if (present(allowancesFile)) parseAllowances(readCandidateJson(allowancesFile, context), allowancesFile);
  // Only the base allows a change, so that a change and its allowance cannot arrive together.
  const allowed = atBase.has(allowancesFile)
    ? parseAllowances(readTreeJson(allowancesFile, tree, context), `${allowancesFile} at base ${tree}`) : [];
  const ask = `Ask Daniel, then merge an entry in ${allowancesFile} first:`;

  for (const file of ruleFiles.filter((name) => atBase.has(name))) {
    if (!isFile(file)) {
      errors.push(`${file}: the rule file is missing; restore it`);
      continue;
    }
    const text = ruleText(file, current(file));
    if (text === ruleText(file, old(file))) continue;
    const sha256 = createHash('sha256').update(text, 'latin1').digest('hex');
    if (!allowed.some((entry) => entry.file === file && entry.sha256 === sha256)) {
      errors.push(`${file}: the rule file changed and the base does not allow it. ${ask} ` +
        `{"file": "${file}", "sha256": "${sha256}", "words": "...", "date": "YYYY-MM-DD"}`);
    }
  }

  if (atBase.has(wordsFile) && isFile(wordsFile)) {
    const before = ownWords(old(wordsFile).toString('utf8'));
    for (const word of ownWords(current(wordsFile).toString('utf8'))) {
      if (!before.has(word) && !allowed.some((entry) => entry.word === word)) {
        errors.push(`${wordsFile}: "${word}" is a word of our own, which needs Daniel's yes. ${ask} ` +
          `{"word": "${word}", "words": "...", "date": "YYYY-MM-DD"}`);
      }
    }
  }

  if (atBase.has(allowedFile) && isFile(allowedFile)) {
    const before = owedLinks(old(allowedFile).toString('utf8'));
    for (const link of owedLinks(current(allowedFile).toString('utf8'))) {
      if (!before.has(link)) errors.push(`${allowedFile}: ${link} was added to "owed"; the list may only shrink`);
    }
  }
}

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
  if (cardsExpected) {
    const read = loadRecipes(path.join(context.candidate, 'recipes'), { catalog: loadCatalog(path.join(context.candidate, catalog)) });
    cards = read.cards;
    owed = read.context.owed.size;
    for (const { file, message } of read.problems) {
      const next = /: the catalog value .* is not used$/.test(message)
        ? `. Use it on a card, or name it in ${allowedFile} with the reason` : '';
      errors.push(`${file === 'token_catalog' ? file : `recipes/${file}`}: ${message}${next}`);
    }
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
  return { errors, older, owed, cards: cards.size };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { errors, older, owed, cards } = checkCards(options(process.argv.slice(2), ['--base', '--candidate', '--git-root']));
    console.log(`Older recipes left: ${older.entries} catalog entries, ${older.fields} fields (${olderFile}).`);
    console.log(`Links that still point up a tier: ${owed} (recipes/allowed.yaml).`);
    if (errors.length) throw new Error(errors.map((error) => `${error}. ${rules}`).join('\n'));
    console.log(`Recipe cards passed: ${cards} cards.`);
  } catch (error) {
    console.error(error.message.includes(rules) ? error.message : `${error.message} ${rules}`);
    process.exitCode = 1;
  }
}
