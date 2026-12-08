// Token sources: CSS custom properties and DTCG JSON -> one index of { name, value, source }.
import { readFileSync } from "node:fs";
import { stripComments, lineIndex } from "./util.mjs";
import { parseCss } from "./css.mjs";

export const CATALOG_STATUSES = Object.freeze(["canon", "draft", "composer-derived", "provisional"]);
export const APPLICABLE_CATALOG_STATUSES = Object.freeze(["canon", "draft"]);

export function catalogStatus(node) {
  return node?.$extensions?.["app.caelos"]?.status;
}

export function isApplicableCatalogStatus(status) {
  return APPLICABLE_CATALOG_STATUSES.includes(status);
}

/** Parse a single CSS length/time/number/colour string into a comparable form, or null. */
export function parseComparable(v) {
  const s = String(v).trim().toLowerCase();
  let m;
  if ((m = s.match(/^#([0-9a-f]{3,8})$/))) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    if (h.length < 6) return null;
    return { kind: "colour", rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) };
  }
  if ((m = s.match(/^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/))) return { kind: "colour", rgb: [+m[1], +m[2], +m[3]] };
  if ((m = s.match(/^(-?[\d.]+)(px|rem|em)$/))) return { kind: "length", n: parseFloat(m[1]) * (m[2] === "px" ? 1 : 16) };
  if ((m = s.match(/^(-?[\d.]+)(ms|s)$/))) return { kind: "time", n: parseFloat(m[1]) * (m[2] === "s" ? 1000 : 1) };
  if ((m = s.match(/^-?[\d.]+$/))) return { kind: "number", n: parseFloat(s) };
  return null;
}

function varAlias(raw) {
  return String(raw).trim().match(/^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/)?.[1] ?? null;
}

function resolveVar(name, raw, depth = 0) {
  if (depth > 12) return null;
  const alias = varAlias(raw);
  if (!alias) return raw;
  const next = raw.__map?.get(alias);
  return next === undefined ? null : resolveVar(alias, next, depth + 1);
}

export function parseCssTokens(file) {
  return readCssTokens(readFileSync(file, "utf8"), file);
}

function readCssTokens(raw, file) {
  const text = stripComments(raw, { line: false });
  const lineAt = lineIndex(text);
  const out = [];
  for (const m of text.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) out.push({ name: m[1], raw: m[2].trim(), source: file, line: lineAt(m.index), offset: m.index });
  return out;
}

/**
 * Every `--name: value` in CSS text, read from the raw text, comments included. The value runs to the next `;`, `{` or `}`;
 * with `toCommentClose` it also stops before the first star-slash. Used only for the tier-0 trace, never for the token index.
 */
export function parseCssDeclarations(text, source, { toCommentClose = false } = {}) {
  const lineAt = lineIndex(text);
  const value = toCommentClose ? String.raw`((?:(?!\*\/)[^;{}])*)` : String.raw`([^;{}]*)`;
  const out = [];
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\w-])(--[\w-]+)\s*:\s*` + value, "g"))) out.push({ name: m[1], raw: m[2].trim(), source, line: lineAt(m.index), offset: m.index });
  return out;
}

/**
 * The tier-0 trace reads every declaration three ways and keeps every reading side by side: with comments removed (as the
 * value rules read it), from the raw text with the value running on, and from the raw text with the value stopping before a
 * star-slash. No reading replaces another. A name reaches tier 0 only if every reading of it reaches tier 0 and every reader
 * read at least one declaration of it, so adding a reader can only add names to the list, never remove one.
 */
export const TIER0_READERS = Object.freeze(["comment-free", "raw", "raw-to-comment-close"]);

/** Every reading of the declarations in one file. `kind` is "tokens" (a token source), "css" (an app stylesheet) or "script". */
export function readDeclarations(text, source, kind, readers = TIER0_READERS) {
  return readers.flatMap((reader) => {
    let readings;
    if (reader === "comment-free") {
      readings = kind === "tokens" ? readCssTokens(text, source)
        : kind === "css" ? commentFreeCss(text, source)
        : parseScriptDeclarations(stripComments(text), source);
    } else if (reader === "raw" || reader === "raw-to-comment-close") {
      const toCommentClose = reader === "raw-to-comment-close";
      readings = kind === "script" ? parseScriptDeclarations(text, source, { rawText: true, toCommentClose }) : parseCssDeclarations(text, source, { toCommentClose });
    } else throw new Error(`unknown tier-0 reader: ${reader}`);
    return readings.map((d) => ({ ...d, reader, ...(kind === "tokens" ? {} : { app: true }) }));
  });
}

/** An app stylesheet's custom-property declarations as the CSS reader sees them, with comments removed. */
function commentFreeCss(text, source) {
  const lineAt = lineIndex(text);
  return parseCss(text).decls.filter((d) => d.prop.startsWith("--")).map((d) => ({ name: d.prop, raw: d.value, source, line: lineAt(d.idx), offset: d.idx }));
}

const flattenDtcg = (node, path, out) => {
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith("$") || v === null || typeof v !== "object") continue;
    if ("$value" in v) out.push({ path: [...path, k], token: v, type: v.$type ?? node.$type });
    else flattenDtcg({ $type: v.$type ?? node.$type, ...v }, [...path, k], out);
  }
};

function dtcgToString(value, type) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("hex" in value) return value.hex;
    if ("value" in value && "unit" in value) return `${value.value}${value.unit}`;
    return null;
  }
  if (Array.isArray(value)) return type === "cubicBezier" ? `cubic-bezier(${value.join(",")})` : value.join(", ");
  return String(value);
}

export function parseDtcgTokens(file) {
  const root = JSON.parse(readFileSync(file, "utf8"));
  const flat = [];
  flattenDtcg(root, [], flat);
  const byPath = new Map(flat.map((t) => [t.path.join("."), t]));
  const resolve = (t, depth = 0) => {
    const v = t.token.$value;
    if (typeof v === "string" && /^\{[^}]+\}$/.test(v)) {
      const next = byPath.get(v.slice(1, -1));
      return next && depth < 12 ? resolve(next, depth + 1) : null;
    }
    return dtcgToString(v, t.type);
  };
  return flat.map((t) => ({
    name: "--" + t.path.join("-"),
    raw: resolve(t),
    source: file,
    dtcgPath: t.path.join("."),
    type: t.type,
    status: catalogStatus(t.token),
  }));
}

/**
 * Custom properties given a value from script or from CSS text inside a non-CSS file:
 * `{ "--x": v }`, `{ ["--x"]: v }`, `setProperty("--x", v)`, and `--x: v` in a style string, `<style>` block or template.
 * A value that is not a plain string literal cannot be traced and is marked `untraceable` (it never reaches tier 0).
 * The text is read as given: comments are not removed here. `rawText` marks text that still holds its comments; with
 * `toCommentClose`, a `--x: v` value stops before a star-slash.
 */
export function parseScriptDeclarations(src, source, { rawText = false, toCommentClose = false } = {}) {
  const lineAt = lineIndex(src);
  const out = [];
  const add = (name, at, value) => out.push({ name, source, line: lineAt(at), offset: at, app: true, ...value });
  for (const m of src.matchAll(/(?:\[\s*(["'`])(--[\w-]+)\1\s*\]|(["'])(--[\w-]+)\3)\s*:/g)) {
    add(m[2] ?? m[4], m.index + m[0].indexOf("--"), scriptValue(src, m.index + m[0].length));
  }
  for (const m of src.matchAll(/setProperty\(\s*(["'`])(--[\w-]+)\1\s*,/g)) add(m[2], m.index + m[0].indexOf("--"), scriptValue(src, m.index + m[0].length));
  // In raw text a declaration may also start straight after `*` or `/` (`/* a */--x: v`); with comments removed it starts only
  // where it always has, so a name written after `/` or `*` cannot swallow the declaration that follows it in every reading.
  const start = rawText ? /(^|[\s;{"'`*/])/ : /(^|[\s;{"'`])/;
  const value = toCommentClose ? /((?:[$#]\{[^}]*\}|(?!\*\/)[^;{}"'`<>\n])*)/ : /((?:[$#]\{[^}]*\}|[^;{}"'`<>\n])*)/;
  const declaration = new RegExp(start.source + /(--[\w-]+)\s*:\s*/.source + value.source, "g");
  for (const m of src.matchAll(declaration)) {
    const raw = m[3].trim();
    add(m[2], m.index + m[1].length, /[$#]\{/.test(raw) ? { raw, untraceable: true } : { raw });
  }
  return out;
}

/** The script expression starting at `start`, up to the `,` `;` `)` `}` or newline that ends it; a plain string literal yields its text. */
function scriptValue(text, start) {
  let depth = 0, quote = null, j = start;
  for (; j < text.length; j++) {
    const c = text[j];
    if (quote) { if (c === "\\") j++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) { if (depth === 0) break; depth--; }
    else if (depth === 0 && (c === "," || c === ";" || c === "\n")) break;
  }
  const expr = text.slice(start, j).trim();
  const literal = expr.match(/^"((?:[^"\\\n]|\\.)*)"$|^'((?:[^'\\\n]|\\.)*)'$|^`((?:[^`\\$]|\\.|\$(?!\{))*)`$/);
  return literal ? { raw: (literal[1] ?? literal[2] ?? literal[3]).trim() } : { raw: expr.slice(0, 120), untraceable: true };
}

const compareDeclarations = (a, b) =>
  (a.source ?? "") < (b.source ?? "") ? -1 : (a.source ?? "") > (b.source ?? "") ? 1 : (a.line ?? 0) - (b.line ?? 0) || (a.offset ?? 0) - (b.offset ?? 0);

/** Every declaration of every name, sorted by file, then line, then offset, so no trace depends on input order. */
export function buildDeclarationIndex(declarations) {
  const byName = new Map();
  for (const d of declarations) {
    const list = byName.get(d.name);
    if (list) list.push(d);
    else byName.set(d.name, [d]);
  }
  for (const list of byName.values()) list.sort(compareDeclarations);
  return byName;
}

/**
 * Build the index. `defined` is every known custom-property name; `resolved` holds literal values where they can be resolved;
 * `byName` keeps one token per name (the last), for the value rules. `declarations` keeps every reading of every declaration
 * that the tier-0 trace reads (by default the entries themselves); `readers` names the readers that produced them.
 */
export function buildTokenIndex(entries, declarations = entries, readers = []) {
  const map = new Map(entries.map((e) => [e.name, e.raw]));
  const tokens = [];
  for (const e of entries) {
    if (e.raw == null) { tokens.push({ ...e, value: null }); continue; }
    const holder = new String(e.raw);
    holder.__map = map;
    const value = resolveVar(e.name, holder);
    tokens.push({ ...e, value: value == null ? null : String(value), cmp: value == null ? null : parseComparable(String(value)) });
  }
  return {
    defined: new Set(entries.map((e) => e.name)),
    tokens,
    byName: new Map(tokens.map((t) => [t.name, t])),
    declarations: buildDeclarationIndex(declarations),
    readers: [...readers],
  };
}

const traceMemos = new WeakMap();

/**
 * Whether a used name reaches tier 0: it does only if every reading of every declaration of it does, and every reader in
 * `index.readers` read at least one declaration of it (a reading with no `reader` counts for all). A reading reaches tier 0 when
 * its value is a literal from the tier-zero source, or exactly `var(--other)` where `--other` reaches tier 0 by the same rule.
 * Cycles, missing names and untraceable script values do not reach. On failure, `stopsAt` / `stopsAtFile` follow the first
 * failing reading (file, then line) down to where its chain stops; a name some reader never read stops at `null`.
 */
export function traceTokenToTierZero(index, name) {
  if (!traceMemos.has(index)) traceMemos.set(index, { declarations: index.declarations, readers: index.readers ?? [], memo: new Map() });
  return traceName(traceMemos.get(index), name, new Set()).trace;
}

// `provisional` marks a result that met a name still being traced (a cycle); it is not cached, so no result depends on trace order.
function traceName(ctx, name, active) {
  const { declarations, readers, memo } = ctx;
  if (memo.has(name)) return { trace: memo.get(name), provisional: false };
  if (active.has(name)) return { trace: { reachesTierZero: false, stopsAt: name }, provisional: true };
  const list = declarations.get(name);
  if (!list?.length) return { trace: { reachesTierZero: false, stopsAt: null }, provisional: false };
  active.add(name);
  let trace = { reachesTierZero: true }, provisional = false;
  for (const decl of list) {
    const step = traceDeclaration(ctx, decl, active);
    provisional ||= step.provisional;
    if (!step.trace.reachesTierZero) { trace = step.trace; break; }
  }
  if (trace.reachesTierZero && readers.some((r) => !list.some((d) => d.reader === undefined || d.reader === r))) trace = { reachesTierZero: false, stopsAt: null };
  active.delete(name);
  if (!provisional) memo.set(name, trace);
  return { trace, provisional };
}

function traceDeclaration(ctx, decl, active) {
  const { declarations } = ctx;
  const raw = decl.raw == null ? null : String(decl.raw).trim();
  if (decl.untraceable) return { trace: { reachesTierZero: false, stopsAt: raw, stopsAtFile: decl.source ?? null, untraceable: true }, provisional: false };
  const alias = raw?.match(/^var\(\s*(--[\w-]+)\s*\)$/)?.[1] ?? null; // exactly var(--other): a fallback is a second, untraced value
  if (!alias) {
    return { trace: decl.tierZero && !/\bvar\(/i.test(raw ?? "") ? { reachesTierZero: true } : { reachesTierZero: false, stopsAt: raw, stopsAtFile: decl.source ?? null }, provisional: false };
  }
  if (!declarations.get(alias)?.length) return { trace: { reachesTierZero: false, stopsAt: alias }, provisional: false };
  return traceName(ctx, alias, active);
}

const rgbDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Nearest token for a literal in one dimension. `matchers` are the dimension's token patterns, primary first. */
export function nearestToken(index, matchers, literal, nameRe = null) {
  const want = parseComparable(literal);
  const lit = String(literal).trim().toLowerCase();
  let best = null;
  for (const t of index.tokens) {
    if (!t.value || t.app || (nameRe && !nameRe.test(t.name))) continue;
    const rank = matchers.findIndex((m) => m(t.name));
    if (rank < 0) continue;
    let dist = null;
    if (want && t.cmp && t.cmp.kind === want.kind) dist = want.kind === "colour" ? rgbDist(want.rgb, t.cmp.rgb) : Math.abs(want.n - t.cmp.n);
    else if (!want && t.value.trim().toLowerCase() === lit) dist = 0;
    if (dist == null) continue;
    const max = want ? { colour: 60, length: 6, time: 150, number: 0.25 }[want.kind] : 0;
    if (dist > max) continue;
    if (!best || dist < best.dist || (dist === best.dist && rank < best.rank)) best = { name: t.name, value: t.value, dist, rank };
  }
  return best;
}
