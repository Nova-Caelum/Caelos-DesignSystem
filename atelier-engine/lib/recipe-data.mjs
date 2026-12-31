// What the engine's reader, the format checker (card-format/) and the value checker (typed-values.mjs) all read: the
// names of the lists, a YAML text, the token catalog and a few small functions on a value. It refuses nothing but a
// file that is no YAML.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// createRequire, not import: the commit hook runs a snapshot that finds packages through NODE_PATH.
const { isAlias, isMap, isSeq, LineCounter, parseDocument, visit } = createRequire(import.meta.url)('yaml');

const EXTENSION = 'app.caelos';
export const README = 'README.md';
export const LOOKS_FILE = 'layerStyles.yaml';
export const DEFAULTS = 'defaults.yaml';
// The headings of the defaults that hold no CSS lines. Each other heading is a group of them, also one that is added later.
const NOT_LINES = ['states', 'behavior', 'rules', 'motion'];
export const isLineGroup = (heading) => !NOT_LINES.includes(heading);
export const ALLOWED = 'allowed.yaml';
export const SCOPES = 'scopes.yaml';
// The named formulas. A recipe names one and gives a link for each slot; nobody types a formula in a recipe.
export const SHAPES = 'shapes.yaml';
// The words that a CSS field takes. It is data of atelier-engine/lib/typed-values.mjs, and no recipe.
export const WORD_LIST = 'field-words.yaml';
export const WORDS = 'words.yaml';
export const PIECES = 'pieces.yaml';
export const ARIA_NAMES = 'aria-names.yaml';
export const CSS_NAMES = 'css-properties.yaml';
// The reference lists. A new list gets its name here and in recipes/README.md, and takes the layout of listFaults.
export const LISTS = [DEFAULTS, SHAPES, WORD_LIST, SCOPES, ALLOWED, PIECES, WORDS, ARIA_NAMES, CSS_NAMES];
// The lists that are names only: no link and no value of a card is in them.
export const NAMES = [PIECES, WORDS, ARIA_NAMES, CSS_NAMES];

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const has = (value, key) => isObject(value) && Object.hasOwn(value, key);
export const get = (value, key) => (has(value, key) ? value[key] : undefined);
// An empty list or map counts as nothing, so that a message appears in the same cases as before.
const truthy = (value) => (Array.isArray(value) ? value.length > 0
  : isObject(value) ? Object.keys(value).length > 0 : Boolean(value));
export const or = (value, fallback) => (truthy(value) ? value : fallback);
export const list = (value) => (Array.isArray(value) ? value : [value]);
export const without = (value, ...keys) => Object.fromEntries(Object.entries(value).filter(([name]) => !keys.includes(name)));

// How a value reads inside a message.
export function show(value, quoted = false) {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'string') return quoted ? `'${value}'` : value;
  if (Array.isArray(value)) return `[${value.map((item) => show(item, true)).join(', ')}]`;
  if (isObject(value)) {
    return `{${Object.entries(value).map(([key, item]) => `'${key}': ${show(item, true)}`).join(', ')}}`;
  }
  return String(value);
}

export function parseYaml(text) {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { prettyErrors: false, lineCounter });
  const lineOf = (offset) => lineCounter.linePos(offset).line;
  const errors = [...document.errors, ...document.warnings];
  const problems = errors.map((error) => `not readable YAML at line ${lineOf(error.pos[0])}: ${error.message}`);
  // The line of each problem, in the same order.
  const problemLines = errors.map((error) => lineOf(error.pos[0]));
  let alias;
  let tag;
  visit(document, (_, node) => {
    if (isAlias(node)) alias ??= node.range[0];
    else if (node && typeof node === 'object' && node.tag) tag ??= node.range[0];
  });
  if (alias !== undefined) { problems.push('YAML aliases are not allowed. Write the value where it is used'); problemLines.push(lineOf(alias)); }
  if (tag !== undefined) { problems.push('YAML tags are not allowed. Write the plain value'); problemLines.push(lineOf(tag)); }
  // The line of the key or item at `steps`, or of the last step of it that the text has, and how many steps it has.
  // Inside a shape block, a link that `message` names is on the line of its slot.
  const locate = (steps, message = '') => {
    let node = document.contents;
    let at = node?.range?.[0] ?? 0;
    let found = 0;
    for (const step of steps) {
      if (isMap(node)) {
        const pair = node.items.find((item) => String(item.key?.value ?? item.key) === String(step));
        if (!pair) break;
        at = pair.key.range[0];
        node = pair.value;
      } else if (isSeq(node) && node.items[step]) {
        node = node.items[step];
        at = node.range[0];
      } else break;
      found += 1;
    }
    if (isMap(node) && node.has('shape')) {
      const slot = node.items.find((item) => {
        const link = /^\{([\w.-]+)\}$/.exec(item.value?.value)?.[1];
        return link && message.split(/[^\w.-]+/).includes(link);
      });
      if (slot) at = slot.key.range[0];
    }
    return { line: lineOf(at), found };
  };
  const lineAt = (steps) => locate(steps).line;
  return { data: problems.length ? undefined : document.toJS(), problems, problemLines, locate, lineAt, document, lineCounter };
}

// A refusal with no line of its own names line 1, or the line of the parent key, and says which.
export const WHOLE_FILE = { line: 1, near: 'no line of its own: line 1' };

export function placeOf(parsed, steps, message) {
  const { line, found } = parsed.locate(steps, message);
  if (!found) return WHOLE_FILE;
  return found === steps.length ? { line } : { line, near: `no line of its own: the line of "${steps.slice(0, found).join(' > ')}"` };
}

// ---------------------------------------------------------------- the catalog

export function loadCatalog(directory) {
  const values = new Map();
  const groups = new Set();
  const glyphs = new Set();
  const problems = [];
  const walk = (node, name, type) => {
    if (!isObject(node)) return;
    const own = has(node, '$type') ? node.$type : type;
    if (has(node, '$value')) {
      values.set(name, { t: own ?? null, v: node.$value, s: node.$extensions?.[EXTENSION]?.status ?? null });
    } else if (name) groups.add(name);
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith('$')) walk(child, name ? `${name}.${key}` : key, own);
    }
  };
  const addGlyphs = (node) => {
    if (has(node, 'glyph')) glyphs.add(node.glyph);
    if (node && typeof node === 'object') Object.values(node).forEach(addGlyphs);
  };
  try {
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.tokens.json')).sort()) {
      const absolute = path.join(directory, file);
      if (lstatSync(absolute).isSymbolicLink()) throw new Error(`${file} is a symlink`);
      const data = JSON.parse(readFileSync(absolute, 'utf8'));
      walk(data, '', null);
      addGlyphs(data.primitives?.shared?.icon?.$extensions?.[EXTENSION]?.glossary);
    }
  } catch (error) {
    problems.push(`the catalog cannot be read: ${error.message}`);
  }
  return { values, groups, glyphs, problems };
}

export const LINK = /\{([\w.-]+)\}/g;

export const links = (text) => [...text.matchAll(LINK)].map((match) => match[1]);

// Follow one catalog value down to a real number or colour.
export function end(link, values, seen = []) {
  if (seen.includes(link)) return `${link} links back to itself`;
  if (!values.has(link)) return `no value named ${link}`;
  for (const next of links(JSON.stringify(values.get(link).v) ?? '')) {
    const problem = end(next, values, [...seen, link]);
    if (problem) return `${link} -> ${problem}`;
  }
  return null;
}

// Where the bracket closes that opens just before `start`, or -1.
export function closing(text, start) {
  let depth = 1;
  for (let at = start; at < text.length; at += 1) {
    if (text[at] === '(') depth += 1;
    if (text[at] === ')') depth -= 1;
    if (!depth) return at;
  }
  return -1;
}

// What a list holds: a map of its headings. Empty when the file is not there or cannot be read, which has its own message.
function readList(folder, name) {
  const file = path.join(folder, name);
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? or(parseYaml(readFileSync(file, 'utf8')).data, {}) : {};
}

export const cssNames = (folder) => new Set(list(or(readList(folder, CSS_NAMES).properties, [])));

// Follow a link to the foundation value that it stands for. Null when it is more than one link, or has a number of its own.
export function foundation(link, values) {
  if (link.startsWith('base.')) return link;
  const next = /^\{([\w.-]+)\}$/.exec(values.get(link)?.v)?.[1];
  return next ? foundation(next, values) : null;
}

export const ONE_LINK = /^\{(?:[\w-]+\.[\w.-]+|aria-[\w-]+)\}$/;

// The text of a shape holds no design value: these numbers are layout, and a zero has its own message.
const LAYOUT_NUMBERS = new Set(['0', '1', '-1', '50%', '100%', '100vh']);
const COLOUR_CODE = /#[0-9a-f]{3,8}\b|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
// The named colours of CSS. `transparent` and `currentColor` hold no colour of their own.
const COLOUR_NAMES = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood '
  + 'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey '
  + 'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey '
  + 'darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite '
  + 'gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon '
  + 'lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue '
  + 'lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid '
  + 'mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin '
  + 'navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff '
  + 'peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver '
  + 'skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '));
export function typedInShape(bare) {
  const numbers = bare.match(/(?<![\w.#])-?\d*\.?\d+(?:%|[a-z]+)?/gi) ?? [];
  return [
    ...numbers.filter((number) => !LAYOUT_NUMBERS.has(number)),
    ...[COLOUR_CODE.exec(bare)?.[0]].filter(Boolean),
    ...(bare.match(/(?<![\w#-])[a-z]+(?![\w(-])/gi) ?? []).filter((word) => COLOUR_NAMES.has(word.toLowerCase())),
  ];
}

// A card has `fixed` and a shared piece has `styles`. Anything else is read as a card, so that its faults are named.
export function kindOf(file, data) {
  if (file === DEFAULTS) return 'defaults';
  if (file === ALLOWED) return 'allowed';
  if (file === SCOPES) return 'scopes';
  if (!isObject(data) || has(data, 'fixed')) return 'card';
  if (has(data, 'styles')) return 'piece';
  if (file === LOOKS_FILE && Object.keys(data).length && Object.values(data).every(isObject)) return 'looks';
  return 'card';
}

export function splitOutsideBrackets(text, separator) {
  const out = [];
  let depth = 0;
  let item = '';
  for (const character of text) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (character === separator && !depth) { out.push(item); item = ''; } else item += character;
  }
  out.push(item);
  return out;
}
