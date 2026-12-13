import { notes } from './fixtures/openeasel-views.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { convert } from '../atelier-engine/lib/openeasel-convert.mjs';
import { readRegion } from '../atelier-engine/lib/openeasel-region.mjs';
import { generate } from '../atelier-engine/lib/openeasel-generate.mjs';
import { hash } from '../atelier-engine/lib/openeasel-lint.mjs';

const base = '<div>{items.map(item => <button className="pitch" key={item.id} type="button" disabled={item.disabled} onClick={() => onSelect(item.id)}>{item.label}</button>)}</div>';
const catalog = { ink: { desktop: { pitch: { $type: 'color', $value: '#51369a',
  $extensions: { 'app.caelos': { status: 'canon' } } } } }, purposes: { pitch: '{ink.desktop.pitch}' } };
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
  const { evidence, end } = readRegion(prefix + variation, { id: 'notes', offset: prefix.length });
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
    assert.throws(() => readRegion(source, notes), /unsupported syntax at \d+/, to);
  }
});
