import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expand, emitReact, resolve } from '../atelier-engine/lib/openeasel.mjs';
import { readRegion } from '../atelier-engine/lib/openeasel-region.mjs';
import { baseline, pinned, practice } from './fixtures/openeasel.mjs';

test('the public baseline and frozen practice capabilities stay independent of extraction', () => {
  const hashes = {
    capabilities: '2dbc0730626b525f77cb60f0f1cddadd99ba8fd1dca217198b7244a9a86fcefc',
    source: 'cd6cee5de5ad30f8581de86a1826d431c0b7389a7e5729cd6e4c9b5a650c8bc3',
  };
  for (const [name, digest] of Object.entries(hashes)) {
    const file = new URL('./fixtures/atelier-engine/openeasel-' + name + '.json', import.meta.url);
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), digest);
  }
  assert.equal(pinned('', 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'), '');
  assert.throws(() => pinned('different', baseline.blob), /revision/);
});

test('stable binding matches both observations and a stale index fails after reorder', () => {
  for (const { order, controls, click, disabledClick } of baseline.result.frames) {
    const bind = (label, lookup) => {
      const index = controls.findIndex(([text]) => text === label);
      return controls[index][1] ? [] : [lookup(index)];
    };
    assert.deepEqual(bind('B', i => order[i]), click);
    assert.deepEqual(bind('C', i => order[i]), disabledClick);
    assert.deepEqual(bind('B', () => order[1]), order[0] === 'b' ? ['a'] : click);
  }
});

const items = ['b', 'a'].map(id => ({ id, label: 'Same', disabled: false }));
test('two structures expand in input order with repeated labels and unchanged bindings', () => {
  for (const { recipe, gaps } of practice()) {
    const before = JSON.stringify(recipe);
    assert.deepEqual(expand(recipe, items).map(row => row.key), [null, 'b', 'a']);
    assert.deepEqual(expand(recipe, []).map(row => row.key), [null]);
    assert.ok(gaps.includes('semantic ownership'));
    const output = emitReact(recipe);
    assert.equal(output, emitReact(JSON.parse(before)));
    assert.equal(JSON.stringify(recipe), before);
    assert.doesNotMatch(output, /WorkspaceTabs|\.jsx|\.css|navItems/);
  }
});

test('source actions have one located owner, unsupported behavior stops extraction', () => {
  const action = 'onClick={() => onSelect(item.id)}';
  const source = '<div>{items.map(item => <button key={item.id} type="button" disabled={item.disabled} ' +
    action + '>{item.label}</button>)}</div>';
  const read = text => readRegion(text, { offset: text.indexOf('<div>'), id: 'case' }, 'desktop');
  const found = read(source).evidence.filter(row => row.kind === 'activate');
  assert.equal(found.length, 1);
  assert.equal(source.slice(found[0].start, found[0].end), action);
  for (const replacement of ['', action + ' ' + action, '{...props}', 'onClick={() => onSelect(items[1].id)}']) {
    assert.throws(() => read(source.replace(action, replacement)), /expected one action|unsupported syntax/);
  }
  assert.throws(() => read(source.replace('key={item.id}', 'key={item.label}')), /unsupported syntax/);
  assert.throws(() => read(source.replace('items.map', 'unknown.map')), /unsupported syntax/);
});

test('missing capabilities, invalid keys, unbound data and executable fields fail closed', () => {
  const [{ recipe }] = practice();
  for (const patch of [
    { tag: 'missing' }, { key: 'index' }, { bindings: ['other'] },
    { bindings: ['activate'] }, { script: 'doSomething()' }, { id: 'n1' },
  ]) {
    const invalid = structuredClone(recipe);
    Object.assign(invalid.root.children[0], patch);
    assert.throws(() => emitReact(invalid), /capability|key|binding|disabled|script|node id/);
  }
  for (const id of ['a', '', ' ', null, 0]) {
    assert.throws(() => expand(recipe, [{ ...items[0], id }, items[1]]), /invalid item key/);
  }
  assert.throws(() => expand(recipe, [{ ...items[0], disabled: 'false' }]), /item fields/);
  assert.throws(() => resolve({ ...recipe, platform: 'shared' }), /platform/);
  assert.throws(() => resolve({ ...recipe, platform: undefined }), /platform/);
  recipe.root.bindings.push('activate');
  assert.throws(() => resolve(recipe), /unbound/);
});

test('complete parent reuse rejects cycles, missing dependencies and partial overrides', () => {
  const [, { recipe }] = practice();
  const a = { version: 1, platform: 'desktop', id: 'a', parent: 'b' };
  const b = { ...a, id: 'b', parent: 'a' };
  const registry = new Map([['a', a], ['b', b], [recipe.id, recipe]]);
  assert.throws(() => emitReact(a, registry), /parent cycle: a -> b -> a/);
  assert.throws(() => emitReact(a), /missing parent/);
  b.parent = recipe.id;
  assert.equal(emitReact(a, registry), emitReact(recipe));
  assert.throws(() => emitReact({ ...a, root: recipe.root }, registry), /override/);
});
