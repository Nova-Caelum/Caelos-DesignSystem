// What the command and the landing check need from the recipes and is no finding: the cards, and the entries of
// allowed.yaml that they count. A card with a finding still counts as a card that is there.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ALLOWED, parseYaml } from '../lib/recipe-data.mjs';
import { get, scalar } from './document.mjs';
import { readFolder } from './folder.mjs';

// The entries of one list of allowed.yaml that have each of `lines`. An entry without them has its own finding.
const rows = (data, name, ...lines) => (Array.isArray(data?.[name]) ? data[name] : []).filter((row) => lines.every((line) => row?.[line]));

// { cards: id -> { platform }, owed, scopes: each entry one time, byHand: card -> its lines }
export function readFacts(folder) {
  const cards = new Map();
  const facts = { cards, owed: new Set(), scopes: new Set(), byHand: new Map() };
  const found = readFolder(folder, () => () => ({}));
  if (!found) return facts;
  for (const { kind, node } of found.documents) {
    const id = scalar(get(node, 'id'));
    if (kind === 'card' && typeof id === 'string' && !cards.has(id)) cards.set(id, { platform: scalar(get(node, 'platform')) ?? null });
  }
  const allowed = path.join(folder, ALLOWED);
  if (!lstatSync(allowed, { throwIfNoEntry: false })?.isFile()) return facts;
  const { data } = parseYaml(readFileSync(allowed, 'utf8'));
  for (const { card, link } of rows(data, 'owed', 'card', 'link', 'reason')) facts.owed.add(`${card} ${link}`);
  for (const { card, property, link } of rows(data, 'scopes', 'card', 'property', 'link', 'reason')) facts.scopes.add(`${card} ${property} ${link}`);
  for (const { card, line } of rows(data, 'written-by-hand', 'card', 'line', 'reason')) facts.byHand.set(card, [...(facts.byHand.get(card) ?? []), line]);
  return facts;
}
