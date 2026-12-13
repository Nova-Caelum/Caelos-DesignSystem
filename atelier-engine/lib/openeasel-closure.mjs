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
