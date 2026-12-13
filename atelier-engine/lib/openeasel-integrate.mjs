import { isDeepStrictEqual } from 'node:util';
import { match } from './openeasel-match.mjs';
import { hash, tokenName, trace } from './openeasel-lint.mjs';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const meta = node => node?.$extensions?.['app.caelos'] ?? {};
const css = key => text(key) ? key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()) : null;
const words = name => text(name) ? name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
  .match(/[\p{L}\p{N}]+/gu)?.join(' ') : null;
const qualifier = value => value == null ? [] : [value].flat();
const source = row => Object.hasOwn(row, 'value') ? row.value : row.raw;
const approved = info => (info.status === 'canon' || info.lifecycle === 'promoted') &&
  (info.status == null || info.status === 'canon') && (info.lifecycle == null || info.lifecycle === 'promoted');

function roleKey(row) {
  return hash([words(row.purpose ?? row.part), css(row.property),
    qualifier(row.state).map(value => String(value).replace(/^:/, '')), qualifier(row.variant), qualifier(row.condition)]);
}

// Keep the source literal even when a typed draft cannot be constructed.
function valueType(row) {
  if (row.dynamic || !text(row.property) || row.state == null ||
      (row.classification && row.classification !== 'literal')) return null;
  const property = css(row.property);
  const value = source(row);
  if (/^(?:color|background-color|border-color|outline-color)$/.test(property) &&
      typeof value === 'string' && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return 'color';
  if (/^(?:gap|padding|font-size|border-radius)$/.test(property) &&
      ((typeof value === 'string' && /^(?:\d+|\d*\.\d+)(?:px|rem)$/.test(value) && Number.isFinite(parseFloat(value))) ||
       (record(value) && Number.isFinite(value.value) && value.value >= 0 && ['px', 'rem'].includes(value.unit) &&
        Object.keys(value).length === 2))) return 'dimension';
  if (property === 'opacity' && /^(?:0|0?\.\d+|1(?:\.0+)?)$/.test(String(value)) &&
      (typeof value === 'number' || typeof value === 'string')) return 'number';
  return null;
}

function indexCatalog(catalog, platform) {
  const groups = new Map();
  const names = new Set();
  const owners = new Set();
  const siblings = new Map();
  function walk(node, path) {
    if (!record(node)) return;
    if (!Object.hasOwn(node, '$value')) {
      groups.set(path.join('.'), node);
      for (const key of Object.keys(node).sort()) {
        if (!key.startsWith('$') && !key.includes('.')) walk(node[key], [...path, key]);
      }
      return;
    }
    names.add(tokenName(path));
    const info = meta(node);
    if (![platform, 'shared'].includes(info.platform) || !text(info.property)) return;
    if (info.purpose || info.part) owners.add(roleKey(info));
    if (info.tier !== 1 || !approved(info) || info.platform !== platform) return;
    const key = node.$type + '/' + css(info.property);
    if (!siblings.has(key)) siblings.set(key, []);
    siblings.get(key).push(path.join('.'));
  }
  walk(catalog, []);
  return { groups, names, owners, siblings };
}

function proposedToken(row, addition, platform, index) {
  const { occurrence, path, reference, rationale, value } = addition;
  if (Object.keys(addition).some(k => !['occurrence', 'path', 'reference', 'rationale', 'value'].includes(k)) ||
      !text(path) || !text(rationale) || !text(reference) || !isDeepStrictEqual(row.value, value)) {
    throw Error('invalid draft fields or changed value at ' + occurrence);
  }
  const keys = path.split('.');
  if (keys.length < 2 || keys.some(key => !/^[A-Za-z][\w-]*$/.test(key) || key === 'prototype' ||
      Object.hasOwn(Object.prototype, key))) throw Error('invalid role path ' + path);
  const parent = keys.slice(0, -1).join('.');
  const group = index.groups.get(parent);
  const variable = tokenName(keys);
  if (!group || Object.hasOwn(group, keys.at(-1)) || index.names.has(variable)) throw Error('missing group or duplicate path ' + path);
  const role = roleKey(row);
  if (row.status !== 'unmatched' || row.alternatives.length || row.issues.length ||
      index.owners.has(role) || !words(row.purpose ?? row.part) || !words(row.part)) throw Error('unresolved or duplicate owner at ' + occurrence);
  const sibling = row.siblings.find(candidate => candidate.slice(0, candidate.lastIndexOf('.')) === parent);
  if (!sibling) throw Error('no compatible sibling for ' + path);
  const { part, purpose, property, state, variant = [], condition = [] } = row;
  const info = { tier: 1, status: 'draft', platform, part, property, state, variant, condition };
  if (purpose != null) info.purpose = purpose;
  const token = { $type: row.type, $value: reference, $extensions: { 'app.caelos': info } };
  index.names.add(variable);
  index.owners.add(role);
  group[keys.at(-1)] = token; // Isolated review copy only. The caller's catalog is never a write target.
  return { occurrence, path, sibling, rationale, token };
}

function dependencies(proposal, catalog, platform, draftPaths) {
  if (!proposal) return null;
  const resolved = trace(catalog, '{' + proposal.path + '}');
  const { chain } = resolved;
  if (resolved.value == null || !chain.length || chain.length !== proposal.chain.length) return null;
  if (draftPaths.has(proposal.path) && proposal.chain.slice(1).some(
    item => item.tier !== 0 && words(item.tier) !== 'foundation')) return null;
  const paths = [];
  for (const [i, item] of chain.entries()) {
    const path = item.reference.slice(1, -1);
    if (path !== proposal.chain[i].path || ![platform, 'shared'].includes(item.platform) ||
        (item.namespace && ![platform, 'shared'].includes(item.namespace)) ||
        (item.declaration != null && item.declaration !== item.platform) || item.type !== chain[0].type ||
        (!approved(item) && !(i === 0 && draftPaths.has(path)))) return null;
    paths.push(path);
  }
  if (chain[0].type === 'color' && !paths.at(-1).startsWith('sys.')) return null;
  return paths;
}

// Match is replayed from source evidence before, and once after, the proposed delta.
// A review result never confers approval or changes the caller's catalog.
export function integrate(input) {
  const { draft, catalog, platform, match: supplied, additions = [], catalogPin, draftPin } = input ?? {};
  const pins = { version: 1, platform, draftPin: hash(draft), catalogPin: hash(catalog), matchPin: hash(supplied) };
  const refuse = reason => ({ ...pins, status: 'failed', gaps: [{ reason }], rows: [], additions: [], impact: [] });
  if (draft?.kind === 'survey' && Object.keys(input).some(k =>
    !['draft','catalog','platform','match','additions','catalogPin','draftPin'].includes(k))) return refuse('unexpected survey field');
  if (!record(catalog) || !Array.isArray(draft?.places) || !Array.isArray(additions) ||
      !['mobile', 'desktop'].includes(platform) || !record(supplied)) return refuse('invalid integration input');
  if ((catalogPin !== undefined && catalogPin !== pins.catalogPin) || (draftPin !== undefined && draftPin !== pins.draftPin)) {
    return refuse('stale integration inputs');
  }

  try {
    const replay = snapshot => match({draft, catalog:snapshot, platform, ...(draft.kind === 'survey' &&
      {draftPin, catalogPin:snapshot === catalog ? catalogPin : hash(snapshot)})});
    const original = replay(catalog);
    if (hash(original) !== pins.matchPin) return refuse('match changed');
    const overlay = structuredClone(catalog);
    const index = indexCatalog(overlay, platform);
    const byId = new Map();
    const rows = original.rows.map(row => {
      const { occurrence } = row;
      if (!text(occurrence) || byId.has(occurrence)) throw Error('missing or duplicate occurrence ' + occurrence);
      const type = valueType(row);
      const status = row.status === 'ambiguous' ? 'ambiguous' :
        (!type || row.issues.length || (row.platform != null && ![platform, 'shared'].includes(row.platform)))
          ? 'unsupported' : row.status;
      const result = { ...row, value: source(row) ?? null, type, draft: true, status, owner: null,
        reason: status === 'unsupported' && !row.issues.length ? 'Unsupported literal, property or context.' : row.reason,
        siblings: type ? index.siblings.get(type + '/' + css(row.property)) ?? [] : [], dependencies: [] };
      byId.set(occurrence, result);
      return result;
    });

    const proposed = additions.map(addition => {
      const row = byId.get(addition?.occurrence);
      if (!row) throw Error('unknown occurrence');
      return proposedToken(row, addition, platform, index);
    });
    const paths = new Set(proposed.map(item => item.path));
    const roles = new Map(proposed.map(item => [roleKey(byId.get(item.occurrence)), item.path]));
    const after = proposed.length ? replay(overlay) : original;
    const gaps = [...(draft.gaps ?? [])];
    const uses = new Map();
    for (const [i, row] of rows.entries()) {
      const result = after.rows[i];
      const proposal = result.proposals[0];
      const chain = dependencies(proposal, overlay, platform, paths);
      const expected = roles.get(roleKey(row));
      if (expected && (row.status !== 'unmatched' || proposal?.path !== expected)) {
        return refuse('conflicting use of draft role at ' + row.occurrence);
      }
      if (!expected && original.rows[i].status !== result.status) return refuse('unintended owner change at ' + row.occurrence);
      if (expected) {
        row.status = 'proposed';
        row.reason = 'Draft role requires owner review.';
      }
      if (['review', 'proposed'].includes(row.status)) {
        if (!chain) {
          row.status = 'unsupported';
          row.reason = 'Missing approved dependency path.';
        } else {
          row.owner = proposal.path;
          row.dependencies = chain;
          for (const path of chain) {
            if (!uses.has(path)) uses.set(path, []);
            uses.get(path).push(row.occurrence);
          }
          continue;
        }
      }
      gaps.push({ occurrence: row.occurrence, status: row.status, reason: row.reason });
    }
    for (const item of proposed) {
      const row = byId.get(item.occurrence);
      if (row.owner !== item.path || row.dependencies.length < 2) return refuse('unverified addition ' + item.path);
      item.dependencies = row.dependencies;
    }
    const impact = [...uses.keys()].sort().map(path => ({ path, occurrences: uses.get(path) }));
    const status = rows.length && !gaps.length ? 'review' : 'incomplete';
    return { ...pins, status, rows, gaps, additions: proposed, impact };
  } catch (error) {
    return refuse(error.message);
  }
}
