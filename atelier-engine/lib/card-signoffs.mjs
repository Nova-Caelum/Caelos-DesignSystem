// What a sign-off covers: one component on one platform, as Daniel saw it. The log is token_catalog/signoffs.json, beside
// his other words, because recipes/ takes only the files of the card format. scripts/check-signoffs.mjs has the rules.
//
// The fingerprint has a hash for each thing that makes the component:
//   card      the card as it is read, without its lifecycle and its comments
//   files     its built .tsx and .css, its behavior file, and each file of the repository that one of them imports, at every depth
//   drawings  the icons that it names. The icon component has all drawings in one file, and `files` counts that file without
//             them. So a new icon asks for no new sign-off. The hash of a drawing has the catalog values that it uses. For the icon itself, they are all the drawings of the day of the sign-off
//   values    the final value of each CSS variable in those files, from the token catalog
// Not in it: the light theme, which Daniel has not judged, the font files, and the size of the text and the place that the
// app gives (--host-...).
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { readCatalog } from '../steps/openeasel-template.mjs';
import { nameOf } from './card-parts.mjs';
import { notBuiltFile } from './catalog-files.mjs';
import { serves } from './catalog-platform.mjs';
import { parseNotBuilt } from './not-built.mjs';
import { hash } from './openeasel-hash.mjs';
import { tokenName, trace } from './openeasel-lint.mjs';
import { loadRecipes } from './recipe.mjs';

// createRequire, not import: the commit hook runs a snapshot that finds packages through NODE_PATH.
const ts = createRequire(import.meta.url)('typescript');

export const signoffsFile = 'token_catalog/signoffs.json';
export { notBuiltFile };
// The folders of the repository that a fingerprint reads.
export const componentFolders = ['recipes', 'token_catalog', 'generated/components', 'src'];

const build = 'Run npm run build:all, and commit the result';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sorted = (map) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)));

// A built file without the drawings in it (`const drawings = { <name>: <drawing> }`), and each drawing by its name.
function splitDrawings(file, source) {
  const drawings = new Map();
  const list = source.statements.filter(ts.isVariableStatement).flatMap(({ declarationList }) => declarationList.declarations)
    .find(({ name, initializer }) => name.getText() === 'drawings' && initializer && ts.isObjectLiteralExpression(initializer))?.initializer;
  if (!list || !file.startsWith('generated/')) return { code: source.text, drawings };
  for (const line of list.properties) {
    if (!ts.isPropertyAssignment(line) || ts.isComputedPropertyName(line.name)) {
      throw new Error(`${file}: the list of drawings has a line that is not a name with its drawing. ${build}`);
    }
    drawings.set(line.name.text, line.initializer.getText());
  }
  return { code: source.text.slice(0, list.getStart()) + source.text.slice(list.end), drawings };
}

function stringsIn(node, found = new Set()) {
  if (ts.isStringLiteralLike(node)) found.add(node.text);
  ts.forEachChild(node, (child) => { stringsIn(child, found); });
  return found;
}

// The components of the checkout `root`, which is only read: no code of it runs.
export function readComponents(root) {
  const top = realpathSync.native(root);
  // The bytes of a regular file below `root`. A link has none, and neither has a name in other letters: macOS opens it, Linux does not.
  const bytesOf = (file) => {
    const full = path.join(top, file);
    try {
      return full.startsWith(top + path.sep) && lstatSync(full).isFile() && realpathSync.native(full) === full ? readFileSync(full) : undefined;
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return undefined;
      throw error;
    }
  };
  // A checkout from before the cards has none, and nothing in it is built from one.
  if (!existsSync(path.join(top, 'recipes'))) return { cards: new Map(), isBuilt: () => false };
  const recipes = loadRecipes(path.join(top, 'recipes'));
  const { cards } = recipes;
  // A card that does not parse is not in the list, so it would look as if it is gone. Every card has a dot in its name, and the
  // other files of the format have none. What else is wrong with a card is for check:recipe-cards: an older commit can break a newer rule.
  const read = new Set(recipes.files.values());
  const unread = recipes.problems.find(({ file }) => /\..*\.yaml$/.test(file) && !read.has(file));
  if (unread) throw new Error(`recipes/${unread.file} cannot be read. Run npm run check:recipe-cards, and correct what it says`);
  const list = bytesOf(notBuiltFile);
  const notBuilt = list ? parseNotBuilt(JSON.parse(list), notBuiltFile) : new Map();
  // Without a mode this is the dark theme.
  const catalog = readCatalog(top);
  const links = new Map([...recipes.catalog.values.keys()].map((link) => [tokenName(link.split('.')), link]));

  // The final value of each CSS variable in a text.
  const valuesIn = (file, text) => Object.fromEntries([...text.matchAll(/var\(\s*(--[\w-]+)/g)].map(([, variable]) => variable)
    .filter((variable) => !variable.startsWith('--host-')).map((variable) => {
      const { value } = links.has(variable) ? trace(catalog, `{${links.get(variable)}}`) : {};
      if (value === undefined) throw new Error(`${file} uses the CSS variable ${variable}, and the token catalog has no value for it. ${build}`);
      return [variable, value];
    }));

  // Everything that makes one built component. `named` are the drawings that count for it, and `drawings` are all that it could name.
  function parts(id, platform) {
    const { lifecycle, ...card } = cards.get(id);
    const own = `generated/components/${platform}/${nameOf(card)}.tsx`;
    const files = new Map();
    const values = {};
    const drawings = new Map();
    const strings = new Set();
    const follow = (file, bytes) => {
      if (files.has(file)) return;
      const text = bytes.toString('utf8');
      const source = /\.tsx?$/.test(file) && ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const split = source ? splitDrawings(file, source) : { code: text, drawings: new Map() };
      files.set(file, sha256(split.drawings.size ? split.code : bytes));
      Object.assign(values, valuesIn(file, split.code));
      if (!source) return;
      // A drawing has its own values, so that a new one with a color of the catalog asks for no new sign-off.
      for (const [name, drawing] of split.drawings) drawings.set(name, hash([drawing, valuesIn(file, drawing)]));
      if (!split.drawings.size) stringsIn(source, strings);
      else if (file === own) for (const name of split.drawings.keys()) strings.add(name);
      for (const { fileName } of ts.preProcessFile(text).importedFiles.filter(({ fileName: name }) => name.startsWith('.'))) {
        const target = path.posix.join(path.posix.dirname(file), fileName);
        const found = [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`].find(bytesOf);
        if (!found) {
          throw new Error(`${file} uses ${fileName}, and that is no file here. ${file.startsWith('generated/') ? build : 'Correct the import, or add the file'}`);
        }
        follow(found, bytesOf(found));
      }
    };
    const bytes = bytesOf(own);
    if (!bytes) throw new Error(`${own} is no file here, and ${id} is a card that is built. ${build}`);
    follow(own, bytes);
    return { card, files: sorted(files), drawings: sorted(drawings), named: [...drawings.keys()].filter((name) => strings.has(name)), values };
  }

  const isBuilt = (id, platform) => serves(cards.get(id).platform, platform) && !notBuilt.has(`${id} on ${platform}`);
  return { cards, parts, isBuilt };
}

export const fingerprintOf = ({ card, files, drawings, named, values }) => ({
  card: hash(card), files, drawings: sorted(named.map((name) => [name, drawings[name]])), values: hash(values),
});

const shown = (value) => (value?.unit ? `${value.value}${value.unit}` : [value].flat().join(', '));

// What is not as it was signed, in words. `then` are the parts of the component somewhere else, such as at the base: when
// its values are the signed ones, a value has its name and both of its values. A drawing that was not there then is no change.
export function changesSince(signed, now, then) {
  const compare = (was, is, name) => [...new Set([...Object.keys(was), ...Object.keys(is)])].sort().filter((key) => was[key] !== is[key])
    .map((key) => `${name}${key}${!Object.hasOwn(is, key) ? ', which is gone' : !Object.hasOwn(was, key) ? ', which is new' : ''}`);
  const values = () => {
    if (signed.values === hash(now.values)) return [];
    if (!then || signed.values !== hash(then.values)) return ['a value of the token catalog'];
    return Object.entries(then.values).filter(([name, value]) => Object.hasOwn(now.values, name) && !isDeepStrictEqual(value, now.values[name]))
      .map(([name, value]) => `the value ${name}, ${shown(value)} then and ${shown(now.values[name])} now`);
  };
  const drawings = Object.fromEntries(Object.entries(now.drawings).filter(([name]) => Object.hasOwn(signed.drawings, name)));
  return [
    ...(signed.card === hash(now.card) ? [] : [`recipes/${now.card.id}.yaml`]),
    ...compare(signed.files, now.files, ''), ...compare(signed.drawings, drawings, 'the drawing '), ...values(),
  ];
}

// The last word of Daniel on each component and platform: "<card> on <platform>" -> its entry, and its number in the log.
export const lastSignoffs = (log) => new Map(log.map((entry, index) => [`${entry.card} on ${entry.platform}`, { ...entry, number: index + 1 }]));
