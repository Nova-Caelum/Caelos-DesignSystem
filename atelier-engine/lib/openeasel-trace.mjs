import { createRequire, SourceMap } from 'node:module';
import { randomUUID } from 'node:crypto';
import { extract } from './openeasel-closure.mjs';
import { hash } from './openeasel-hash.mjs';
import { styleWrite } from './openeasel-interactions.mjs';

const ts = createRequire(import.meta.url)('typescript');

// Only accept a direct write whose receiver and property both map to the
// original assignment. Never infer the site from the property's name alone.
function bindSites(source, js, map, rows) {
  if (map.version !== 3 || map.sourceRoot || map.sections) throw Error('need flat script map');
  const byName = map.sources.map(name => name.replace(/^repo:/, ''));
  const index = byName.indexOf(source.entry);
  const text = source.files[source.entry];
  if (index < 0 || byName.lastIndexOf(source.entry) !== index ||
      map.sourcesContent?.[index] !== text) throw Error('missing or stale script source');
  const starts = [0, ...Array.from(text.matchAll(/\n/g), m => m.index + 1)];
  const positions = new SourceMap(map);
  const file = ts.createSourceFile('bundle.js', js, ts.ScriptTarget.Latest, true);
  const at = pos => file.getLineAndCharacterOfPosition(pos);
  const lines = js.split('\n');
  const sites = new Map();
  function original(pos) {
    const { line, character } = at(pos);
    const p = positions.findEntry(line, character);
    if (p.originalSource !== map.sources[index] || p.generatedLine !== line ||
        lines[line].slice(p.generatedColumn, character).trim() ||
        starts[p.originalLine] == null || p.originalColumn < 0) return;
    const offset = starts[p.originalLine] + p.originalColumn;
    if (offset < (starts[p.originalLine + 1] ?? text.length)) return offset;
  }
  function walk(node) {
    if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left)) {
      const write = styleWrite(node);
      if (write?.value) {
        const start = node.getStart();
        const row = rows.get(original(start));
        if (row) {
          const name = node.left.name.getStart();
          const property = original(name);
          if (sites.has(row) || row.property !== write.property || property == null ||
              property <= row.start || property >= row.valueStart ||
              text.slice(property, property + row.property.length) !== row.property)
            throw Error('ambiguous compiled assignment');
          const location = pos => {
            const { line, character } = at(pos);
            return { lineNumber: line, columnNumber: character };
          };
          sites.set(row, { start: location(start), end: location(node.left.end) });
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(file);
  if (!rows.size || sites.size !== rows.size) throw Error('incomplete compiled assignments');
  return sites;
}

// The caller owns a disposable, isolated Chromium page and drives it with
// trusted actions. An expression reached is not a value applied, a winner,
// or an ownership decision. Preserve even the gaps for sites we exercised.
export async function traceAssignments(page, request, exercise) {
  const { source, revision, platform, js, map } = structuredClone(request);
  if (!['mobile', 'desktop'].includes(platform) || !revision || typeof revision !== 'string' || !js || typeof js !== 'string')
    throw Error('missing script pin');
  const { places, gaps } = extract(source);
  const rows = places.filter(p => p.kind === 'mutation' && p.file === source.entry);
  const unique = new Map(rows.map(p => [p.start, p]));
  if (rows.length !== unique.size) throw Error('ambiguous source assignments');
  const sites = bindSites(source, js, map, unique);
  const session = await page.context().newCDPSession(page);
  const send = (method, params) => session.send(method, params);
  const binding = '__oe' + randomUUID().replaceAll('-', '');
  try {
    const scripts = [];
    session.on('Debugger.scriptParsed', script => {
      if (script.length === js.length) scripts.push(script.scriptId);
    });
    await send('Debugger.enable');
    const matches = [];
    for (const scriptId of scripts)
      if ((await send('Debugger.getScriptSource', { scriptId })).scriptSource === js) matches.push(scriptId);
    if (matches.length !== 1) throw Error('expected one exact running script');
    const [scriptId] = matches;
    const events = [];
    await send('Runtime.enable');
    session.on('Runtime.bindingCalled', e => {
      if (e.name === binding) events.push(e.payload);
    });
    await send('Runtime.addBinding', { name: binding });
    for (const [row, { start, end }] of sites) {
      const { locations } = await send('Debugger.getPossibleBreakpoints', {
        start: { scriptId, ...start }, end: { scriptId, ...end },
      });
      const [location] = locations;
      if (!location) throw Error('unbound statement');
      const { actualLocation: actual } = await send('Debugger.setBreakpoint', {
        location, condition: '(globalThis.' + binding + '("' + row.start + '"),false)',
      });
      if (actual.scriptId !== scriptId || actual.lineNumber !== location.lineNumber ||
          actual.columnNumber !== location.columnNumber) throw Error('breakpoint moved');
    }
    await exercise();
    await send('Debugger.disable');
    const reached = events.map(key => {
      const row = unique.get(Number(key));
      if (!row || String(row.start) !== key) throw Error('unexpected assignment');
      return row.occurrence;
    });
    return { kind: 'assignments', status: 'diagnostic', platform, revision, sourcePin: hash(source), scriptPin: hash(js),
      mapPin: hash(map), rows, gaps, reached,
      unreached: rows.map(r => r.occurrence).filter(id => !reached.includes(id)) };
  } finally {
    await session.detach();
  }
}
