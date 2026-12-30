// The walker. It reads the YAML nodes as they are typed. Each node knows its kind, its line and its steps from the top.
// Names from a file are only ever looked up in a Map.
import { createRequire } from 'node:module';

import { parseYaml } from '../lib/recipe.mjs';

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

// How a node reads inside a sentence.
export function show(node) {
  if (!node || node.kind === 'empty') return 'nothing';
  if (node.kind === 'list') return `[${node.items.map(show).join(', ')}]`;
  if (node.kind === 'map') return `{${[...node.entries].map(([name, item]) => `${name}: ${show(item)}`).join(', ')}}`;
  return String(node.value);
}
