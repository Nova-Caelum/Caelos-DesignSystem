import assert from 'node:assert/strict';
import test from 'node:test';
import { inventory } from '../atelier-engine/lib/openeasel-inventory.mjs';
import { draft } from '../atelier-engine/lib/openeasel-draft.mjs';

function check(input) {
  const result = draft(input);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  for (const { file, start, end, raw } of result.places) {
    assert.ok(start >= 0 && start < end && end <= input.files[file].length);
    assert.equal(input.files[file].slice(start, end), raw);
  }
  return result;
}

test('one tagged rule after a surrogate pair, preserving a nested fallback', () => {
  const input = { entry: 'A.ts', files: {
    'A.ts': "/* 🫧 */ const Root = styled.div`color: var(--text, var(--base, black));`;",
  } };
  const result = check(input);
  assert.deepEqual(result.inventory, inventory(input));
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.places.map(p => [p.part, p.property, p.value]),
    [['Root', 'color', 'var(--text, var(--base, black))']]);
});

test('nested selectors and media keep duplicate declarations, quotes and custom properties', () => {
  const input = { entry: 'app.ts', files: {
    'app.ts': "import './theme.css';",
    'theme.css': `/* 🧵 */ .loom { --thread: gold; color: green; color: var(--thread, red);
      @media (width < 600px) { &:focus-visible[aria-expanded="true"] {
        content: "a;}b"; background: url(data:image/svg+xml;base64,AA==)
      } }
    }`,
    'ignored.css': '.extra { margin:0; }',
    'unused.ts': 'const stale = { opacity: 0 };',
  } };
  const { places, gaps, inventory } = check(input);
  assert.deepEqual(gaps, ['ignored.css', 'unused.ts'].map(file => ({
    file, start: 0, end: input.files[file].length, reason: 'unreachable source file',
  })));
  assert.deepEqual(inventory.gaps, []);
  assert.equal(inventory.imports[0].target, 'theme.css');
  assert.deepEqual(places.map(p => p.property), ['--thread', 'color', 'color', 'content', 'background']);
  assert.deepEqual(places.at(-1).state, [':focus-visible', '[aria-expanded="true"]']);
  assert.deepEqual(places.at(-1).condition, ['@media (width < 600px)']);
  assert.equal(places.at(-1).value, 'url(data:image/svg+xml;base64,AA==)');
  assert.equal(new Set(places.map(p => p.occurrence)).size, 5);
});

test('all original IDs, inline declarations, conditions, actions and repeated uses survive', () => {
  const input = { entry: 'View.tsx', files: {
    'View.tsx': `const paint = { borderWidth: 3 };
      const label = 'hover:ink';
      const recipe = { variants: { tone: { bright: { _pressed: { color: 'mint' } } } } };
      const view = entries.map(el => el.ok && <span className={cx(label, label)}
        style={{ ...paint, color: el.hot ? 'hot' : 'cool' }} onFocus={() => select(el)} />);
      const note = <small style="color: indigo; margin: 0" />;`,
  } };
  const { places, inventory: source, gaps } = check(input);
  assert.deepEqual(gaps, []);
  assert.deepEqual(source, inventory(input));
  assert.deepEqual(places.filter(p => p.kind !== 'css').map(p => p.occurrence), source.occurrences.map(i => i.id));
  assert.equal(places.filter(p => p.property === 'borderWidth').length, 2);
  const tokens = places.filter(p => p.kind === 'class');
  assert.equal(tokens.length, 2);
  assert.deepEqual(tokens[0].condition, ['repeat(entries)', 'el.ok']);
  assert.deepEqual(tokens[0].state, ['hover']);
  assert.deepEqual(places.find(p => p.value === "'mint'").variant, ['tone', 'bright']);
  assert.equal(places.find(p => p.kind === 'action').property, 'onFocus');
  assert.equal(places.find(p => p.classification === 'conditional').test, 'el.hot');
  assert.equal(places.at(-1).value, '0');
  assert.ok(source.occurrences.some(i => i.id === places.at(-1).origin));
});

test('dynamic CSS and unresolved inputs fail visibly without executing source', () => {
  const input = { entry: 'D.ts', files: {
    'D.ts': "import './absent.css'; throw Error('never'); const Pane = enabled && css`opacity: ${read()}; @media print { &:hover { ${ok && css`display:flex;`} left: 0; } }`;",
  } };
  const result = check(input);
  assert.ok(result.gaps.some(g => g.reason === 'unresolved import'));
  assert.equal(result.gaps.filter(g => g.reason === 'dynamic CSS interpolation').length, 2);
  assert.equal(result.places.find(p => p.property === 'opacity').dynamic, true);
  const display = result.places.find(p => p.property === 'display');
  assert.deepEqual(display.condition, ['enabled', '@media print', 'ok']);
  assert.deepEqual(display.state, [':hover']);
  assert.equal(result.places.find(p => p.property === 'left').value, '0');
  const broken = check({ entry: 'oops.css', files: { 'oops.css': '.x { color: red; broken; ' } });
  assert.deepEqual(broken.gaps.map(g => g.reason), ['unsupported CSS statement', 'unclosed CSS rule or value']);
});
