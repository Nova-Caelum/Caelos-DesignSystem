// Small zero-dependency helpers: globs, directory walk, line maths, comment blanking.
import { readdirSync, statSync, existsSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".nuxt", ".svelte-kit", "out", "dist", "build", "coverage", ".turbo", ".cache", "__pycache__"]);
const PAGE_OUTPUT_DIRS = new Set(["out", "dist", "build", "coverage"]);

/** Glob to RegExp. Supports **, *, ?, {a,b}. Matches against forward-slash relative paths. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      re += "(?:" + glob.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|") + ")";
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
}

export const matcher = (globs) => {
  const res = (globs ?? []).map(globToRegExp);
  return (rel) => res.some((r) => r.test(rel));
};

function configuredPageMatcher(root) {
  let globs;
  try { globs = JSON.parse(process.env.CAELOS_PAGE_PAINT_PAGES ?? "null"); } catch { globs = null; }
  if (!Array.isArray(globs)) {
    const configFlag = process.argv.indexOf("--config");
    const configPath = configFlag >= 0 && process.argv[configFlag + 1]
      ? resolve(process.argv[configFlag + 1])
      : join(root, "design-system-enforcer-gate.config.json");
    try { globs = JSON.parse(readFileSync(configPath, "utf8")).pages; } catch { globs = null; }
  }
  return Array.isArray(globs) && globs.every((glob) => typeof glob === "string") ? matcher(globs) : null;
}

/** Every file under `root` (forward-slash relative paths), skipping dependency and unrequested output directories. */
export function walk(root) {
  const out = [];
  const pageMatch = configuredPageMatcher(root);
  (function rec(dir, pageOnly = false) {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) rec(p, pageOnly);
        else if (pageMatch && PAGE_OUTPUT_DIRS.has(name)) rec(p, true);
      } else {
        const rel = relative(root, p).split(sep).join("/");
        if (!pageOnly || pageMatch(rel)) out.push(rel);
      }
    }
  })(root);
  return out;
}

/** Precomputed line starts so many lookups on one file stay cheap. */
export function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (idx) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

/** Replace the characters of a span with spaces, keeping newlines so offsets and line numbers hold. */
export const blank = (s) => s.replace(/[^\n]/g, " ");

/**
 * Blank comments, keeping offsets and newlines. Only text that is certainly a comment is blanked: an opener inside a quoted
 * string, an unquoted url(...), or (in script) a template literal with its ${} expressions or a regular expression is text.
 * When the lexer cannot be sure, the text stays: an unterminated string or regular expression, a quote straight after a
 * word (prose such as "Don't"), or a // that may be markup text (`<p>a // b</p>`) keeps the rest of its line; an unterminated template or block comment keeps the rest of the file.
 * `line` selects script (// comments, templates, regular expressions); without it the text is CSS. In script, a // right after
 * ":" or "\" outside a string (a bare URL) is kept.
 */
export function stripComments(text, { line = true } = {}) {
  const out = text.split("");
  const eol = (k) => { const n = text.indexOf("\n", k); return n < 0 ? text.length : n; };
  const blankTo = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "; };
  let i = 0, prev = "";
  while (i < text.length) {
    const c = text[i], next = text[i + 1];
    let end;
    if (c === "/" && next === "*") {
      end = text.indexOf("*/", i + 2);
      if (end < 0) break;
      blankTo(i, end + 2);
      i = end + 2;
      continue;
    }
    if (line && c === "/" && next === "/") {
      if (text[i - 1] === ":" || text[i - 1] === "\\") { i += 2; continue; }
      if (inMarkupText(text, i)) { i = eol(i); prev = ""; continue; } // `<p>a // b</p>`: text, not a comment
      end = eol(i);
      blankTo(i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === "'") end = line && /[\w$]/.test(text[i - 1] ?? "") ? -1 : closeString(text, i);
    else if (line && c === "`") { end = closeTemplate(text, i); if (end < 0) break; }
    else if (line && c === "/" && regexMayStart(text, i, prev)) end = closeRegex(text, i);
    else if ((c === "u" || c === "U") && /^url\([^"'\s]/i.test(text.slice(i, i + 5)) && !/[\w-]/.test(text[i - 1] ?? "")) end = closeUrl(text, i);
    else {
      if (!/\s/.test(c)) prev = c;
      i++;
      continue;
    }
    if (end < 0) { i = eol(i); prev = ""; continue; } // uncertain: keep the rest of the line
    prev = c;
    i = end;
  }
  return out.join("");
}

/** Whether the // at `i` may sit in markup text: on its line it follows a tag's `>` with no code punctuation in between. */
function inMarkupText(text, i) {
  const before = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
  const gt = before.lastIndexOf(">");
  return gt > 0 && /[\w"'}/]/.test(before[gt - 1]) && !/[;(){}=]/.test(before.slice(gt + 1));
}

/** Index after the closing quote of the string opening at `i`, or -1 when it does not close on its line. */
function closeString(text, i) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === text[i]) return j + 1;
    else if (text[j] === "\n") return -1;
  }
  return -1;
}

/** Index after the closing backtick of the template opening at `i`, skipping ${} expressions; -1 when it does not close. */
function closeTemplate(text, i) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "`") return j + 1;
    else if (text[j] === "$" && text[j + 1] === "{") {
      let depth = 0, k = j + 2;
      for (; k < text.length; k++) {
        const c = text[k];
        if (c === '"' || c === "'" || c === "`") {
          const end = c === "`" ? closeTemplate(text, k) : closeString(text, k);
          if (end < 0) return -1;
          k = end - 1;
        } else if (c === "{") depth++;
        else if (c === "}" && depth-- === 0) break;
      }
      if (k >= text.length) return -1;
      j = k;
    }
  }
  return -1;
}

/** A `/` starts a regular expression where an operand is expected: at the start, after an operator or punctuator, or after a keyword. */
function regexMayStart(text, i, prev) {
  if (prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev)) return true;
  return /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)\s*$/.test(text.slice(Math.max(0, i - 16), i));
}

/** Index after the regular expression opening at `i`, or -1 when it does not close on its line. */
function closeRegex(text, i) {
  let inClass = false;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\\") j++;
    else if (c === "\n") return -1;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return j + 1;
  }
  return -1;
}

/** Index after the `)` of the unquoted url( opening at `i`, or -1 when it does not close on its line. */
function closeUrl(text, i) {
  for (let j = i + 4; j < text.length; j++) {
    if (text[j] === ")") return j + 1;
    if (text[j] === "\n") return -1;
  }
  return -1;
}

/** Index of the matching close for the opener at `open` (one of ( [ {), skipping strings. -1 when unbalanced. */
export function matchClose(text, open) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const o = text[open], c = pairs[o];
  let depth = 0, quote = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === o) depth++;
    else if (ch === c && --depth === 0) return i;
  }
  return -1;
}

export const kebab = (s) => s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
export const camel = (s) => s.replace(/-([a-z])/g, (_, m) => m.toUpperCase());
