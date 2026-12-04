// Generates a reference page per tier from the Figma snapshot (viewer/figma/<tier>.json).
// Every visible Figma node becomes one absolutely positioned element at Figma's own
// position and size, with its fills, radius, stroke, opacity and text styles. Nothing
// here is written by hand per node: the page is a mechanical rendering of the snapshot,
// so done-proof's matches_reference compares the viewer against Figma's numbers.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
export const tiers = ['tier-0', 'tier-1', 'tier-2'];
const weights = { Thin: 100, ExtraLight: 200, Light: 300, Regular: 400, Medium: 500, SemiBold: 600, 'Semi Bold': 600, Bold: 700, ExtraBold: 800, Black: 900 };

const escape = (text) => String(text).replace(/[&<>"]/gu, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]);
const px = (value) => `${Math.round(value * 1000) / 1000}px`;

// #RRGGBBAA, so the alpha rides along. The snapshot holds palette colours only (snapshot.py)
// and null for any other; a null colour draws nothing.
const colour = (hex, alpha = 1) => hex && `${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0').toUpperCase()}`;

function paint(fill) {
  if (!fill) return undefined;
  const layers = fill.map((entry) => {
    if (entry.k === 'solid') return colour(entry.c, entry.o ?? 1);
    if (entry.k.startsWith('gradient') && entry.stops?.every(([hex]) => hex)) {
      const stops = entry.stops.map(([hex, alpha, at]) => `${colour(hex, alpha)} ${Math.round(at * 1000) / 10}%`).join(', ');
      return entry.k === 'gradient_radial' ? `radial-gradient(${stops})` : `linear-gradient(${stops})`;
    }
    return undefined;
  }).filter(Boolean);
  return layers;
}

function textStyle(segment) {
  const style = [`font-family: '${segment.f}'`, `font-weight: ${weights[segment.st.replace(/ ?Italic/u, '')] ?? 400}`, `font-size: ${px(segment.sz)}`];
  if (/Italic/u.test(segment.st)) style.push('font-style: italic');
  style.push(`line-height: ${segment.lh === 'auto' ? 'normal' : typeof segment.lh === 'number' ? px(segment.lh) : segment.lh}`);
  style.push(`letter-spacing: ${typeof segment.ls === 'number' ? px(segment.ls) : segment.ls === '0%' ? 'normal' : `${Number.parseFloat(segment.ls) / 100}em`}`);
  const transform = { UPPER: 'uppercase', LOWER: 'lowercase', TITLE: 'capitalize' }[segment.tc];
  if (transform) style.push(`text-transform: ${transform}`);
  const fill = segment.fill?.find((entry) => entry.k === 'solid');
  if (fill?.c) style.push(`color: ${colour(fill.c, fill.o ?? 1)}`);
  return style.join('; ');
}

function render(node, parent, children) {
  const [left, top, width, height] = node.box;
  const style = ['position: absolute', `left: ${px(left - parent.box[0])}`, `top: ${px(top - parent.box[1])}`, `width: ${px(width)}`, `height: ${px(height)}`];
  if (node.rot) style.push(`transform: rotate(${-node.rot}deg)`, 'transform-origin: 0 0');
  const fills = node.t === 'TEXT' ? undefined : paint(node.fill);
  if (fills?.length) {
    const [solid, ...rest] = [...fills].reverse();
    if (solid.startsWith('#')) style.push(`background-color: ${solid}`);
    else style.push(`background-image: ${solid}`);
    if (rest.length) style.push(`background-image: ${rest.reverse().join(', ')}`);
  }
  if (node.corner !== undefined) {
    const radii = Array.isArray(node.corner) ? node.corner : Array(4).fill(node.corner);
    style.push(`border-radius: ${radii.map(px).join(' ')}`);
  }
  if (node.t === 'ELLIPSE') style.push('border-radius: 50%');
  const stroke = node.stroke?.find((entry) => entry.k === 'solid');
  if (stroke?.c && typeof node.sw === 'number' && node.sw > 0) {
    const inset = node.sa === 'INSIDE' ? 'inset ' : '';
    const spread = node.sa === 'CENTER' ? node.sw / 2 : node.sw;
    style.push(`box-shadow: ${inset}0 0 0 ${px(spread)} ${colour(stroke.c, stroke.o ?? 1)}`);
  }
  if (node.op !== undefined) style.push(`opacity: ${node.op}`);
  if (node.clip) style.push('overflow: hidden');
  let body = '';
  if (node.t === 'TEXT') {
    style.push('white-space: pre-wrap', `text-align: ${(node.ta ?? 'LEFT').toLowerCase().replace('justified', 'justify')}`, 'margin: 0');
    const segments = node.seg ?? [];
    if (segments.length === 1) style.push(textStyle(segments[0]));
    body = segments.length === 1 ? escape(node.s) : segments.map((segment) => `<span style="${escape(textStyle(segment))}">${escape(node.s.slice(segment.a, segment.b))}</span>`).join('');
  } else {
    body = children.join('');
  }
  return `<div data-figma-id="${escape(node.id)}" data-figma-type="${node.t}" data-figma-name="${escape(node.n)}" style="${escape(style.join('; '))}">${body}</div>`;
}

export function referenceHtml(snapshot) {
  const { nodes } = snapshot;
  const children = nodes.map(() => []);
  const tops = [];
  nodes.forEach((node, index) => (node.parent === -1 ? tops : children[node.parent]).push(index));
  const boxes = tops.map((index) => nodes[index].box);
  const left = Math.min(...boxes.map(([x]) => x));
  const top = Math.min(...boxes.map(([, y]) => y));
  const right = Math.max(...boxes.map(([x, , w]) => x + w));
  const bottom = Math.max(...boxes.map(([, y, , h]) => y + h));
  const origin = { box: [left, top] };
  const emit = (index, parent) => render(nodes[index], parent, children[index].map((child) => emit(child, nodes[index])));
  const body = tops.map((index) => emit(index, origin)).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Figma reference · ${escape(snapshot.page.name)}</title>
<meta name="figma-file" content="${escape(snapshot.file)}"><meta name="figma-page" content="${escape(snapshot.page.id)}">
<link rel="stylesheet" href="../fonts/fonts.css">
<style>html, body { margin: 0; } ${snapshot.page.bg[0] ? `body { background: ${snapshot.page.bg[0]}; } ` : ''}.figma-page { position: relative; width: ${px(right - left)}; height: ${px(bottom - top)}; }</style>
</head><body><main class="figma-page" data-figma-page="${escape(snapshot.page.id)}" data-figma-origin="${left},${top}">
${body}
</main></body></html>
`;
}

export async function writeReferences(outDirectory) {
  await mkdir(outDirectory, { recursive: true });
  for (const tier of tiers) {
    const snapshot = JSON.parse(await readFile(path.join(root, 'viewer/figma', `${tier}.json`), 'utf8'));
    await writeFile(path.join(outDirectory, `${tier}.html`), referenceHtml(snapshot));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeReferences(path.resolve(process.argv[2] ?? path.join(root, 'viewer/dist/figma-reference')));
}
