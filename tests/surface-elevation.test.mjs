// Surface elevation (Daniel, 2026-12-09): one shadow per layer above ground, shared by every
// texture. Each shadow is plain parts: a wide and a close part, each with a downward offset
// (base.space), a blur (base.blur) and a strength (base.opacity), in one ink (sys.color.chrome).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => JSON.parse(readFileSync(new URL(`../token_catalog/${file}`, import.meta.url), 'utf8'));
const surface = read('01-primitives.tokens.json').primitives.shared.surface;
const base = read('00-foundations.tokens.json').base;
const record = surface.$extensions['app.caelos'];

// Rounded to whole px from the earlier Caelos --sys-elev-1..3 scale (half rounds up), and each
// strength to the nearer of 0.14 (base.opacity.fraction-36-of-255) and 0.2.
const expected = {
  elevated: { wide: [3, 12, 'fraction-36-of-255'], close: [1, 5, 'fraction-36-of-255'] },
  'elevated-2': { wide: [6, 31, 'fraction-36-of-255'], close: [3, 11, 'fraction-0-2'] },
  top: { wide: [11, 53, 'fraction-0-2'], close: [5, 20, 'fraction-0-2'] },
};

test('every surface layer has a shadow entry; chrome and ground cast none', () => {
  assert.deepEqual(Object.keys(record.layerShadow), record.variants.layer);
  assert.equal(record.layerShadow.chrome, null);
  assert.equal(record.layerShadow.ground, null);
  for (const layer of Object.keys(expected)) {
    assert.equal(record.layerShadow[layer], `primitives.shared.surface.shadow.${layer}`);
  }
});

test('each shadow part points at the Tier 0 value Daniel approved', () => {
  assert.equal(surface.shadow.ink.$value, '{sys.color.chrome}');
  for (const [layer, parts] of Object.entries(expected)) {
    const group = surface.shadow[layer];
    for (const [part, [offset, blur, strength]] of Object.entries(parts)) {
      assert.equal(group[`${part}-offset-y`].$value, `{base.space.px-${offset}}`, `${layer} ${part} offset`);
      assert.equal(group[`${part}-blur`].$value, `{base.blur.px-${blur}}`, `${layer} ${part} blur`);
      assert.equal(group[`${part}-opacity`].$value, `{base.opacity.${strength}}`, `${layer} ${part} strength`);
    }
  }
});

test('every Tier 0 value a shadow part names exists with that number', () => {
  for (const parts of Object.values(expected)) {
    for (const [offset, blur, strength] of Object.values(parts)) {
      assert.deepEqual(base.space[`px-${offset}`].$value, { value: offset, unit: 'px' });
      assert.deepEqual(base.blur[`px-${blur}`].$value, { value: blur, unit: 'px' });
      assert.ok(Number.isFinite(base.opacity[strength].$value));
    }
  }
});

test('the material recipe selects one two-part shadow per raised layer, independent of texture', async () => {
  const { materialPreset, materialRecipe } = await import('../src/material-preset.mjs');
  const dark = materialPreset.globalCss[':root, [data-theme="dark"]'];
  const light = materialPreset.globalCss['[data-theme="light"]'];
  for (const layer of ['chrome', 'ground']) assert.equal(materialRecipe.variants.layer[layer].boxShadow, 'none');
  for (const [layer, parts] of Object.entries(expected)) {
    const property = `--caelos-material-shadow-${layer}`;
    assert.equal(materialRecipe.variants.layer[layer].boxShadow, `var(${property})`);
    assert.equal(light[property], 'none');
    for (const [offset, blur, strength] of Object.values(parts)) {
      assert.ok(dark[property].includes(`0px ${offset}px ${blur}px `), layer);
      assert.ok(dark[property].includes(`calc(${base.opacity[strength].$value} * 100%)`), layer);
    }
  }
  for (const texture of Object.values(materialRecipe.variants.texture)) assert.equal(texture.boxShadow, undefined);
});
