import { createRequire } from 'node:module';
import { resolve } from './openeasel.mjs';
const ts = createRequire(import.meta.url)('typescript');

// Match only the expression shapes the v1 emitter reproduces. Parentheses
// change neither this grammar nor the original evidence offsets.
function ungroup(node) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

const identifier = (node, name) => ts.isIdentifier(node) && node.text === name;
const literal = (node, value) => ts.isStringLiteral(node) && node.text === value;

function member(node, object, field) {
  node = ungroup(node);
  return ts.isPropertyAccessExpression(node) && !node.questionDotToken &&
    identifier(ungroup(node.expression), object) && identifier(node.name, field);
}

function directCall(node) {
  return ts.isCallExpression(node) && !node.questionDotToken && !node.typeArguments &&
    node.arguments.length === 1;
}

function arrow(node, count) {
  return ts.isArrowFunction(node) && !node.modifiers && !node.type && !node.typeParameters &&
    node.parameters.length === count;
}

function bindingFor(name, expr) {
  if (name === 'aria-label' && identifier(expr, 'label')) return 'name';
  if (name === 'title' && member(expr, 'item', 'hint')) return 'title';
  if (name === 'disabled' && member(expr, 'item', 'disabled')) return 'disabled';
  if (name === 'aria-current' && ts.isConditionalExpression(expr)) {
    const test = ungroup(expr.condition);
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        identifier(ungroup(test.left), 'active') && member(test.right, 'item', 'id') &&
        literal(ungroup(expr.whenTrue), 'page') && identifier(ungroup(expr.whenFalse), 'undefined')) return 'current';
  }
  if (name === 'onClick' && arrow(expr, 0)) {
    const call = ungroup(expr.body);
    if (directCall(call) && identifier(ungroup(call.expression), 'onSelect') &&
        member(call.arguments[0], 'item', 'id')) return 'activate';
  }
}

export function readRegion(source, { id, offset, collection = 'items' }) {
  const file = ts.createSourceFile('practice.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  if (file.parseDiagnostics.length) throw new Error('malformed JSX');
  if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(collection) || collection === 'item') throw new Error('collection');
  let region;
  function find(node) {
    if (ts.isJsxElement(node) && node.getStart(file) === offset) region = node;
    else ts.forEachChild(node, find);
  }
  find(file);
  if (!region) throw new Error('expected JSX element at ' + offset);
  const evidence = [];
  const gaps = ['outside selected JSX', 'styles', 'semantic ownership'];
  let sequence = 0;
  function record(node, kind, ast) {
    evidence.push({ node: node.id, kind, start: ast.getStart(file), end: ast.end });
  }
  function fail(ast) {
    throw new Error('unsupported syntax at ' + ast.getStart(file));
  }
  function element(ast, repeat = false) {
    if (!ts.isJsxElement(ast)) fail(ast);
    const opening = ast.openingElement;
    const tag = opening.tagName.getText(file);
    const node = { id: 'n' + ++sequence, tag, bindings: [], children: [] };
    record(node, 'element', opening);
    if (repeat) node.repeat = 'items';
    const seen = new Set();
    for (const attr of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attr)) fail(attr);
      const name = attr.name.getText(file);
      if (seen.has(name)) fail(attr);
      seen.add(name);
      const value = attr.initializer;
      if (!value) fail(attr);
      if (name === 'className' && ts.isStringLiteral(value)) {
        record(node, 'unchecked class', attr);
        continue;
      }
      if (ts.isJsxExpression(value) && (!value.expression || value.dotDotDotToken)) fail(attr);
      const expr = ts.isJsxExpression(value) ? ungroup(value.expression) : value;
      const binding = bindingFor(name, expr);
      if (binding) node.bindings.push(binding);
      else if (name === 'key' && member(expr, 'item', 'id')) node.key = 'item.id';
      else if (tag !== 'button' || name !== 'type' || !literal(expr, 'button')) fail(attr);
      record(node, binding ?? name, attr);
    }
    if (tag === 'button' && !seen.has('type')) fail(opening);
    for (const child of ast.children) {
      // A nonbreaking space survives JSX text normalization even on its own line.
      if (ts.isJsxText(child) && /^[ \t\r\n]*$/.test(child.text) && /[\r\n]/.test(child.text)) continue;
      if (ts.isJsxElement(child)) {
        node.children.push(element(child));
        continue;
      }
      if (!ts.isJsxExpression(child) || !child.expression || child.dotDotDotToken) fail(child);
      const expr = ungroup(child.expression);
      if (member(expr, 'item', 'label') && !node.text) {
        node.text = 'item.label';
        record(node, 'text', child.expression);
        continue;
      }
      if (!directCall(expr) || !member(expr.expression, collection, 'map')) fail(child);
      const fn = ungroup(expr.arguments[0]);
      if (!arrow(fn, 1)) fail(child);
      const [param] = fn.parameters;
      if (!identifier(param.name, 'item') || param.initializer || param.dotDotDotToken ||
          param.questionToken || param.type || param.modifiers) fail(child);
      const repeated = element(ungroup(fn.body), true);
      record(repeated, 'repeat', child.expression);
      node.children.push(repeated);
    }
    return node;
  }
  const recipe = { id, version: 1, platform: 'desktop', root: element(region) };
  resolve(recipe);
  return { recipe, evidence, gaps, end: region.end };
}
