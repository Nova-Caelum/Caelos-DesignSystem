import { createRequire } from 'node:module';
import { resolve } from './openeasel.mjs';
const ts = createRequire(import.meta.url)('typescript');

// Exact source forms only. Treat unknown expressions as gaps, never evaluate them.
const attributes = new Map([
  ['aria-label={label}', 'name'],
  ['title={item.hint}', 'title'],
  ["aria-current={active === item.id ? 'page' : undefined}", 'current'],
  ['disabled={item.disabled}', 'disabled'],
  ['onClick={() => onSelect(item.id)}', 'activate'],
]);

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
      const form = attr.getText(file);
      const binding = attributes.get(form);
      if (binding) node.bindings.push(binding);
      else if (form === 'key={item.id}') node.key = 'item.id';
      else if (name === 'className' && attr.initializer && ts.isStringLiteral(attr.initializer)) {
        record(node, 'unchecked class', attr);
        continue;
      } else if (tag !== 'button' || form !== 'type="button"') fail(attr);
      record(node, binding ?? name, attr);
    }
    if (tag === 'button' && !seen.has('type')) fail(opening);
    for (const child of ast.children) {
      if (ts.isJsxText(child) && !child.text.trim() && /[\r\n]/.test(child.text)) continue;
      if (ts.isJsxElement(child)) {
        node.children.push(element(child));
        continue;
      }
      if (!ts.isJsxExpression(child) || !child.expression || child.dotDotDotToken) fail(child);
      const expr = child.expression;
      if (expr.getText(file) === 'item.label' && !node.text) {
        node.text = 'item.label';
        record(node, 'text', expr);
        continue;
      }
      if (!ts.isCallExpression(expr) || expr.expression.getText(file) !== collection + '.map' ||
          expr.questionDotToken || expr.arguments.length !== 1) fail(child);
      const fn = expr.arguments[0];
      if (!ts.isArrowFunction(fn) || fn.modifiers || fn.parameters.length !== 1 ||
          fn.parameters[0].getText(file) !== 'item') fail(child);
      let body = fn.body;
      while (ts.isParenthesizedExpression(body)) body = body.expression;
      const repeated = element(body, true);
      record(repeated, 'repeat', expr);
      node.children.push(repeated);
    }
    return node;
  }
  const recipe = { id, version: 1, platform: 'desktop', root: element(region) };
  resolve(recipe);
  return { recipe, evidence, gaps, end: region.end };
}
