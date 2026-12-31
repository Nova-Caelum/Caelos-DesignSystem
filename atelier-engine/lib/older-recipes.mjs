// The older recipes: the entries of token_catalog/ that were written before the recipe card. They may only leave.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { allowancesFile, catalog, notBuiltFile, olderFile, schemaFile } from './catalog-files.mjs';
import { candidateFiles, object, readCandidateJson, readTreeJson } from './git-candidate.mjs';
import { parseYaml } from './recipe-data.mjs';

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

// A file that cannot be read is one more refusal, so that the rest of the report still prints.
export function attempt(errors, run) {
  try {
    return run();
  } catch (error) {
    errors.push(error.message);
    return undefined;
  }
}

export function checkOlderRecipes({ context, tree, atBase, requireList, cards }, errors) {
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
    const entry = name || 'the file itself';
    const added = new Map();
    for (const [field, { file, values }] of fields) {
      const old = before?.get(name)?.get(field);
      if ((before && !old) || (requireList && !listed.get(name)?.fields.has(field))) {
        added.set(file, [...(added.get(file) ?? []), field]);
      } else if (old && !isDeepStrictEqual(old.values, values)) {
        errors.push(`${file}: ${entry} holds ${field}, which changed. An older recipe may only leave ` +
          'the catalog. Put it back as it was, and write the change on a recipe card');
      }
    }
    for (const [file, names] of added) {
      errors.push(`${file}: ${entry} holds ${names.join(', ')}: new fields of an older recipe format. ` +
        `Take them out. A component is written as one card, recipes/${name || '<id>'}.yaml`);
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
      // A card under a wrong file name has no file here, so no line. A symlink is not read.
      const card = path.join(context.candidate, `recipes/${name}.yaml`);
      const line = lstatSync(card, { throwIfNoEntry: false })?.isFile()
        ? `:${parseYaml(readFileSync(card, 'utf8')).lineAt(['id'])}` : '';
      errors.push(`recipes/${name}.yaml${line}: ${name} has both a card and an older recipe that builds a component ` +
        `("kind" in ${actual.get(name).get('kind').file}); a component exists once`);
    }
  }
  return { entries: actual.size, fields: [...actual.values()].reduce((sum, fields) => sum + fields.size, 0) };
}
