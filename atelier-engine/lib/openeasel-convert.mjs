import { createHash } from 'node:crypto';
import { readRegion } from './openeasel-region.mjs';
import { cssReferences, lint, hash } from './openeasel-lint.mjs';
import { inventory, verifyInventory } from './openeasel-inventory.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

export function convert({ source, region, css, catalog, bindings = [], policy, revision, platform: requested }) {
  const { recipe, evidence, end: regionEnd } = readRegion(source, region);
  const platform = recipe.platform;
  const input = { entry: 'source.jsx', files: { 'source.jsx': source } };
  const facts = inventory(input);
  const replay = verifyInventory(input, facts);
  const span = row => row.start + ':' + row.end;
  const expected = facts.occurrences.filter(row => row.role !== 'class' && row.start >= region.offset &&
    row.end <= regionEnd).map(span).sort();
  const observed = evidence.filter(row => !['repeat', 'element', 'text'].includes(row.kind)).map(span).sort();
  if (hash(expected) !== hash(observed)) throw Error('source inventory mismatch');
  const sourceAudit = lint({ type: 'source-css', artifact: css, platform, catalog, bindings, policy });
  const uses = cssReferences(css, catalog);
  const styles = bindings.map(({ part, selector, property }) => {
    const matches = uses.filter(row => row.selector === selector && row.property === property);
    return { node: part, role: matches.length === 1 ? matches[0].reference ?? null : null };
  });
  const manifest = { revision, source: digest(source), css: digest(css), catalog: sourceAudit.catalogPin,
    bindings: hash(bindings), inventory: hash(facts) };
  const gaps = [];
  if (!replay.ok) gaps.push('source inventory');
  const conflict = [requested, region.platform].some(value => value !== undefined && value !== platform);
  if (conflict) gaps.push('platform mismatch');
  if (!revision) gaps.push('source revision');
  if (source.slice(0, region.offset).trim() || source.slice(regionEnd).trim()) gaps.push('outside selected JSX');
  const classes = new Map();
  for (const { node, kind, start, end } of evidence) {
    if (kind !== 'unchecked class') continue;
    const value = /^className=["']([a-zA-Z][\w-]*)["']$/.exec(source.slice(start, end))?.[1];
    if (!value || classes.has('.' + value)) gaps.push('unresolved class at ' + start);
    else classes.set('.' + value, node);
  }
  if (uses.length !== bindings.length || bindings.some(row => row.state !== 'default' || classes.get(row.selector) !== row.part) ||
      [...classes.keys()].some(name => !bindings.some(row => row.selector === name))) gaps.push('styles');
  if (sourceAudit.status !== 'clean') gaps.push('semantic ownership');
  const gate = { catalog: manifest.catalog, bindings: manifest.bindings, structure: hash(recipe.root),
    status: conflict || sourceAudit.status === 'failed' ? 'failed' : gaps.length ? 'incomplete' : 'clean' };
  const ir = { recipe, styles, gate };
  const irAudit = lint({ type: 'ir', artifact: ir, platform, catalog, bindings, policy });
  if (irAudit.status !== 'clean' && !gaps.includes('semantic ownership')) gaps.push('semantic ownership');
  const status = conflict || [sourceAudit, irAudit].some(report => report.status === 'failed') ?
    'failed' : gaps.length ? 'incomplete' : 'clean';
  return { status, manifest, ir, evidence, facts, replay, uses, gaps, sourceAudit, irAudit };
}
