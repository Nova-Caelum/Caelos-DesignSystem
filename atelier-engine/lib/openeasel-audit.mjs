import { createRequire } from 'node:module';
import { checkContract } from './openeasel-contract.mjs';
import { isDeepStrictEqual } from 'node:util';
import { hash, media, lint } from './openeasel-lint.mjs';
import { resolve } from './openeasel.mjs';
import { resolveV2 } from './openeasel-portable.mjs';

export { formatLint } from './openeasel-lint.mjs';
const ts = createRequire(import.meta.url)('typescript');
const jsFile = 'components.js';
const cssFile = 'components.css';
const states = new Map([['default', ''], ['hover', ':hover'], ['focus', ':focus-visible'],
  ['pressed', ':active'], ['disabled', ':disabled'], ['current', '[aria-current]'], ['selected', '[aria-pressed=true]']]);

// Reviewed static helper bodies, in module order, joined with LF. Changes to runtime helpers
// (especially normalize and keyed) need independent review before trusting the render tree.
const helpers = {
  1: '6b57b48c3a30f30080c13efcfceecf458b25b2e8b6feab9d4d5aaaa315cf853f',
  2: 'f83883c997f73eabdcbacb1e297f1a44d07a7ffb498d05d20d78caec4a34a96e',
};

function at(node) {
  const file = node.getSourceFile();
  const start = node.getStart();
  const { line, character } = file.getLineAndCharacterOfPosition(start);
  const end = file.getLineAndCharacterOfPosition(node.end);
  return { file: jsFile, line: line + 1, column: character + 1, endLine: end.line + 1, endColumn: end.character + 1 };
}

function unsupported(node) {
  const error = Error('unsupported JavaScript');
  error.node = node;
  throw error;
}

const call = (node, name, length) => ts.isCallExpression(node) && !node.questionDotToken &&
  node.expression.getText() === name && node.arguments.length === length;
const arrow = (node, args) => ts.isArrowFunction(node) && !node.modifiers &&
  node.parameters.map(p => p.getText()).join(',') === args;

function readValue(node, modern) {
  if (ts.isParenthesizedExpression(node)) return readValue(node.expression, modern);
  if (ts.isStringLiteral(node)) return { literal: node.text };
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword ||
      ts.isNumericLiteral(node) || (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand))) {
    return { literal: JSON.parse(node.getText()) };
  }
  if (modern && ts.isElementAccessExpression(node) && !node.questionDotToken && ts.isStringLiteral(node.argumentExpression)) {
    const name = node.argumentExpression.text;
    if (node.expression.getText() === 'p' && !name.includes('.')) return name;
    if (node.expression.getText() === 'item') return 'item.' + name;
  }
  if (!modern && /^(?:active|label|item\.(?:id|hint|label|disabled))$/.test(node.getText())) return node.getText();
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
    return { eq: [readValue(node.left, modern), readValue(node.right, modern)] };
  }
  if (call(node, 'label', 2) && ts.isStringLiteral(node.arguments[1])) {
    return { label: readValue(node.arguments[0], modern), part: node.arguments[1].text };
  }
  if (ts.isConditionalExpression(node) && node.whenTrue.getText() === '"page"' && node.whenFalse.getText() === 'undefined') {
    return { current: readValue(node.condition, modern) };
  }
  return unsupported(node);
}

function readEvent(node, modern) {
  let guard = null;
  if (ts.isConditionalExpression(node) && node.whenTrue.getText() === 'undefined') {
    guard = readValue(node.condition, modern);
    node = node.whenFalse;
  }
  if (!arrow(node, '') || !ts.isCallExpression(node.body) || node.body.questionDotToken) return unsupported(node);
  const action = modern ? readValue(node.body.expression, true) : node.body.expression.getText();
  return { guard, action, args: node.body.arguments.map(arg => readValue(arg, modern)) };
}

function expectedProps(node, modern, variant, className) {
  const result = new Map();
  if (variant) result.set('data-variant', { literal: variant });
  if (className) result.set('className', { literal: className });
  if (node.key) result.set('key', node.key);
  if (node.tag === 'button') result.set('type', { literal: 'button' });
  if (modern) {
    if (node.role) result.set('role', { literal: node.role });
    if (node.decorative) result.set('aria-hidden', { literal: true });
    if (node.name) result.set('aria-label', { label: node.name, part: node.id });
    if (node.title) result.set('title', node.title);
    if (node.current) result.set('aria-current', { current: node.current });
    if (node.disabled) result.set('disabled', node.disabled);
    if (node.selected) result.set('aria-pressed', node.selected);
    if (node.activate) result.set('onClick', { ...node.activate, guard: node.disabled });
  } else {
    const bound = key => node.bindings.includes(key);
    if (bound('name')) result.set('aria-label', 'label');
    if (bound('title')) result.set('title', 'item.hint');
    if (bound('current')) result.set('aria-current', { current: { eq: ['active', 'item.id'] } });
    if (bound('disabled')) result.set('disabled', 'item.disabled');
    if (bound('activate')) result.set('onClick', { action: 'onSelect', args: ['item.id'], guard: null });
  }
  return result;
}

function inspectTree(ast, recipe, classes, compare) {
  const modern = recipe.version === 2;
  const required = new Set();
  function visit(expr, node, heading = false, fields) {
    if (modern && node.repeat) fields = recipe.props[node.repeat].fields;
    if (modern && ['h1','h2','h3','h4'].includes(node.tag)) heading = !node.name;
    const check = (name, actual, expected, location = expr) =>
      compare('output-' + name, actual, expected, at(location), node.id);
    let list, key, when;
    if (modern && call(expr, 'keyed', 3)) {
      const [items, field, callback] = expr.arguments;
      if (!ts.isStringLiteral(field) || !arrow(callback, 'item')) return unsupported(expr);
      list = readValue(items, modern);
      key = 'item.' + field.text;
      expr = callback.body;
    } else if (!modern && call(expr, 'items.map', 1)) {
      const [callback] = expr.arguments;
      if (!arrow(callback, 'item')) return unsupported(expr);
      list = 'items';
      expr = callback.body;
    }
    check('repeat', list, node.repeat);
    if (modern) check('repeat-key', key, node.key);
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    if (ts.isConditionalExpression(expr) && expr.whenFalse.kind === ts.SyntaxKind.NullKeyword) {
      when = readValue(expr.condition, modern);
      expr = expr.whenTrue;
    }
    check('when', when, node.when);
    if (!ts.isCallExpression(expr) || expr.questionDotToken || expr.expression.getText() !== 'h' ||
        expr.arguments.length < 2) return unsupported(expr);
    const [tag, attrs, ...children] = expr.arguments;
    if (!ts.isStringLiteral(tag) || !ts.isObjectLiteralExpression(attrs)) return unsupported(expr);
    check('tag', tag.text, node.tag, tag);
    const expected = expectedProps(node, modern, node === recipe.root && recipe.variant, classes.get(node.id));
    const seen = new Set();
    for (const prop of attrs.properties) {
      if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) return unsupported(prop);
      const name = prop.name.text;
      if (seen.has(name)) return unsupported(prop);
      seen.add(name);
      if (!expected.has(name)) {
        check('extra-prop', prop.getText(), undefined, prop);
        continue;
      }
      const value = name === 'onClick' ? readEvent(prop.initializer, modern) : readValue(prop.initializer, modern);
      check(name, value, expected.get(name), prop.initializer);
      expected.delete(name);
    }
    for (const [name, value] of expected) check(name, undefined, value, attrs);
    if (!modern) {
      if (node.bindings.includes('activate')) required.add('onSelect');
      if (node.bindings.includes('name')) required.add('label');
      if (node.bindings.includes('current')) required.add('active');
    }
    if (node.text || node.slot) {
      check('child-count', children.length, 1);
      const spec = heading && typeof node.text === 'string'
        ? (node.text.startsWith('item.') ? fields[node.text.slice(5)] : recipe.props[node.text]) : null;
      const named = spec && spec.type !== 'number' && (!spec.optional || 'default' in spec);
      const guarded = named || (modern && node.tag === 'button' && !node.name);
      const text = guarded ? { label: node.text, part: node.id } : node.text ?? node.slot;
      if (children.length) check('content', readValue(children[0], modern), text, children[0]);
    } else {
      check('child-count', children.length, node.children.length);
      for (let i = 0; i < Math.min(children.length, node.children.length); i++) visit(children[i], node.children[i], heading, fields);
    }
  }
  visit(ast, recipe.root);
  return required;
}

function inspectModule(source, recipe, classes, compare) {
  const file = ts.createSourceFile(jsFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const modern = recipe.version === 2;
  if (file.parseDiagnostics.length || file.statements.length !== (modern ? 11 : 4)) return unsupported(file);
  const { statements } = file;
  const imports = modern ? 'createElement as h, isValidElement' : 'createElement as h';
  if (statements[0].getText() !== 'import { ' + imports + ' } from "react";') return unsupported(statements[0]);
  const runtime = statements.slice(1, modern ? 8 : 3);
  if (hash(runtime.map(s => s.getText()).join('\n')) !== helpers[recipe.version]) return unsupported(runtime[0]);
  if (modern) {
    for (const [index, name] of [[8, 'props'], [9, 'actions']]) {
      const stmt = statements[index];
      if (!ts.isVariableStatement(stmt) || !stmt.getText().startsWith('const ' + name + ' = ') ||
          stmt.declarationList.declarations.length !== 1) return unsupported(stmt);
      const init = stmt.declarationList.declarations[0].initializer;
      compare('output-' + name, JSON.parse(init.getText()), recipe[name], at(init), recipe.root.id);
    }
  }
  const fn = statements.at(-1);
  const signature = modern ? 'Component(input)' : 'Practice({ items, active, label, onSelect })';
  if (!ts.isFunctionDeclaration(fn) || !fn.body ||
      source.slice(fn.getStart(), fn.body.getStart()).trim() !== 'export default function ' + signature) return unsupported(fn);
  const body = fn.body.statements;
  const result = body.at(-1);
  if (!result || !ts.isReturnStatement(result) || !result.expression) return unsupported(fn);
  const required = inspectTree(result.expression, recipe, classes, compare);
  const preamble = modern ? ['const p = normalize(input, props, actions);'] : ['validateItems(items);',
    ...[...required].map(key => 'if (!(typeof ' + key + ' === "' + (key === 'onSelect' ? 'function' : 'string') +
      '")) throw new Error("invalid host binding");')];
  if (!isDeepStrictEqual(body.slice(0, -1).map(s => s.getText()), preamble)) return unsupported(fn);
}

function styleTargets({ recipe, styles }, bindings, classes, gap) {
  const rows = bindings.map(({ part, state, property }, i) => [part, state, property, styles[i]?.role, ...(media(bindings[i]) ? [media(bindings[i])] : [])]);
  const scope = hash([recipe.id, recipe.version, recipe.platform, rows]).slice(0, 16);
  return bindings.map((row, i) => {
    if (!states.has(row.state) || typeof row.property !== 'string' || !row.property || row.pointer !== '/styles/' + i + '/role') {
      gap('unsupported-target', 'Supply an ordered style binding with a supported state.', { pointer: row.pointer }, row.part);
    }
    if (!classes.has(row.part)) classes.set(row.part, 'oe-' + scope + '-' + (classes.size + 1));
    return { ...row, ...(row.selector && {sourceSelector:row.selector}), selector: '.' + classes.get(row.part) + states.get(row.state) };
  });
}

export function audit({ type, artifact, ir, catalog, bindings, platform, parents = {}, policy = {} }) {
  const identity = { type, platform: platform ?? null, artifactHash: hash(artifact), catalogPin: hash(catalog) };
  if (type === 'recipe') ir = artifact;
  const findings = [];
  const recipePin = hash(ir?.recipe);
  const coverage = {};
  const recipePath = { pointer: '/recipe' };
  function issue(rule, severity, actual, expected, location, part, remedy) {
    findings.push({ ...identity, rule, severity, location, part: part ?? null, state: null, actual: actual ?? null,
      expected: expected ?? null, evidence: { recipe: recipePin, location }, remedy });
  }
  function compare(rule, actual, expected, location, part) {
    if (!isDeepStrictEqual(actual, expected)) issue(rule, 'error', actual, expected, location, part,
      'Quarantine this output and reconcile it with the bound recipe.');
  }
  function gap(rule, remedy, location = recipePath, part) {
    issue(rule, 'incomplete', null, null, location, part, remedy);
  }
  function roles(kind, input, targets) {
    const report = lint({ type: kind, artifact: input, catalog, bindings: targets, platform, policy });
    coverage[kind] = report.coverage;
    findings.push(...report.findings);
  }

  function inspect() {
    if (!['recipe', 'delivery'].includes(type)) return gap('unsupported-artifact', 'Supply a recipe or delivery.');
    roles('ir', ir, bindings);
    const recipe = ir?.recipe;
    if (!recipe || ![1, 2].includes(recipe.version)) return gap('unsupported-recipe', 'Supply a V1 or V2 recipe.');
    const registry = new Map(Object.entries(parents));
    let resolved;
    try {
      resolved = recipe.version === 2 ? resolveV2(recipe, registry) : { ...recipe, root: resolve(recipe, registry) };
    } catch (error) {
      const missing = /missing parent/.test(error.message);
      issue(missing ? 'missing-parent' : 'invalid-recipe', missing ? 'incomplete' : 'error', error.message, null,
        recipePath, recipe.id, 'Resolve the complete parent chain and validate the behavior contract.');
      return;
    }
    if (!Array.isArray(ir.styles) || !Array.isArray(bindings) || bindings.some(row => !row || typeof row !== 'object')) {
      return gap('missing-bindings', 'Supply the complete input style bindings.');
    }
    const classes = new Map();
    const targets = styleTargets(ir, bindings, classes, gap);
    const nodes = new Map();
    function collect(node) {
      nodes.set(node.id, node);
      node.children.forEach(collect);
    }
    collect(resolved.root);
    for (const { part, pointer } of targets) {
      if (!nodes.has(part)) issue('unknown-part', 'error', part, null, { pointer }, part, 'Bind to a node in the resolved recipe.');
    }
    if (type === 'recipe') return;
    const files = artifact?.files;
    const trace = artifact?.manifest?.trace;
    if (!Array.isArray(trace) || !Array.isArray(artifact?.bindings)) {
      gap('missing-handoff', 'Supply the emitted event trace and binding map.', { pointer: '/manifest/trace' });
    } else {
      compare('output-bindings', artifact.bindings, targets, { pointer: '/bindings' });
      compare('trace-count', trace.length, nodes.size, { pointer: '/manifest/trace' });
      const pointers = new Map();
      for (const { part, pointer } of targets) {
        if (!pointers.has(part)) pointers.set(part, []);
        pointers.get(part).push(pointer);
      }
      let index = 0;
      for (const [id, node] of nodes) {
        const action = node.bindings?.includes('activate') ? { action: 'onSelect', args: ['item.id'] } : node.activate ?? null;
        compare('trace-node', trace[index], { id, tag: node.tag, action, key: node.key ?? null,
          className: classes.get(id) ?? null, bindings: pointers.get(id) ?? [] }, { pointer: '/manifest/trace/' + index }, id);
        index++;
      }
    }
    checkContract({artifact,ir,bindings,catalog,parents,resolved},compare,gap);
    roles('emitted-css', files?.[cssFile], targets);
    if (!files?.[jsFile] || typeof files[jsFile] !== 'string') {
      return gap('missing-js', 'Supply the emitted component module.', { file: jsFile });
    }
    try {
      inspectModule(files[jsFile], resolved, classes, compare);
    } catch (error) {
      gap('unsupported-js', 'Supply a parseable module in the reviewed React grammar.', error.node ? at(error.node) : { file: jsFile });
    }
  }

  try {
    inspect();
  } catch {
    gap('audit-error', 'Check the input records and tool availability.');
  }
  findings.sort((a, b) => {
    const x = a.location, y = b.location;
    const left = x.file ?? x.pointer ?? '', right = y.file ?? y.pointer ?? '';
    return (left < right ? -1 : left > right ? 1 : 0) || (x.line ?? 0) - (y.line ?? 0) ||
      (x.column ?? 0) - (y.column ?? 0) || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0);
  });
  const unresolved = findings.filter(item => item.severity !== 'error');
  const missingChecks = [...new Set(unresolved.map(item => item.rule))].sort();
  const status = findings.some(item => item.severity === 'error') ? 'failed' : unresolved.length ? 'incomplete' : 'clean';
  return { ...identity, status, coverage, findings, missingChecks, unresolved };
}
