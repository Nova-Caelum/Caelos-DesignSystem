import { createRequire } from 'node:module';

const ts = createRequire(import.meta.url)('typescript');
const access = (node, key) => ts.isPropertyAccessExpression(node) &&
  !node.questionDotToken && node.name.text === key;

function reactImport(id, key, checker, runtime = false) {
  if (!ts.isIdentifier(id)) return false;
  const declarations = checker.getSymbolAtLocation(id)?.declarations;
  if (declarations?.length !== 1 || !ts.isImportSpecifier(declarations[0])) return false;
  const spec = declarations[0], clause = spec.parent.parent;
  return (!runtime || (!spec.isTypeOnly && !clause.isTypeOnly)) &&
    (spec.propertyName ?? spec.name).text === key && clause.parent.moduleSpecifier.text === 'react';
}

// Only classify direct argument/assignment syntax. This identifies the host's
// inputs, never proof that a handler ran or a ref cannot later affect a style.
export function hostInput(object, checker) {
  const parent = object.parent;
  const history = n => access(n, 'history') && ts.isIdentifier(n.expression) &&
    n.expression.text === 'window' && !checker.getSymbolAtLocation(n.expression);
  if (ts.isCallExpression(parent) && parent.arguments[0] === object &&
      (access(parent.expression, 'pushState') || access(parent.expression, 'replaceState')) &&
      history(parent.expression.expression) && object.properties.every(p =>
        ts.isSpreadAssignment(p) ? access(p.expression, 'state') && history(p.expression.expression) :
        ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text !== '__proto__' &&
        literal(p.initializer))) return 'history';

  if (ts.isNewExpression(parent) && parent.arguments?.length === 2 && parent.arguments[1] === object &&
      ts.isIdentifier(parent.expression) && parent.expression.text === 'PointerEvent' &&
      !checker.getSymbolAtLocation(parent.expression)) {
    const keys = ['bubbles', 'pointerId', 'isPrimary', 'pointerType', 'button', 'buttons', 'clientX', 'clientY'];
    if (object.properties.every(p => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        ts.isIdentifier(p.name) && keys.includes(p.name.text) &&
        (ts.isPropertyAssignment(p) ? literal(p.initializer) :
          !p.objectAssignmentInitializer && checker.getShorthandAssignmentValueSymbol(p))))
      return 'pointer-event';
  }

  if (ts.isNewExpression(parent) && parent.arguments?.length === 2 && parent.arguments[1] === object &&
      ts.isStringLiteral(parent.arguments[0]) && access(parent.expression, 'DateTimeFormat') &&
      ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Intl' &&
      !checker.getSymbolAtLocation(parent.expression.expression)) {
    const option = value => ts.isStringLiteral(value) ||
      (ts.isIdentifier(value) && value.text === 'undefined' && checker.isUndefinedSymbol(checker.getSymbolAtLocation(value)));
    if (object.properties.every(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) &&
        ['month', 'day', 'year', 'weekday', 'hour', 'minute', 'second'].includes(p.name.text) &&
        (option(p.initializer) || (ts.isConditionalExpression(p.initializer) &&
          ts.isIdentifier(p.initializer.condition) && option(p.initializer.whenTrue) &&
          option(p.initializer.whenFalse))))) return 'date-time';
  }

  if (!ts.isBinaryExpression(parent) || parent.right !== object ||
      parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !access(parent.left, 'current') ||
      !ts.isIdentifier(parent.left.expression)) return;
  const decl = checker.getSymbolAtLocation(parent.left.expression)?.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) ||
      !ts.isIdentifier(decl.name) || !decl.initializer || !ts.isCallExpression(decl.initializer) ||
      !reactImport(decl.initializer.expression, 'useRef', checker, true)) return;
  let fn = parent;
  while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
  const arg = fn?.parameters[0];
  if (!arg?.type || !ts.isTypeReferenceNode(arg.type) || !ts.isIdentifier(arg.name) ||
      !reactImport(arg.type.typeName, 'PointerEvent', checker)) return;
  let fields = 0;
  for (const prop of object.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || prop.name.text === '__proto__') return;
    const value = prop.initializer;
    if (literal(value)) continue;
    if (!ts.isPropertyAccessExpression(value) || !ts.isIdentifier(value.expression) ||
        !['pointerId', 'clientX', 'clientY', 'timeStamp'].includes(value.name.text) ||
        checker.getSymbolAtLocation(value.expression)?.valueDeclaration !== arg) return;
    fields++;
  }
  if (fields) return 'pointer';
}

function literal(node) {
  return ts.isNumericLiteral(node) || ts.isStringLiteral(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind);
}

function member(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
    return node.argumentExpression.text;
}

function receiver(node) {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ||
      ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  return node;
}

// A runtime write is a distinct occurrence even when it clears an inline
// value. Keep unsupported syntax as a gap rather than guessing the property.
export function styleWrite(node) {
  let target, value;
  if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
    target = receiver(node.left);
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) value = node.right;
  } else if (ts.isCallExpression(node) || ts.isDeleteExpression(node)) {
    target = receiver(node.expression);
  } else if (ts.isPostfixUnaryExpression(node) || (ts.isPrefixUnaryExpression(node) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator))) {
    target = receiver(node.operand);
  } else return;
  if (ts.isCallExpression(node) && member(target) === 'assign' &&
      target.expression.getText() === 'Object' && node.arguments[0] &&
      member(receiver(node.arguments[0])) === 'style') return { unsupported: true };
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
  const style = receiver(target.expression);
  if (member(style) !== 'style') {
    if (member(target) === 'style') return { unsupported: true };
    return;
  }
  const property = member(target);
  if (ts.isCallExpression(node) && ['item', 'getPropertyValue', 'getPropertyPriority'].includes(property)) return;
  if (!value || !property || property === 'cssText') return { unsupported: true };
  return { target: style.expression.getText(), property, value };
}
