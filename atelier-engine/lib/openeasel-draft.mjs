import { configFile, localPaths } from './openeasel-paths.mjs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { inventory } from './openeasel-inventory.mjs';

const ts = createRequire(import.meta.url)('typescript');
const cssFile = path => path?.endsWith('.css');
const context = part => ({ part, variant: [], state: [], condition: [], selectors: [] });

// The inventory host only accepts script modules. Join local stylesheets at
// their original import sites without changing a single script source offset.
function sourceGraph({ files, entry, externals, modules }) {
  const scripts = Object.fromEntries(Object.entries(files).filter(([file]) => file === configFile || /\.(?:[cm][jt]s|[jt]sx?)$/.test(file)));
  const source = cssFile(entry)
    ? { entry, files: [], imports: [], occurrences: [], gaps: [] }
    : inventory({ files: scripts, entry, externals });
  const sheets = new Set(cssFile(entry) ? [entry] : []);
  const resolved = new Set();
  const mappedPath = localPaths(files);
  for (const edge of source.imports) {
    if (!cssFile(edge.name)) continue;
    const file = /^\.\.?\//.test(edge.name) ? posix.join(posix.dirname(edge.file), edge.name)
      : mappedPath(edge.file, edge.name);
    if (file && Object.hasOwn(files, file)) {
      edge.target = file;
      sheets.add(file);
      resolved.add(edge.file + ':' + edge.start);
    }
  }
  source.gaps = source.gaps.filter(g => !(g.reason === 'unresolved import' &&
    resolved.has(g.file + ':' + g.start)));
  for (const file of sheets) {
    if (!Object.hasOwn(files, file) || typeof files[file] !== 'string' ||
        posix.isAbsolute(file) || posix.normalize(file) !== file ||
        file.startsWith('../') || file.includes('\\')) throw new Error('Invalid stylesheet entry');
    source.files.push({ file, sha256: createHash('sha256').update(files[file]).digest('hex') });
  }
  const verified = new Set();
  for (const item of source.occurrences) {
    const ref = item.moduleRef;
    if (!ref) continue;
    const edge = source.imports.find(e => e.file === ref.file && e.start === ref.start && e.end === ref.end);
    if (!edge?.target || !sheets.has(edge.target)) continue;
    ref.target = edge.target;
    if (!modules || !Object.hasOwn(modules, edge.target)) continue;
    const table = modules[edge.target];
    if (!table || !Object.hasOwn(table, ref.key)) continue;
    const compiled = table[ref.key];
    if (typeof compiled !== 'string' || !/^[A-Za-z_][\w-]*$/.test(compiled)) continue;
    ref.compiled = compiled;
    verified.add(JSON.stringify([item.file, item.start, item.end]));
  }
  source.gaps = source.gaps.filter(g => g.reason !== 'unverified module export' ||
    !verified.has(JSON.stringify([g.file, g.start, g.end])));
  return source;
}

function evidence(item, byId) {
  const { id, file, start, end, path, role, raw, expression, classification } = item;
  const axis = path.indexOf('variants');
  const variant = axis < 0 ? [] : path.slice(axis + 1, Math.min(axis + 3, path.length - 1));
  const condition = [...item.conditions];
  // Projected class tokens inherit the JSX site's enclosing guards. A literal
  // declared elsewhere has its own source conditions, which must also survive.
  for (const via of item.via) {
    for (const guard of byId.get(via)?.conditions ?? []) {
      if (!condition.includes(guard)) condition.push(guard);
    }
  }
  const property = role === 'class' ? 'class' : path.at(-1);
  return { file, start, end, kind: role, part: path[0] ?? null, property, raw,
    value: expression, variant, state: item.state, condition, occurrence: id,
    ...(item.input ? { input: item.input } : {}),
    ...(role === 'mutation' ? { valueStart: item.valueStart, valueEnd: item.valueEnd } : {}),
    ...(item.moduleRef ? { moduleRef: item.moduleRef } : {}),
    classification, test: item.test ?? null, winner: item.winner, via: item.via };
}

function rule(parent, prelude) {
  if (prelude.startsWith('@')) {
    return { ...parent, condition: [...parent.condition, prelude] };
  }
  // Keep full selectors even when only some state markers can be classified.
  const markers = prelude.match(/::?[\w-]+|\[[^\]]+\]|\.[\w-]+/g) ?? [];
  const state = [], variant = [];
  for (const token of markers) {
    if (token.startsWith(':') || /^\[(?:aria-|data-state|disabled|checked|hidden)/i.test(token) ||
        /^\.(?:is-)?(?:active|disabled|checked|selected|pressed|hover|focus|expanded|loading|open|invalid)$/i.test(token)) {
      state.push(token);
    } else variant.push(token);
  }
  return { ...parent, part: parent.part ?? prelude, selectors: [...parent.selectors, prelude],
    state: [...parent.state, ...state], variant: [...parent.variant, ...variant] };
}

// Scan bounded source ranges, never cooked strings. Only top-level delimiters
// terminate a declaration. Nested functions, data URLs and escaped strings stay
// intact. Interpolations are opaque TypeScript spans, never evaluated.
function stylesheet(text, file, start, end, base, output, holes = new Map()) {
  const stack = [base], balanced = [];
  let from = start, colon = -1, dynamic = false, quote = '';
  const gap = (start, end, reason) => output.gaps.push({ file, start, end, reason });
  const clean = str => str.replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
  function flush(stop, block) {
    const token = text.slice(from, stop);
    const raw = token.trim();
    const left = from + token.length - token.trimStart().length;
    const right = left + raw.length;
    const parent = stack.at(-1);
    if (block) {
      const prelude = clean(raw);
      if (!prelude) gap(stop, stop + 1, 'missing selector');
      const child = rule(parent, prelude);
      if (dynamic) child.dynamic = true;
      stack.push(child);
    } else if (raw && clean(raw)) {
      const property = colon < left ? '' : clean(text.slice(left, colon));
      const value = colon < left ? '' : text.slice(colon + 1, right).trim();
      if (!/^(?:--[\w-]+|-?[a-zA-Z_][\w-]*)$/.test(property) ||
          (!value && !property.startsWith('--'))) {
        gap(left, right, raw.startsWith('@import') ? 'unresolved stylesheet import' : 'unsupported CSS statement');
      } else {
        const occurrence = 'css:' + file + ':' + left + ':' + right;
        output.places.push({ ...parent, file, start: left, end: right, property, value, raw,
          kind: 'css', occurrence, dynamic: dynamic || parent.dynamic === true,
          valueStart: right - value.length, valueEnd: right });
      }
    }
    from = stop + 1;
    colon = -1;
    dynamic = false;
  }
  for (let i = start; i < end; i++) {
    const char = text[i];
    if (holes.has(i)) {
      const info = holes.get(i);
      const hole = info.end;
      info.context = stack.at(-1);
      const separate = !quote && !balanced.length && !clean(text.slice(from, i)) &&
        !/^\s*(?:[:{]|[.#&])/.test(text.slice(hole, end));
      if (separate) from = hole;
      else dynamic = true;
      gap(i, hole, 'dynamic CSS interpolation');
      i = hole - 1;
    } else if (char === '\\') {
      i++;
    } else if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      if (close < 0 || close + 2 > end) {
        gap(i, end, 'unclosed CSS comment');
        return;
      }
      i = close + 1;
      if (!clean(text.slice(from, i + 1))) from = i + 1;
    } else if (char === '(' || char === '[') {
      balanced.push(char === '(' ? ')' : ']');
    } else if (char === ')' || char === ']') {
      if (balanced.pop() !== char) gap(i, i + 1, 'unmatched CSS delimiter');
    } else if (!balanced.length) {
      if (char === ':' && colon === -1) colon = i;
      if (char === '{' || char === '}' || char === ';') flush(i, char === '{');
      if (char === '}') {
        if (stack.length === 1) gap(i, i + 1, 'unmatched CSS brace');
        else stack.pop();
      }
    }
  }
  if (stack.length !== 1 || quote || balanced.length) gap(start, end, 'unclosed CSS rule or value');
  else flush(end, false);
}

function templateContext(node, enclosing) {
  const condition = [];
  let part = null;
  for (let p = node.parent; p; node = p, p = p.parent) {
    // A nested css fragment inherits the selector and media rule active at
    // the interpolation, plus only the local guards between it and that site.
    const inherited = enclosing.get(p)?.context;
    if (inherited) {
      return { ...inherited, part: part ?? inherited.part,
        condition: [...inherited.condition, ...condition] };
    }
    if (ts.isVariableDeclaration(p)) part ??= p.name.getText();
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) &&
        ['map', 'flatMap'].includes(p.expression.name.text) && p.arguments[0] === node) {
      condition.unshift('repeat(' + p.expression.expression.getText() + ')');
    }
    if (ts.isJsxAttributes(p)) part ??= p.parent.tagName.getText();
    if (ts.isConditionalExpression(p) && p.condition !== node) {
      condition.unshift(node === p.whenTrue ? p.condition.getText() : '!(' + p.condition.getText() + ')');
    }
    if (ts.isIfStatement(p) && node !== p.expression) {
      condition.unshift(node === p.thenStatement ? p.expression.getText() : '!(' + p.expression.getText() + ')');
    }
    if (ts.isBinaryExpression(p) && node === p.right) {
      const left = p.left.getText();
      if (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) condition.unshift(left);
      if (p.operatorToken.kind === ts.SyntaxKind.BarBarToken) condition.unshift('!(' + left + ')');
      if (p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) condition.unshift('(' + left + ') == null');
    }
  }
  return { ...context(part), condition };
}

function script(text, file, output, byId) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const enclosing = new Map();
  function visit(node) {
    let template, origin;
    if (ts.isTaggedTemplateExpression(node)) {
      const tag = node.tag.getText();
      if (/^(?:styled|css|keyframes|createGlobalStyle|globalCss)(?:\b|$)|\.css$/.test(tag)) {
        template = node.template;
      } else if (/[\w-]+\s*:\s*[^:]/.test(node.template.getText())) {
        output.gaps.push({ file, start: node.getStart(), end: node.end, reason: 'unrecognized CSS tag' });
      }
    } else if (ts.isJsxAttribute(node) && node.name.getText() === 'style' && node.initializer) {
      const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (value && (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value))) {
        template = value;
        origin = byId.get(file + ':' + node.getStart() + ':' + node.end)?.id;
      }
    }
    if (template) {
      const holes = new Map();
      if (ts.isTemplateExpression(template)) {
        let head = template.head;
        for (const span of template.templateSpans) {
          const { literal } = span;
          const info = { end: literal.getStart() + 1 };
          holes.set(head.end - 2, info);
          enclosing.set(span, info);
          head = literal;
        }
      }
      const base = templateContext(node, enclosing);
      if (origin) base.origin = origin;
      if (ts.isTaggedTemplateExpression(node)) base.tag = node.tag.getText();
      stylesheet(text, file, template.getStart() + 1, template.end - 1, base, output, holes);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

export function draft(input) {
  const source = sourceGraph(input);
  const byId = new Map(source.occurrences.map(item => [item.id, item]));
  const places = source.occurrences.map(item => evidence(item, byId));
  const output = { version: 1, inventory: source, places, gaps: [...source.gaps] };
  for (const { file } of source.files) {
    const text = input.files[file];
    if (cssFile(file)) stylesheet(text, file, 0, text.length, context(null), output);
    else if (file !== configFile) script(text, file, output, byId);
  }
  const reachable = new Set(source.files.map(item => item.file));
  for (const file of Object.keys(input.files).sort()) {
    if (!reachable.has(file)) {
      output.gaps.push({ file, start: 0, end: input.files[file].length, reason: 'unreachable source file' });
    }
  }
  return output;
}
