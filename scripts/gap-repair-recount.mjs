#!/usr/bin/env node
// Recount a gap-repair run from a checkout's catalog and the job's records only.
// It never reads the run's own report. The sign-off list it checks is the one
// committed beside the catalog, and every count is recomputed from the tiers.
//
//   node scripts/gap-repair-recount.mjs --checkout <dir> --records <raw root>
//
// <raw root> holds semantic-scopes.json and semantic-predictions.json.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { declarationFor, serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { VALUE_KINDS } from '../atelier-engine/lib/openeasel-project.mjs';
import { K15_FILLS, LAYOUT_REASON, SIGNOFF_FILE, aliasOf, gapFacts, isDesign, isOwned, meta, readRecords, readTiers, resolveChain, tokenIndex } from './gap-repair.mjs';

// Daniel, 2026-12-15 (catalog_owned_gate_denominator_2026_12_15): at least 41 of
// the 58 design values are owned; layout records leave the denominator.
export const OWNED_REQUIRED = 41;
export const OWNED_DEFINITION = 'A design value is owned when the committed sign-off binds every ingredient of its screen value to a catalog token, ' +
  'the set of Tier 0 tokens those bindings resolve to in this checkout equals the set the records resolve to, and every link of each ' +
  'chain is canon, or a draft with gapFill reference (made from the screen\'s real value). A binding straight to a canon Tier 0 token ' +
  '(sys.* for colours) of the same value counts. Every role link is declared mobile or shared: a link whose platform is not ' +
  'declared is unknown, does not count, and is listed in unknown_platform with the declaration to add. ' +
  'Placeholders, nearest fits and listed-only gaps never count. owned_strict also leaves out a direct binding whose number the screen ' +
  'wrote as a literal (such as inset: 0) rather than read from a catalog variable.';

export function recount({ checkout, records }) {
  const tiers = readTiers(checkout);
  const tokens = tokenIndex(tiers);
  const facts = gapFacts(records, tiers);
  const file = path.join(checkout, SIGNOFF_FILE);
  const signoff = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { gaps: [], drafts: [] };
  const rows = new Map(signoff.gaps.map(row => [row.digest, row]));
  const proposed = [...new Set(signoff.drafts)];
  const ours = [...tokens].filter(([, t]) => meta(t.node).draftedBy === 'openeasel-gap-repair');
  const readBack = proposed.filter(p => tokens.has(p) && ['draft', 'placeholder'].includes(meta(tokens.get(p).node).lifecycle));

  const duplicates = ours.filter(([p, t]) => {
    const info = meta(t.node);
    if (info.lifecycle === 'placeholder') return false;
    if (t.tier === 0) {
      const family = p.split('.').slice(0, -1).join('.');
      return [...tokens].some(([q, u]) => q !== p && u.tier === 0 && q.split('.').slice(0, -1).join('.') === family &&
        u.node.$type === t.node.$type && JSON.stringify(u.node.$value) === JSON.stringify(t.node.$value));
    }
    const host = p.split('.').slice(0, 3).join('.');
    return [...tokens].some(([q, u]) => q !== p && q.startsWith(host + '.') && u.node.$type === t.node.$type &&
      meta(u.node).lifecycle !== 'placeholder' && aliasOf(u.node.$value) === aliasOf(t.node.$value) &&
      (u.platform === null || serves(u.platform, info.platform)));
  }).map(([p]) => p);

  const sets = new Map();
  for (const [p, t] of tokens) {
    const info = meta(t.node);
    if (info.lifecycle === 'placeholder' && info.placeholderSet) sets.set(info.placeholderSet, [...(sets.get(info.placeholderSet) ?? []), info.valueKind]);
  }
  const short = [...sets].filter(([, kinds]) => VALUE_KINDS.some(kind => !kinds.includes(kind))).map(([set]) => set);

  const excluded = facts.filter(fact => !isDesign(fact));
  const gaps = facts.filter(isDesign).map(fact => {
    const row = rows.get(fact.id);
    if (!row) return { occurrence: fact.occurrence, listed: false, owned: false };
    const derived = new Set(fact.ingredients.map(i => i.tier0));
    const bound = new Set(row.bindings.map(b => b.tier0));
    const sameValue = derived.size > 0 && !derived.has(null) && derived.size === bound.size && [...derived].every(t => bound.has(t));
    const owned = sameValue && isOwned(row, tokens);
    // Role links (above Tier 0) with no declared platform: refused, and listed.
    const unknown = [...new Set(row.bindings.flatMap(b => resolveChain(tokens, b.role).chain)
      .filter(p => tokens.get(p)?.tier > 0 && tokens.get(p).platform === null))];
    return { occurrence: fact.occurrence, part: row.part, property: fact.property, value: fact.value, valueKind: fact.valueKind,
      fill: row.fill, owned, strict: owned && !row.bindings.some(b => b.action === 'direct' && fact.ingredients.some(i => i.literal && i.tier0 === b.tier0)), proposedBy: row.proposedBy, bindings: row.bindings.map(({ use, role, tier0, action }) => ({ use, role, tier0, action })),
      ...(row.reason && { reason: row.reason }), ...(unknown.length && { unknown_platform: unknown }) };
  });
  const unknownLinks = [...new Set(gaps.flatMap(g => g.unknown_platform ?? []))].sort();
  const fills = {};
  for (const g of gaps) if (g.fill) fills[g.fill] = (fills[g.fill] ?? 0) + 1;
  return {
    records: facts.length,
    denominator: gaps.length,
    drafts_proposed: proposed.length,
    drafts_read_back: readBack.length,
    drafts_not_listed: ours.filter(([p]) => !proposed.includes(p)).length,
    gaps_not_listed_at_signoff: facts.filter(fact => !rows.has(fact.id)).length,
    duplicate_tokens: duplicates.length,
    entries_not_marked: proposed.filter(p => tokens.has(p) && !['draft', 'placeholder'].includes(meta(tokens.get(p).node).lifecycle)).length,
    placeholder_sets: sets.size,
    placeholder_sets_missing_a_kind: short.length,
    owned: gaps.filter(g => g.owned).length,
    owned_strict: gaps.filter(g => g.strict).length,
    owned_required: OWNED_REQUIRED,
    fills_outside_k15: gaps.filter(g => !K15_FILLS.includes(g.fill)).length,
    unknown_platform_links: unknownLinks.length,
    owned_definition: OWNED_DEFINITION,
    fills,
    flags: (signoff.flags ?? []).map(f => f.flag),
    duplicates,
    unknown_platform: unknownLinks.map(path => ({ path, declare: declarationFor(path) })),
    excluded_layout: excluded.map(({ occurrence, property, value }) => ({ occurrence, property, value, reason: LAYOUT_REASON })),
    gaps,
  };
}

function arg(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1 || !argv[at + 1]) throw new Error(`missing ${name}`);
  return argv[at + 1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const result = recount({ checkout: path.resolve(arg(argv, '--checkout')), records: readRecords(path.resolve(arg(argv, '--records'))) });
  console.log(JSON.stringify(result, null, 2));
}
