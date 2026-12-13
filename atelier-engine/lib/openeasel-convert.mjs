import {selectorState,rawSelector} from './openeasel-states.mjs'
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { extract } from './openeasel-closure.mjs';
import { checkModule, readRegion } from './openeasel-region.mjs';
import { cssReferences, media, lint, hash } from './openeasel-lint.mjs';
import { inventory, verifyInventory } from './openeasel-inventory.mjs';

export { checkModule };

const digest = value => createHash('sha256').update(value).digest('hex');

// The script host cannot load CSS. Retire its one missing import only when
// the two-file closure proves the exact edge, spans, hashes and occurrences.
export function replayModule({ entry, files }, stylesheet, closure) {
  const source = files[entry];
  const scripts = { entry, files: { [entry]: source } };
  const facts = closure.inventory;
  const replay = verifyInventory(scripts, { ...inventory(scripts), occurrences: facts.occurrences });
  const [edge] = facts.imports;
  const [unresolved] = replay.gaps;
  if (replay.phantom.length || replay.changed.length || replay.missing.length ||
      replay.gaps.length !== 1 || unresolved.reason !== 'unresolved import' ||
      facts.imports.length !== 1 || edge.target !== stylesheet || edge.external ||
      unresolved.file !== entry || edge.file !== entry ||
      edge.start !== unresolved.start || edge.end !== unresolved.end ||
      !same(Object.keys(files).sort(), [entry, stylesheet].sort()) ||
      !same(facts.files, [{ file: entry, sha256: hash(source) }, { file: stylesheet, sha256: hash(files[stylesheet]) }]) ||
      !same(closure, extract({ entry, files }))) throw Error('source closure mismatch');
  return { ...replay, ok: !closure.gaps.length, gaps: closure.gaps };
}

function census({ entry, source, stylesheet, css }, wrapped) {
  if (!wrapped) {
    const input = { entry: 'source.jsx', files: { 'source.jsx': source } };
    const facts = inventory(input);
    return { facts, replay: verifyInventory(input, facts) };
  }
  const input = { entry, files: { [entry]: source, [stylesheet]: css } };
  const closure = extract(input);
  return { facts: closure.inventory, replay: replayModule(input, stylesheet, closure),
    declarations: closure.places.filter(row => row.kind === 'css') };
}

export function convert(input) {
  const { source, region, css, catalog, bindings = [], policy, revision, platform: requested } = input;
  const conversion = readRegion(source, region);
  const { recipe, evidence, end: regionEnd } = conversion;
  const platform = recipe.platform;
  const moduleRequested = input.entry !== undefined || input.stylesheet !== undefined;
  const wrapped = moduleRequested && checkModule(input, conversion);
  const { facts, replay, declarations } = census(input, wrapped);
  const span = row => row.start + ':' + row.end;
  const expected = facts.occurrences.filter(row => row.role !== 'class' && row.start >= region.offset &&
    row.end <= regionEnd).map(span).sort();
  const observed = evidence.filter(row => !['repeat', 'element', 'text'].includes(row.kind)).map(span).sort();
  if (hash(expected) !== hash(observed)) throw Error('source inventory mismatch');
  const sourceAudit = lint({ type: 'source-css', artifact: css, platform, catalog, bindings, policy });
  const uses = cssReferences(css, catalog);
  const styles = bindings.map(binding => {
    const { part, selector, property } = binding;
    const matches = uses.filter(row => row.selector === selector && row.property === property && media(row) === media(binding));
    return { node: part, ...(media(binding) ? { condition: [...binding.condition] } : {}), role: matches.length === 1 ? matches[0].reference ?? null : null };
  });
  const manifest = { revision, source: digest(source), css: digest(css), catalog: sourceAudit.catalogPin,
    bindings: hash(bindings), inventory: hash(facts) };
  const gaps = [];
  if (!replay.ok) gaps.push('source inventory');
  if (wrapped && (declarations.length !== uses.length || declarations.some((row, i) =>
    row.file !== input.stylesheet || row.dynamic || !rawSelector(row) || !same(row.condition, uses[i].condition ?? []) ||
    !same(row.selectors, [uses[i].selector]) || row.property !== uses[i].property ||
    !uses[i].variable || /^var\(\s*(--[\w-]+)\s*\)$/.exec(row.value)?.[1] !== uses[i].variable))) {
    gaps.push('stylesheet inventory');
  }
  const conflict = [requested, region.platform].some(value => value !== undefined && value !== platform);
  if (conflict) gaps.push('platform mismatch');
  if (typeof revision !== 'string' || !revision.trim()) gaps.push('source revision');
  if (!wrapped && (moduleRequested || source.slice(0, region.offset).trim() || source.slice(regionEnd).trim())) {
    gaps.push('outside selected JSX');
  }
  const classes = new Map();
  for (const { node, kind, start, end } of evidence) {
    if (kind !== 'unchecked class') continue;
    const value = /^className=["']([a-zA-Z][\w-]*)["']$/.exec(source.slice(start, end))?.[1];
    if (!value || classes.has('.' + value)) gaps.push('unresolved class at ' + start);
    else classes.set('.' + value, node);
  }
  const nodes = new Map();
  function visit(node) {
    nodes.set(node.id, node);
    node.children.forEach(visit);
  }
  visit(recipe.root);
  function supported(row) {
    const parsed = selectorState(row.selector);
    const node = nodes.get(row.part);
    return parsed && node && parsed.state === row.state && classes.get(parsed.base) === row.part &&
      (row.state === 'default' || (node.tag === 'button' &&
        (row.state !== 'disabled' || node.bindings.includes('disabled'))));
  }
  if (uses.length !== bindings.length || !bindings.every(supported) ||
      [...classes.keys()].some(name => !bindings.some(row => selectorState(row.selector)?.base === name))) gaps.push('styles');
  if (bindings.some((row, i) => media(row) !== media(uses[i]) ||
      row.selector !== uses[i]?.selector || row.property !== uses[i]?.property)) gaps.push('declaration order');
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
