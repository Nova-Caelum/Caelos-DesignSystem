import { scoped } from './fixtures/openeasel-scoped.mjs';
import { notes } from './fixtures/openeasel-views.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { extract } from '../atelier-engine/lib/openeasel-closure.mjs';
import { checkModule, convert, replayModule } from '../atelier-engine/lib/openeasel-convert.mjs';
import { readRegion } from '../atelier-engine/lib/openeasel-region.mjs';
import { generate } from '../atelier-engine/lib/openeasel-generate.mjs';
import { hash } from '../atelier-engine/lib/openeasel-lint.mjs';

const base = '<div>{items.map(item => <button className="pitch" key={item.id} type="button" disabled={item.disabled} onClick={() => onSelect(item.id)}>{item.label}</button>)}</div>';
const catalog = { ink: { desktop: { pitch: { $type: 'color', $value: '#51369a',
  $extensions: { 'app.caelos': { status: 'canon', platform: 'desktop' } } } } }, purposes: { pitch: '{ink.desktop.pitch}' } };
const bindings = [{ part: 'n2', state: 'default', selector: '.pitch', property: 'color',
  pointer: '/styles/0/role', purpose: '/purposes/pitch' }];
const policy = { catalogPin: hash(catalog) };
function convertNotes(source) {
  return convert({ source, region: notes, platform: 'desktop',
    css: '.pitch{color:var(--ink-desktop-pitch)}', revision: hash(source), catalog, bindings, policy });
}
function compile(source) {
  const result = convertNotes(source);
  assert.equal(result.status, 'clean', JSON.stringify(result.gaps));
  const output = generate({ ir: result.ir, catalog, bindings, policy });
  assert.equal(output.status, 'clean');
  return { result, output };
}

const formatted = `<div>
  {( (items).map (
    ((item) => (
      <button
        className="pitch"
        key = { (item . id) }
        type = { ("button") }
        disabled = { ((item).disabled) }
        onClick = {
          (() => ((onSelect)( /* stable ID */ (item . id) )))
        }
      >
        { (item . label) }
      </button>
    ))
  ) )}
</div>`;

test('equivalent grouped JSX retains original offsets and generates the same keyed action', () => {
  const first = compile(base);
  const second = compile(formatted);
  assert.deepEqual(first.output.files, second.output.files);
  assert.deepEqual(first.result.ir, second.result.ir);
  assert.notEqual(first.result.manifest.source, second.result.manifest.source);
  assert.deepEqual(second.output.manifest.trace[1].action, { action: 'onSelect', args: ['item.id'] });
  const span = kind => {
    const row = second.result.evidence.find(r => r.kind === kind);
    return formatted.slice(row.start, row.end);
  };
  assert.equal(span('unchecked class'), 'className="pitch"');
  assert.equal(span('key'), 'key = { (item . id) }');
  assert.equal(span('text'), '(item . label)');
  assert.equal(span('repeat'), formatted.slice(formatted.indexOf('( (items)'), formatted.indexOf(')}\n</div>') + 1));
  assert.throws(() => compile(base.replace('onSelect(item.id)', 'onSelect(item.label)')), /unsupported syntax at/);
});

test('alternate quotes, comments and multiline binding forms preserve all five v1 roles', () => {
  const original = base.replace('<div>', '<div aria-label={label}>')
    .replace('disabled=', "title={item.hint} aria-current={active === item.id ? 'page' : undefined} disabled=");
  const variation = formatted.replace('<div>', '<div aria-label = { (label) }>')
    .replace('type = { ("button") }', "type = 'button'")
    .replace('disabled =', `title = { (item).hint }
        aria-current = {
          ((active) === (item.id)) ? ("page") : (undefined)
        }
        disabled =`);
  const { result, output } = compile(variation);
  assert.deepEqual(output.files, compile(original).output.files);
  assert.deepEqual(result.ir.recipe.root.bindings, ['name']);
  assert.deepEqual(result.ir.recipe.root.children[0].bindings, ['title', 'current', 'disabled', 'activate']);
  const prefix = '// 🎼\r\n';
  const { evidence, end } = readRegion(prefix + variation, { id: 'notes', offset: prefix.length }, 'desktop');
  assert.equal(end, prefix.length + variation.length);
  assert.deepEqual(evidence, result.evidence.map(row =>
    ({ ...row, start: row.start + prefix.length, end: row.end + prefix.length })));
});

test('alternate className formatting stays outside the exact consumer grammar', () => {
  const source = base.replace('className=', 'className = ');
  const result = convertNotes(source);
  assert.equal(result.status, 'incomplete');
  assert.ok(result.gaps.includes('unresolved class at ' + source.indexOf('className')));
  assert.throws(() => convertNotes(base.replace('"pitch"', '{"pitch"}')), /unsupported syntax/);
});

test('reject changes to behavior, scope, conditional meaning or rendered content', () => {
  for (const [from, to] of [
    ['items.map', 'items?.map'], ['items.map', 'items.map?.'], ['items.map', 'other.map'],
    ['item =>', 'async item =>'], ['item =>', '(item = other) =>'], ['item =>', '(...item) =>'],
    ['item =>', '(item, index) =>'], ['item =>', 'other =>'],
    ['item.id', 'item.label'], ['item.label', 'item?.label'], ['item.label', 'item.label || other'],
    ['item.disabled', '!item.disabled'], ['item.disabled', 'item?.disabled'],
    ['type="button"', 'type="submit"'], ['type="button"', 'type={button}'],
    ['type="button"', 'type="button" type="button"'], ['type="button"', 'type="button" {...props}'],
    ['onSelect(item.id)', 'onSelect(item?.id)'], ['onSelect(item.id)', 'onSelect?.(item.id)'],
    ['onSelect(item.id)', 'onSelect(item.id, 1)'], ['onSelect(item.id)', '(log(), onSelect(item.id))'],
    ['() =>', '(event) =>'], ['() =>', 'async () =>'],
    ['disabled=', 'aria-current={active == item.id ? "page" : undefined} disabled='],
    ['disabled=', 'aria-current={active === item.id ? "other" : undefined} disabled='],
    ['disabled=', 'aria-current={active === item.id ? "page" : false} disabled='],
    ['{item.label}', ' {item.label}'], ['{item.label}', '\n\u00a0{item.label}'],
  ]) {
    const source = base.replace(from, to);
    assert.notEqual(source, base);
    assert.throws(() => readRegion(source, notes, 'desktop'), /unsupported syntax at \d+/, to);
  }
});

function moduleInput(edit = value => value) {
  const input = scoped();
  const source = edit("import './view.css'; export const View=({label,items,onSelect})=> " + input.source);
  return { ...input, entry: 'view.jsx', stylesheet: 'view.css', source,
    region: { ...input.region, offset: source.indexOf('<nav') } };
}

test('a named module pins both files, replays its import and preserves the selected JSX', () => {
  const input = moduleInput();
  const { entry, stylesheet, source, css, region, catalog, bindings } = input;
  const selected = readRegion(source, region, 'desktop');
  assert.equal(checkModule(input, selected), true);
  const result = convert(input);
  assert.equal(result.status, 'clean', JSON.stringify(result.gaps));
  assert.deepEqual(result.evidence, selected.evidence);
  assert.deepEqual(result.ir, convert(scoped()).ir);
  assert.equal(generate({ ir: result.ir, catalog, bindings }).status, 'clean');
  assert.equal(result.replay.ok, true);
  assert.equal(result.facts.entry, entry);
  assert.deepEqual(result.facts.files, [
    { file: entry, sha256: hash(source) }, { file: stylesheet, sha256: hash(css) },
  ]);
  assert.equal(result.facts.imports.length, 1);
  assert.equal(result.facts.imports[0].target, stylesheet);
  assert.equal(result.manifest.inventory, hash(result.facts));
  assert.equal(result.manifest.source, hash(source));
  assert.equal(result.manifest.css, hash(css));
  assert.equal(result.manifest.revision, input.revision);
  const reformatted = moduleInput(s => s.replace('{label,items,onSelect}', '{items, onSelect, label,}')
    .replace('=> <nav', '=> (\n<nav') + '\n);');
  assert.equal(convert(reformatted).status, 'clean');
  assert.equal(checkModule(reformatted, selected), false);
  const current = moduleInput(s => s.replace('disabled=', 'aria-current={active === item.id ? "page" : undefined} disabled='));
  assert.equal(convert(current).status, 'incomplete');
  assert.equal(convert({ ...current, source: current.source.replace('{label', '{active,label'),
    region: { ...current.region, offset: current.region.offset + 'active,'.length } }).status, 'clean');
  assert.throws(() => convert(moduleInput(s => s.replace('onSelect(item.id)', 'onSelect(item.label)'))),
    /unsupported syntax/);
});

test('unproven imports, surrounding behavior and incomplete hosts cannot authorize generation', () => {
  for (const [from, to] of [
    ["'./view.css'", "'./other.css'"], ["'./view.css'", "'./sub/../view.css'"],
    ['import', 'import tokens from'], ['import', "import './extra.css'; import"],
    ['import', '/* @jsx custom */ import'], ['import', 'track(); import'],
    ['export const', 'const'], ['export const', 'export let'], ['View=', 'View=async '],
    ['View=', 'View=observe(), Other='], ['View=', 'View=() => '],
    ['label,items', 'items'], ['label,items', 'label,items,extra'], ['items,', 'items,items,'],
    ['items,', 'items = fallback(),'], ['items,', 'data: items,'], ['onSelect}', '...onSelect}'],
    ['=> <nav', '=> shown && <nav'], ['=> <nav', '=> { return <nav'], ['</nav>', '</nav>; track()'],
  ]) {
    const input = moduleInput(s => s.replace(from, to) + (to.includes('return') ? ' }' : ''));
    const selected = readRegion(input.source, input.region, input.platform);
    assert.equal(checkModule(input, selected), false, to);
    const result = convert(input);
    assert.notEqual(result.status, 'clean', to);
    assert.equal(generate({ ...input, ir: result.ir }).files, undefined, to);
  }
});

test('an explicit module cannot fall back to an unverified fragment or revision', () => {
  const input = moduleInput();
  for (const patch of [{ entry: undefined }, { stylesheet: undefined }, { stylesheet: '../view.css' },
    { entry: '../view.jsx' }, { entry: '/view.jsx' }, { revision: '' }, { revision: '  ' }, { revision: true },
    { source: scoped().source, region: scoped().region }, { css: input.css + '@import "./unexpected.css";' }]) {
    const result = convert({ ...input, ...patch });
    assert.notEqual(result.status, 'clean', JSON.stringify(patch));
  }
  assert.throws(() => convert({ ...input, region: { ...input.region, offset: input.source.indexOf('nav') } }),
    /expected JSX element/);
});

test('replay rejects altered imports, occurrences, CSS evidence and file digests', () => {
  const { entry, stylesheet, source, css } = moduleInput();
  const input = { entry, files: { [entry]: source, [stylesheet]: css } };
  const original = extract(input);
  assert.equal(replayModule(input, stylesheet, original).ok, true);
  for (const edit of [
    out => { out.inventory.imports[0].start++; },
    out => { out.inventory.imports[0].target = 'other.css'; },
    out => { out.inventory.files[1].sha256 = hash(source); },
    out => { out.inventory.occurrences.pop(); },
    out => { out.inventory.occurrences[0].raw = ''; },
    out => { out.inventory.occurrences.push(out.inventory.occurrences[0]); },
    out => { out.places.find(row => row.kind === 'css').value = 'var(--other)'; },
  ]) {
    const altered = structuredClone(original);
    edit(altered);
    assert.throws(() => replayModule(input, stylesheet, altered), /source closure mismatch/);
  }
});

test('a tokenized stylesheet must match the import, selector and role before generation', () => {
  const input = moduleInput();
  for (const patch of [{ stylesheet: 'other.css' }, { css: '.title{color:#123456}' },
    { css: input.css.replace('shared-title', 'shared-icon') },
    { css: input.css.replace('.title', '.title:hover') },
    { css: input.css + '@import "./more.css";' }]) {
    const result = convert({ ...input, ...patch });
    assert.notEqual(result.status, 'clean');
    assert.equal(generate({ ...input, ir: result.ir }).files, undefined);
  }
});
