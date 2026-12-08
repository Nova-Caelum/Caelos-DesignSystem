import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = file => JSON.parse(readFileSync(new URL(`../token_catalog/${file}.tokens.json`, import.meta.url), 'utf8'));
const tiers = [load('01-primitives'), load('02-controls')];
const foundations = { base: load('00-foundations'), sys: load('00-semantic.dark') };
const css = readFileSync(new URL('../generated/tokens.css', import.meta.url), 'utf8');
const atPath = (doc, path) => path.split('.').reduce((node, key) => node?.[key], doc);
const paints = [
  ['primitives.shared.canvas.board.background', '{sys.color.ground}', '--primitives-shared-canvas-board-background'],
  ['primitives.shared.canvas.frame.fill', '{sys.color.elevated}', '--primitives-shared-canvas-frame-fill'],
  ['primitives.shared.canvas.frame.border', '{sys.material.grid}', '--primitives-shared-canvas-frame-border'],
  ['primitives.shared.canvas.frame.title', '{sys.color.text-supporting}', '--primitives-shared-canvas-frame-title'],
  ['primitives.shared.canvas.edge.stroke', '{sys.color.text-tertiary}', '--primitives-shared-canvas-edge-stroke'],
  ['primitives.shared.canvas.handle.fill', '{sys.color.elevated-2}', '--primitives-shared-canvas-handle-fill'],
  ['primitives.shared.canvas.handle.border', '{sys.material.grid}', '--primitives-shared-canvas-handle-border'],
];

for (const [path, alias, variable] of paints) {
  test(`${path}: generated CSS declares ${variable}`, () => {
    assert.ok(new RegExp(`^\\s*${variable}\\s*:`, 'm').test(css), `Missing CSS declaration ${variable}:`);
  });

  test(`${path}: tier 1 or 2 contains a paint-only tier 0 color alias`, () => {
    const entry = tiers.map(doc => atPath(doc, path)).find(Boolean);
    assert.ok(entry, `Missing catalog entry ${path} in tier 1 or 2`);
    assert.equal(entry.$type, 'color');
    assert.equal(typeof entry.$value, 'string');
    const reference = entry.$value.match(/^\{((base|sys)\.[^{}]+)\}$/);
    assert.ok(reference, `${path} must be exactly one base.* or sys.* reference`);
    assert.equal(entry.$value, alias);
    const target = atPath(foundations[reference[2]], reference[1]);
    assert.ok(target && Object.hasOwn(target, '$value'), `Missing tier 0 token ${reference[1]}`);
    assert.equal(target.$type, 'color');
    const allowed = new Set(['$type', '$value', '$description', '$extensions']);
    assert.deepEqual(Object.keys(entry).filter(key => !allowed.has(key)), []);
    const metadata = entry.$extensions?.['app.caelos'];
    assert.ok(metadata, `${path} must have app.caelos metadata`);
    assert.equal(Object.hasOwn(metadata, 'recipe'), false);
    assert.equal(Object.hasOwn(metadata, 'kind'), false);
    assert.deepEqual(metadata, { lifecycle: 'promoted', status: 'canon', statusBefore: 'provisional', statusRuling: 'Daniel 2026-12-04' });
  });
}

test('primitives.shared.canvas: group has a lifecycle and kind recipe record', () => {
  const record = atPath(tiers[0], 'primitives.shared.canvas')?.$extensions?.['app.caelos'];
  assert.ok(record, 'Missing primitives.shared.canvas app.caelos recipe record');
  assert.equal(record.lifecycle, 'promoted');
  assert.equal(record.kind, 'canvas');
});
