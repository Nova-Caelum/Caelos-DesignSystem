import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inventory, verifyInventory } from '../atelier-engine/lib/openeasel-inventory.mjs';

test('public practice navigation preserves each prop and action, detects omission and invention', () => {
  const fixture = readFileSync(new URL('./fixtures/openeasel.mjs', import.meta.url), 'utf8');
  const source = fixture.match(/const actions = `([\s\S]*?)`;/)[1];
  const input = { entry: 'nav.jsx', files: { 'nav.jsx': source } };
  const result = inventory(input);
  assert.deepEqual(result.occurrences.map(o => o.path.at(-1)),
    ['aria-label', 'type', 'key', 'title', 'disabled', 'aria-current', 'onClick']);
  const click = result.occurrences.at(-1);
  assert.equal(click.role, 'action');
  assert.equal(click.expression, '() => onSelect(item.id)');
  assert.equal(verifyInventory(input, result).ok, true);
  const without = verifyInventory(input, { ...result, occurrences: result.occurrences.slice(0, -1) });
  assert.equal(without.ok, false);
  assert.deepEqual(without.missing, [click.id]);
  const invented = verifyInventory(input, { ...result, occurrences: [...result.occurrences, { ...click, id: 'phantom' }] });
  assert.equal(invented.ok, false);
  assert.deepEqual(invented.phantom, ['phantom']);
});

const sample = {
  entry: 'src/Menu.tsx',
  externals: ['react'],
  files: {
    'src/Menu.tsx': `import React from 'react';
      import { shared as frame } from './styles';
      const menu = {
        base: { ...frame, color: 'ink', _hover: { color: 'paper' }, color: 'final' },
        variants: { size: { small: { padding: 4 } } },
        compoundVariants: [{ size: 'small', css: { borderWidth: 1 } }],
      } as const satisfies Theme;
      const unused = { color: 'orphan' };
      export const Menu = ({ items, active, onSelect }) => (
        <nav>{items.map(item => !item.hidden && <button style={menu.base}
          disabled={item.disabled} onClick={() => onSelect(item.id)}
          className={active ? 'pill hover:bright' : 'pill quiet'} />)}</nav>
      );`,
    'src/styles/index.ts': "export { shared } from '../base.js';",
    'src/base.ts': "export const shared = { color: 'old', opacity: 1, _hover: { opacity: 0.7 } } as const;",
    'ignored.ts': 'invalid standalone =',
  },
};

test('nested recipe spans, import closure, shallow spread winners and repeated stateful classes', () => {
  const result = inventory(sample);
  const { occurrences } = result;
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.files.map(f => f.file), ['src/Menu.tsx', 'src/styles/index.ts', 'src/base.ts']);
  assert.equal(result.imports[0].external, true);
  for (const row of occurrences) assert.equal(sample.files[row.file].slice(row.start, row.end), row.raw);
  assert.equal(new Set(occurrences.map(o => o.id)).size, occurrences.length);
  const at = path => occurrences.filter(o => o.path.join('.') === path);
  const [old, middle, final] = at('menu.base.color');
  assert.equal(old.file, 'src/base.ts');
  assert.equal(old.winner, final.id);
  assert.equal(middle.winner, final.id);
  assert.deepEqual(final.overrides, [old.id, middle.id]);
  assert.equal(at('menu.base.opacity')[0].winner, at('menu.base.opacity')[0].id);
  assert.equal(at('menu.base._hover.opacity')[0].winner, at('menu.base._hover')[1].id);
  assert.deepEqual(at('menu.base._hover.color')[0].state, ['_hover']);
  assert.deepEqual(at('menu.variants.size.small.padding')[0].state, ['size', 'small']);
  assert.equal(at('menu.compoundVariants.0.css.borderWidth')[0].expression, '1');
  assert.equal(at('unused.color')[0].usage, 'unreferenced');
  assert.equal(at('menu.base')[0].usage, 'referenced');
  const tokens = occurrences.filter(o => o.role === 'class');
  assert.deepEqual(tokens.map(o => o.raw), ['pill', 'hover:bright', 'pill', 'quiet']);
  assert.deepEqual(tokens[1].state, ['hover']);
  assert.deepEqual(tokens[3].conditions, ['repeat(items)', '!item.hidden', '!(active)']);
  assert.deepEqual(at('button.disabled')[0].conditions, ['repeat(items)', '!item.hidden']);
  const replay = JSON.parse(JSON.stringify(result));
  assert.equal(verifyInventory(sample, replay).ok, true);
  replay.occurrences[0].raw = 'forged';
  assert.deepEqual(verifyInventory(sample, replay).changed, [occurrences[0].id]);
  assert.equal(verifyInventory(sample, { ...result, imports: [] }).ok, false);
});

test('unknown boundaries, unresolved expressions and cycles stay gaps and never run', () => {
  const input = { entry: 'x.tsx', files: { 'x.tsx': `
    import './missing'; import 'not-allowed'; import(source);
    const loop = { ...loop };
    const recipe = { foreground: 'ink', ...unknown, padding: sideEffect(), [key]: 3, color: 'ok' };
    const select = <div className={random()} {...props} disabled hidden />;
    throw new Error('never execute');
  ` } };
  const result = inventory(input);
  assert.equal(verifyInventory(input, result).ok, false);
  assert.equal(result.gaps.filter(g => g.reason === 'unresolved import').length, 3);
  for (const reason of ['cyclic spread', 'dynamic style', 'dynamic spread', 'dynamic class name', 'unsupported property']) {
    assert.ok(result.gaps.some(g => g.reason === reason), reason);
  }
  const at = name => result.occurrences.find(o => o.path.at(-1) === name);
  assert.equal(at('foreground').winner, null);
  assert.equal(at('color').winner, at('color').id);
  assert.equal(at('disabled').classification, 'implicit');
  assert.equal(at('hidden').expression, 'true');
});
test('conditional styling cannot conceal dynamic values or duplicate references', () => {
  const input = { entry: 'Badge.tsx', files: { 'Badge.tsx': `
    const tone = 'ring';
    const padding = compute();
    export const Badge = <span className={clsx(tone, tone)} style={{ padding: narrow ? 2 : padding }}/>;
  ` } };
  const result = inventory(input);
  const tokens = result.occurrences.filter(o => o.role === 'class');
  assert.deepEqual(tokens.map(t => t.raw), ['ring', 'ring']);
  assert.notEqual(tokens[0].id, tokens[1].id);
  assert.equal(result.gaps[0].reason, 'dynamic style');
  assert.equal(verifyInventory(input, { ...result, gaps: [] }).ok, false);
});
