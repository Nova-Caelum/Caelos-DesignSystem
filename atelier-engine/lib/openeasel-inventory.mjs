import { hostInput, styleWrite } from './openeasel-interactions.mjs';
import { configFile, localPaths } from './openeasel-paths.mjs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const ts = createRequire(import.meta.url)('typescript');
const extensions = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.cts', '.mjs', '.cjs'];

// Offsets are UTF-16 code units, with exclusive ends, even after astral characters.
function span(node) {
  return { file: node.getSourceFile().fileName, start: node.getStart(), end: node.end };
}

function unwrap(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
         ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) {
    node = node.expression;
  }
  return node;
}

function resolve(files, from, name) {
  const path = posix.join(posix.dirname(from), name);
  const stem = path.replace(/\.[cm]?jsx?$/, '');
  return [path, ...extensions.map(ext => stem + ext), ...extensions.map(ext => path + '/index' + ext)]
    .find(file => Object.hasOwn(files, file));
}

// The virtual compiler host can bind aliases and scoped declarations. It has no
// default lib, filesystem fallback, package loader, evaluation or emit capability.
function closure({ files, entry, externals = [] }, gaps) {
  if (!Object.hasOwn(files, entry)) throw new Error('Missing inventory entry');
  const sources = new Map(), imports = [], targets = new Map();
  const mappedPath = localPaths(files);
  const queue = new Set([entry]);
  for (const file of queue) {
    if (typeof files[file] !== 'string' || posix.isAbsolute(file) || posix.normalize(file) !== file ||
        file.startsWith('../') || file.includes('\\') || !extensions.includes(posix.extname(file))) {
      throw new Error('Expected a relative TypeScript or JavaScript source path');
    }
    const source = ts.createSourceFile(file, files[file], ts.ScriptTarget.Latest, true);
    sources.set(file, source);
    for (const { start, length } of source.parseDiagnostics) {
      gaps.push({ file, start, end: start + length, reason: 'parse error' });
    }
    function visit(node) {
      let specifier;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
      if (ts.isExternalModuleReference(node)) specifier = node.expression;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          node.expression.getText() === 'require')) {
        specifier = node.arguments[0] ?? node;
      }
      if (specifier) {
        const name = ts.isStringLiteralLike(specifier) ? specifier.text : null;
        const relative = name && /^\.\.?\//.test(name);
        const mapped = relative ? undefined : mappedPath(file, name);
        const target = relative ? resolve(files, file, name) : mapped;
        const external = !!name && !relative && mapped === undefined && externals.includes(name);
        const typeOnly = /\.(?:[cm]?ts|tsx)$/.test(file) && (
          (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) ||
          (ts.isExportDeclaration(node) && node.isTypeOnly));
        imports.push({ ...span(specifier), name, target: target ?? null, external,
          ...(typeOnly && { typeOnly: true }) });
        if (target) {
          targets.set(file + '\0' + name, target);
          queue.add(target);
        } else if (!external) gaps.push({ ...span(specifier), reason: 'unresolved import' });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const program = ts.createProgram([...queue], { noLib: true, noEmit: true, types: [], allowJs: true,
    jsx: ts.JsxEmit.Preserve }, {
    getSourceFile: file => sources.get(file), fileExists: file => sources.has(file),
    readFile: file => sources.get(file)?.text, getCurrentDirectory: () => '',
    getCanonicalFileName: file => file, useCaseSensitiveFileNames: () => true,
    getDefaultLibFileName: () => '', getNewLine: () => '\n',
    resolveModuleNames: (names, file) => names.map(name => {
      const target = targets.get(file + '\0' + name);
      return target ? { resolvedFileName: target, extension: posix.extname(target) } : undefined;
    }),
  });
  return { sources, imports, checker: program.getTypeChecker() };
}

function reference(expr, checker) {
  const node = unwrap(expr);
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return;
  if (ts.isPropertyAccessExpression(node)) {
    const root = reference(node.expression, checker);
    if (root && ts.isObjectLiteralExpression(unwrap(root))) {
      // Type-only constraints can leave the inferred type unknown. Read only
      // explicit properties, stopping at anything that might replace the key.
      for (const prop of unwrap(root).properties.slice().reverse()) {
        if (!prop.name || keyOf(prop.name) === null) return;
        if (keyOf(prop.name) === node.name.text) return prop.initializer;
      }
      return;
    }
  }
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const decl = symbol?.valueDeclaration;
  if (decl && ts.isVariableDeclaration(decl) && decl.parent.flags & ts.NodeFlags.Const) return decl.initializer;
  if (decl && (ts.isPropertyAssignment(decl) || ts.isExportAssignment(decl))) return decl.initializer ?? decl.expression;
}

function context(node) {
  const conditions = [];
  for (let p = node.parent; p; node = p, p = p.parent) {
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) &&
        ['map', 'flatMap'].includes(p.expression.name.text) && p.arguments[0] === node) {
      conditions.push('repeat(' + p.expression.expression.getText() + ')');
    } else if (ts.isConditionalExpression(p) && node !== p.condition) {
      conditions.push(node === p.whenTrue ? p.condition.getText() : '!(' + p.condition.getText() + ')');
    } else if (ts.isIfStatement(p) && node !== p.expression) {
      conditions.push(node === p.thenStatement ? p.expression.getText() : '!(' + p.expression.getText() + ')');
    } else if (ts.isBinaryExpression(p) && p.right === node) {
      const left = p.left.getText();
      if (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) conditions.push(left);
      if (p.operatorToken.kind === ts.SyntaxKind.BarBarToken) conditions.push('!(' + left + ')');
      if (p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) conditions.push('(' + left + ') == null');
    }
  }
  return conditions.reverse();
}

function keyOf(name) {
  if (ts.isComputedPropertyName(name)) {
    name = unwrap(name.expression);
    if (!ts.isStringLiteralLike(name) && !ts.isNumericLiteral(name)) return null;
  }
  return name.text ?? name.getText();
}

function roleOf(name, jsx) {
  if (name === 'className' || name === 'class') return 'className';
  if (/^on[A-Z]/.test(name)) return 'action';
  if (jsx && name !== 'style') return 'prop';
  if (/^(variants|defaultVariants|compoundVariants)$/.test(name)) return 'variant';
  return 'style';
}

function stateOf(path) {
  return path.filter((part, index) =>
    /^[:_&@]|^\[|^(hover|focus|active|pressed|selected|disabled|checked|expanded|invalid|loading)$/i.test(part) ||
    ['states', 'variants'].includes(path[index - 1]) || path[index - 2] === 'variants');
}

function classification(expression) {
  if (!expression) return 'implicit';
  const node = unwrap(expression);
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) return 'literal';
  if (ts.isLiteralExpression(node) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword,
      ts.SyntaxKind.NullKeyword].includes(node.kind)) return 'literal';
  if (ts.isObjectLiteralExpression(node)) return 'object';
  if (ts.isArrayLiteralExpression(node)) return 'array';
  if (ts.isConditionalExpression(node)) return 'conditional';
  return 'binding';
}

// Preserve each authored occurrence. Project spread members into their use site
// with a separate provenance chain, so two uses of one literal stay distinct.
export function inventory(input) {
  const gaps = [], occurrences = [];
  const { sources, imports, checker } = closure(input, gaps);
  const files = [...sources].map(([file, source]) => ({
    file, sha256: createHash('sha256').update(source.text).digest('hex'),
  }));

  if (Object.hasOwn(input.files, configFile)) {
    files.push({ file: configFile, sha256: createHash('sha256').update(input.files[configFile]).digest('hex') });
  }
  const referenced = new Set();
  const authored = new Map();
  const writes = new Map();
  // Independent syntax census catches an unsupported branch even when both the
  // extraction and a replay would otherwise silently skip the same property.
  function census(node) {
    const write = styleWrite(node);
    if (write) writes.set(node, write);
    if (ts.isIdentifier(node) && node.parent.name !== node) {
      const init = reference(node, checker);
      if (init) referenced.add(init);
    }
    if (ts.isJsxAttribute(node) || ts.isJsxSpreadAttribute(node) ||
        (node.parent && ts.isObjectLiteralExpression(node.parent))) {
      authored.set(key(node), node);
    }
    ts.forEachChild(node, census);
  }
  const key = node => node.getSourceFile().fileName + ':' + node.getStart() + ':' + node.end;
  for (const source of sources.values()) census(source);

  function usage(node) {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isJsxAttributes(p)) return 'jsx';
      if (ts.isVariableDeclaration(p)) return referenced.has(p.initializer) ? 'referenced' : 'unreferenced';
      if (ts.isExportAssignment(p)) return 'export';
    }
    return 'unknown';
  }

  function gap(node, reason) {
    gaps.push({ ...span(node), reason });
  }

  function record(node, path, role, value, via, location = span(node)) {
    const { file, start, end } = location;
    if (role !== 'class') authored.delete(key(node));
    const id = [file + ':' + start + ':' + end, ...via].join('@');
    const raw = sources.get(file).text.slice(start, end);
    const item = {
      id, ...location, path, role, classification: classification(value), raw,
      expression: role === 'class' ? raw : (value?.getText() ?? 'true'),
      usage: via.length ? 'projected' : usage(node), state: stateOf(path),
      conditions: context(node), via, overrides: [], winner: id,
    };
    if (value && ts.isConditionalExpression(unwrap(value))) item.test = unwrap(value).condition.getText();
    occurrences.push(item);
    return item;
  }

  function checkStyle(expr, seen = new Set()) {
    const node = unwrap(expr);
    if (seen.has(node)) return gap(node, 'cyclic style reference');
    seen.add(node);
    if (ts.isConditionalExpression(node)) {
      checkStyle(node.whenTrue, new Set(seen));
      checkStyle(node.whenFalse, new Set(seen));
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) checkStyle(element, new Set(seen));
    } else if (classification(node) === 'binding') {
      const ref = reference(node, checker);
      if (ref) checkStyle(ref, seen);
      else gap(node, 'dynamic style');
    }
  }

  // Resolve the identifier's declaration, never just its spelling. A component
  // parameter can shadow an import. This records syntax, not a cascade winner.
  function moduleRef(node) {
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken ||
        !ts.isIdentifier(node.expression)) return;
    const decls = checker.getSymbolAtLocation(node.expression)?.declarations;
    if (decls?.length !== 1 || !ts.isImportClause(decls[0]) || decls[0].isTypeOnly) return;
    const spec = decls[0].parent.moduleSpecifier;
    if (!ts.isStringLiteral(spec) || !spec.text.endsWith('.module.css')) return;
    return { ...span(spec), key: node.name.text };
  }

  function joinedModules(call) {
    const method = (n, key) => ts.isCallExpression(n) && !n.questionDotToken &&
      ts.isPropertyAccessExpression(n.expression) && !n.expression.questionDotToken &&
      n.expression.name.text === key && n.arguments.length === 1;
    if (!method(call, 'join') || !ts.isStringLiteral(call.arguments[0]) || call.arguments[0].text !== ' ') return;
    const filter = call.expression.expression;
    if (!method(filter, 'filter')) return;
    const predicate = filter.arguments[0], array = filter.expression.expression;
    if (!ts.isIdentifier(predicate) || predicate.text !== 'Boolean' || checker.getSymbolAtLocation(predicate) ||
        !ts.isArrayLiteralExpression(array) || !array.elements.length) return;
    return array.elements.every(e => moduleRef(e) || (ts.isBinaryExpression(e) &&
      ts.isIdentifier(e.left) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      moduleRef(e.right))) ? array : undefined;
  }
  function classes(expr, path, via, seen = new Set()) {
    const node = unwrap(expr);
    if (seen.has(node)) return gap(node, 'cyclic class reference');
    seen.add(node);
    const descend = child => classes(child, path, via, new Set(seen));
    const ref = moduleRef(node), joined = joinedModules(node);
    if (ref) {
      const item = record(node, [...path, ref.key], 'class', node, via);
      item.moduleRef = ref;
      gap(node, 'unverified module export');
    } else if (ts.isTemplateExpression(node)) {
      // Only whole tokens separated by whitespace. Never split a computed
      // token into plausible-looking fragments or interpret an escaped name.
      const parts = [node.head, ...node.templateSpans.map(s => s.literal)];
      if (parts.some((p, i) => (i && p.text && !/^\s/.test(p.text)) ||
          (i < parts.length - 1 && p.text && !/\s$/.test(p.text)) ||
          (i && i < parts.length - 1 && !p.text) || p.getText().includes('\\')) ||
          node.templateSpans.some(s => !moduleRef(s.expression))) return gap(node, 'dynamic class name');
      for (const [i, part] of parts.entries()) {
        if (i) descend(node.templateSpans[i - 1].expression);
        for (const match of part.text.matchAll(/\S+/gu)) {
          const start = part.getStart() + 1 + match.index;
          const token = record(part, [...path, match[0]], 'class', part, via,
            { ...span(part), start, end: start + match[0].length });
          token.state.push(...match[0].split(':').slice(0, -1));
        }
      }
    } else if (ts.isStringLiteralLike(node)) {
      const literal = node.getText().slice(1, -1);
      if (literal !== node.text || literal.includes('\\')) return gap(node, 'escaped class name');
      for (const match of literal.matchAll(/\S+/gu)) {
        const start = node.getStart() + 1 + match.index;
        const token = record(node, [...path, match[0]], 'class', node, via,
          { ...span(node), start, end: start + match[0].length });
        token.state.push(...match[0].split(':').slice(0, -1));
      }
    } else if (ts.isConditionalExpression(node)) {
      descend(node.whenTrue);
      descend(node.whenFalse);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      descend(node.right);
    } else if (joined) {
      descend(joined);
    } else if (ts.isCallExpression(node) && /^(cn|clsx|cx|classNames)$/.test(node.expression.getText())) {
      node.arguments.forEach(descend);
    } else if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach(descend);
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop) || ts.isComputedPropertyName(prop.name)) {
          gap(prop, 'dynamic class key');
        } else if (ts.isStringLiteralLike(prop.name) || ts.isIdentifier(prop.name)) {
          const key = prop.name;
          const token = record(key, [...path, key.text], 'class', key, via);
          token.conditions.push(prop.initializer.getText());
        }
      }
    } else if (![ts.SyntaxKind.NullKeyword, ts.SyntaxKind.FalseKeyword].includes(node.kind)) {
      const ref = reference(node, checker);
      if (ref) classes(ref, path, [...via, key(node)], seen);
      else gap(node, 'dynamic class name');
    }
  }

  // Object spread and JSX props use shallow, left-to-right replacement. A
  // dynamic spread invalidates prior winners. A subsequent explicit key is known.
  const expanding = new Set();
  function group(container, path, via, jsx) {
    const keys = new Map();

    function shadow(prior, winner) {
      for (let range = prior; range; range = range.prior) {
        for (let i = range.start; i < range.end; i++) occurrences[i].winner = winner;
      }
    }
    function unknown(node, reason) {
      gap(node, reason);
      for (const prior of keys.values()) shadow(prior, null);
      keys.clear();
    }
    function expand(value, trail) {
      const node = unwrap(value);
      if (expanding.size >= 64 || occurrences.length >= 50000) return unknown(node, 'spread expansion limit');
      if (expanding.has(node)) return unknown(node, 'cyclic spread');
      expanding.add(node);
      if (ts.isObjectLiteralExpression(node)) members(node, trail);
      else {
        const ref = reference(node, checker);
        if (ref) expand(ref, trail);
        else {
          unknown(node, 'dynamic spread');
          visit(node, path, trail);
        }
      }
      expanding.delete(node);
    }
    function members(object, trail) {
      const host = !jsx && container === object && hostInput(object, checker);
      for (const prop of object.properties) {
        if (ts.isSpreadAssignment(prop) || ts.isJsxSpreadAttribute(prop)) {
          if (host) {
            record(prop, [...path, '...'], 'host', prop.expression, trail).input = host;
            continue;
          }
          record(prop, [...path, '...'], 'spread', prop.expression, trail);
          expand(prop.expression, [...trail, key(prop)]);
          continue;
        }
        const name = keyOf(prop.name);
        const nested = [...path, name ?? prop.name.getText()];
        let value = prop.initializer;
        if (value && ts.isJsxExpression(value)) value = value.expression;
        if (ts.isShorthandPropertyAssignment(prop)) value = prop.name;
        const start = occurrences.length;
        const item = record(prop, nested, host ? 'host' : roleOf(name, jsx), value, trail);
        if (host) item.input = host;
        if (name === null || (!value && !ts.isJsxAttribute(prop)) || name === '__proto__') {
          item.classification = 'unresolved';
          item.winner = null;
          unknown(prop, 'unsupported property');
          continue;
        }
        const prior = keys.get(name);
        if (prior) {
          item.overrides = [...prior.item.overrides, prior.item.id];
          shadow(prior, item.id);
        }
        if (value) {
          if (item.role === 'className') classes(value, nested, [item.id]);
          if (item.role === 'style' && !path.includes('className') && !path.includes('class')) checkStyle(value);
          visit(value, nested, trail);
        }
        keys.set(name, { item, prior, start, end: occurrences.length });
      }
    }
    members(container, via);
  }

  function visit(node, path = [], via = []) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      visit(node.initializer, [node.name.getText()], via);
    } else if (ts.isObjectLiteralExpression(node)) {
      group(node, path, via, false);
    } else if (ts.isJsxAttributes(node)) {
      group(node, [node.parent.tagName.getText()], via, true);
    } else if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach((member, index) => visit(member, [...path, String(index)], via));
    } else {
      ts.forEachChild(node, child => visit(child, path, via));
    }
  }

  for (const source of sources.values()) visit(source);
  for (const [node, write] of writes) {
    if (write.unsupported) {
      gap(node, 'unsupported style mutation');
      continue;
    }
    const item = record(node, [write.target, write.property], 'mutation', write.value, []);
    item.valueStart = write.value.getStart();
    item.valueEnd = write.value.end;
    gap(node, 'unverified style mutation');
  }
  for (const node of authored.values()) gap(node, 'unmatched source occurrence');
  return { entry: input.entry, files, imports, occurrences, gaps };
}

export function verifyInventory(input, result) {
  const expected = inventory(input);
  const pending = new Map(expected.occurrences.map(item => [item.id, item]));
  const phantom = [], changed = [];
  for (const item of Array.isArray(result?.occurrences) ? result.occurrences : []) {
    if (!pending.has(item?.id)) phantom.push(item?.id ?? null);
    else if (!isDeepStrictEqual(pending.get(item.id), item)) changed.push(item.id);
    pending.delete(item?.id);
  }
  const missing = [...pending.keys()];
  const ok = !expected.gaps.length && !missing.length && !phantom.length &&
    !changed.length && isDeepStrictEqual(expected, result);
  return { ok, missing, phantom, changed, gaps: expected.gaps };
}

// A static spread stays unresolved in Inventory. For an independently verified
// runtime graph only, recover a class site if the sole caller can forward only
// fresh event callbacks. Reject aliases that escape, including shorthand props.
export function projectedSites(input, files) {
  const scripts = Object.fromEntries(Object.entries(input.files).filter(([file]) =>
    file === configFile || extensions.includes(posix.extname(file))));
  const gaps = [], {sources, imports, checker} = closure({...input, files:scripts}, gaps);
  const result = new Map();
  if (gaps.some(g => g.reason !== 'unresolved import' || !imports.some(e =>
    e.file === g.file && e.start === g.start && e.name?.endsWith('.css')))) return result;
  const ids = [], spreads = [];
  function walk(node) {
    if (ts.isIdentifier(node)) ids.push(node);
    if (ts.isJsxSpreadAttribute(node)) spreads.push(node);
    ts.forEachChild(node, walk);
  }
  for (const [file, source] of sources) if (files.includes(file)) walk(source);
  function refs(name) {
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || symbol.declarations?.length !== 1) return [];
    return ids.filter(id => id !== name && id.text === name.text &&
      (checker.getSymbolAtLocation(id) === symbol ||
       (ts.isShorthandPropertyAssignment(id.parent) && checker.getShorthandAssignmentValueSymbol(id.parent) === symbol)));
  }
  function handlers(node) {
    if (!ts.isIdentifier(node)) return false;
    const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) ||
        !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer ||
        decl.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ||
        !ts.isObjectLiteralExpression(decl.initializer)) return false;
    const uses = refs(decl.name);
    return uses.includes(node) && uses.every(id => ts.isJsxSpreadAttribute(id.parent)) &&
      decl.initializer.properties.every(p => ts.isPropertyAssignment(p) &&
        ts.isIdentifier(p.name) && /^on[A-Z]\w+$/.test(p.name.text) && ts.isArrowFunction(p.initializer));
  }
  for (const spread of spreads) {
    const attrs = spread.parent.properties, tag = spread.parent.parent;
    const classes = attrs.filter(p => ts.isJsxAttribute(p) && p.name.getText() === 'className');
    if (classes.length !== 1 || !/^[a-z]\w*$/.test(tag.tagName.getText()) ||
        attrs.filter(ts.isJsxSpreadAttribute).length !== 1 || !ts.isIdentifier(spread.expression)) continue;
    const binding = checker.getSymbolAtLocation(spread.expression)?.valueDeclaration;
    if (!binding || !ts.isBindingElement(binding) || !binding.dotDotDotToken ||
        !ts.isObjectBindingPattern(binding.parent) || !ts.isIdentifier(binding.name) ||
        !isOnly(refs(binding.name), spread.expression)) continue;
    const parameter = binding.parent.parent, fn = parameter.parent;
    if (!ts.isParameter(parameter) || !ts.isFunctionDeclaration(fn) ||
        fn.parameters.length !== 1 || !fn.name || !ts.isSourceFile(fn.parent) ||
        !fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ||
        fn.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ||
        checker.getSymbolAtLocation(fn.name)?.declarations?.length !== 1 ||
        refs(fn.name).some(id => !ts.isImportSpecifier(id.parent) || id.parent.propertyName !== id)) continue;
    const file = fn.getSourceFile().fileName;
    if (file === input.entry) continue;
    const incoming = imports.filter(e => e.target === file && files.includes(e.file) && !e.typeOnly);
    if (incoming.length !== 1) continue;
    const edge = incoming[0];
    const statement = sources.get(edge.file).statements.find(s =>
      ts.isImportDeclaration(s) && s.moduleSpecifier.getStart() === edge.start);
    const names = statement?.importClause?.namedBindings;
    if (!names || !ts.isNamedImports(names) || statement.importClause.name) continue;
    const named = names.elements.filter(e => (e.propertyName ?? e.name).text === fn.name.text);
    if (named.length !== 1 || named[0].isTypeOnly) continue;
    const calls = refs(named[0].name);
    if (calls.length !== 1 || !ts.isJsxSelfClosingElement(calls[0].parent) ||
        calls[0].parent.tagName !== calls[0] || !/^[A-Z]/.test(calls[0].text)) continue;
    const site = calls[0].parent;
    const taken = new Set(binding.parent.elements.filter(e => !e.dotDotDotToken)
      .map(e => keyOf(e.propertyName ?? e.name)));
    if (!site.attributes.properties.every(p => ts.isJsxSpreadAttribute(p)
      ? handlers(p.expression) : taken.has(p.name.getText()))) continue;
    result.set(file + ':' + classes[0].getStart() + ':' + classes[0].end,
      {caller: span(site), spread: span(spread)});
  }
  return result;
}

function isOnly(uses, node) {
  return uses.length === 1 && uses[0] === node;
}
