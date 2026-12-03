const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { unionPaintBounds, glyphFitPlan, glyphFitViolations, paintedGlyphNodes, derivedGlyphViolations, deriveGlyphArtwork, fitGlyphGallery } = require('../scripts/glyph-fit.js');
const { readFileSync } = require('node:fs');
const rules = JSON.parse(readFileSync('token_catalog/01-primitives.tokens.json', 'utf8')).primitives.shared.icon.$extensions['app.caelos'].artworkSizing.derivedGlyphs;
const [derivedName, rule] = Object.entries(rules)[0];
const rect = (x, y, width, height) => ({x, y, width, height});
const paint = opacity => ({visible:true,opacity});
const plan = JSON.parse(execFileSync('python3', ['-B', 'scripts/glyph-fit-plan.py'], { encoding: 'utf8' }));
test('glyph policy resolves the foundation and records intrinsic Dot explicitly', () => {
  assert.equal(plan.coverage, 0.95);
  assert.deepEqual(plan.intrinsicGlyphs, ['Dot']);
});
test('paint union includes separated strokes rather than the imported frame', () => {
  assert.deepEqual(unionPaintBounds([rect(4,9,12,2),rect(9,4,2,12)]), rect(4,4,12,12));
});
test('uniform fit preserves non-square geometry and fits the limiting dimension', () => {
  const fit = glyphFitPlan(rect(5,7.5,10,5), rect(0,0,20,20), plan.coverage);
  assert.equal(fit.scale, 1.9);
  assert.equal(fit.width, 20);
  assert.equal(fit.height, 20);
});
test('intrinsic Dot tightens the frame without enlarging artwork', () => {
  const fit = glyphFitPlan(rect(8,8,3,3), rect(0,0,20,20), plan.coverage, true);
  assert.equal(fit.scale, 1);
  assert.equal(fit.width, 3 / plan.coverage);
});
test('validator accepts a centered fit and rejects planted undersizing and offset', () => {
  const frame = rect(0,0,20,20);
  assert.deepEqual(glyphFitViolations(rect(0.5,0.5,19,19),frame,plan.coverage), []);
  assert.deepEqual(glyphFitViolations(rect(2,2,16,16),frame,plan.coverage), ['coverage']);
  assert.deepEqual(glyphFitViolations(rect(1.5,0.5,19,19),frame,plan.coverage), ['centering']);
});
test('invalid and absent artwork fail closed', () => {
  assert.throws(() => unionPaintBounds([]));
  assert.throws(() => unionPaintBounds([null]));
  assert.throws(() => unionPaintBounds([rect(0,0,NaN,2)]));
  assert.throws(() => glyphFitPlan(rect(0,0,1,1),rect(0,0,20,20),0));
});
test('invisible paint and hidden descendants do not count as glyph artwork', () => {
  const root = {findAll: () => nodes};
  const base = {type:'VECTOR',...paint(1),parent:root,fills:[],strokes:[paint(1)]};
  const nodes = [base,{...base,visible:false},{...base,strokes:[]},{...base,parent:{visible:false,parent:root}}];
  assert.deepEqual(paintedGlyphNodes(root), [base]);
});

test('fitting plan carries the catalog derivation record', () => {
  assert.deepEqual(plan.derivedGlyphs, rules);
});
test('derived validation compares geometry, stroke and modular turn independently', () => {
  const source = { rotation: 12, leaves: [{ vectorPaths: [{ data: 'M 1 2 L 3 4' }], strokeWeight: 2 }] };
  const derived = { ...structuredClone(source), rotation: source.rotation + rule.degrees + 360 };
  assert.deepEqual(derivedGlyphViolations(source, derived, rule.degrees), []);
  assert.deepEqual(derivedGlyphViolations(source, { ...derived, leaves: [] }, rule.degrees), ['derived-geometry']);
  const geometry = structuredClone(derived);
  geometry.leaves[0].vectorPaths[0].data = 'M 2 2 L 3 4';
  assert.deepEqual(derivedGlyphViolations(source, geometry, rule.degrees), ['derived-geometry']);
  const stroke = structuredClone(derived);
  stroke.leaves[0].strokeWeight += 0.01;
  assert.deepEqual(derivedGlyphViolations(source, stroke, rule.degrees), ['derived-stroke']);
  assert.deepEqual(derivedGlyphViolations(source, { ...derived, rotation: derived.rotation + 1 }, rule.degrees), ['derived-turn']);
  stroke.leaves[0].strokeWeight = source.leaves[0].strokeWeight + 0.0000001;
  stroke.rotation += 0.0000001;
  assert.deepEqual(derivedGlyphViolations(source, stroke, rule.degrees), []);
});

function mockGallery() {
  const artwork = (rotation, data) => {
    const leaf = { type: 'VECTOR', ...paint(1), fills: [], strokes: [paint(1)], vectorPaths: [{ data }], strokeWeight: 2 };
    const art = { ...rect(1, 2, 8, 8), rotation, id: `art-${data}`, ...paint(1),
      findAll: predicate => [leaf].filter(predicate),
      rescale: () => assert.fail('derived artwork must not be rescaled'),
      clone() { return artwork(this.rotation, leaf.vectorPaths[0].data); },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    };
    leaf.parent = art;
    return art;
  };
  const set = { id: 'set', children: [] };
  const master = (name, art) => {
    const node = { id: name, name: `Glyph=${name}`, parent: set, children: [art], layoutMode: 'NONE',
      appendChild(child) { child.parent = this; this.children.push(child); },
    };
    art.parent = node;
    return node;
  };
  const source = master(rule.from, artwork(12, 'M 1 2 L 3 4'));
  const derived = master(derivedName, artwork(0, 'M 2 3 L 4 5'));
  set.children = [source, derived];
  const instance = { ...rect(0, 0, 20, 20), id: 'instance', absoluteBoundingBox: rect(0, 0, 20, 20),
    getMainComponentAsync: async () => derived,
    findAll(predicate) {
      const art = derived.children[0];
      return [{ type: 'VECTOR', ...paint(1), parent: this, fills: [], strokes: [paint(1)], absoluteRenderBounds: rect(art.x, art.y, art.width, art.height) }].filter(predicate);
    },
  };
  const page = { id: 'page' };
  const gallery = { findAllWithCriteria: () => [instance] };
  const nodes = { page, set, gallery };
  const figma = { currentPage: page, getNodeByIdAsync: async id => nodes[id],
    variables: { getVariableByIdAsync: async () => ({ resolveForConsumer: () => ({ value: plan.coverage }) }) },
  };
  const config = { ...plan, pageId: page.id, componentSetId: set.id, galleryId: 'gallery', derivedGlyphs: rules };
  return { figma, config, source, derived, instance };
}
test('derivation inspects without mutation, then clones, turns and centers artwork', async () => {
  const { figma, config, source, derived, instance } = mockGallery();
  const old = derived.children[0];
  assert.deepEqual(await deriveGlyphArtwork(figma, config, derivedName, false), ['derived-geometry', 'derived-turn']);
  assert.equal(derived.children[0], old);
  assert.deepEqual(await deriveGlyphArtwork(figma, config, derivedName, true), []);
  assert.equal(derived.children.length, 1);
  assert.notEqual(derived.children[0], old);
  assert.notEqual(derived.children[0], source.children[0]);
  assert.equal(derived.children[0].rotation, source.children[0].rotation + rule.degrees);
  assert.equal(derived.children[0].x + derived.children[0].width / 2, instance.width / 2);
  assert.equal(derived.children[0].y + derived.children[0].height / 2, instance.height / 2);
});
test('coverage fitting preserves a derived frame and scale while centering its paint', async () => {
  const { figma, config, derived, instance } = mockGallery();
  const before = [instance.width, instance.height];
  const inspect = await fitGlyphGallery(figma, config, false, [derivedName]);
  assert.deepEqual(inspect.results[0].errors, ['centering']);
  const result = await fitGlyphGallery(figma, config, true, [derivedName]);
  assert.deepEqual(result.failures, []);
  assert.deepEqual([instance.width, instance.height], before);
  assert.equal(derived.children[0].width, 8);
});
