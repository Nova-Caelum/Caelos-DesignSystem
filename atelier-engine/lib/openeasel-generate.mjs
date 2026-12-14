import { discoverSharedRecipe, requiredShared, unknownSharedPlatforms } from './openeasel-shared.mjs';
import { admit } from './openeasel-admission.mjs';
import { emitV2, resolveV2 } from './openeasel-portable.mjs';
import { createHash } from 'node:crypto';
import { emitReact, resolve } from './openeasel.mjs';
import { media, lint, tokenName, hash } from './openeasel-lint.mjs';

// Explicit review-only projection. No source text or application dependency.
export function preview({ ir, catalog, bindings = [], policy }) {
  const audit = lint({ type: 'ir', artifact: ir, catalog, bindings, platform: ir.recipe.platform, policy });
  const js = emitReact(ir.recipe, undefined, { standalone: true });
  return { status: 'incomplete', gaps: ['styles', 'semantic ownership'], audit, js };
}

const properties = new Set(['color', 'background-color', 'border-color', 'outline-color', 'gap',
  'padding', 'border-radius', 'font-size', 'font-weight', 'line-height', 'box-shadow']);
const states = new Map([['default', ''], ['hover', ':hover'], ['focus', ':focus-visible'],
  ['pressed', ':active'], ['disabled', ':disabled'], ['current', '[aria-current]'], ['selected', '[aria-pressed=true]']]);

function target({ recipe, styles }, bindings, parents) {
  const scope = createHash('sha256').update(JSON.stringify([recipe.id, recipe.version, recipe.platform,
    bindings.map(({ part, state, property }, i) => [part, state, property, styles[i].role, ...(media(bindings[i]) ? [media(bindings[i])] : [])])])).digest('hex').slice(0, 16);
  const nodes = new Map();
  function visit(node) {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) visit(child);
  }
  const modern = recipe.version === 2;
  visit(modern ? resolveV2(recipe, parents).root : resolve(recipe));
  const classes = new Map();
  const seen = new Set();
  const emitted = bindings.map((row, i) => {
    const { part, state, property, pointer } = row;
    const node = nodes.get(part);
    const bound = key => modern ? Object.hasOwn(node, key) : node.bindings.includes(key);
    if (!node || !properties.has(property) || !states.has(state) ||
        pointer !== '/styles/' + i + '/role' ||
        (state === 'selected' && !bound('selected')) ||
        (['pressed', 'focus'].includes(state) && node.tag !== 'button') ||
        (state === 'current' && !bound('current')) ||
        (state === 'disabled' && !bound('disabled'))) throw Error('unsupported binding ' + i);
    if (!classes.has(part)) classes.set(part, 'oe-' + scope + '-' + (classes.size + 1));
    const selector = '.' + classes.get(part) + states.get(state);
    const identity = selector + '/' + property + '/' + media(row);
    if (seen.has(identity)) throw Error('duplicate target ' + identity);
    seen.add(identity);
    return { ...row, ...(row.selector && {sourceSelector:row.selector}), selector };
  });
  return { classes, emitted, nodes };
}

// Admission of a catalog declaration never infers missing host behavior.
// The registry and caller supply parents separately from portable intent.
export function generate({ ir, recipe, catalog, bindings, policy, parents: references = {} }) {
  const refusal = admit(ir?.recipe ?? recipe);
  if (refusal) return { ...refusal, input: hash(ir ?? recipe) };
  if (!ir) return { status: 'incomplete', gaps: ['missing style bindings and validation record'] };
  const parents = new Map(Object.entries(references));
  if ((ir.recipe.parent || Object.keys(references).length) && ir.gate?.parents !== hash(references)) {
    return { status: 'failed', gaps: ['stale or missing parent closure pin'] };
  }
  const platform = ir.recipe.platform;
  const audit = lint({ type: 'ir', artifact: ir, platform, catalog, bindings, policy });
  if (audit.status !== 'clean') return { status: audit.status, audit };
  if (!Array.isArray(ir.styles) || ir.styles.length !== bindings.length) throw Error('unbound styles');
  if (Object.keys(ir).some(key => !['recipe', 'styles', 'gate'].includes(key)) ||
      ir.styles.some(style => Object.keys(style).some(key => !['node', 'role', 'condition'].includes(key)))) {
    throw Error('unexpected IR field');
  }
  const { classes, emitted, nodes } = target(ir, bindings, parents);
  if ((ir.gate?.structure !== undefined || (ir.recipe.version === 1 && ir.recipe.root && ir.gate?.status === 'clean')) &&
      ir.gate.structure !== hash(ir.recipe.root)) {
    return { status: 'failed', audit, gaps: ['converted structure changed'] };
  }
  if (ir.gate?.status !== 'clean') return {
    status: ir.gate?.status === 'failed' ? 'failed' : 'incomplete', audit, gaps: ['source validation'] };
  if (ir.gate.catalog !== audit.catalogPin || ir.gate.bindings !== hash(bindings)) {
    return { status: 'failed', audit, gaps: ['stale catalog or binding manifest'] };
  }
  const css = emitted.map(({ selector, property }, i) => {
    const variable = tokenName(ir.styles[i].role.slice(1, -1).split('.'));
    const rule = selector + '{' + property + ':var(' + variable + ')}';
    const guard = media(emitted[i]);
    return (guard ? guard + '{' + rule + '}' : rule) + '\n';
  }).join('');
  const output = lint({ type: 'emitted-css', artifact: css, platform, catalog, bindings: emitted, policy });
  if (output.status !== 'clean') return { status: output.status, output, audit };
  const portable = ir.recipe.version === 2 ? emitV2(ir.recipe, parents, { classes }) : null;
  const js = portable?.js ?? emitReact(ir.recipe, undefined, { standalone: true, classes });
  const types = portable?.types ?? [
    'import type { ReactElement } from "react";',
    'export interface Item { id: string; label: string; hint?: string; disabled: boolean }',
    'export interface Props { items: readonly Item[]; active: string; label: string; onSelect(id: string): void }',
    'export default function Practice(props: Props): ReactElement;',
    '',
  ].join('\n');
  const files = { 'components.js': js, 'components.d.ts': types, 'components.css': css };
  const trace = [...nodes.values()].map(node => ({
    id: node.id, tag: node.tag, className: classes.get(node.id) ?? null,
    action: node.activate ?? (node.bindings?.includes('activate') ? { action: 'onSelect', args: ['item.id'] } : null),
    key: node.key ?? null, bindings: emitted.filter(row => row.part === node.id).map(row => row.pointer),
  }));
  const manifest = { version: 1, target: 'react', platform, recipe: hash(ir.recipe), parents: hash(references),
    types: portable ? ['Props'] : ['Props', 'Item'],
    catalog: audit.catalogPin, bindings: hash(bindings), ir: hash(ir),
    files: Object.fromEntries(Object.entries(files).map(([path, content]) => [path, hash(content)])), trace };
  return { status: 'clean', distribution: 'draft', audit, output, bindings: emitted, files, manifest };
}

// An existing shared implementation is a complete recipe. Generate only its
// semantic input, retaining the public component and its original event API.
export function sharedLibrary({ recipe, platform, catalog, owner, revision, dependency, promoted = false }) {
  const { name, entry, component, selector, version } = recipe;
  const bound = recipe.path != null;
  if (!bound && name === '@nova-caelum/ui' && Object.hasOwn(requiredShared, component)) {
    // Isolated, historical one-input projects can replay their own journal.
    // They cannot release a component or replace any catalog reference.
    const repair = component === 'FlowNavigation' && !catalog.patterns?.mobile?.flowNavigation &&
      !catalog.primitives?.mobile?.flow?.$extensions && entry === 'mobile' && selector === '.nc-flow' &&
      recipe.input === 'primitives.mobile.flow.selected' && recipe.purpose === 'navigation selected foreground' &&
      !promoted && (!owner || owner === recipe.input);
    if (!repair) throw Error('detached shared recipe');
  }
  if (bound) {
    const verified = discoverSharedRecipe(catalog, recipe);
    if (promoted && !verified.pending.length && unknownSharedPlatforms(catalog,verified).length) {
      throw Error('unknown platform on shared recipe dependencies');
    }
    if (hash(verified) !== hash(recipe) || owner || (promoted && verified.pending.length)) {
      throw Error('stale, overridden or unapproved shared binding');
    }
  }
  if (!/^@[a-z0-9-]+\/[a-z0-9-]+$/.test(name) || (!(bound && entry === '') && !/^[a-z][\w-]*$/.test(entry)) ||
      !/^[A-Z]\w*$/.test(component) || !/^\.[a-z][\w-]*$/.test(selector) ||
      !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version) || recipe.platform !== platform) {
    throw Error('invalid shared recipe');
  }
  const root = entry ? name + '/' + entry : name;
  const names = bound ? [component, ...recipe.companions] : [component];
  const files = { 'index.js': 'export { ' + names.join(', ') + ' } from "' + root + '";\n' };
  if (bound) {
    const members = JSON.stringify(recipe.members);
    files['index.d.ts'] = files['index.js'] + 'export declare const ' + component + 'Members: ' + members + ';\n';
    files['index.js'] += 'export const ' + component + 'Members = ' + members + ';\n';
    files['recipe.json'] = JSON.stringify(recipe, null, 2) + '\n';
  }
  let css = '@import "' + name + '/styles.css";\n';
  if (entry) css += '@import "' + root + '.css";\n';
  if (owner) {
    const leaf = owner.split('.').reduce((obj, key) => obj[key], catalog);
    if (leaf.$type !== 'color' || !/^\{sys\.[\w.-]+\}$/.test(leaf.$value)) throw Error('unsupported shared input');
    const role = tokenName(owner.split('.'));
    const dependencyName = tokenName(leaf.$value.slice(1, -1).split('.'));
    css += selector + ' { ' + role + ': var(' + dependencyName + '); }\n';
  }
  files['tokens.css'] = css;
  files['package.json'] = JSON.stringify({
    name: '@atelier/project-library', version: (promoted ? '0.0.0-reviewed.' : '0.0.0-draft.') + revision.slice(0, 24), private: true,
    type: 'module', exports: { '.': bound ? {types:'./index.d.ts', default:'./index.js'} : './index.js', './tokens.css': './tokens.css', ...(bound && {'./recipe.json':'./recipe.json'}) },
    peerDependencies: { [name]: version }, atelier: { revision, dependency, platform }
  }, null, 2) + '\n';
  return files;
}
