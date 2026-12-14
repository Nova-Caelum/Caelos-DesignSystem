import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, runtimeScope } from '../atelier-engine/lib/openeasel-closure.mjs';

function build(files, names) {
  const sources = names.map(f => 'repo:' + f);
  return { inputs: Object.fromEntries(sources.map(s => [s, {}])),
    maps: [{ version: 3, sources, sourcesContent: names.map(f => files[f]) }] };
}

test('only compiler-confirmed type-only subtrees are separated, preserving diagnostics and cycles', () => {
  const entry = 'app.tsx';
  const files = {
    [entry]: 'import type { T } from "./types"; import "./active";',
    'active.ts': 'import "./app";',
    'types.ts': 'export type { T } from "./hidden"; import "./missing";',
    'hidden.tsx': 'import "./types"; export function Box(p) { return <i {...p}/> }',
  };
  const out = extract({ entry, files });
  const snapshot = structuredClone(out);
  const compiled = build(files, [entry, 'active.ts']);
  const report = runtimeScope(out, compiled);
  assert.deepEqual(report.typeOnly, ['hidden.tsx', 'types.ts']);
  assert.deepEqual(report.deferred.map(g => g.reason), ['dynamic spread']);
  assert.ok(report.gaps.some(g => g.reason === 'unresolved import'));
  assert.deepEqual(out, snapshot);
  assert.throws(() => runtimeScope(out, build(files, Object.keys(files))), /mismatch/);
  assert.throws(() => runtimeScope(out, { ...compiled, maps: [] }), /incomplete/);
  assert.throws(() => runtimeScope(out, { ...compiled, maps: [...compiled.maps, ...compiled.maps] }), /ambiguous/);
  assert.throws(() => runtimeScope(out, build({ ...files, [entry]: 'changed' }, [entry, 'active.ts'])), /stale/);
  for (const side of ['import "./hidden";', 'import { type T, Box } from "./hidden";']) {
    const mixed = extract({ entry, files: { ...files, [entry]: files[entry] + side } });
    assert.throws(() => runtimeScope(mixed, compiled), /mismatch/);
    const live = runtimeScope(mixed, build({ ...files, [entry]: files[entry] + side }, Object.keys(files)));
    assert.deepEqual(live.typeOnly, []);
    assert.ok(live.gaps.some(g => g.reason === 'dynamic spread'));
  }
});

test('whole module tokens in Boolean-filtered lists retain guard and source binding', () => {
  const markup = `import m from "./m.module.css";
    function Box({ on }) {
      const classes = [m.base, on && m.live].filter(Boolean).join(" ");
      return <main className={classes}/>;
    }`;
  const run = code => extract({entry:'app.tsx', files:{'app.tsx':code, 'm.module.css':'.base{}.live{}'},
    modules:{'m.module.css':{base:'x',live:'y'}}});
  const out = run(markup);
  assert.deepEqual(out.gaps, []);
  const refs = out.inventory.occurrences.filter(p => p.moduleRef);
  assert.deepEqual(refs.map(p => p.moduleRef.compiled), ['x','y']);
  assert.deepEqual(refs[1].conditions, ['on']);
  for (const code of [markup.replace('join(" ")', 'join(",")'), markup.replace('{ on }', '{ on, Boolean }'),
    markup.replace('m.base,', 'foo(),'), markup.replace('on && m.live', 'on && x.live')]) {
    assert.ok(run(code).gaps.some(g => g.reason === 'dynamic class name'));
  }
});

test('only direct unshadowed date formatter options are host data', () => {
  const code = 'function show(short){return new Intl.DateTimeFormat("en", {month:"long", year:short ? undefined : "numeric"})}';
  const run = text => extract({entry:'a.ts',files:{'a.ts':text}});
  assert.equal(run(code).places.filter(p => p.input === 'date-time').length, 2);
  for (const key of ['Intl', 'undefined', 'other']) {
    const changed = key === 'other' ? code.replace('year:', 'color:') : code.replace('(short)', '(short,'+key+')');
    assert.equal(run(changed).places.filter(p => p.input === 'date-time').length, 0);
  }
});

test('PointerEvent data remains distinct from unknown or shadowed event constructors', () => {
  const code = 'function emit(clientX) { return new PointerEvent("pointermove", { bubbles: true, clientX }) }';
  const run = text => extract({entry:'a.ts',files:{'a.ts':text}});
  assert.equal(run(code).places.filter(p => p.input === 'pointer-event').length, 2);
  for (const changed of [code.replace('(clientX)', '(clientX, PointerEvent)'), code.replace('bubbles', 'color'),
    code.replace(', clientX }', ', opaque }')]) {
    assert.equal(run(changed).places.filter(p => p.input === 'pointer-event').length, 0);
  }
});
