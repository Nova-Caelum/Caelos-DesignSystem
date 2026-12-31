// The design values that a card writes by hand. draft-check.mjs, typed-values.mjs and check-landing.mjs ask this.
import { isMap } from './card-parts.mjs';

// A person decides the design values. So a new card links each one, and writes only plain layout by hand.
// The whole, the half and nothing (100%, 100vh, 50%, 0) are plain layout, and so is -1 in front of a link.
const RAW = /(?<![\w.{-])(?!(?:0(?:px|ms|s|em|rem|deg|%)?|(?:50|100)%|100[dsl]?v[hw])(?![\w.%]))-?\d*\.?\d+(?:px|r?em|ms|s|deg|lh|ch|[dsl]?v[hw]|vmin|vmax|cq\w+|%)(?!\w)|[*/] *\d|#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|cubic-bezier)a?\(/i;
const BARE = new Set(['z-index', 'opacity', 'font-weight', 'line-height']);
// What the component is, an example, and the words on it.
const WORDS = ['examples', 'description', 'textContent'];
// Here a key is the name of a part or of a state, and a part can be called description.
const NAMES = ['fixed anatomy', 'fixed states', 'fixed rules'];
const wordsAt = (where) => (NAMES.includes(where.join(' ')) ? [] : WORDS);
export function* writtenByHand(node, where = []) {
  if (Array.isArray(node)) for (const item of node) yield* writtenByHand(item, where);
  else if (isMap(node)) {
    for (const [key, item] of Object.entries(node)) if (!wordsAt(where).includes(key)) yield* writtenByHand(item, [...where, key]);
  } else {
    const text = String(node).replace(/\{[^}]*\}/g, '{}');
    if (RAW.test(text) || (BARE.has(where.at(-1)) && /^-?\d/.test(text) && text !== '0')) yield `${where.join(' ')}: ${node}`;
  }
}
