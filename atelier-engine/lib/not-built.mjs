// The list of cards that are not built for a platform yet, token_catalog/cards-not-built.json.
import { notBuiltFile } from './catalog-files.mjs';
import { PLATFORMS, serves } from './catalog-platform.mjs';
import { candidateFiles, object, readCandidateJson, readTreeJson } from './git-candidate.mjs';

const filled = (value) => typeof value === 'string' && value.trim();

// The cards that are not built for a platform yet: "<card> on <platform>" -> the entry.
export function parseNotBuilt(data, label) {
  const valid = Array.isArray(data) && data.every((entry) => object(entry) &&
    Object.keys(entry).sort().join() === 'card,platform,reason' && filled(entry.card) && filled(entry.reason) &&
    ['desktop', 'mobile'].includes(entry.platform));
  const entries = new Map(valid ? data.map((entry) => [`${entry.card} on ${entry.platform}`, entry]) : []);
  if (!valid || entries.size !== data.length) {
    throw new Error(`${label}: expected a list of { "card", "platform", "reason" }, with platform desktop or mobile, ` +
      'and each card once for a platform');
  }
  return entries;
}

// The build may leave out a card only when this list names it. With no list at the base, this is the first one.
export function checkNotBuilt({ context, tree, atBase, cards }, errors) {
  if (!candidateFiles(context, notBuiltFile).length) return;
  const listed = parseNotBuilt(readCandidateJson(notBuiltFile, context), notBuiltFile);
  const before = atBase.has(notBuiltFile)
    ? parseNotBuilt(readTreeJson(notBuiltFile, tree, context), `${notBuiltFile} at base ${tree}`) : undefined;
  for (const [name, { card, platform }] of listed) {
    // A card with a wrong platform line has its own message; its place on this list is not the mistake.
    if (cards.has(card) && !PLATFORMS.includes(cards.get(card).platform)) continue;
    if (!cards.has(card) || !serves(cards.get(card).platform, platform)) {
      errors.push(`${notBuiltFile}: there is no card ${card} for ${platform}; remove it`);
    }
    if (before && !before.has(name)) errors.push(`${notBuiltFile}: ${name} was added; the list may only shrink`);
  }
}
