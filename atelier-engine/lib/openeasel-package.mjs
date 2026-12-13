import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { generate } from './openeasel-generate.mjs';
import { tokenName, trace } from './openeasel-lint.mjs';

const read = path => readFileSync(path, 'utf8');
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');

export function outsideVault(path) {
  const actual = realpathSync(path);
  for (let dir=actual; ; dir=dirname(dir)) {
    assert(!existsSync(join(dir,'.obsidian')), 'package work must be outside the vault');
    if (dirname(dir)===dir) break;
  }
  return actual;
}

// Input is a trusted local public catalog checkout and a fresh package shadow.
// Compile its actual entry, preserving all its named exports. Hoist side-effect
// CSS into one explicitly importable file so Node can render without a loader.
function compileLegacy(checkout, shadow, runtime, name, types) {
  const ts = createRequire(join(checkout, 'package.json'))('typescript');
  const rootDir = join(shadow, 'generated/components');
  const program = ts.createProgram([join(rootDir, 'index.ts')], {
    rootDir, outDir: runtime, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX,
    strict: true, types: ['react'], declaration: true, noEmitOnError: true,
    typeRoots: [join(dirname(shadow), 'node_modules/@types')],
  });
  const styles = new Set();
  const result = program.emit(undefined, (path, body) => {
    assert(path.startsWith(runtime + sep));
    const code = body.replace(/^import ['"](\.\/[^'"]+\.css)['"];\n/gm, (_, name) => {
      const css = resolve(rootDir, relative(runtime,dirname(path)),name);
      assert(css.startsWith(rootDir + sep));
      styles.add(css);
      return '';
    }).replace(/^((?:import|export) [^;\n]+ from ['"]\.\/[^'".]+)(['"]);$/gm, '$1.js$2;');
    const entry = path === join(runtime, 'index.js') || path === join(runtime, 'index.d.ts');
    const additions = entry ? 'export { default, default as ' + name + ' } from "./scoped/components.js";\n' +
      (path.endsWith('.d.ts') ? 'export type { ' + types.join(', ') + ' } from "./scoped/components.js";\n' : '') : '';
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, (entry && path.endsWith('.js') ? '"use client";\n' : '') + code + additions);
  });
  if (result.emitSkipped) throw Error(ts.formatDiagnostics(result.diagnostics, {
    getCanonicalFileName: f => f, getCurrentDirectory: () => shadow, getNewLine: () => '\n',
  }));
  assert(styles.size, 'missing legacy component CSS');
  return [...styles].map(read).join('\n');
}

// Limit values to the scalar forms already validated by lint. Never append
// to the consumer's global token table or redefine unrelated selectors.
export function verifyDelivery({ output, request, name }) {
  assert.equal(typeof name, 'string');
  assert.match(name, /^[A-Z][a-zA-Z0-9_]*$/);
  assert.equal(output.status, 'clean');
  const expected = generate(request);
  assert.equal(expected.status, 'clean');
  for (const field of ['manifest', 'bindings', 'files']) {
    assert.deepEqual(output[field], expected[field], 'changed generated ' + field);
  }
  const declarations = new Set();
  for (const {role, node} of request.ir.styles) {
    const {chain, value} = trace(request.catalog, role);
    const {className} = expected.manifest.trace.find(row => row.id === node);
    assert(className && chain.length && value != null);
    const variable = tokenName(role.slice(1,-1).split('.'));
    const css = typeof value === 'object' ? value.value + value.unit : String(value);
    assert.match(css, /^(?:#[0-9a-f]{3,8}|-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px|rem)?)$/i);
    declarations.add('.' + className + '{' + variable + ':' + css + '}');
  }
  return [...declarations].sort().join('\n') + '\n';
}

export function stagePackage({ checkout, destination, output, request, name }) {
  checkout = outsideVault(checkout);
  const shadow = resolve(destination);
  assert.equal(outsideVault(dirname(shadow)), dirname(shadow));
  assert(!shadow.startsWith(checkout + sep), 'use a fresh shadow outside the checkout');
  const layer = verifyDelivery({output,request,name});
  assert.equal(output.output.status, 'clean');
  const manifest = JSON.parse(read(join(checkout, 'package.json')));
  assert.equal(manifest.name, 'caelos-design-system-catalog');
  assert.equal(manifest.exports['.'], './generated/components/index.ts');
  assert.equal(manifest.exports['./components'], manifest.exports['.']);
  mkdirSync(shadow);
  for (const path of manifest.files) {
    assert(resolve(checkout, path).startsWith(checkout + sep));
    cpSync(join(checkout, path), join(shadow, path), {recursive: true, filter: source => {
      assert.equal(realpathSync(source), resolve(source), 'symlink in package allowlist');
      return true;
    }});
  }
  const runtime = join(shadow, 'generated/compiled');
  mkdirSync(join(runtime, 'scoped'), {recursive: true});
  for (const name of ['components.js', 'components.d.ts', 'components.css']) {
    assert(output.files[name]?.trim(), 'missing ' + name);
    writeFileSync(join(runtime, 'scoped', name), output.files[name]);
  }
  const css = compileLegacy(checkout, shadow, runtime, name, output.manifest.types);
  writeFileSync(join(shadow, 'generated/components.css'), css + '\n' + layer + output.files['components.css']);
  writeJson(join(runtime, 'manifest.json'), output.manifest);
  writeJson(join(runtime, 'package.json'), {type:'module'});
  writeFileSync(join(runtime, 'browser.js'), '"use client";\nimport "../components.css";\nexport * from "./index.js";\nexport { default } from "./index.js";\n');
  const entry = { types: './generated/compiled/index.d.ts', browser: './generated/compiled/browser.js',
    default: './generated/compiled/index.js' };
  const pkg = {
    name: manifest.name, private: manifest.private, files: manifest.files,
    peerDependenciesMeta: manifest.peerDependenciesMeta,
    version: manifest.version ?? '0.0.0-openeasel.0',
    peerDependencies: {...manifest.peerDependencies, react: manifest.devDependencies.react},
    exports: {...manifest.exports, '.': entry, './components': entry,
      './components-source': manifest.exports['./components'], './components.css': './generated/components.css'},
  };
  writeJson(join(shadow, 'package.json'), pkg);
  return pkg;
}
