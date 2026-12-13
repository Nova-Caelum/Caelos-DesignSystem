import { createHash } from 'node:crypto';
import { emitReact, resolve } from './openeasel.mjs';
import { lint, tokenName, hash } from './openeasel-lint.mjs';

// Explicit review-only projection. No source text or application dependency.
export function preview({ ir, catalog, bindings = [], policy }) {
  const audit = lint({ type: 'ir', artifact: ir, catalog, bindings, platform: ir.recipe.platform, policy });
  const js = emitReact(ir.recipe, undefined, { standalone: true });
  return { status: 'incomplete', gaps: ['styles', 'semantic ownership'], audit, js };
}

const properties = new Set(['color', 'background-color', 'border-color', 'outline-color', 'gap',
  'padding', 'border-radius', 'font-size', 'font-weight', 'line-height', 'box-shadow']);
const states = new Map([['default', ''], ['hover', ':hover'], ['focus', ':focus-visible'],
  ['pressed', ':active'], ['disabled', ':disabled'], ['current', '[aria-current]']]);

function target({ recipe, styles }, bindings) {
  const scope = createHash('sha256').update(JSON.stringify([recipe.id, recipe.version, recipe.platform,
    bindings.map(({ part, state, property }, i) => [part, state, property, styles[i].role])])).digest('hex').slice(0, 16);
  const nodes = new Map();
  function visit(node) {
    nodes.set(node.id, node);
    for (const child of node.children) visit(child);
  }
  visit(resolve(recipe));
  const classes = new Map();
  const seen = new Set();
  const emitted = bindings.map((row, i) => {
    const { part, state, property, pointer } = row;
    const node = nodes.get(part);
    if (!node || !properties.has(property) || !states.has(state) ||
        pointer !== '/styles/' + i + '/role' ||
        (state === 'current' && !node.bindings.includes('current')) ||
        (state === 'disabled' && !node.bindings.includes('disabled'))) throw Error('unsupported binding ' + i);
    if (!classes.has(part)) classes.set(part, 'oe-' + scope + '-' + (classes.size + 1));
    const selector = '.' + classes.get(part) + states.get(state);
    const identity = selector + '/' + property;
    if (seen.has(identity)) throw Error('duplicate target ' + identity);
    seen.add(identity);
    return { ...row, selector };
  });
  return { classes, emitted };
}

export function generate({ ir, catalog, bindings, policy }) {
  const platform = ir.recipe.platform;
  const audit = lint({ type: 'ir', artifact: ir, platform, catalog, bindings, policy });
  if (audit.status !== 'clean') return { status: audit.status, audit };
  if (!Array.isArray(ir.styles) || ir.styles.length !== bindings.length) throw Error('unbound styles');
  if (Object.keys(ir).some(key => !['recipe', 'styles', 'gate'].includes(key)) ||
      ir.styles.some(style => Object.keys(style).some(key => !['node', 'role'].includes(key)))) {
    throw Error('unexpected IR field');
  }
  const { classes, emitted } = target(ir, bindings);
  if (ir.gate?.status !== 'clean') return {
    status: ir.gate?.status === 'failed' ? 'failed' : 'incomplete', audit, gaps: ['source validation'] };
  if (ir.gate.catalog !== audit.catalogPin || ir.gate.bindings !== hash(bindings)) {
    return { status: 'failed', audit, gaps: ['stale catalog or binding manifest'] };
  }
  const css = emitted.map(({ selector, property }, i) => {
    const variable = tokenName(ir.styles[i].role.slice(1, -1).split('.'));
    return selector + '{' + property + ':var(' + variable + ')}\n';
  }).join('');
  const output = lint({ type: 'emitted-css', artifact: css, platform, catalog, bindings: emitted, policy });
  if (output.status !== 'clean') return { status: output.status, output, audit };
  const js = emitReact(ir.recipe, undefined, { standalone: true, classes });
  const types = [
    'import type { ReactElement } from "react";',
    'export interface Item { id: string; label: string; hint?: string; disabled: boolean }',
    'export interface Props { items: readonly Item[]; active: string; label: string; onSelect(id: string): void }',
    'export default function Practice(props: Props): ReactElement;',
    '',
  ].join('\n');
  return { status: 'clean', distribution: 'draft', audit, output, bindings: emitted,
    files: { 'components.js': js, 'components.d.ts': types, 'components.css': css } };
}
