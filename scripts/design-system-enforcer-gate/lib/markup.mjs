// Markup reader for JSX/TSX and Vue/Svelte/HTML templates: a tree of elements with attributes, children and text flags.
import { matchClose } from "./util.mjs";

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

function skipString(text, i) {
  const q = text[i];
  for (i++; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (q === "`" && text[i] === "$" && text[i + 1] === "{") { const j = matchClose(text, i + 1); if (j < 0) return text.length; i = j; }
    else if (text[i] === q) return i;
  }
  return text.length;
}

function looksLikeJsx(text, i) {
  const next = text[i + 1];
  if (!(next === ">" || /[A-Za-z]/.test(next ?? ""))) return false;
  let j = i - 1;
  if (j >= 0 && /[\w$)\]]/.test(text[j])) return false; // foo<T>, a<b: a generic or comparison
  while (j >= 0 && /\s/.test(text[j])) j--;
  if (j < 0) return true;
  const p = text[j];
  if ("([,=:?&|{};>!".includes(p)) return !/^<[A-Z](\s*,|\s+extends\b)/.test(text.slice(i, i + 24)); // not `<T,>(` / `<T extends X>(`
  return /\breturn$|\bdefault$|\bcase$/.test(text.slice(Math.max(0, j - 8), j + 1));
}

const tagAt = (text, i) => text.slice(i + 1).match(/^[A-Za-z][\w.:-]*/)?.[0] ?? "";

// `closeOf(p, attribute)` is the index of the } that closes the { at `p`, or -1.
function parseOpenTag(text, i, mode, tag, closeOf) {
  let p = i + 1 + tag.length;
  const attrs = [];
  let selfClosing = false;
  for (; p < text.length; p++) {
    const c = text[p];
    if (/\s/.test(c)) continue;
    if (c === ">") break;
    if (c === "/" && text[p + 1] === ">") { selfClosing = true; p++; break; }
    if (c === "{") { const a = { name: "...", kind: "spread", start: p }; const e = closeOf(p, a); if (e < 0) return null; attrs.push({ ...a, value: text.slice(p + 1, e), end: e }); p = e; continue; }
    const m = text.slice(p).match(/^[^\s=>/{"']+/);
    if (!m) { if (text[p] === "/") continue; return null; }
    const a = { name: m[0], kind: "bool", value: "", start: p, end: p + m[0].length };
    p += m[0].length;
    let q = p; while (/\s/.test(text[q] ?? "")) q++;
    if (text[q] === "=") {
      q++; while (/\s/.test(text[q] ?? "")) q++;
      const v = text[q];
      if (v === '"' || v === "'") { const e = text.indexOf(v, q + 1); if (e < 0) return null; a.kind = "str"; a.value = text.slice(q + 1, e); a.end = e; p = e; }
      else if (v === "{") { const e = closeOf(q, a); if (e < 0) return null; a.kind = "expr"; a.value = text.slice(q + 1, e); a.end = e; p = e; }
      else { const u = text.slice(q).match(/^[^\s>]+/); a.kind = "str"; a.value = u ? u[0] : ""; p = q + a.value.length - 1; a.end = p; }
    } else p -= 1;
    attrs.push(a);
  }
  if (p >= text.length) return null;
  if (mode === "html" && VOID.has(tag.toLowerCase())) selfClosing = true;
  return { attrs, selfClosing, openEnd: p };
}

/** Parse markup. mode: "jsx" (TS/JS with embedded JSX) or "html" (Vue/Svelte/HTML template text). */
export function parseMarkup(text, mode) {
  const elements = [];
  const open = []; // open elements
  const frames = [mode === "jsx" ? { t: "js" } : { t: "children" }];
  let eachDepth = 0;
  const realParent = () => { for (let k = open.length - 1; k >= 0; k--) if (!open[k].fragment) return open[k]; return null; };
  // Reads the tag at `idx`. While its props are read the element is open, so it is the parent of each element in them.
  const addElement = (idx) => {
    const tag = tagAt(text, idx);
    const el = { tag, idx, parent: realParent(), children: [], textLen: 0, exprChildren: 0, inMap: eachDepth > 0, fragment: tag === "" };
    const [seen, opened, framed] = [elements, open, frames].map((list) => list.length);
    elements.push(el);
    open.push(el);
    const info = parseOpenTag(text, idx, mode, tag, mode === "jsx" ? closeProp : (p) => matchClose(text, p));
    open.length = opened;
    frames.length = framed;
    if (!info) { elements.length = seen; return null; }
    Object.assign(el, info);
    frames.findLast((x) => x.t === "expr")?.made.push(el);
    if (el.attrs.some((a) => a.name === "v-for" || a.name === "*ngFor")) el.inMap = true;
    // A parent whose tag is not read to its end has this element in a prop. Then it is no child of the layout.
    if (!el.fragment && el.parent?.openEnd !== undefined) el.parent.children.push(el);
    if (!el.selfClosing) { open.push(el); frames.push({ t: "children" }); }
    return el;
  };
  // A prop is read as the page is read, so a tag in it is an element and an apostrophe in its words is no string.
  const closeProp = (p, attribute) => {
    const [depth, seen] = [frames.length, elements.length];
    frames.push({ t: "expr", start: p, made: [], prop: true });
    const next = read(p + 1, depth);
    attribute.holdsElements = elements.length > seen;
    return frames.length === depth ? next - 1 : -1;
  };
  // Reads on from `i` to the end of the text, or until `depth` frames are left. Returns where it stopped.
  const read = (i, depth) => {
    while (i < text.length && frames.length !== depth) {
      const f = frames[frames.length - 1];
      const c = text[i];
      if (f.t === "children") {
        if (c === "<") {
          if (text.startsWith("<!--", i)) { const e = text.indexOf("-->", i); i = e < 0 ? text.length : e + 3; continue; }
          if (text[i + 1] === "/") {
            const e = text.indexOf(">", i); const el = open.pop();
            frames.pop();
            if (el) el.closeIdx = i;
            i = e < 0 ? text.length : e + 1; continue;
          }
          if (/[A-Za-z>]/.test(text[i + 1] ?? "")) {
            const el = addElement(i);
            if (el) { i = el.openEnd + 1; continue; }
          }
          i++; continue;
        }
        if (c === "{") {
          const parent = open[open.length - 1];
          if (mode === "html") {
            const e = matchClose(text, i); const end = e < 0 ? text.length : e;
            const inner = text.slice(i + 1, end);
            if (/^#each\b/.test(inner)) eachDepth++;
            else if (/^\/each\b/.test(inner)) eachDepth = Math.max(0, eachDepth - 1);
            else if (!/^[#:/@]/.test(inner) && inner.trim() && parent) parent.exprChildren++;
            i = end + 1; continue;
          }
          frames.push({ t: "expr", start: i, made: [] }); i++; continue;
        }
        if (c === "}") { i++; continue; }
        if (!/\s/.test(c)) { const parent = open[open.length - 1]; if (parent) parent.textLen++; }
        i++; continue;
      }
      // js / expr / brace frames (jsx mode only)
      if (c === '"' || c === "'" || c === "`") { i = skipString(text, i) + 1; continue; }
      if (c === "{") { frames.push({ t: "brace" }); i++; continue; }
      if (c === "}") {
        const done = frames.length > 1 ? frames.pop() : null;
        if (done?.t === "expr") {
          const raw = text.slice(done.start + 1, i);
          const parent = open[open.length - 1];
          if (raw.trim()) {
            if (done.made.length === 0) { if (parent && !done.prop) parent.exprChildren++; }
            else if (/\.map\(|\.flatMap\(/.test(raw)) for (const m of done.made) m.inMap = true;
          }
        }
        i++; continue;
      }
      if (c === "<" && looksLikeJsx(text, i)) {
        const el = addElement(i);
        if (el) { i = el.openEnd + 1; continue; }
      }
      i++;
    }
    return i;
  };
  read(0);
  return elements;
}

export const attr = (el, ...names) => el.attrs.find((a) => names.includes(a.name));

/** Child count as the layout sees it: a mapped/looped group counts as 2 (many). */
export function visualChildCount(el) {
  const direct = el.children.filter((c) => !c.inMap).length;
  return direct + (el.children.some((c) => c.inMap) ? 2 : 0);
}
