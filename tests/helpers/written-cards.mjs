// What the tests of the card writer share: write the cards in memory, compile them, draw them.
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cardAudit } from '../../atelier-engine/lib/card-audit.mjs';
import { exampleProps, writeCard, writeIndex } from '../../atelier-engine/lib/card-writer.mjs';
import { serves } from '../../atelier-engine/lib/catalog-platform.mjs';
import { loadRecipes } from '../../atelier-engine/lib/recipe.mjs';
import { readCatalog } from '../../atelier-engine/steps/openeasel-template.mjs';

const require = createRequire(import.meta.url);
export const root = fileURLToPath(new URL('../..', import.meta.url));
export const recipes = loadRecipes(path.join(root, 'recipes'));
export const catalog = readCatalog(root);
export const audit = cardAudit({ root, catalog });
// Says yes to every value and every sentence. The drawings and the behavior files stay real.
export const accepting = (real = audit) => ({ ...real, value: () => [], sentence: () => [] });

export const folder = (platform) => `/generated/components/${platform}/`;
export const cardNamed = (short, from = recipes) => (
  [...from.cards.values()].find((card) => card.id.split('.').at(-1) === short));
export const write = (short, { platform = 'desktop', from = recipes, by = accepting() } = {}) => (
  writeCard(cardNamed(short, from), { recipes: from, platform, audit: by }));

// The behavior files of the repo that these cards call, and what those files share. A shared file has no id in its name.
const behaviorFolder = path.join(root, 'src/behavior');
const behaviorFiles = readdirSync(behaviorFolder).filter((name) => name.endsWith('.ts'));
function behaviorOf(results) {
  const called = results.filter(({ manifest }) => manifest?.behavior.written).map(({ card }) => `${card.id}.ts`);
  if (!called.length) return {};
  const shared = (name) => name.split('.').length === 2;
  return Object.fromEntries(behaviorFiles.filter((name) => shared(name) || called.includes(name)).map((name) => [`/src/behavior/${name}`, readFileSync(path.join(behaviorFolder, name), 'utf8')]));
}

// Every card of one platform, its index, and the behavior files it calls, as one map of files.
export function writeAll(platform, { from = recipes, by = accepting() } = {}) {
  const results = [...from.cards.values()].filter((card) => serves(card.platform, platform))
    .map((card) => ({ card, ...writeCard(card, { recipes: from, platform, audit: by }) }));
  const files = behaviorOf(results);
  for (const { files: own = {} } of results) {
    for (const [name, text] of Object.entries(own)) files[folder(platform) + name] = text;
  }
  files[`${folder(platform)}index.ts`] = writeIndex(results.filter(({ status }) => status === 'clean'));
  return { results, files };
}

// The desktop, where the Permission card has the behavior file of tests/fixtures/behavior/.
export function permissionWithDeny() {
  const { id } = cardNamed('alert-permission');
  const { files } = writeAll('desktop', { by: { ...accepting(), behavior: (card) => card === id } });
  files[`/src/behavior/${id}.ts`] = readFileSync(path.join(root, 'tests/fixtures/behavior', `${id}.ts.fixture`), 'utf8');
  return files;
}

// The rule blocks of a style sheet: the conditions around it, the selector and its lines.
export function blocks(css) {
  const out = [];
  const read = (text, around) => {
    let index = 0;
    while (index < text.length) {
      const open = text.indexOf('{', index);
      if (open < 0) return;
      const head = text.slice(index, open).replace(/\/\*[\s\S]*?\*\//g, '').trim();
      let close = open + 1;
      for (let depth = 1; depth; close += 1) { if (text[close] === '{') depth += 1; if (text[close] === '}') depth -= 1; }
      const body = text.slice(open + 1, close - 1);
      if (head.startsWith('@')) read(body, [...around, head]);
      else out.push({ around, selector: head, lines: Object.fromEntries(body.split(';\n').map((line) => line.trim()).filter(Boolean).map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim().replace(/;$/, '')])) });
      index = close;
    }
  };
  read(css, []);
  return out;
}

export const cssOf = (files) => Object.entries(files).filter(([name]) => name.endsWith('.css')).map(([, text]) => text).join('\n');
export const tokens = readFileSync(path.join(root, 'generated/tokens.css'), 'utf8');

// The messages of the repo's own TypeScript, strict, with the real React types.
export function diagnostics(files) {
  const ts = require('typescript');
  const types = path.dirname(require.resolve('@types/react/package.json'));
  const options = {
    strict: true, noEmit: true, types: [], jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    paths: { react: [path.join(types, 'index.d.ts')], 'react/jsx-runtime': [path.join(types, 'jsx-runtime.d.ts')] },
  };
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, getSourceFile, directoryExists } = host;
  const folders = new Set(Object.keys(files).flatMap((file) => {
    const parts = file.split('/').slice(0, -1);
    return parts.map((_, index) => parts.slice(0, index + 1).join('/') || '/');
  }));
  host.readFile = (file) => files[file] ?? readFile(file);
  host.fileExists = (file) => Object.hasOwn(files, file) || fileExists(file);
  host.directoryExists = (name) => folders.has(name) || directoryExists(name);
  host.getSourceFile = (file, target, ...rest) => (Object.hasOwn(files, file)
    ? ts.createSourceFile(file, files[file], target, true) : getSourceFile(file, target, ...rest));
  const program = ts.createProgram(Object.keys(files).filter((file) => /\.tsx?$/.test(file)), options, host);
  return ts.getPreEmitDiagnostics(program).map((item) => {
    const line = item.file ? item.file.getLineAndCharacterOfPosition(item.start).line + 1 : 0;
    return `${item.file?.fileName ?? ''}:${line} ${ts.flattenDiagnosticMessageText(item.messageText, ' ')}`;
  });
}

// The files bundled into one script. The styles are left out: a page gets them as text.
export async function bundle(files, entry, options = {}) {
  const esbuild = require('esbuild');
  const packages = path.dirname(path.dirname(require.resolve('react/package.json')));
  const result = await esbuild.build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: '/' }, bundle: true, write: false, jsx: 'automatic',
    nodePaths: [packages], logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"' }, ...options,
    plugins: [{
      name: 'memory',
      setup(build) {
        build.onResolve({ filter: /^[./]/ }, ({ path: wanted, importer, namespace }) => {
          const from = namespace === 'memory' ? path.posix.dirname(importer) : '/';
          const target = path.posix.resolve(from, wanted);
          const found = ['', '.tsx', '.ts', '/index.ts'].map((end) => target + end).find((file) => Object.hasOwn(files, file));
          return found ? { path: found, namespace: 'memory' } : undefined;
        });
        build.onLoad({ filter: /.*/, namespace: 'memory' }, ({ path: file }) => (
          file.endsWith('.css') ? { contents: '', loader: 'js' } : { contents: files[file], loader: 'tsx', resolveDir: packages }));
      },
    }],
  });
  return result.outputFiles[0].text;
}

// The HTML of `jsx`, where C holds every component of the platform.
export async function html(files, platform, jsx) {
  const script = await bundle(files, `
    import { renderToStaticMarkup } from 'react-dom/server';
    import * as C from '${folder(platform)}index';
    module.exports = renderToStaticMarkup(${jsx});
  `, { format: 'cjs', platform: 'node' });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', script)(module, module.exports, require);
  return module.exports;
}

// An app that gives a card with a behavior file what it asks for, and does nothing with what it hears.
const QUIET_APP = `behavior={{
  onAnswer() {}, onAnswers() {}, onClarify() {}, messageBox: { focus() {} },
  at: { x: 0, y: 0 }, onClose() {}, onRun() {},
} as any}`;

// One example of a card, as JSX. A card with a size setting from the app gets the setting named here.
export function exampleJsx(result, { example = 'default', host, more = '' } = {}) {
  const props = exampleProps(result.card, result.card.examples[example], recipes);
  const setting = host ?? result.manifest.host.settings?.[0];
  return `<C.${result.name} {...${JSON.stringify(props)} as any}${setting ? ` host="${setting}"` : ''} ${result.manifest.behavior.written ? QUIET_APP : ''} ${more} />`;
}

// A new card, on the desktop only, whose values the catalog accepts.
export const NOTICE_LINE = { id: 'patterns.shared.notice-line', text: `id: patterns.shared.notice-line
isVariantOf: none
description: One line of words.
tier: 4
platform: desktop
lifecycle: draft
slots:
  title: { part: title, accepts: [text], min: 1, max: 1 }
props: none
examples:
  default: { title: Saved }
fixed:
  anatomy:
    root: { contains: [title], display: grid, gap: "{base.space.px-8}", color: "{sys.color.danger}" }
    title: { text-align: center }
  accessibility: { role: status }
` };
