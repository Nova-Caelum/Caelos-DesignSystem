import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const iconRoot = path.join(root, 'assets/icons');
const profiles = ['default', 'comfortable'];
const read = file => readFileSync(file, 'utf8');
const manifest = () => JSON.parse(read(path.join(iconRoot, 'manifest.json')));
const svgPath = (profile, glyph) => path.join(iconRoot, profile, `${glyph}.svg`);
const attributes = tag => Object.fromEntries(
  [...tag.matchAll(/\s([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)].map(m => [m[1], m[3]]),
);
const viewBox = svg => attributes(svg.match(/<svg\b[^>]*>/)[0]).viewBox.trim().split(/[\s,]+/).map(Number);
const near = (actual, expected, tolerance, message) => {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${message}: ${actual} versus ${expected} (tolerance ${tolerance})`);
};

test('(a) icon rows are ordered, unique, and have exactly both profiles', () => {
  const rows = manifest();
  assert.ok(rows.length > 0);
  assert.deepEqual(rows.map(row => row.galleryIndex), rows.map((_, i) => i + 1));
  assert.equal(new Set(rows.map(row => row.glyph)).size, rows.length);
  for (const profile of profiles) {
    assert.deepEqual(readdirSync(path.join(iconRoot, profile)).sort(),
      rows.map(row => `${row.glyph}.svg`).sort());
    for (const row of rows) assert.ok(statSync(svgPath(profile, row.glyph)).isFile());
  }
});

test('(b) each SVG viewBox and intrinsic dimensions match its frame', () => {
  for (const row of manifest()) for (const profile of profiles) {
    const label = `${profile}/${row.glyph}.svg`;
    const svg = read(svgPath(profile, row.glyph));
    const box = viewBox(svg);
    assert.equal(box.length, 4, label);
    const attrs = attributes(svg.match(/<svg\b[^>]*>/)[0]);
    for (const axis of [0, 1]) {
      near(box[axis + 2], row[profile].frame[axis], 0.001, `${label} viewBox axis ${axis}`);
      near(Number(attrs[axis === 0 ? 'width' : 'height']), row[profile].frame[axis], 0.001,
        `${label} intrinsic axis ${axis}`);
    }
  }
});

test('(c) paints use currentColor or none, with white only inside clipPath', () => {
  for (const row of manifest()) for (const profile of profiles) {
    const label = `${profile}/${row.glyph}.svg`;
    const svg = read(svgPath(profile, row.glyph));
    let clipDepth = 0;
    assert.doesNotMatch(svg, /<style\b|\sstyle\s*=/i, `${label}: unsupported CSS paints`);
    for (const match of svg.matchAll(/<\/?([\w:-]+)\b[^>]*>/g)) {
      const tag = match[0];
      const closing = tag.startsWith('</');
      if (closing && match[1] === 'clipPath') clipDepth--;
      if (closing) continue;
      // A clipPath's own paint is not inside that clipPath.
      for (const [key, value] of Object.entries(attributes(tag))) {
        if (key !== 'fill' && key !== 'stroke') continue;
        assert.ok(value === 'currentColor' || value === 'none' || (value === 'white' && clipDepth > 0),
          `(c) ${label}: forbidden ${key}=${value}`);
      }
      if (match[1] === 'clipPath' && !tag.endsWith('/>')) clipDepth++;
      assert.ok(clipDepth >= 0, label);
    }
    assert.equal(clipDepth, 0, label);
  }
});

test('(d) K31: assets and manifest contain no private source locations or Figma keys', () => {
  const files = [path.join(iconRoot, 'manifest.json')];
  for (const row of manifest()) for (const profile of profiles) files.push(svgPath(profile, row.glyph));
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /figma\.com|\/Users\//i, file);
    assert.doesNotMatch(source,
      /figma[\s\S]{0,80}\b[A-Za-z0-9]{22}\b|\b[A-Za-z0-9]{22}\b[\s\S]{0,80}figma/i, file);
  }
});

test('(e) the labelled glossary is covered by imported glyphs or existing repo source files', t => {
  const catalog = JSON.parse(read(path.join(root, 'token_catalog/01-primitives.tokens.json')));
  const glossary = catalog.primitives.shared.icon.$extensions['app.caelos'].glossary;
  const groups = ['conversation', 'composer', 'workspace', 'harnesses', 'providersAndFrameworks', 'unassignedGlyphs'];
  const imported = new Set(manifest().map(row => row.glyph));
  const entries = groups.flatMap(group => {
    assert.ok(Array.isArray(glossary[group]), group);
    return glossary[group].map(entry => typeof entry === 'string' ? { glyph: entry } : entry);
  });
  const named = new Set(entries.map(entry => entry.glyph));
  const sourceBacked = new Set();
  for (const entry of entries) {
    if (!entry.source || path.isAbsolute(entry.source) || /^[a-z][a-z\d+.-]*:/i.test(entry.source)) continue;
    const candidate = path.resolve(root, entry.source);
    assert.ok(candidate.startsWith(root), `Source escapes repo: ${entry.glyph}`);
    assert.ok(realpathSync(candidate).startsWith(realpathSync(root) + path.sep), entry.glyph);
    assert.ok(statSync(candidate).isFile(), entry.glyph);
    sourceBacked.add(entry.glyph);
  }
  const missing = [...named].filter(glyph => !imported.has(glyph) && !sourceBacked.has(glyph));
  assert.deepEqual(missing, []);
  assert.deepEqual([...imported].filter(glyph => !named.has(glyph)), []);
  t.diagnostic(`Source-only glossary glyphs: ${[...named].filter(glyph => !imported.has(glyph) && sourceBacked.has(glyph)).sort().join(', ')}`);
});

test('(f) Plus retains fitted round-cap extents and centred painted bounds', t => {
  const row = manifest().find(row => row.glyph === 'Plus');
  assert.ok(row);
  const svg = read(svgPath('default', 'Plus'));
  const box = viewBox(svg);
  const paths = [...svg.matchAll(/<path\b[^>]*>/g)].map(match => attributes(match[0]));
  assert.equal(paths.length, 2);
  const bounds = [];
  const axes = new Set();
  for (const attrs of paths) {
    assert.equal(attrs['stroke-linecap'], 'round');
    const line = /^M([\d.e+-]+)[ ,]+([\d.e+-]+)([HV])([\d.e+-]+)$/i.exec(attrs.d);
    assert.ok(line, `Expected an exported straight Plus line: ${attrs.d}`);
    const start = [Number(line[1]), Number(line[2])];
    const axis = line[3] === 'H' ? 0 : 1;
    axes.add(axis);
    const end = [...start];
    end[axis] = Number(line[4]);
    const primitive = JSON.parse(read(path.join(root, 'token_catalog/01-primitives.tokens.json')));
    const foundation = JSON.parse(read(path.join(root, 'token_catalog/00-foundations.tokens.json')));
    const alias = primitive.primitives.shared.icon['stroke-weight'].default.$value;
    const stroke = alias.slice(1, -1).split('.').reduce((node, key) => node[key], foundation).$value.value;
    assert.ok(stroke > 0);
    const extent = Math.abs(end[axis] - start[axis]) + stroke;
    near(extent, row.default.art[axis], 0.01, `Plus painted extent axis ${axis}`);
    const low = start.map((v, i) => Math.min(v, end[i]) - stroke / 2);
    const high = start.map((v, i) => Math.max(v, end[i]) + stroke / 2);
    bounds.push({ low, high });
    t.diagnostic(`Plus axis ${axis}: painted extent ${extent.toFixed(5)}, expected ${row.default.art[axis]}`);
  }
  assert.deepEqual([...axes].sort(), [0, 1]);
  // Figma art is the union of painted leaves, not each path's centre.
  for (const axis of [0, 1]) {
    const low = Math.min(...bounds.map(bound => bound.low[axis]));
    const high = Math.max(...bounds.map(bound => bound.high[axis]));
    const centre = (low + high) / 2;
    const expected = box[axis] + box[axis + 2] / 2;
    near(centre, expected, 0.01, `Plus painted centre axis ${axis}`);
    near(low - box[axis], row.default.artOffset[axis], 0.01, `Plus art offset axis ${axis}`);
    t.diagnostic(`Plus axis ${axis}: centre ${centre.toFixed(6)}, viewBox centre ${expected.toFixed(6)}, delta ${(centre - expected).toFixed(6)}`);
  }
});

test('(g) NOTICE names every imported glyph', () => {
  const notice = read(path.join(iconRoot, 'NOTICE.md'));
  for (const row of manifest()) assert.match(notice, new RegExp(`\\b${row.glyph}\\b`), row.glyph);
});


test('(h) no SVG contains stroke-width in an attribute or style', () => {
  for (const row of manifest()) for (const profile of profiles) {
    assert.doesNotMatch(read(svgPath(profile, row.glyph)), /stroke-width/i, `${profile}/${row.glyph}.svg`);
  }
});

test('(i) no SVG contains a clipping group or clipPath', () => {
  for (const row of manifest()) for (const profile of profiles) {
    assert.doesNotMatch(read(svgPath(profile, row.glyph)), /clip-path\s*=|<clipPath\b/i,
      `${profile}/${row.glyph}.svg`);
  }
});

test('(j) galleryIndex is consecutive and the manifest has no order key', () => {
  const rows = manifest();
  const check = value => {
    if (value && typeof value === 'object') {
      assert.ok(!Object.hasOwn(value, 'order'), 'manifest contains order');
      for (const child of Object.values(value)) check(child);
    }
  };
  check(rows);
  assert.deepEqual(rows.map(row => row.galleryIndex), rows.map((_, index) => index + 1));
});

test('(k) strokeNote marks exactly the off-profile Figma exports', t => {
  const actual = [];
  for (const row of manifest()) for (const profile of profiles) {
    if (Object.hasOwn(row[profile], 'strokeNote')) {
      assert.equal(row[profile].strokeNote,
        'Figma draws this glyph off the profile stroke weight; it renders at the profile weight.');
      actual.push(`${profile}:${row.glyph}`);
    }
  }
  const expected = ['comfortable:X', 'comfortable:Mic', 'comfortable:ArrowUp', 'comfortable:Star'].sort();
  t.diagnostic(`Computed strokeNote pairs: ${actual.sort().join(', ')}`);
  assert.deepEqual(actual, expected);
});

test('(l) the resolver follows the profile alias in a copied catalog', async () => {
  const { resolveStrokeWeight } = await import('../scripts/import-figma-icons.mjs');
  assert.equal(typeof resolveStrokeWeight, 'function');
  const temporary = mkdtempSync(path.join(tmpdir(), 'fc3a1-catalog-'));
  try {
    assert.ok(!realpathSync(temporary).startsWith(realpathSync(root) + path.sep));
    const primitiveFile = '01-primitives.tokens.json';
    const foundationFile = '00-foundations.tokens.json';
    const primitive = JSON.parse(read(path.join(root, 'token_catalog', primitiveFile)));
    primitive.primitives.shared.icon['stroke-weight'].default.$value = '{base.border.px-2}';
    writeFileSync(path.join(temporary, primitiveFile), JSON.stringify(primitive));
    copyFileSync(path.join(root, 'token_catalog', foundationFile), path.join(temporary, foundationFile));
    assert.equal(resolveStrokeWeight('default', temporary), 2);
  } finally {
    rmSync(temporary, { recursive: true });
  }
});
