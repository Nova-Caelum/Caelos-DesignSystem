import assert from 'node:assert/strict';
import test from 'node:test';
import { inventory, verifyInventory } from '../atelier-engine/lib/openeasel-inventory.mjs';
import { extract } from '../atelier-engine/lib/openeasel-closure.mjs';

const config = (paths, options = {}) => JSON.stringify({compilerOptions: {paths, ...options}});
const files = {
  'tsconfig.json': config({'@/*': ['./*'], '@/ui/*': ['./src/*']}),
  'app/view.tsx': "/* 🫧 */ import { attrs } from '@/ui/parts'; export const view = <div {...attrs} />",
  'src/parts/index.ts': "export { attrs } from '@/common';",
  'common.ts': "export const attrs = { title: 'hi' } as const;",
};
const entry = 'app/view.tsx';

test('local aliases bind re-exports and preserve pinned sources, spans and spread uses', () => {
  const input = {files, entry};
  const result = inventory(input);
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.imports.map(e => e.target), ['src/parts/index.ts', 'common.ts']);
  for (const edge of result.imports) assert.equal(files[edge.file].slice(edge.start, edge.end), "'" + edge.name + "'");
  assert.ok(result.occurrences.some(o => o.path.join('.') === 'div.title' && o.file === 'common.ts'));
  assert.equal(verifyInventory(input, result).ok, true);
  const altered = {...files, 'tsconfig.json': files['tsconfig.json'] + ' '};
  assert.equal(verifyInventory({files: altered, entry}, result).ok, false);
});

test('multiple local stylesheet edges share a source without duplicating declarations', () => {
  const result = extract({entry, files: {...files,
    [entry]: files[entry] + "; import '@/ui/one.module.css'; import '../two.css';",
    'common.ts': files['common.ts'] + " import './src/one.module.css';",
    'src/one.module.css': '.root { color: var(--fg); }',
    'two.css': '.root { color: var(--accent); }',
  }});
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.places.filter(p => p.kind === 'css').map(p => p.file).sort(), ['src/one.module.css','two.css']);
  assert.equal(result.inventory.imports.filter(e => e.target === 'src/one.module.css').length, 2);
});

test('missing and unsafe mapped targets cannot be excused as external packages', () => {
  for (const name of ['@/absent', '@/ui/../common', '@/ui//common', '@/ui/missing.css', '@/node_modules/pkg']) {
    const result = extract({entry, externals: [name, 'react'], files: {
      'tsconfig.json': files['tsconfig.json'], [entry]: "import '" + name + "'; import 'react';",
    }});
    assert.equal(result.inventory.imports[0].external, false);
    assert.equal(result.inventory.imports[1].external, true);
    assert.equal(result.gaps[0].reason, 'unresolved import');
  }
  assert.equal(inventory({entry, files: {[entry]: files[entry]}}).gaps[0].reason, 'unresolved import');
});

test('never load or guess inherited, ambiguous or out-of-root mappings', () => {
  for (const raw of ['{', '{"extends":"./base"}', config({'*':['./*']}),
    config({'@/*':['../*']}), config({'@/*':['./*','./lib/*']}), config({'@/*':['./x/../*']}),
    config({'@/*':['./*']}, {baseUrl:'/elsewhere'})]) {
    assert.throws(() => inventory({entry, files: {...files, 'tsconfig.json': raw}}));
  }
});

test('compiler exports bind whole tokens only and keep exact offsets through mixed templates', () => {
  const sheet = 'src/a.module.css';
  const modules = {[sheet]: {root:'a_root', other:'a_other'}};
  const source = "import s from '@/ui/a.module.css'; export function App(){return " +
    '<div className={`${s.root} ${s.other} kit-button kit-button--flat`} />}'
  const input = {entry, files:{[entry]:source, 'tsconfig.json':files['tsconfig.json'], [sheet]:'.root{} .other{}'}};
  const missing = extract(input);
  assert.deepEqual(missing.gaps.map(g => g.reason), ['unverified module export', 'unverified module export']);
  const out = extract({...input, modules});
  assert.deepEqual(out.gaps, []);
  const tokens = out.places.filter(p => p.kind === 'class');
  assert.deepEqual(tokens.map(t => t.raw), ['s.root','s.other','kit-button','kit-button--flat']);
  assert.deepEqual(tokens.slice(0,2).map(t => t.moduleRef.compiled), ['a_root','a_other']);
  assert.equal(extract({...input, modules:{[sheet]:{root:'a_root'}}}).gaps.length, 1);
  for (const change of [source.replace('App()', 'App(s)'), source.replace('} ${','}${'),
    source.replace('${s.root}', 'x${s.root}'), source.replace('import s', 'import type s')]) {
    const result = extract({...input, modules, files:{...input.files, [entry]:change}});
    assert.ok(result.gaps.some(g => g.reason === 'dynamic class name'));
    assert.ok(!result.places.some(p => p.moduleRef));
  }
});
