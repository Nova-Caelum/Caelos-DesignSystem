import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { emitReact, expand } from '../../atelier-engine/lib/openeasel.mjs';
import { baseline, list, observe, pinned, practice } from '../fixtures/openeasel.mjs';

const expected = baseline.result.frames;
const hash = data => createHash('sha256').update(data).digest('hex');
const input = process.env.OPENEASEL_PRACTICE;
const [first, second, style] = input
  ? JSON.parse(readFileSync(input, 'utf8')).map((data, i) =>
    pinned(data, [baseline.blob, list.blob, baseline.cssBlob][i]))
  : [];
const [actions, labels] = practice(first, second);
if (input) {
  const activations = actions.evidence.filter(row => row.kind === 'activate');
  assert.deepEqual(activations, [{ node: 'n2', kind: 'activate', start: 328, end: 361 }]);
  assert.equal(first.slice(328, 361), 'onClick={() => onSelect(item.id)}');
  assert.deepEqual(labels.evidence.filter(row => row.kind === 'activate'), []);
}

if (input) test('original public component matches the saved observations', async () => {
  assert.ok(first && second && style);
  const source = first.replace("import './workspaceTabs.css';", '') + '\nconst Subject = WorkspaceTabs;';
  assert.deepEqual((await observe(source, style)).frames, expected);
});

function consumer({ recipe, evidence, gaps }) {
  const json = JSON.stringify(recipe);
  const output = emitReact(JSON.parse(json));
  assert.equal(output, emitReact(recipe));
  if (input) {
    const items = expected[0].order.map(id => ({ id, label: id.toUpperCase(), disabled: id === 'c' }));
    console.log(JSON.stringify({ id: recipe.id, recipe: hash(json), output: hash(output),
      evidence, gaps, expansion: expand(recipe, items) }));
  }
  return output + '\nconst Subject = Practice;';
}

test('generated controls retain identity after reorder and keep disabled controls silent', async () => {
  const source = consumer(actions);
  const valid = await observe(source);
  assert.deepEqual(valid.frames, expected);
  const broken = await observe(source.replace('onSelect(item.id)', 'onSelect(items[1].id)'));
  assert.deepEqual(broken.frames[0], expected[0]);
  assert.deepEqual(broken.frames[1], { ...expected[1], click: ['a'] });
  assert.notDeepEqual(broken.frames, expected);
  if (input) console.log(JSON.stringify({ valid: valid.frames, stale: broken.frames }));
});

test('same emitter produces a read-only list', async () => {
  const result = await observe(consumer(labels), '', true);
  assert.deepEqual(result.frames, [['A', 'B', 'C'], ['B', 'A', 'C']]);
});
