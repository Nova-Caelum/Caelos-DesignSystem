import { configFile } from './openeasel-paths.mjs';
import { createHash } from 'node:crypto';
import { draft } from './openeasel-draft.mjs';
import { isDeepStrictEqual } from 'node:util';

// Disconnected entry points stay identified as such. Keep shared imports once.
export function extract(input) {
  const out = draft(input);
  const files = new Set(out.inventory.files.map(f => f.file));
  const rows = new Map(out.places.map(p => [p.occurrence, p]));
  const edges = new Set();
  for (const edge of out.inventory.imports) edges.add(JSON.stringify(edge));
  out.entries = [input.entry];
  for (const entry of Object.keys(input.files).sort()) {
    if (files.has(entry) || !/\.(?:[cm][jt]s|[jt]sx?|css)$/.test(entry)) continue;
    const next = draft({ ...input, entry });
    out.entries.push(entry);
    for (const row of next.places) {
      if (!rows.has(row.occurrence)) {
        rows.set(row.occurrence, row);
        out.places.push(row);
      } else if (!isDeepStrictEqual(rows.get(row.occurrence), row)) {
        out.gaps.push({ occurrence: row.occurrence, reason: 'conflicting entry contexts' });
      }
    }
    const ids = new Set(out.inventory.occurrences.map(item => item.id));
    for (const item of next.inventory.occurrences) if (!ids.has(item.id)) out.inventory.occurrences.push(item);
    for (const edge of next.inventory.imports) {
      const key = JSON.stringify(edge);
      if (!edges.has(key)) out.inventory.imports.push(edge);
      edges.add(key);
    }
    for (const f of next.inventory.files) {
      if (!files.has(f.file)) out.inventory.files.push(f);
      files.add(f.file);
    }
    out.inventory.gaps.push(...next.inventory.gaps);
    out.gaps.push(...next.gaps.filter(g => g.reason !== 'unreachable source file'));
  }
  out.gaps = [...new Map(out.gaps.map(g => [JSON.stringify(g), g])).values()];
  return out;
}

export function runtimeFiles({entries, inventory}) {
  const active = new Set(entries);
  for (const file of active) {
    for (const e of inventory.imports) {
      if (e.file === file && e.target && !e.typeOnly) active.add(e.target);
    }
  }
  return active;
}

// Keep the full census intact. Distinguish dependencies reached only across
// explicit type edges when a trusted build independently confirms the split.
// No inference from extensions, missing source-map ranges or unused bindings.
export function runtimeScope(out, { inputs, maps }) {
  const known = new Map(out.inventory.files.map(f => [f.file, f.sha256]));
  const active = runtimeFiles(out);
  const repo = name => name.startsWith('repo:');
  const files = [...active].sort();
  const built = Object.keys(inputs).filter(repo).map(name => name.slice(5)).sort();
  if (!isDeepStrictEqual(files, built)) throw Error('build input mismatch');
  const mapped = new Set();
  for (const map of maps) {
    if (map.version !== 3 || map.sourceRoot || map.sections) throw Error('expected flat build map');
    // esbuild also maps CSS module exports in the script bundle. Both maps
    // must carry identical originals, with no duplicates inside either map.
    const seen = new Set();
    for (const [index, name] of map.sources.entries()) {
      if (!repo(name)) continue;
      const file = name.slice(5), text = map.sourcesContent?.[index];
      if (!active.has(file) || seen.has(file) || (mapped.has(file) && !file.endsWith('.css')) || typeof text !== 'string' ||
          createHash('sha256').update(text).digest('hex') !== known.get(file))
        throw Error('ambiguous or stale build source');
      seen.add(file);
      mapped.add(file);
    }
  }
  if (mapped.size !== active.size) throw Error('incomplete build map');
  const typeOnly = [...known.keys()].filter(f => f !== configFile && !active.has(f)).sort();
  const deferred = [], gaps = [];
  for (const gap of out.gaps) {
    // Structural failures always remain visible in the active report.
    const separate = typeOnly.includes(gap.file) && /^dynamic (style|spread|class name)$/.test(gap.reason);
    (separate ? deferred : gaps).push(gap);
  }
  return { files, typeOnly, gaps, deferred };
}
