#!/usr/bin/env node
// Gap repair: turn each catalog gap of a job into a checked catalog draft.
//
// For every gap: (a) the guide proposes the owner and role; (b) a gap with no
// reference value gets a marked six-kind placeholder set; (c) the writer's checks
// run (schema, duplicate, tier, installed state); (d) the drafts are written to
// token_catalog/; (e) they are read back. The run never stops on a gap: a gap
// that cannot be drafted is listed at sign-off with its reason. The engine never
// invents a value: a draft carries the screen's own number, or it is a placeholder.
//
// Every design value ends in one K15 fill (Daniel, 2026-12-15): a reuse or direct
// reference to canon, a draft from the screen's real value, the nearest existing
// entry flagged as a loose fit, or a marked placeholder. Anything else makes the
// run incomplete. Layout keywords leave the count; the generator's templates own them.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenName } from '../atelier-engine/lib/openeasel-lint.mjs';
import { platformOf, serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { VALUE_KINDS, draftRepairs, readRepairs } from '../atelier-engine/lib/openeasel-project.mjs';
import { GUIDE_MODEL, createLiveGuide } from '../atelier-engine/adapters/guide-pydantic.mjs';
import { K15_FILLS, LAYOUT_FILL, endsInK15 } from '../atelier-engine/lib/gap-fills.mjs';
// The gate config require()s style-dictionary, which openeasel-lint loads with
// import(). Loading it only after the static imports settle keeps Node 24 from
// requiring a module that is still loading.
const { DEFAULT_DIMENSIONS } = await import('./design-system-enforcer-gate/lib/config.mjs');

export const SIGNOFF_FILE = 'token_catalog/gap-repair.signoff.json';
export const SPEND_CAP_USD = 5;
const CHECK_ROUNDS = 4;
const TIER0_DECISION = 'Pending sign-off: drafted by gap repair from the screen value (CLS-192); not approved';
// Where each use may be drafted in the real catalog. Spacing and motion have no
// tier 1 entry that can take children without a kind ruling, so their values
// reference the Tier 0 token straight.
export const CATALOG_HOSTS = Object.freeze({
  colour: 'primitives.shared.surface', ink: 'primitives.shared.typography', icon: 'primitives.shared.icon',
  size: 'primitives.shared.surface', radius: 'primitives.shared.surface', shadow: 'primitives.shared.surface',
  type: 'primitives.shared.typography', spacing: null, motion: null,
});
const OWNED_FILLS = new Set(['canon', 'reference']);
export { K15_FILLS, LAYOUT_FILL };
export const LAYOUT_REASON = 'structural; owned by the generator\'s templates; listed at sign-off';
// A design value is a record in one of the six value kinds with a number in it.
export const isDesign = fact => Boolean(fact.valueKind && fact.ingredients.length);
// The type-scale roles a mobile value is drafted into, named by the screen's job.
const SCALE_OF = { 'font-size': 'size', 'line-height': 'line', 'font-weight': 'weight' };
const sha = text => createHash('sha256').update(text).digest('hex');
const kebab = text => String(text).replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
export const meta = node => node?.$extensions?.['app.caelos'] ?? {};
export const aliasOf = value => typeof value === 'string' && /^\{([\w-]+(?:\.[\w-]+)*)\}$/.exec(value)?.[1];

export function readTiers(checkout) {
  const dir = path.join(checkout, 'token_catalog');
  return Object.fromEntries(readdirSync(dir).filter(f => /^0[0-5]-[\w.-]+\.tokens\.json$/.test(f)).sort()
    .map(f => [f, JSON.parse(readFileSync(path.join(dir, f), 'utf8'))]));
}

// Every token in the tiers, by path, with its tier, node and platform. Records are
// dark mode, so the light theme file is left out.
export function tokenIndex(tiers, mode = 'dark') {
  const tokens = new Map();
  const roots = Object.entries(tiers).filter(([file]) => {
    const theme = /^00-semantic\.([\w-]+)\.tokens\.json$/.exec(file)?.[1];
    return !theme || theme === mode;
  });
  const trees = roots.map(([, value]) => value);
  const walk = (node, segments, tier) => {
    if (Object.hasOwn(node, '$value')) {
      return tokens.set(segments.join('.'), { tier, node, platform: platformOf(trees, segments) });
    }
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith('$') && child && typeof child === 'object') walk(child, [...segments, key], tier);
    }
  };
  for (const [file, value] of roots) walk(value, [], Number(file.slice(0, 2)));
  return tokens;
}

// Follow aliases to the Tier 0 token that holds the number. A theme role (sys.*)
// counts as Tier 0 (Daniel, 2026-12-09), so the chain stops there.
export function resolveChain(tokens, start) {
  const chain = [];
  for (let at = start; at && !chain.includes(at);) {
    const token = tokens.get(at);
    if (!token) return { chain, error: `missing ${at}` };
    chain.push(at);
    if (token.tier === 0 && at.startsWith('sys.')) return { chain, tier0: at };
    const next = aliasOf(token.node.$value);
    if (!next) return token.tier === 0 ? { chain, tier0: at } : { chain, error: `raw value above Tier 0 at ${at}` };
    at = next;
  }
  return { chain, error: 'alias cycle' };
}

const dimensionOf = property => Object.entries(DEFAULT_DIMENSIONS)
  .find(([, dimension]) => Object.hasOwn(dimension.properties, property))?.[0] ?? null;
const SIX = { colour: 'colour', opacity: 'colour', spacing: 'spacing', size: 'spacing', radius: 'radius', typography: 'type', shadow: 'shadow', motion: 'motion' };
const FAMILY = { spacing: 'base.space', size: 'base.size', radius: 'base.radius', opacity: 'base.opacity',
  'font-size': 'base.type.size', 'line-height': 'base.type.line', 'border-width': 'base.border', duration: 'base.motion.duration' };

function splitTop(text) {
  const parts = [];
  let depth = 0, current = '';
  for (const char of text.trim()) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (!depth && /[\s,]/.test(char)) { if (current) parts.push(current); current = ''; continue; }
    current += char;
  }
  if (current) parts.push(current);
  return parts;
}

// The atoms of a declaration value: catalog paths, literals, alphas, expressions.
function atomsOf(text, context, seen = new Set()) {
  const out = [];
  for (const part of splitTop(text)) {
    const variable = /^var\(\s*(--[\w-]+)\s*\)$/.exec(part)?.[1];
    if (variable) {
      if (context.vars.has(variable)) out.push({ kind: 'path', path: context.vars.get(variable) });
      else if (context.aliases.has(variable) && !seen.has(variable)) out.push(...atomsOf(context.aliases.get(variable), context, new Set([...seen, variable])));
      else out.push({ kind: 'unknown', name: variable });
      continue;
    }
    const mix = /^color-mix\(\s*in srgb\s*,\s*(.+?)\s+(\d+(?:\.\d+)?)%\s*,\s*transparent\s*\)$/.exec(part);
    if (mix) { out.push(...atomsOf(mix[1], context, seen), { kind: 'alpha', number: Number(mix[2]) / 100 }); continue; }
    const literal = /^(-?\d*\.?\d+)(px|ms|dvh|em|rem)?$/.exec(part);
    if (literal) { out.push({ kind: 'literal', number: Number(literal[1]), unit: literal[2] ?? '' }); continue; }
    // An expression keeps the catalog entries it is built from: its nearest entries.
    const refs = () => [...part.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)]
      .flatMap(([, name]) => atomsOf(`var(${name})`, context, seen)).filter(a => a.kind === 'path').map(a => a.path);
    out.push(/\(/.test(part) ? { kind: 'expr', text: part, refs: refs() } : /^#/.test(part) ? { kind: 'expr', text: part, refs: [] } : { kind: 'keyword', text: part });
  }
  return out;
}

function findRaw(tokens, family, type, value) {
  for (const [p, t] of tokens) {
    if (t.tier === 0 && p.startsWith(family + '.') && p.split('.').length === family.split('.').length + 1 &&
        t.node.$type === type && JSON.stringify(t.node.$value) === JSON.stringify(value)) return p;
  }
}
const rawName = (family, number, unit) => family === 'base.opacity' ? `fraction-${String(number).replace('.', '-')}` :
  `${unit === 'ms' ? 'ms' : 'px'}-${String(number).replace('.', '-')}`;

// One ingredient per number the value is built from, named by its use.
function ingredientsOf(gap, atoms, tokens) {
  const out = [];
  const { property, dimension } = gap;
  const shadowSlots = ['offset-x', 'offset-y', 'blur', 'spread'];
  let lengths = 0;
  for (let atom of atoms) {
    let use, family, type = 'dimension', value;
    const literal = atom.kind === 'literal' ? { literal: true } : {};
    if (atom.kind === 'path') {
      const resolved = resolveChain(tokens, atom.path);
      const token = tokens.get(resolved.tier0 ?? atom.path);
      type = token?.node.$type;
      // A number is matched through the property it sits in: a size token used
      // as a radius is a radius value, held in the radius family.
      const expected = dimension === 'typography' ? FAMILY[property] : ['spacing', 'size', 'radius'].includes(dimension) ? FAMILY[dimension] : null;
      const number = token?.node.$value;
      const coerce = expected && type === 'dimension' && resolved.tier0 && !resolved.tier0.startsWith(expected + '.') && number?.unit === 'px';
      if (!coerce) {
        use = type === 'color' ? 'colour' : type === 'duration' ? 'duration' : type === 'cubicBezier' ? 'easing' :
          dimension === 'shadow' ? shadowSlots[lengths++] ?? 'length' : property.startsWith('border') && type === 'dimension' && !/radius/.test(property) ? 'border-width' : property;
        out.push({ use, type, tier0: resolved.tier0 ?? null, via: resolved.chain.length > 1 && tokens.get(atom.path)?.tier > 0 ? atom.path : null, error: resolved.error });
        continue;
      }
      atom = { kind: 'literal', number: number.value, unit: 'px' };
    }
    if (atom.kind === 'alpha') { use = 'alpha'; family = 'base.opacity'; type = 'number'; value = atom.number; }
    else if (atom.kind === 'literal') {
      if (!['px', 'ms', ''].includes(atom.unit) || (atom.unit === '' && atom.number !== 0 && dimension !== 'opacity')) {
        out.push({ use: property, unexpressible: `${atom.number}${atom.unit}`, near: [],
          ...(atom.unit === 'dvh' && { proportion: atom.number / 100 }) }); continue;
      }
      use = dimension === 'shadow' ? shadowSlots[lengths++] ?? 'length' : property;
      family = atom.unit === 'ms' ? FAMILY.duration : dimension === 'shadow' ? (use === 'blur' ? 'base.size' : 'base.space') :
        dimension === 'typography' ? FAMILY[property] : dimension === 'opacity' ? FAMILY.opacity : FAMILY[dimension];
      if (!family) { out.push({ use, unexpressible: `${atom.number}${atom.unit}`, near: [] }); continue; }
      type = atom.unit === 'ms' ? 'duration' : family === 'base.opacity' ? 'number' : 'dimension';
      value = type === 'number' ? atom.number : { value: atom.number, unit: atom.unit || 'px' };
    } else if (atom.kind === 'unknown') { out.push({ use: property, unknown: atom.name }); continue; }
    else if (atom.kind === 'expr') {
      out.push({ use: property, unexpressible: atom.text, near: atom.refs.map(p => resolveChain(tokens, p).tier0).filter(Boolean) }); continue;
    }
    else continue;
    const tier0 = findRaw(tokens, family, type, value);
    out.push({ use, type, tier0: tier0 ?? null, newTier0: tier0 ? null : { path: `${family}.${rawName(family, atom.number, atom.unit)}`, type, value, family }, ...literal });
  }
  const seen = new Set();
  return out.filter(i => { const key = JSON.stringify([i.use, i.tier0, i.newTier0?.path, i.unknown, i.unexpressible]); return !seen.has(key) && seen.add(key); });
}

// Facts for every unique occurrence in the job's records. Pure; the recount reuses it.
export function gapFacts({ scopes, predictions }, tiers) {
  const tokens = tokenIndex(tiers);
  const declarations = new Map();
  const aliases = new Map();
  for (const scope of scopes.scopes) for (const d of scope.frame.declarations) {
    declarations.set(d.occurrence, d);
    if (d.property.startsWith('--')) aliases.set(d.property, d.value);
  }
  const results = [];
  const seen = new Set();
  for (const report of predictions) for (const result of report.results) {
    for (const a of [...(result.assignment?.aliases ?? []), ...(result.aliases ?? [])]) if (!aliases.has(a.name)) aliases.set(a.name, a.value);
    if (!seen.has(result.occurrence)) { seen.add(result.occurrence); results.push(result); }
  }
  const vars = new Map([...tokens.keys()].map(p => [tokenName(p.split('.')), p]));
  return results.map(result => {
    const d = declarations.get(result.occurrence);
    const a = result.assignment;
    const property = d.property;
    const atoms = atomsOf(d.value, { vars, aliases });
    let dimension = property.startsWith('--') ? null : dimensionOf(property);
    if (property.startsWith('--')) {
      const kinds = atoms.map(x => x.kind === 'path' ? tokens.get(resolveChain(tokens, x.path).tier0 ?? x.path)?.node.$type : x.kind);
      dimension = kinds.includes('color') && atoms.filter(x => x.kind === 'path' || x.kind === 'literal').length >= 3 ? 'shadow' :
        kinds.includes('color') ? 'colour' : kinds.some(k => k === 'duration' || k === 'cubicBezier') ? 'motion' : null;
    }
    // The screen names a type-scale job through its own alias: --app-type-label is label.
    const alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(d.value)?.[1];
    const job = alias && !vars.has(alias) ? /-(?:type|line)-([a-z][\w-]*)$/.exec(alias)?.[1] ?? null : null;
    const gap = { id: sha(result.occurrence), occurrence: result.occurrence, component: a?.component ?? null, part: a?.target ?? null,
      role: a?.role ?? null, property, value: d.value, dimension, valueKind: SIX[dimension] ?? null, job };
    gap.ingredients = gap.valueKind ? ingredientsOf(gap, atoms, tokens) : [];
    return gap;
  });
}

// The host a gap's ingredient is drafted under, given the catalog's host table.
function hostFor(gap, ingredient, hosts) {
  if (ingredient.type === 'color' && ['color', 'stroke', 'fill'].includes(gap.property)) {
    return /icon|svg|check|mark|glyph/i.test(gap.part ?? '') ? hosts.icon ?? null : hosts.ink ?? hosts.type ?? null;
  }
  if (gap.dimension === 'size') return /icon|svg|check|mark|glyph/i.test(gap.part ?? '') ? hosts.icon ?? null : hosts.size ?? null;
  return hosts[gap.dimension === 'opacity' ? 'colour' : gap.valueKind] ?? null;
}

function candidatesFor(tokens, host, ingredient) {
  if (!host || !ingredient.tier0) return [];
  return [...tokens].filter(([p, t]) => p.startsWith(host + '.') && t.node.$type === ingredient.type &&
    aliasOf(t.node.$value) === ingredient.tier0 && serves(t.platform, 'mobile')).map(([p]) => p);
}

const numeric = value => typeof value === 'number' ? value : typeof value?.value === 'number' ? value.value : NaN;
const numberAt = (tokens, p) => numeric(tokens.get(resolveChain(tokens, p).tier0 ?? p)?.node.$value);
const nodeIn = (tiers, p) => Object.values(tiers).map(file => p.split('.').reduce((o, k) => o?.[k], file)).find(Boolean);

// The closest existing Tier 0 entry to a number in one family, never a draft:
// what a value binds to, flagged as a loose fit, when no draft can hold it.
function nearestRaw(tokens, family, type, number) {
  let best = null;
  for (const [p, t] of tokens) {
    if (t.tier !== 0 || !p.startsWith(family + '.') || p.split('.').length !== family.split('.').length + 1) continue;
    const value = numeric(t.node.$value);
    if (t.node.$type !== type || meta(t.node).gapFill || !Number.isFinite(value)) continue;
    if (!best || Math.abs(value - number) < Math.abs(best.value - number)) best = { path: p, value };
  }
  return best;
}

// A value no single token can hold binds to the entries it is built from; a bare
// viewport share binds to the nearest proportion. Null when neither exists.
function nearestEntries(gap, tokens) {
  const bindings = [];
  const add = (use, p) => { if (!bindings.some(b => b.role === p)) bindings.push({ use, role: p, tier0: p, action: 'nearest' }); };
  for (const i of gap.ingredients) {
    if (i.unknown) return null;
    if (i.tier0) add(i.use, i.tier0);
    else if (i.newTier0) {
      const near = nearestRaw(tokens, i.newTier0.family, i.type, numeric(i.newTier0.value));
      if (!near) return null;
      add(i.use, near.path);
    } else if (i.near.length) i.near.forEach(p => add(i.use, p));
    else if (i.proportion !== undefined) {
      const near = nearestRaw(tokens, 'base.ratio', 'number', i.proportion);
      if (!near) return null;
      add(i.use, near.path);
    } else return null;
  }
  return bindings.length ? bindings : null;
}

// A screen shadow is the elevation layer shadow's job (one shadow per layer,
// Daniel 2026-12-09). The layer whose wide part is closest in offset and blur is
// its nearest entry; it is flagged, since the layer shadows are two parts each.
function nearestLayerShadow(gap, tokens, tiers, hosts) {
  const layers = Object.values(meta(hosts.shadow && nodeIn(tiers, hosts.shadow)).layerShadow ?? {}).filter(Boolean);
  const screen = use => { const i = gap.ingredients.find(x => x.use === use); return i && (i.tier0 ? numberAt(tokens, i.tier0) : numeric(i.newTier0?.value)); };
  const [offset, blur, alpha] = ['offset-y', 'blur', 'alpha'].map(screen);
  let best = null;
  for (const layer of layers) {
    const [o, b, a] = ['wide-offset-y', 'wide-blur', 'wide-opacity'].map(part => numberAt(tokens, `${layer}.${part}`));
    const distance = Math.abs(offset - o) + Math.abs(blur - b);
    if (Number.isFinite(distance) && (!best || distance < best.distance)) best = { layer, o, b, a, distance };
  }
  if (!best) return null;
  return { fill: 'nearest', bindings: [{ use: 'shadow', role: best.layer, tier0: null, host: hosts.shadow, action: 'nearest' }],
    reason: `a shadow is the elevation layer's job (one shadow per layer, 2026-12-09); nearest is ${best.layer} ` +
      `(wide part ${best.o}px offset, ${best.b}px blur, alpha ${best.a}; the screen has ${offset}px, ${blur}px, alpha ${alpha}), ` +
      'flagged as a loose fit: the layer shadow has a wide and a close part and is provisional. Daniel decides' };
}

// What the guide sees: the gaps of one part, their numbers and the reuse options.
function guideView(gap, tokens, hosts) {
  return { gap: gap.id.slice(0, 12), component: gap.component, part: gap.part, property: gap.property, value: gap.value,
    valueKind: gap.valueKind, ingredients: gap.ingredients.map((i, index) => ({ index, use: i.use, type: i.type,
      tier0: i.tier0 ?? i.newTier0?.path ?? null, host: hostFor(gap, i, hosts), reuse: candidatesFor(tokens, hostFor(gap, i, hosts), i) })) };
}

export const GUIDE_INSTRUCTIONS = [
  'You are the gap-repair guide for a design-system token catalog. Each gap is one CSS declaration on a mobile screen.',
  'For each gap return: gap (the id given), owner (the catalog entry you believe owns this part, e.g. overlays.shared.Sheet), part (the element part), and one binding per ingredient index.',
  'A binding either reuses one path listed in that ingredient\'s reuse list (only when it is the same job), or names a new role slug: lowercase kebab-case, at most four words, naming the job, e.g. "row-divider-alpha".',
  'Never invent numbers. Never name a path that is not in a reuse list. Answer every gap you are given.',
].join(' ');

const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){0,5}$/;

export async function runGapRepair({ checkout, records, hosts = CATALOG_HOSTS, guide = null, out, now = new Date().toISOString(),
  cap = SPEND_CAP_USD, write = true, installCheck = null, draftedBy = 'openeasel-gap-repair' }) {
  mkdirSync(out, { recursive: true });
  const tiers = readTiers(checkout);
  const tokens = tokenIndex(tiers);
  const gaps = gapFacts(records, tiers);
  const flags = [];
  const flag = (name, detail) => {
    const entry = { flag: name, model: GUIDE_MODEL, detail, at: now };
    flags.push(entry);
    writeFileSync(path.join(out, 'GUIDE_FLAG.json'), JSON.stringify(flags.length === 1 ? entry : { ...entry, all: flags }, null, 2) + '\n');
  };
  // (a) The guide proposes owner and role, one call per part. A failure flags
  // the run and the remaining gaps take the engine's own names.
  const proposals = new Map();
  let spend = 0, calls = 0, guideDown = !guide;
  if (!guide) flag('guide-unavailable', 'no guide was configured for this run');
  const byPart = new Map();
  for (const gap of gaps.filter(g => g.valueKind && g.ingredients.length)) byPart.set(gap.part ?? '(none)', [...(byPart.get(gap.part ?? '(none)') ?? []), gap]);
  for (const [part, batch] of byPart) {
    if (guideDown) break;
    if (spend > cap) { flag('spend-cap', `cumulative guide spend ${spend.toFixed(4)} USD passed ${cap} USD; guide stopped`); break; }
    const view = batch.map(g => guideView(g, tokens, hosts));
    const started = Date.now();
    try {
      const reply = await guide.propose(view, { instructions: GUIDE_INSTRUCTIONS });
      calls++;
      spend += Number(reply.usage?.cost_usd ?? 0);
      appendFileSync(path.join(out, 'guide-calls.jsonl'), JSON.stringify({ part, gaps: batch.length, ms: Date.now() - started, usage: reply.usage, spend }) + '\n');
      for (const p of reply.proposals ?? []) {
        const gap = batch.find(g => g.id.startsWith(p.gap) && String(p.gap).length >= 12);
        if (gap) proposals.set(gap.id, p);
      }
    } catch (error) {
      appendFileSync(path.join(out, 'guide-calls.jsonl'), JSON.stringify({ part, gaps: batch.length, ms: Date.now() - started, error: error.guideCause ?? 'guide failed' }) + '\n');
      flag('guide-unavailable', error.guideCause ?? 'guide failed');
      guideDown = true;
    }
  }
  if (spend > cap && !flags.some(f => f.flag === 'spend-cap')) flag('spend-cap', `cumulative guide spend ${spend.toFixed(4)} USD passed ${cap} USD`);

  // (b) Bind every ingredient: reuse, a reference draft, or a placeholder set.
  const drafts = new Map();
  const roleFor = new Map(); // host|tier0|type -> role path, so one value for one use gets one token
  const record = (valueKind, gap, extra) => ({ lifecycle: 'draft', status: 'draft', gapFill: 'reference', platform: 'mobile', valueKind,
    draftedBy, draftedAt: now, gaps: [gap.id], ...extra });
  const addDraft = (draftPath, token, rec) => {
    const existing = drafts.get(draftPath);
    if (existing) { if (!existing.record.gaps.includes(rec.gaps[0])) existing.record.gaps.push(rec.gaps[0]); return; }
    drafts.set(draftPath, { id: draftPath, path: draftPath, token, record: rec });
  };
  // A value with no assignment is named after the component its own file holds.
  const fileOf = gap => gap.occurrence.split(':').slice(0, 2).join(':');
  const componentOfFile = new Map(gaps.filter(g => g.component).map(g => [fileOf(g), g.component]));
  const signoff = gaps.map(gap => {
    const proposal = proposals.get(gap.id);
    // A screen custom property with no assigned part is named after itself.
    const ownName = gap.property.startsWith('--') ? gap.property.replace(/^--[a-z0-9]+-/, '') : null;
    const row = { occurrence: gap.occurrence, digest: gap.id, component: gap.component, part: gap.part ?? proposal?.part ?? ownName,
      property: gap.property, value: gap.value, valueKind: gap.valueKind, proposedBy: proposal ? GUIDE_MODEL : 'engine-fallback',
      owner: proposal?.owner ?? null, bindings: [] };
    if (!isDesign(gap)) return { ...row, proposedBy: 'engine', fill: LAYOUT_FILL, reason: LAYOUT_REASON };
    const group = kebab(gap.component ?? componentOfFile.get(fileOf(gap)) ?? 'job');
    // No reference value: a complete, marked placeholder set for this part,
    // built only from numbers the catalog holds.
    const placeholder = why => {
      if (!row.part) return { ...row, fill: 'unassigned', reason: `${why}; no owner was identified for a placeholder set` };
      const set = `${group}-${kebab(row.part)}`;
      const members = placeholderSet(tokens, hosts, set);
      if (!members) return { ...row, fill: 'placeholder-refused', reason: `${why}; no legal home holds all six kinds of a placeholder set` };
      for (const m of members) addDraft(m.path, m.token, { ...record(m.valueKind, gap), lifecycle: 'placeholder', gapFill: 'placeholder', placeholderSet: set });
      return { ...row, fill: 'placeholder', placeholderSet: set, reason: why, bindings: members.map(m => ({ use: m.valueKind, role: m.path, action: 'placeholder' })) };
    };
    if (gap.valueKind === 'shadow') {
      const shadow = nearestLayerShadow(gap, tokens, tiers, hosts);
      if (shadow) return { ...row, proposedBy: 'engine', ...shadow };
    }
    const odd = gap.ingredients.find(i => i.unexpressible);
    if (odd) {
      const near = nearestEntries(gap, tokens);
      const why = `${odd.unexpressible} is not one DTCG value`;
      if (!near) return placeholder(why);
      return { ...row, proposedBy: 'engine', fill: 'nearest', bindings: near,
        reason: `${why}; bound to the nearest entries (${near.map(b => b.role).join(', ')}), flagged as a loose fit. Daniel decides its token (K16)` };
    }
    if (gap.ingredients.some(i => i.unknown)) return placeholder('the screen value reads no catalog entry');
    if (!row.part) return { ...row, fill: 'unassigned', reason: 'no owner was identified for this value' };
    const bindings = [];
    for (const [index, ingredient] of gap.ingredients.entries()) {
      const host = hostFor(gap, ingredient, hosts);
      const tier0 = ingredient.tier0 ?? ingredient.newTier0.path;
      const binding = { use: ingredient.use, tier0, host };
      if (ingredient.newTier0) addDraft(ingredient.newTier0.path, { $type: ingredient.type, $value: ingredient.newTier0.value },
        record(gap.valueKind, gap, { family: ingredient.newTier0.family, figmaName: ingredient.newTier0.path.slice(5).replaceAll('.', '/'),
          formerPaths: [], decision: TIER0_DECISION }));
      // No tier 1 entry holds this job (spacing, motion): reference the Tier 0
      // token straight, as catalog_paint_2026-12-12 allows for unowned jobs.
      // Colours reference a theme role (sys.*) only.
      if (!host) {
        bindings.push(ingredient.type !== 'color' || tier0.startsWith('sys.') ? { ...binding, role: tier0, action: 'direct' } : { ...binding, action: 'no-home' });
        continue;
      }
      const offered = proposal?.bindings?.find(b => b.ingredient === index);
      const reuse = candidatesFor(tokens, host, ingredient);
      const key = `${host}|${tier0}|${ingredient.type}`;
      if (offered?.reuse && reuse.includes(offered.reuse)) { bindings.push({ ...binding, role: offered.reuse, action: 'reuse' }); continue; }
      if (reuse.length) { bindings.push({ ...binding, role: reuse[0], action: 'reuse' }); continue; }
      if (!roleFor.has(key)) {
        // A mobile type-scale value is drafted into its scale under a mobile name
        // the engine gives it, so a re-run names it the same way.
        const scale = host === hosts.type && SCALE_OF[gap.property];
        const name = scale ? `mobile-${kebab(gap.job ?? row.part)}` : offered?.role && slug.test(offered.role) ? offered.role :
          `${kebab(row.part)}-${kebab(ingredient.use)}`;
        const base = `${host}.${scale || group}.${name}`;
        let rolePath = base;
        for (let n = 2; drafts.has(rolePath) || tokens.has(rolePath); n++) rolePath = `${base}-${n}`;
        roleFor.set(key, rolePath);
        addDraft(rolePath, { $type: ingredient.type, $value: `{${tier0}}` },
          record(gap.valueKind, gap, { part: row.part, property: gap.property, owner: proposal?.owner ?? gap.component }));
      } else addDraft(roleFor.get(key), null, record(gap.valueKind, gap));
      bindings.push({ ...binding, role: roleFor.get(key), action: 'draft' });
    }
    const homeless = bindings.filter(b => b.action === 'no-home');
    return { ...row, bindings, fill: homeless.length ? 'no-home' : 'pending',
      ...(homeless.length && { reason: `no tier 1 entry can hold ${gap.valueKind} and a colour references sys.* only` }) };
  });

  // (c, d, e) Check, write and read back every draft at once. After a write the
  // repository's own checks have the last word: a draft they name is withdrawn,
  // with any Tier 0 draft it leaves without a role, and its gap lists their reason.
  const originals = write ? Object.fromEntries(Object.keys(tiers).map(file => [file, readFileSync(path.join(checkout, 'token_catalog', file), 'utf8')])) : {};
  const vetoes = new Map();
  let settled, installed = null;
  for (let round = 1; ; round++) {
    settled = settle(tiers, drafts, vetoes, signoff);
    const unfilled = settled.rows.filter(r => !endsInK15(r.fill)).length;
    const k15 = unfilled ? [{ flag: 'k15-unfilled', detail: `${unfilled} design value${unfilled === 1 ? ' has' : 's have'} no draft, nearest entry or placeholder`, at: now }] : [];
    const result = {
      status: unfilled ? 'incomplete' : 'complete', model: GUIDE_MODEL, at: now, guide: { calls, spendUsd: Number(spend.toFixed(6)), capUsd: cap, down: guideDown },
      drafts: { planned: drafts.size, proposed: settled.written.length, readBack: settled.landed.size, refused: settled.refused },
      signoff: { at: now, model: GUIDE_MODEL, flags: [...flags, ...k15], gaps: settled.rows, drafts: settled.written.map(w => w.path).sort(), refused: settled.refused },
    };
    if (write) {
      for (const [file, value] of Object.entries(settled.next)) {
        const text = JSON.stringify(value) === JSON.stringify(tiers[file]) ? originals[file] : JSON.stringify(value, null, 2) + '\n';
        const target = path.join(checkout, 'token_catalog', file);
        if (readFileSync(target, 'utf8') !== text) writeFileSync(target, text);
      }
      writeFileSync(path.join(checkout, SIGNOFF_FILE), JSON.stringify(result.signoff, null, 2) + '\n');
    }
    if (write && installCheck) {
      const verdict = installCheck(checkout, result.signoff.drafts);
      installed = { ok: verdict.ok, failures: verdict.failures, rounds: round };
      const fresh = [...verdict.vetoes].filter(([p]) => drafts.has(p) && !vetoes.has(p));
      if (fresh.length && round < CHECK_ROUNDS) { for (const [p, reason] of fresh) vetoes.set(p, reason); continue; }
    }
    result.installed = installed;
    writeFileSync(path.join(out, 'run.json'), JSON.stringify(result, null, 2) + '\n');
    return result;
  }
}

// Write the drafts that are not withdrawn, read them back and settle each gap's
// fill. A Tier 0 draft stays only while a landed role uses it.
function settle(tiers, drafts, vetoes, rows) {
  const withdrawn = new Map(vetoes);
  for (;;) {
    const { tiers: next, written, refused } = draftRepairs(tiers, [...drafts.values()].filter(d => !withdrawn.has(d.path)));
    const landedRoles = new Set(written.filter(w => !w.path.startsWith('base.')).map(w => w.path));
    const used = new Set([...[...drafts.values()].filter(d => landedRoles.has(d.path)).map(d => aliasOf(d.token.$value)),
      ...rows.flatMap(r => r.bindings.filter(b => b.action === 'direct').map(b => b.tier0))]);
    const orphans = written.filter(w => w.path.startsWith('base.') && !used.has(w.path));
    if (orphans.length) { for (const o of orphans) withdrawn.set(o.path, 'withdrawn: no role that uses this value landed'); continue; }
    const back = readRepairs(next, written);
    const landed = new Set(back.filter(b => b.readBack).map(b => b.path));
    const nextTokens = tokenIndex(next);
    const allRefused = [...refused, ...[...withdrawn].map(([p, reason]) => ({ id: p, path: p, reason }))];
    const reasonFor = paths => allRefused.find(r => paths.includes(r.path))?.reason;
    const settledRows = rows.map(original => {
      const row = { ...original };
      if (row.fill === 'placeholder' && !row.bindings.every(b => landed.has(b.role))) {
        Object.assign(row, { fill: 'placeholder-refused', reason: reasonFor(row.bindings.map(b => b.role)) });
      } else if (row.fill === 'pending') {
        const failed = row.bindings.filter(b => !nextTokens.has(b.role) || !nextTokens.has(b.tier0));
        if (failed.length) {
          // The draft is refused: the value binds to the nearest existing entry, flagged.
          const why = reasonFor(failed.flatMap(b => [b.role, b.tier0])) ?? `missing ${failed[0].role}`;
          const near = failed.map(b => {
            if (nextTokens.has(b.tier0) && !meta(nextTokens.get(b.tier0).node).gapFill) return { path: b.tier0, value: numberAt(nextTokens, b.tier0) };
            const raw = drafts.get(b.tier0);
            return raw && nearestRaw(nextTokens, raw.record.family, raw.token.$type, numeric(raw.token.$value));
          });
          if (near.every(Boolean)) {
            const bindings = row.bindings.map(b => failed.includes(b) ? { ...b, role: near[failed.indexOf(b)].path, tier0: near[failed.indexOf(b)].path, action: 'nearest' } : b);
            Object.assign(row, { fill: 'nearest', bindings, reason: `${why}; bound to the nearest existing entry (${near.map(n => n.path).join(', ')}), flagged as a loose fit. Daniel decides` });
          } else Object.assign(row, { fill: 'refused', reason: why });
        } else row.fill = row.bindings.every(b => ['reuse', 'direct'].includes(b.action) && ownedChain(nextTokens, b.role, b.tier0, false)) ? 'canon' : 'reference';
      }
      row.owned = isOwned(row, nextTokens);
      return row;
    });
    return { next, written, refused: allRefused, landed, rows: settledRows };
  }
}

// The repository's build checks need no credential, so they never get one: every
// variable whose name holds KEY, TOKEN, SECRET, PASSWORD, AUTH or BEARER is
// removed before the repository's own scripts run.
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSWORD|AUTH|BEARER/i;
export const cleanEnvironment = (env = process.env) =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !CREDENTIAL_NAME.test(name)));

// The repository's own checks on a written catalog: the generated stylesheet
// carries every draft, the recipe check passes, the viewer builds. A draft the
// recipe or viewer check names comes back as a veto with that check's reason.
export function repoInstallCheck(checkout, drafts) {
  const env = cleanEnvironment();
  const node = args => spawnSync(process.execPath, args, { cwd: checkout, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const failures = [];
  const vetoes = new Map();
  for (const script of ['build:tokens', 'build:lock']) {
    if (spawnSync('npm', ['run', '-s', script], { cwd: checkout, env, stdio: 'ignore' }).status !== 0) failures.push(`npm run ${script} failed`);
  }
  if (failures.length) return { ok: false, failures, vetoes };
  const css = readFileSync(path.join(checkout, 'generated/tokens.css'), 'utf8');
  const missing = drafts.filter(p => !css.includes(tokenName(p.split('.')) + ':'));
  if (missing.length) failures.push(`generated/tokens.css lacks ${missing.join(', ')}`);
  const recipes = node(['scripts/check-recipes.mjs']);
  if (recipes.status !== 0) failures.push('check:recipes');
  for (const line of `${recipes.stdout}\n${recipes.stderr}`.split('\n')) {
    const hit = /^(.+?); (\S+) already has lower-tier owners: (.+?)\. Reuse the same job/.exec(line);
    for (const owner of hit?.[3].split(', ') ?? []) {
      vetoes.set(owner, `check:recipes: a tier 1 owner of ${hit[2]} breaks ${hit[1]}, which paints it directly; needs a ruling`);
    }
  }
  const viewer = node(['viewer/build.mjs']);
  if (viewer.status !== 0) failures.push('build:viewer');
  const unclaimed = /tokens have no Figma family: (.+)$/m.exec(viewer.stderr ?? '')?.[1];
  for (const p of unclaimed?.split(', ') ?? []) vetoes.set(p, 'build:viewer: no Figma family in the viewer holds this token; needs a family');
  return { ok: !failures.length, failures, vetoes };
}

function placeholderSet(tokens, hosts, set) {
  const pick = (kind, type, prefer) => {
    const host = hosts[kind];
    const target = prefer.find(p => tokens.get(p)?.node.$type === type);
    return host && target && { valueKind: kind, path: `${host}.placeholder.${set}-${kind}`, token: { $type: type, $value: `{${target}}` } };
  };
  const members = [
    pick('colour', 'color', ['sys.color.elevated', 'sys.color.chrome']),
    pick('spacing', 'dimension', ['base.space.px-12', 'base.space.px-8']),
    pick('radius', 'dimension', ['base.radius.md', 'base.radius.sm']),
    pick('type', 'dimension', ['base.type.size.px-16', 'base.type.size.px-14']),
    pick('shadow', 'number', ['base.opacity.fraction-0-2', 'base.opacity.fraction-0-5']),
    pick('motion', 'duration', ['base.motion.duration.ms-220', 'base.motion.duration.ms-260']),
  ];
  return members.every(Boolean) && members.length === VALUE_KINDS.length ? members : null;
}

// A role binds a value when its chain ends at the screen's Tier 0 token and every
// link is canon or a draft made from the screen's own value. Placeholders never.
export function ownedChain(tokens, role, tier0, allowDrafts = true) {
  const { chain, tier0: end, error } = resolveChain(tokens, role);
  if (error || end !== tier0) return false;
  return chain.every(p => {
    const info = meta(tokens.get(p).node);
    if (info.lifecycle === 'placeholder' || info.gapFill === 'placeholder' || info.gapFill === 'nearest') return false;
    if (tokens.get(p).tier > 0 && !serves(tokens.get(p).platform, 'mobile')) return false;
    return info.status === 'canon' || (allowDrafts && info.lifecycle === 'draft' && info.gapFill === 'reference');
  });
}

export function isOwned(row, tokens) {
  return OWNED_FILLS.has(row.fill) && row.bindings.length > 0 && row.bindings.every(b => ownedChain(tokens, b.role, b.tier0));
}

function arg(argv, name, fallback) {
  const at = argv.indexOf(name);
  return at === -1 ? fallback : argv[at + 1];
}

export function readRecords(rawRoot) {
  return { scopes: JSON.parse(readFileSync(path.join(rawRoot, 'semantic-scopes.json'), 'utf8')),
    predictions: JSON.parse(readFileSync(path.join(rawRoot, 'semantic-predictions.json'), 'utf8')) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const checkout = path.resolve(arg(argv, '--checkout', process.cwd()));
  const out = path.resolve(arg(argv, '--out', path.join(checkout, '.gap-repair')));
  const mode = arg(argv, '--guide', 'live');
  const guide = mode === 'live' ? createLiveGuide({ timeout: Number(arg(argv, '--timeout', '180000')) }) : null;
  if (guide && !guide.keyPresent) console.error('gap-repair: OPENROUTER_API_KEY is not set; the guide will be flagged unavailable');
  const run = await runGapRepair({ checkout, records: readRecords(path.resolve(arg(argv, '--records'))), guide, out,
    cap: Number(arg(argv, '--cap', String(SPEND_CAP_USD))), write: !argv.includes('--dry-run'), installCheck: repoInstallCheck });
  const fills = {};
  for (const g of run.signoff.gaps) fills[g.fill] = (fills[g.fill] ?? 0) + 1;
  console.log(JSON.stringify({ status: run.status, gaps: run.signoff.gaps.length, owned: run.signoff.gaps.filter(g => g.owned).length,
    fills, drafts: { planned: run.drafts.planned, proposed: run.drafts.proposed, readBack: run.drafts.readBack, refused: run.drafts.refused.length },
    installed: run.installed, guide: run.guide, flags: run.signoff.flags.map(f => f.flag) }, null, 2));
  if (run.status !== 'complete') process.exitCode = 5;
  if (run.installed && !run.installed.ok) process.exitCode = 4;
  if (run.signoff.flags.some(f => f.flag === 'spend-cap')) process.exitCode = 3;
}
