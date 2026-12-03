#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const profiles = ['default', 'comfortable'];
const destination = fileURLToPath(new URL('../assets/icons/', import.meta.url));

const catalogDirectory = fileURLToPath(new URL('../token_catalog/', import.meta.url));

export function resolveStrokeWeight(profile, catalogDir = catalogDirectory) {
  assert.ok(profiles.includes(profile), `Unknown icon profile: ${profile}`);
  const catalog = Object.assign({}, ...['00-foundations.tokens.json', '01-primitives.tokens.json']
    .map(file => JSON.parse(readFileSync(path.join(catalogDir, file), 'utf8'))));
  let key = `primitives.shared.icon.stroke-weight.${profile}`;
  const visited = new Set();
  while (true) {
    assert.ok(!visited.has(key), `Cyclic stroke token: ${key}`);
    visited.add(key);
    const token = key.split('.').reduce((node, part) => node?.[part], catalog);
    assert.ok(token && Object.hasOwn(token, '$value'), `Missing stroke token: ${key}`);
    const value = token.$value;
    if (typeof value === 'string') {
      const alias = /^\{(base\.border\.[^{}]+)\}$/.exec(value);
      assert.ok(alias, `Stroke token must alias base.border: ${key}`);
      key = alias[1];
      continue;
    }
    assert.ok(key.startsWith('base.border.') && value?.unit === 'px' &&
      Number.isFinite(value.value) && value.value > 0, `Invalid px stroke token: ${key}`);
    return value.value;
  }
}

const attributes = tag => Object.fromEntries(
  [...tag.matchAll(/\s([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)].map(match => [match[1], match[3]]),
);

function stripStrokeWeights(svg, weight, label) {
  let offProfile = false;
  const check = raw => {
    const match = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(?:px)?$/i.exec(raw.trim());
    assert.ok(match && Number.isFinite(Number(match[1])), `${label}: invalid stroke thickness ${raw}`);
    if (Math.abs(Number(match[1]) - weight) > 0.001) offProfile = true;
  };
  const result = svg.replace(/<[\w:-]+\b[^>]*>/g, tag => tag
    .replace(/\sstroke-width\s*=\s*(["'])(.*?)\1/gis, (_, quote, raw) => {
      check(raw);
      return '';
    })
    .replace(/\sstyle\s*=\s*(["'])(.*?)\1/gis, (_, quote, declarations) => {
      const retained = declarations.split(';').filter(declaration => {
        const match = /^\s*stroke-width\s*:\s*(.*?)\s*$/i.exec(declaration);
        if (!match) return declaration.trim();
        check(match[1].replace(/\s*!important\s*$/i, ''));
        return false;
      });
      return retained.length ? ` style=${quote}${retained.join(';')}${quote}` : '';
    }));
  return { svg: result, offProfile };
}

function dropClips(svg, metadata, label) {
  const clips = new Map();
  let result = svg.replace(/<clipPath\b([^>]*)>([\s\S]*?)<\/clipPath>/g, (whole, opening, content) => {
    const attrs = attributes(`<clipPath ${opening}>`);
    assert.ok(attrs.id && !clips.has(attrs.id), `${label}: missing or duplicate clip ID`);
    assert.ok(Object.keys(attrs).every(key => ['id', 'clipPathUnits'].includes(key)) &&
      (!attrs.clipPathUnits || attrs.clipPathUnits === 'userSpaceOnUse'), `${label}: unsupported clip coordinates`);
    const rect = /^\s*<rect\b[^>]*\/>\s*$/.exec(content);
    assert.ok(rect, `${label}: clip must contain only a rectangle`);
    const values = attributes(rect[0]);
    assert.ok(Object.keys(values).every(key => ['x', 'y', 'width', 'height', 'fill', 'transform'].includes(key)),
      `${label}: unsupported clip rectangle attributes`);
    const low = [Number(values.x ?? 0), Number(values.y ?? 0)];
    const dimensions = [Number(values.width), Number(values.height)];
    pair(low, `${label} clip origin`);
    pair(dimensions, `${label} clip dimensions`, true);
    // Figma exports these clip rectangles using translation in canvas coordinates.
    // Fail closed on other transforms rather than treating their bounding box as a clip.
    if (values.transform) {
      const transform = /^translate\(\s*([+-]?[\d.eE+-]+)(?:[\s,]+([+-]?[\d.eE+-]+))?\s*\)$/.exec(values.transform);
      assert.ok(transform, `${label}: unsupported clip transform ${values.transform}`);
      low[0] += Number(transform[1]);
      low[1] += Number(transform[2] ?? 0);
      assert.ok(low.every(Number.isFinite), `${label}: invalid clip translation`);
    }
    const high = low.map((value, axis) => value + dimensions[axis]);
    const artLow = metadata.artOffset.map((value, axis) => value + metadata.frameOffset[axis]);
    const artHigh = artLow.map((value, axis) => value + metadata.art[axis]);
    assert.ok(low.every((value, axis) => value <= artLow[axis] + 0.01 && high[axis] >= artHigh[axis] - 0.01),
      `${label}: clip box ${JSON.stringify([low, high])} does not contain art box ${JSON.stringify([artLow, artHigh])}`);
    clips.set(attrs.id, false);
    return '';
  });
  const groups = [];
  result = result.replace(/<\/?g\b[^>]*>/g, tag => {
    if (tag.startsWith('</')) {
      assert.ok(groups.length, `${label}: unbalanced group`);
      return groups.pop() ? '' : tag;
    }
    const attrs = attributes(tag);
    let unwrap = false;
    if (attrs['clip-path']) {
      const reference = /^url\(#([^()]+)\)$/.exec(attrs['clip-path']);
      assert.ok(reference && clips.has(reference[1]), `${label}: missing clip definition`);
      assert.deepEqual(Object.keys(attrs), ['clip-path'], `${label}: clipping group has other semantics`);
      clips.set(reference[1], true);
      unwrap = true;
    }
    assert.ok(!attrs.transform || clips.size === 0, `${label}: transformed group around clip`);
    if (!tag.endsWith('/>')) groups.push(unwrap);
    return unwrap ? '' : tag;
  });
  assert.equal(groups.length, 0, `${label}: unbalanced group`);
  assert.ok([...clips.values()].every(Boolean), `${label}: unused clip definition`);
  result = result.replace(/<defs\s*>\s*<\/defs>/g, '');
  assert.doesNotMatch(result, /clip-path\s*=|<clipPath\b/i, `${label}: unsupported remaining clip`);
  return { svg: result, dropped: clips.size > 0 };
}

function publicText(text, label) {
  assert.doesNotMatch(text, /figma\.com|\/Users\/|\/home\/|\/private\/|\/tmp\/|[A-Za-z]:\\/i,
    `${label}: private source location`);
  assert.doesNotMatch(text,
    /figma[\s\S]{0,80}\b[A-Za-z0-9]{22}\b|\b[A-Za-z0-9]{22}\b[\s\S]{0,80}figma/i,
    `${label}: private Figma key`);
}

function pair(value, label, positive = false) {
  assert.ok(Array.isArray(value) && value.length === 2 && value.every(number =>
    Number.isFinite(number) && (positive ? number > 0 : number >= 0)), `${label}: invalid pair`);
}

function importSvg(svg, metadata, label, weight) {
  for (const field of ['frame', 'art', 'canvas', 'frameOffset', 'artOffset']) {
    pair(metadata[field], `${label} ${field}`, ['frame', 'art', 'canvas'].includes(field));
  }
  for (const axis of [0, 1]) {
    assert.ok(metadata.frameOffset[axis] + metadata.frame[axis] <= metadata.canvas[axis],
      `${label}: frameOffset plus frame falls outside canvas on axis ${axis}`);
  }
  const stripped = stripStrokeWeights(svg, weight, label);
  const unclipped = dropClips(stripped.svg, metadata, label);
  svg = unclipped.svg;
  assert.doesNotMatch(svg, /<style\b|\sstyle\s*=/i, `${label}: unsupported CSS paints`);
  let result = svg.replace(/(\s(?:fill|stroke)\s*=\s*)(["'])(.*?)\2/gs, (attribute, prefix, quote, paint) => {
    if (/^#EDE3CF$/i.test(paint)) return `${prefix}${quote}currentColor${quote}`;
    assert.equal(paint, 'none', `${label}: unsupported colour ${paint}`);
    return attribute;
  });
  const root = result.match(/^\s*<svg\b[^>]*>/);
  assert.ok(root, `${label}: missing SVG root`);
  let cropped = root[0];
  const replacements = new Map([
    ['viewBox', [...metadata.frameOffset, ...metadata.frame].join(' ')],
    ['width', String(metadata.frame[0])],
    ['height', String(metadata.frame[1])],
  ]);
  for (const [attribute, replacement] of replacements) {
    const pattern = new RegExp(`(\\s${attribute}\\s*=\\s*)(["'])(.*?)\\2`, 'g');
    const matches = [...cropped.matchAll(pattern)];
    assert.equal(matches.length, 1, `${label}: expected one root ${attribute}`);
    if (attribute === 'viewBox') {
      assert.deepEqual(matches[0][3].trim().split(/[\s,]+/).map(Number), [0, 0, ...metadata.canvas],
        `${label}: export viewBox does not match canvas`);
    } else {
      assert.equal(Number(matches[0][3]), metadata.canvas[attribute === 'width' ? 0 : 1],
        `${label}: export dimensions do not match canvas`);
    }
    cropped = cropped.replace(pattern, (_, prefix, quote) => `${prefix}${quote}${replacement}${quote}`);
  }
  result = cropped + result.slice(root[0].length);
  publicText(result, label);
  return { svg: result, offProfile: stripped.offProfile, dropped: unclipped.dropped };
}

export function turnPathPoints(d, degrees, center, label) {
  assert.ok(Number.isFinite(degrees), `${label}: non-finite turn`);
  const tokens = d.match(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g) ?? [];
  assert.ok(d.replace(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?|[\s,]/g, '') === '', `${label}: invalid path data`);
  const points = [];
  let command, pen = [0, 0];
  const radians = degrees * Math.PI / 180;
  for (let i = 0; i < tokens.length;) {
    if (/^[A-Za-z]$/.test(tokens[i])) {
      command = tokens[i++];
      assert.ok(['M', 'L', 'H', 'V'].includes(command), `${label}: unsupported command ${command}`);
    }
    assert.ok(command && (points.length || command === 'M'), `${label}: path must start with M`);
    const count = command === 'M' || command === 'L' ? 2 : 1;
    const values = tokens.slice(i, i + count).map(Number);
    assert.ok(values.length === count && values.every(Number.isFinite), `${label}: missing coordinates for ${command}`);
    i += count;
    pen = command === 'H' ? [values[0], pen[1]] : command === 'V' ? [pen[0], values[0]] : values;
    const [dx, dy] = pen.map((value, axis) => value - center[axis]);
    points.push({ command: command === 'M' ? 'M' : 'L', point: [
      center[0] + dx * Math.cos(radians) - dy * Math.sin(radians),
      center[1] + dx * Math.sin(radians) + dy * Math.cos(radians),
    ] });
    if (command === 'M') command = 'L';
  }
  assert.ok(points.length, `${label}: empty path`);
  return points;
}

function derivedSvg(source, degrees, label, weight) {
  const box = attributes(source.match(/<svg\b[^>]*>/)[0]).viewBox.split(/[\s,]+/).map(Number);
  const center = [box[0] + box[2] / 2, box[1] + box[3] / 2];
  const points = [];
  const svg = source.replace(/<path\b[^>]*>/g, tag => {
    const attrs = attributes(tag);
    assert.ok(attrs['stroke-linecap'] === 'round' && attrs['stroke-linejoin'] === 'round', `${label}: expected round caps and joins`);
    const turned = turnPathPoints(attrs.d, degrees, center, label);
    points.push(...turned.map(({ point }) => point));
    const data = turned.map(({ command, point }) => `${command} ${point.map(value => Number(value.toFixed(4))).join(' ')}`).join(' ');
    return tag.replace(/(\sd\s*=\s*)(["'])(.*?)\2/s, (_, prefix, quote) => `${prefix}${quote}${data}${quote}`);
  });
  assert.ok(points.length, `${label}: no source paths`);
  const low = [0, 1].map(axis => Math.min(...points.map(point => point[axis])) - weight / 2);
  const high = [0, 1].map(axis => Math.max(...points.map(point => point[axis])) + weight / 2);
  const rounded = value => Number(value.toFixed(3));
  return { svg, art: low.map((value, axis) => rounded(high[axis] - value)), artOffset: low.map((value, axis) => rounded(value - box[axis])) };
}

function main() {
  assert.equal(process.argv.length, 3, 'Usage: node scripts/import-figma-icons.mjs <exportDir>');
  const exportDir = path.resolve(process.argv[2]);
  const rows = JSON.parse(readFileSync(path.join(exportDir, 'manifest.json'), 'utf8'));
  assert.ok(Array.isArray(rows) && rows.length > 0, 'Expected nonempty manifest rows');
  rows.sort((a, b) => a.order - b.order);
  const catalog = JSON.parse(readFileSync(path.join(catalogDirectory, '01-primitives.tokens.json'), 'utf8'));
  const rules = catalog.primitives.shared.icon.$extensions['app.caelos'].artworkSizing.derivedGlyphs;
  for (const [glyph, rule] of Object.entries(rules)) {
    assert.ok(rows.some(row => row.glyph === glyph), `${glyph}: derived glyph missing from export`);
    assert.ok(rows.some(row => row.glyph === rule.from), `${glyph}: source missing from export: ${rule.from}`);
    assert.ok(!Object.hasOwn(rules, rule.from), `${glyph}: source is itself derived: ${rule.from}`);
    assert.ok(Number.isFinite(rule.degrees), `${glyph}: degrees must be finite`);
  }
  const seen = new Set();
  const writes = [];
  const dropped = [];
  const strokeNotes = [];
  const weights = Object.fromEntries(profiles.map(profile => [profile, resolveStrokeWeight(profile)]));
  const manifest = rows.map((row, index) => {
    assert.match(row.glyph, /^[A-Za-z][A-Za-z0-9]*$/, 'Invalid glyph filename');
    assert.ok(!seen.has(row.glyph), `Duplicate glyph: ${row.glyph}`);
    seen.add(row.glyph);
    assert.equal(row.order, index + 1, `${row.glyph}: nonconsecutive order`);
    assert.equal(typeof row.usedBy, 'string', `${row.glyph}: missing usedBy text`);
    const output = { glyph: row.glyph, galleryIndex: row.order, usedBy: row.usedBy.replace(/^Used by\r?\n/, '') };
    for (const profile of profiles) {
      const label = `${profile}/${row.glyph}.svg`;
      const metadata = row[profile];
      assert.ok(metadata, `${label}: missing profile metadata`);
      assert.match(metadata.nodeId, /^\d+:\d+$/, `${label}: invalid node ID`);
      if (Object.hasOwn(rules, row.glyph)) {
        output[profile] = { nodeId: metadata.nodeId };
        continue;
      }
      const svg = readFileSync(path.join(exportDir, label), 'utf8');
      const imported = importSvg(svg, metadata, label, weights[profile]);
      writes.push([label, imported.svg]);
      if (imported.dropped) dropped.push(`${profile}:${row.glyph}`);
      const { nodeId, frame, art, artOffset } = metadata;
      output[profile] = { nodeId, frame, art, artOffset };
      if (imported.offProfile) {
        output[profile].strokeNote = 'Figma draws this glyph off the profile stroke weight; it renders at the profile weight.';
        strokeNotes.push(`${profile}:${row.glyph}`);
      }
      if (profile === 'comfortable' && Object.hasOwn(metadata, 'sourceNote')) {
        assert.equal(typeof metadata.sourceNote, 'string', `${label}: invalid sourceNote`);
        output[profile].sourceNote = metadata.sourceNote;
      }
    }
    return output;
  });
  const importedSvgs = new Map(writes);
  for (const [glyph, rule] of Object.entries(rules)) {
    const output = manifest.find(row => row.glyph === glyph);
    const source = manifest.find(row => row.glyph === rule.from);
    for (const profile of profiles) {
      const sourceLabel = `${profile}/${rule.from}.svg`;
      const derived = derivedSvg(importedSvgs.get(sourceLabel), rule.degrees, sourceLabel, weights[profile]);
      writes.push([`${profile}/${glyph}.svg`, derived.svg]);
      output[profile] = { nodeId: output[profile].nodeId, frame: source[profile].frame,
        art: derived.art, artOffset: derived.artOffset, derivedFrom: rule.from };
    }
  }
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  publicText(manifestText, 'manifest.json');
  // Validate the entire export before writing any output.
  for (const profile of profiles) mkdirSync(path.join(destination, profile), { recursive: true });
  for (const [label, svg] of writes) writeFileSync(path.join(destination, label), svg);
  writeFileSync(path.join(destination, 'manifest.json'), manifestText);
  console.log(`Computed strokeNote pairs: ${strokeNotes.join(', ')}`);
  console.log(`Dropped clips: ${dropped.join(', ')}`);
  console.log(`Imported ${manifest.length} glyphs (${writes.length} SVGs) into assets/icons.`);
  console.log(`Derived glyphs: ${Object.entries(rules).map(([glyph, rule]) => `${glyph} from ${rule.from}`).join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
