// The walker. It reads the YAML nodes as they are typed. Each node knows its kind, its line and its steps from the top.
// Names from a file are only ever looked up in a Map.
import { createRequire } from 'node:module';

import { parseYaml } from '../lib/recipe-data.mjs';

// createRequire, not import: the commit hook runs a snapshot that finds packages through NODE_PATH.
const { isMap, isSeq } = createRequire(import.meta.url)('yaml');

export const EMPTY = new Map();

export function readDocument(text) {
  const { document, lineCounter, problems, problemLines } = parseYaml(text);
  if (problems.length) return { root: null, problems: problems.map((message, index) => ({ message, line: problemLines[index] })) };
  const lineOf = (offset) => lineCounter.linePos(offset).line;

  // `line` is the line of the key or item of the node.
  const walk = (source, line, steps) => {
    if (isMap(source)) {
      const entries = new Map();
      for (const pair of source.items) {
        const name = String(pair.key?.value ?? pair.key);
        const at = pair.key?.range ? lineOf(pair.key.range[0]) : line;
        entries.set(name, walk(pair.value, at, [...steps, name]));
      }
      return { kind: 'map', line, steps, entries };
    }
    if (isSeq(source)) {
      const items = source.items.map((item, index) => walk(item, item?.range ? lineOf(item.range[0]) : line, [...steps, index]));
      return { kind: 'list', line, steps, items };
    }
    const value = source?.value ?? null;
    return { kind: value === null ? 'empty' : 'value', line, steps, value };
  };
  return { root: walk(document.contents, 1, []), problems: [] };
}

// The one line rule. A thing that is there: the line of its key or item. A thing that is missing: the line of the
// nearest parent that is there. When there is none: line 1.
export function lineAt(root, steps) {
  let node = root;
  for (const step of steps) {
    let next;
    if (node.kind === 'map') next = node.entries.get(String(step));
    else if (node.kind === 'list' && Number.isInteger(step)) next = node.items[step];
    if (!next) break;
    node = next;
  }
  return node.line;
}

export const entries = (node) => (node?.kind === 'map' ? node.entries : EMPTY);
export const get = (node, name) => entries(node).get(name);
export const scalar = (node) => (node?.kind === 'value' ? node.value : undefined);
// A list gives its items. Any other thing that is there counts as one item.
export const itemsOf = (node) => (!node || node.kind === 'empty' ? [] : node.kind === 'list' ? node.items : [node]);
// An empty list or map counts as nothing.
export const filled = (node) => (node?.kind === 'map' ? node.entries.size > 0 : node?.kind === 'list' ? node.items.length > 0
  : Boolean(scalar(node)));

// No value, "", only spaces and [] are empty.
export const blank = (node) => node.kind === 'empty' || (node.kind === 'value' && typeof node.value === 'string' && !node.value.trim())
  || (node.kind === 'list' && !node.items.length);

// How a node reads inside a sentence.
export function show(node) {
  if (!node || node.kind === 'empty') return 'nothing';
  if (node.kind === 'list') return `[${node.items.map(show).join(', ')}]`;
  if (node.kind === 'map') return `{${[...node.entries].map(([name, item]) => `${name}: ${show(item)}`).join(', ')}}`;
  return String(node.value);
}

// The items of a list. A thing of another kind has its own finding and gives none.
export const listed = (node) => (node?.kind === 'list' ? node.items : []);
// The names in a container: its entries when it can be read, none for the word `none`, and null when it cannot be
// read. A name is looked up only in a container that can be read, so that one fault gives one finding.
export const names = (node) => (node?.kind === 'map' ? node.entries : scalar(node) === 'none' ? EMPTY : null);
// True when the node is there and cannot be read as a map.
export const unreadable = (node) => Boolean(node) && node.kind !== 'map';

// The likely names for a wrong one, copied from the card check before V2. Only the sentence differs: it stands before
// the rest of a `fix`, and is empty when no name is near.
export function nearest(wrong, known) {
  const distance = (a, b) => {
    let row = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i += 1) {
      const next = [i];
      for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
      row = next;
    }
    return row[b.length];
  };
  const all = [...new Set(known)].map((name) => [distance(String(wrong), String(name)), name]).sort(([a], [b]) => a - b);
  const limit = Math.min(Math.max(2, Math.floor(String(wrong).length / 5)), (all[0]?.[0] ?? 0) + 1);
  const near = all.filter(([far]) => far <= limit).slice(0, 3).map(([, name]) => name);
  return near.length ? `Did you mean ${near.join(' or ')}? ` : '';
}
