import {selectorState} from './openeasel-states.mjs'
import {canonical,hash} from './openeasel-hash.mjs';
import { declarationFor, platformOf } from './catalog-platform.mjs';
export {hash};
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseCss } from '../../scripts/design-system-enforcer-gate/lib/css.mjs';
import { lineIndex, stripComments } from '../../scripts/design-system-enforcer-gate/lib/util.mjs';

const dictionaryPath = createRequire(import.meta.url).resolve('style-dictionary');
const { default: StyleDictionary } = await import(pathToFileURL(dictionaryPath));

export function tokenName(path) {
  return '--' + StyleDictionary.hooks.transforms['name/kebab'].transform({ path }, {});
}

const platforms = new Set(['desktop', 'mobile', 'shared']);
const alias = value => typeof value === 'string' && /^\{[\w-]+(?:\.[\w-]+)*\}$/.test(value);
const meta = node => node?.$extensions?.['app.caelos'];
const record = node => node && typeof node === 'object' && !Array.isArray(node);
const get = (node, path) => path.reduce((parent, key) =>
  parent && Object.hasOwn(parent, key) ? parent[key] : undefined, node);
const escape = key => key.replaceAll('~', '~0').replaceAll('/', '~1');
const at = (root, path) => typeof path === 'string' && /^\/(?:[^~]|~[01])*$/.test(path)
  ? get(root, path.slice(1).split('/').map(k => k.replaceAll('~1', '/').replaceAll('~0', '~'))) : undefined;

// Only catalog paths confer purpose. Neither raw color equality nor an artifact's own
// claimed "expected" value authorizes a substitution.
function purpose(catalog, binding) {
  const { component, layout, state, field } = binding;
  if (binding.purpose) {
    if (component || !/^\/purposes(?:\/[\w-]+)+$/.test(binding.purpose)) return {};
    return { path: binding.purpose, expected: at(catalog, binding.purpose) };
  }
  if (typeof component !== 'string' || !field) return {};
  const keys = component.split('.');
  const recipe = meta(get(catalog, keys));
  const choice = layout ? recipe?.[layout] : null;
  const variant = layout ? choice?.variant : binding.variant;
  const paint = recipe?.statePaints?.[variant]?.[state];
  const path = '/' + keys[0] + '/$extensions/app.caelos/sharedConstruction/paints/' + paint + '/' + field;
  return {
    path, expected: paint && at(catalog, path), layoutPlatform: choice?.platform,
    variant, paint, component, layout, state,
  };
}

// Reverse index by the public naming transform. A collision cannot be disambiguated
// from an expected binding, because that would use the answer to decode the input.
function variables(catalog) {
  const index = new Map();
  function walk(node, path) {
    if (!record(node)) return;
    if (Object.hasOwn(node, '$value')) {
      const name = tokenName(path);
      index.set(name, index.has(name) ? null : '{' + path.join('.') + '}');
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith('$')) walk(child, [...path, key]);
    }
  }
  walk(catalog, []);
  return index;
}

function scalar(value, type) {
  if (type === 'color') {
    const hex = typeof value === 'string' ? value : value?.hex;
    if (typeof hex !== 'string' || !/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex)) return false;
    if (typeof value === 'string') return true;
    const channel = n => Number.isFinite(n) && n >= 0 && n <= 1;
    return value.colorSpace === 'srgb' && Array.isArray(value.components) &&
      value.components.length === 3 && value.components.every(channel) &&
      (value.alpha === undefined || channel(value.alpha)) &&
      Object.keys(value).every(key => ['colorSpace', 'components', 'alpha', 'hex'].includes(key));
  }
  if (type === 'dimension') return record(value) && Number.isFinite(value.value) &&
    ['px', 'rem'].includes(value.unit) && Object.keys(value).length === 2;
  if (type === 'fontFamily') {
    const names = Array.isArray(value) ? value : [value];
    return names.length > 0 && names.every(name => typeof name === 'string' && name.trim() !== '');
  }
  return ['number', 'fontWeight'].includes(type) && Number.isFinite(value);
}

export function trace(catalog, reference) {
  const chain = [];
  const seen = new Set();
  while (alias(reference)) {
    if (seen.has(reference)) return { chain, cycle: reference };
    seen.add(reference);
    const keys = reference.slice(1, -1).split('.');
    const leaf = get(catalog, keys);
    if (leaf?.$value == null) return { chain, missing: reference };
    const entry = meta(leaf) ?? {};
    // A path segment such as `shared` names a product area, not a platform.
    const scope = platformOf(catalog, keys);
    chain.push({ reference, platform: scope, status: entry.status, lifecycle: entry.lifecycle, type: leaf.$type,
      ...(Object.hasOwn(leaf, 'platform') ? { declaration: leaf.platform } : {}) });
    reference = leaf.$value;
  }
  if (chain.length && !scalar(reference, chain.at(-1).type)) {
    return { chain, unsupported: chain.at(-1).reference };
  }
  if (chain.at(-1)?.type === 'color' && record(reference)) {
    const hex = reference.hex.slice(1).toLowerCase();
    const expanded = hex.length <= 4 ? hex.replace(/./g, c => c + c) : hex;
    const declared = expanded.padEnd(8, 'f');
    const computed = [...reference.components, reference.alpha ?? 1]
      .map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
    if (declared !== computed) return { chain, conflict: chain.at(-1).reference, declared, computed };
  }
  return { chain, value: reference?.hex ?? reference };
}

function platformObjection(scope, platform, subject) {
  if (!platforms.has(scope)) {
    return { rule: 'unknown-platform', severity: 'incomplete', remedy: `Refused: ${declarationFor(subject.replace(/^\{|\}$/g, ''))}.` };
  }
  if (platforms.has(platform) && scope !== 'shared' && scope !== platform) {
    return { rule: 'platform-mismatch', severity: 'error', remedy: 'Select a dependency for the requested platform.' };
  }
  return null;
}

// Why one value of a trace may not be used on a platform: where it serves, then its approval.
export function objections(token, platform) {
  const found = [platformObjection(token.platform, platform, token.reference)];
  if (Object.hasOwn(token, 'declaration') && token.declaration !== token.platform) {
    found.push(platformObjection(token.declaration, platform, token.reference),
      { rule: 'conflicting-platform', severity: 'incomplete', remedy: 'Reconcile the platform declarations.' });
  }
  if ([token.status, token.lifecycle].includes('draft')) {
    found.push({ rule: 'draft', severity: 'error', remedy: 'Use an approved dependency.' });
  } else if ((!token.status && !token.lifecycle) || (token.status !== undefined && token.status !== 'canon')
    || (token.lifecycle !== undefined && token.lifecycle !== 'promoted')) {
    found.push({ rule: 'unverified-status', severity: 'incomplete', remedy: 'Establish catalog approval for this token.' });
  }
  return found.filter(Boolean);
}

// Why a trace has no usable value at its end.
export function deadEnds({ missing, cycle, unsupported, conflict }) {
  return [
    conflict && { rule: 'color-conflict', severity: 'error', remedy: 'Reconcile sRGB channels and hexadecimal RGBA bytes.', subject: conflict },
    unsupported && { rule: 'unsupported-value', severity: 'incomplete', remedy: 'Supply a direct alias or a scalar token.', subject: unsupported },
    missing && { rule: 'missing-dependency', severity: 'incomplete', remedy: 'Supply the missing catalog dependency.', subject: missing },
    cycle && { rule: 'alias-cycle', severity: 'error', remedy: 'Break the circular alias in the catalog.', subject: cycle },
  ].filter(Boolean);
}

// Enumerate independent obligations before looking up purpose. Unbound leaves
// and bindings that disappeared from the artifact both prevent a clean result.
// Exactly one width guard per declaration. An omitted guard is unconditional.
export function media(row) {
  if (!row || !Object.hasOwn(row, 'condition')) return '';
  const { condition } = row;
  if (!Array.isArray(condition)) return null;
  if (!condition.length) return '';
  return condition.length === 1 && typeof condition[0] === 'string' &&
    /^@media \((min|max)-width: [1-9]\d{0,3}px\)$/.test(condition[0]) ? condition[0] : null;
}

function irUses(artifact, bindings) {
  const uses = new Map();
  function visit(value, pointer) {
    if (/^\/styles\/\d+\/condition$/.test(pointer)) return;
    // A recipe label is never a style. Explicit bindings are checked below.
    if (pointer === '/recipe/kind' && typeof value === 'string') return;
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) visit(child, pointer + '/' + escape(key));
    } else if (pointer.startsWith('/layers/') || (/^\/styles\//.test(pointer) && !/^\/styles\/\d+\/node$/.test(pointer))
      || alias(value) || /^(?:#(?:[0-9a-f]{3,8})$|var\(|(?:rgb|hsl)a?\(|-?[\d.]+(?:px|em|rem|ms|%|deg)$)/i.test(value)) {
      uses.set(pointer, value);
    }
  }
  visit(artifact, '');
  for (const binding of bindings) {
    const value = at(artifact, binding.pointer);
    if (value !== undefined) uses.set(binding.pointer, value);
  }
  return [...uses].map(([pointer, raw]) => {
    const style = /^\/styles\/(\d+)\/role$/.exec(pointer);
    const node = style ? artifact.styles[style[1]]?.node ?? null : undefined;
    return { location: { pointer }, node, raw, reference: alias(raw) ? raw : undefined };
  });
}

export function cssReferences(source, catalog) {
  return cssUses(source, catalog, () => {});
}

function cssUses(artifact, catalog, gap) {
  const source = stripComments(artifact, { line: false });
  const names = variables(catalog);
  const lineAt = lineIndex(source);
  const { decls } = parseCss(source);
  // Require full consumption including the guard on each authored declaration.
  const contexts = [];
  const rule = /\s*(?:(@media [^{};@]+?)\s*\{\s*([^{};@]+)\{([^{}]*)\}\s*\}|([^{};@]+)\{([^{}]*)\})/gy;
  const remainder = source.replace(rule, (block, guard, inner, body, selector, flat) => {
    if (!(inner ?? selector).trim() || (guard && !media({ condition: [guard] }))) return block;
    const declarations = (body ?? flat).split(';').filter(text => text.trim());
    if (!declarations.length) return block;
    for (const decl of declarations) {
      if (!/^\s*[-\w]+\s*:\s*\S/.test(decl)) return block;
      contexts.push(guard || '');
    }
    return '';
  });
  if (remainder.trim() || contexts.length !== decls.length) gap('unsupported-css', 'Supply one complete rule per width guard.');
  return decls.map(({ prop, value, selector, idx }, index) => {
    const variable = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value)?.[1];
    const raw = variable ?? value;
    const offset = source.indexOf(value, source.indexOf(':', idx) + 1) + value.indexOf(raw);
    const column = offset - source.lastIndexOf('\n', offset - 1);
    return {
      ...(contexts[index] ? { condition: [contexts[index]] } : {}),
      selector, property: prop, raw, variable, reference: variable ? names.get(variable) : undefined,
      location: { line: lineAt(offset), column, endColumn: column + raw.length },
    };
  });
}

function audit(use, binding, catalog, platform, report, type) {
  const { raw, reference, variable } = use;
  const role = purpose(catalog, binding);
  const { expected } = role;
  const actualTrace = trace(catalog, reference);
  const expectedTrace = expected === reference ? actualTrace : trace(catalog, expected);
  const evidence = { raw, node: use.node, selector: use.selector, property: use.property, role, actualTrace, expectedTrace };
  const issue = (rule, severity, remedy, subject) => report({
    rule, severity, location: use.location, part: binding.part ?? null, state: binding.state ?? null,
    actual: reference ?? raw, expected: expected ?? null, subject, evidence, remedy,
  });
  const object = (found, subject) => found && issue(found.rule, found.severity, found.remedy, subject);
  if (!binding.part || !binding.state || !alias(expected)) {
    issue('missing-purpose', 'review', 'Bind this part and state to an independent catalog purpose.');
  }
  const selector = type === 'emitted-css' ? binding.sourceSelector ?? binding.selector : binding.selector;
  const parsed = selectorState(selector);
  if (binding.state && [parsed, selectorState(use.selector)].some(s => s && s.state !== binding.state)) {
    issue('selector-state', 'error', 'Preserve the observed state on the source and emitted selectors.');
  }
  // The purpose pointer is supplied by the caller. It must not authorize a
  // coordinated role and purpose swap against an explicitly scoped owner.
  if (alias(expected)) {
    const owner = meta(get(catalog, expected.slice(1, -1).split('.')));
    const base = parsed?.base ?? selector;
    const words = text => typeof text === 'string' ? text.replace(/^\./, '') : null;
    const state = binding.state === 'default' ? [] : [binding.state];
    const matches = (key, values) => {
      const declared = owner?.[key];
      if (declared === undefined) return true;
      const entries = Array.isArray(declared) ? declared : [declared];
      if (key === 'state' && declared === 'default') return binding.state === 'default';
      if (!parsed && key === 'variant' && !entries.length) return !binding.variant;
      return Array.isArray(values) && entries.length === values.length && entries.every((v, i) =>
        typeof v === 'string' && (key === 'state' ? v.replace(/^:/, '') : v) === values[i]);
    };
    if (owner && (owner.part !== undefined || owner.property !== undefined ||
        owner.condition !== undefined || owner.variant !== undefined || owner.state !== undefined)) {
      evidence.owner = { part: owner.part, property: owner.property, condition: owner.condition,
        variant: owner.variant, state: owner.state, selector };
      const partMatches = owner.part === undefined || (typeof owner.part === 'string' &&
        (words(owner.part) === words(base) || (!owner.part.startsWith('.') && owner.part === binding.part)));
      if (!partMatches || (owner.property !== undefined && owner.property !== binding.property) ||
          !matches('state', state) || !matches('condition', binding.condition ?? []) ||
          !matches('variant', parsed ? [base] : Array.isArray(binding.variant) ? binding.variant : [binding.variant ?? base])) {
        issue('owner-scope', 'error', 'Choose a role declared for this part, property, variant, state and condition.', expected);
      }
    }
  }
  if (role.layout) {
    const layout = role.component + '.' + role.layout;
    object(platformObjection(role.layoutPlatform, platform, layout), layout);
    if (binding.variant && binding.variant !== role.variant) {
      issue('variant-mismatch', 'error', 'Select the variant declared by the catalog layout.');
    }
  }
  if (use.node !== undefined && binding.part && use.node !== binding.part) {
    issue('part-mismatch', 'error', 'Apply this role to the bound part.', use.node);
  }
  if (raw == null) {
    issue('missing-role', 'incomplete', 'Provide a resolved role at this location.');
  } else if (variable && !reference) {
    if (reference === null) issue('ambiguous-variable', 'incomplete', 'Resolve the CSS token name collision.', variable);
    else issue('missing-dependency', 'incomplete', 'Supply the catalog defining this variable.', variable);
  } else if (!reference) {
    if (typeof raw === 'string' && raw.includes('var(')) {
      issue('unsupported-expression', 'incomplete', 'Supply a single direct token reference.');
    } else issue('literal', 'error', 'Replace the literal with a catalog reference for this purpose.');
  } else if (alias(expected) && reference !== expected && actualTrace.chain.length && expectedTrace.chain.length) {
    issue('wrong-role', 'error', 'Use ' + expected + ' for this part and state.');
  }
  const traces = reference === expected ? [actualTrace] : [actualTrace, expectedTrace];
  for (const traced of traces) {
    for (const found of deadEnds(traced)) object(found, found.subject);
    const types = new Map([['color', ['color']], ['background-color', ['color']], ['outline-color', ['color']],
      ['border-color', ['color']], ['gap', ['dimension']], ['padding', ['dimension']],
      ['font-size', ['dimension']], ['border-radius', ['dimension']], ['font-weight', ['fontWeight', 'number']],
      ['line-height', ['number', 'dimension']], ['box-shadow', ['shadow']]]);
    const allowed = types.get(use.property ?? binding.property);
    for (const token of traced.chain) {
      if (allowed && token.type && !allowed.includes(token.type)) {
        issue('property-type', 'error', 'Choose a token type supported by this property.', token.reference);
      }
      for (const found of objections(token, platform)) object(found, token.reference);
    }
  }
}

export function lint({ type, artifact, catalog, platform, bindings = [], policy = {} }) {
  const identity = { type, platform: platform ?? null, artifactHash: hash(artifact), catalogPin: hash(catalog) };
  const entries = new Set();
  function report(finding) {
    entries.add(canonical({ ...identity, ...finding }));
  }
  function gap(rule, remedy, binding = {}, severity = 'incomplete') {
    report({ rule, severity, location: { pointer: binding.pointer ?? '' }, part: binding.part ?? null,
      state: binding.state ?? null, actual: null, expected: null, evidence: binding, remedy });
  }
  if (!record(catalog)) gap('missing-catalog', 'Supply a merged catalog for this mode.');
  if (!Array.isArray(bindings) || !bindings.every(record)) {
    gap('invalid-bindings', 'Supply a list of part and state bindings.');
    bindings = [];
  }
  if (policy?.catalogPin && policy.catalogPin !== identity.catalogPin) {
    gap('catalog-pin-mismatch', 'Reconcile the catalog with the pinned version.', { pin: policy.catalogPin }, 'error');
  }
  if (!platforms.has(platform)) gap('unknown-platform', 'Declare the job platform.');
  for (const row of bindings) if (media(row) === null) gap('unsupported-condition', 'Use one supported CSS width condition.', row);
  let uses = [];
  if (type === 'ir' && record(artifact)) {
    if (policy?.requiredParent !== undefined && artifact.recipe?.parent !== policy.requiredParent) {
      report({ rule: 'whole-recipe-required', severity: 'error', location: { pointer: '/recipe/parent' },
        part: artifact.recipe?.id ?? null, state: null, actual: artifact.recipe?.parent ?? null,
        expected: policy.requiredParent, evidence: { requiredParent: policy.requiredParent },
        remedy: 'Reuse the complete required parent and only its named overrides.' });
    }
    for (const scope of [artifact.platform, artifact.recipe?.platform]) {
      if (scope && platforms.has(platform) && scope !== platform) {
        gap('platform-mismatch', 'Use an IR for the requested platform.', { platform: scope }, 'error');
      }
    }
    if (Array.isArray(artifact.styles)) {
      artifact.styles.forEach((style, index) => {
        const pointer = '/styles/' + index + '/role';
        const owner = bindings.find(row => row.pointer === pointer);
        if (media(style) === null || media(style) !== media(owner)) {
          gap('condition-mismatch', 'Preserve the binding condition on the style.', { pointer }, 'error');
        }
        if (!record(style) || !Object.hasOwn(style, 'role') || (style.role && typeof style.role === 'object')) {
          gap('missing-role', 'Declare the role of this style.', { pointer: '/styles/' + index + '/role' });
        }
      });
    }
    uses = irUses(artifact, bindings);
  } else if (['source-css', 'emitted-css'].includes(type) && typeof artifact === 'string') {
    uses = cssUses(artifact, catalog, gap);
  } else gap('unsupported-artifact', 'Supply an IR object or source or emitted CSS text.');
  if (!uses.length) gap('missing-coverage', 'Provide an artifact containing auditable style uses.');

  const matched = new Set();
  let outOfOrder;
  for (const [index, use] of uses.entries()) {
    const owners = bindings.filter(row => type === 'ir' ? row.pointer === use.location.pointer
      : row.selector === use.selector && row.property === use.property && media(row) === media(use));
    if (type === 'emitted-css' && (owners.length !== 1 || owners[0] !== bindings[index])) {
      outOfOrder ??= use.location;
    }
    for (const owner of owners) matched.add(owner);
    if (owners.length > 1) gap('ambiguous-binding', 'Provide exactly one purpose per use.', use.location);
    audit(use, owners.length === 1 ? owners[0] : {}, catalog, platform, report, type);
  }
  if (outOfOrder && !entries.size) {
    gap('emission-order', 'Emit each declaration once in the requested order.', outOfOrder, 'error');
  }
  for (const binding of bindings) {
    if (!matched.has(binding)) gap('missing-binding', 'Restore the required use at this binding.', binding);
  }
  const findings = [...entries].sort().map(item => JSON.parse(item)).sort((a, b) => {
    const left = a.location;
    const right = b.location;
    if (left.pointer !== right.pointer) {
      if (left.pointer === undefined || right.pointer === undefined) return left.pointer === undefined ? 1 : -1;
      return left.pointer < right.pointer ? -1 : 1;
    }
    return (left.line ?? 0) - (right.line ?? 0) || (left.column ?? 0) - (right.column ?? 0);
  });
  const unresolved = findings.filter(item => item.severity !== 'error');
  const missingChecks = [...new Set(unresolved.map(item => item.rule))].sort();
  const status = findings.some(item => item.severity === 'error') ? 'failed' : unresolved.length ? 'incomplete' : 'clean';
  return { ...identity, status, coverage: { uses: uses.length, matched: matched.size, required: bindings.length },
    findings, missingChecks, unresolved };
}

export function formatLint(report) {
  const { status, type, platform, artifactHash, catalogPin, findings, missingChecks } = report;
  const summary = [type + ' ' + platform + ' ' + status, 'artifact ' + artifactHash, 'catalog ' + catalogPin];
  if (missingChecks.length) summary.push('Missing checks: ' + missingChecks.join(', '));
  return [...summary, ...findings.map(item => {
    const { line, column, endColumn, pointer } = item.location;
    const where = line ? line + ':[' + column + ',' + endColumn + ')' : pointer || '<artifact>';
    return [where, item.severity, item.rule, item.part, item.state, item.subject,
      JSON.stringify(item.actual) + ' -> ' + JSON.stringify(item.expected), item.remedy].filter(Boolean).join(' ');
  })].join('\n');
}
