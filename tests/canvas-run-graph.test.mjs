import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtemp, readFile, unlink, rmdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

import { chainSteps } from '../atelier-engine/lib/chain.mjs';

// Match the kit loader: the index snapshot resolves packages through NODE_PATH.
const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const resolveModuleUrl = name => pathToFileURL(require.resolve(name)).href;
const { createElement } = await import(resolveModuleUrl('react'));
const { renderToString } = await import(resolveModuleUrl('react-dom/server'));
const dagre = require('@dagrejs/dagre');
const root = fileURLToPath(new URL('../', import.meta.url));
let temporary;
let view;
let kit;

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'canvas-run-graph-'));
  for (const [name, entry] of [
    ['view', 'examples/run-graph/RunGraph.tsx'],
    ['kit', 'src/tier-2/canvas/canvas.tsx'],
  ]) {
    await build({
      entryPoints: [join(root, entry)],
      outfile: join(temporary, `${name}.mjs`),
      format: 'esm', platform: 'node', bundle: true, jsx: 'automatic',
      plugins: [{
        name: 'shared-test-dependencies',
        setup(builder) {
          builder.onResolve({ filter: /^(?:react(?:\/jsx-runtime)?|react-dom(?:\/server)?|@xyflow\/react|@dagrejs\/dagre)$/ }, ({ path }) => ({
            path: resolveModuleUrl(path), external: true,
          }));
        },
      }],
    });
  }
  view = await import(pathToFileURL(join(temporary, 'view.mjs')).href);
  kit = await import(pathToFileURL(join(temporary, 'kit.mjs')).href);
});

after(async () => {
  if (!temporary) return;
  for (const name of ['view.mjs', 'kit.mjs', 'events.jsonl']) {
    await unlink(join(temporary, name)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  await rmdir(temporary);
});

const fixture = async () => JSON.parse(await readFile(join(root, 'examples/run-graph/fixture-events.json'), 'utf8'));
const enteredSteps = events => [...new Set(events.filter(event => event.kind === 'node.enter').map(event => event.node))];

test('fixture graph has one frame per first-entered step and consecutive canvas edges', async () => {
  const events = await fixture();
  const steps = enteredSteps(events);
  const chain = JSON.parse(await readFile(join(root, 'atelier-engine/chains/apply.chain.json'), 'utf8'));
  assert.deepEqual(steps, chainSteps(chain, 'templates').map(row => row.step));
  const { nodes, edges } = view.runGraph(events);
  assert.equal(nodes.length, steps.length);
  assert.deepEqual(nodes.map(node => node.id), steps);
  for (const [index, node] of nodes.entries()) {
    assert.equal(node.type, 'frame');
    assert.equal(node.data.title, steps[index]);
    assert.equal(node.data.handles, true);
    assert.equal(typeof node.data.children, 'string');
    assert.deepEqual(node, kit.frameNode({
      id: node.id, position: node.position, width: node.width, height: node.height,
      title: steps[index], children: node.data.children, handles: true,
    }));
  }
  assert.deepEqual(edges, steps.slice(1).map((target, index) => ({
    id: `${steps[index]}->${target}`, source: steps[index], target, type: 'canvas',
  })));
});

test('positions equal a runtime dagre TB layout, are unique and strictly descend', async () => {
  const { nodes, edges } = view.runGraph(await fixture());
  const graph = new dagre.graphlib.Graph().setGraph({ rankdir: 'TB' }).setDefaultEdgeLabel(() => ({}));
  for (const { id, width, height } of nodes) {
    assert.ok(width > 0 && height > 0);
    graph.setNode(id, { width, height });
  }
  for (const { source, target } of edges) graph.setEdge(source, target);
  dagre.layout(graph);
  assert.equal(new Set(nodes.map(node => JSON.stringify(node.position))).size, nodes.length);
  for (const [index, node] of nodes.entries()) {
    const center = graph.node(node.id);
    const x = center.x - node.width / 2;
    const y = center.y - node.height / 2;
    assert.deepEqual(node.position, { x, y });
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
    if (index) assert.ok(node.position.y > nodes[index - 1].position.y);
  }
});

test('a recovered failure passes and an unrecovered failure stays failed', async () => {
  const events = await fixture();
  const failed = events.filter(event => event.kind === 'node.fail');
  const recovered = failed.find(failure => events.some(event => event.seq > failure.seq && event.kind === 'node.exit' && event.node === failure.node));
  assert.ok(recovered);
  const exit = events.find(event => event.seq > recovered.seq && event.kind === 'node.exit' && event.node === recovered.node);
  assert.ok(events.some(event => event.kind === 'run.resume' && event.seq > recovered.seq && event.seq < exit.seq));
  const terminal = failed.find(failure => events.filter(event => event.node === failure.node).at(-1).kind === 'node.fail');
  assert.ok(terminal);
  const { nodes } = view.runGraph(events);
  assert.equal(nodes.find(node => node.id === recovered.node).data.children, 'passed');
  assert.equal(nodes.find(node => node.id === terminal.node).data.children, 'failed');
});

test('event prefixes show running, paused, then running on re-entry without duplicate steps', async () => {
  const events = await fixture();
  const pauseIndex = events.findIndex(event => event.kind === 'run.pause');
  assert.ok(pauseIndex >= 0);
  const step = events[pauseIndex].step;
  const enterIndex = events.findIndex(event => event.kind === 'node.enter' && event.node === step);
  const retryIndex = events.findIndex((event, index) => index > pauseIndex && event.kind === 'node.enter' && event.node === step);
  assert.ok(enterIndex >= 0 && retryIndex > pauseIndex);
  for (const [index, outcome] of [[enterIndex, 'running'], [pauseIndex, 'paused'], [retryIndex, 'running']]) {
    const prefix = events.slice(0, index + 1);
    const { nodes } = view.runGraph(prefix);
    assert.equal(nodes.find(node => node.id === step).data.children, outcome);
    assert.deepEqual(nodes.map(node => node.id), enteredSteps(prefix));
  }
});

test('RunGraph SSR contains all step names and one frame wrapper per node', async () => {
  const events = await fixture();
  const width = 800;
  const height = 1200;
  const html = renderToString(createElement(view.RunGraph, { events, width, height }));
  const steps = enteredSteps(events);
  for (const step of steps) assert.ok(html.includes(`>${step}</div>`));
  const wrappers = [...html.matchAll(/\bclass="([^"]*)"/g)].filter(match => match[1].split(/\s+/).includes('react-flow__node-frame'));
  assert.equal(wrappers.length, steps.length);
  assert.ok(html.includes(`width:${width}px`));
  assert.ok(html.includes(`height:${height}px`));
});

test('fixture passes the engine reader and carries the engine event fields', async () => {
  // The engine's own reader validates sequence (from 1, no gap), kind, run_id, ts and node.
  const { readEvents } = await import(new URL('../atelier-engine/lib/events.mjs', import.meta.url).href);
  const raw = await fixture();
  await writeFile(join(temporary, 'events.jsonl'), raw.map(event => JSON.stringify(event)).join('\n') + '\n');
  assert.equal(readEvents(temporary).length, raw.length);
  const kinds = new Set(['run.start', 'run.pause', 'run.resume', 'run.stop', 'run.end', 'node.enter', 'node.exit', 'node.fail']);
  const events = await fixture();
  assert.ok(events.length);
  for (const [index, event] of events.entries()) {
    assert.equal(event.seq, index + 1);
    assert.ok(kinds.has(event.kind));
    assert.equal(typeof event.run_id, 'string');
    assert.ok(event.run_id.length);
    assert.equal(event.run_id, events[0].run_id);
    assert.equal(typeof event.ts, 'string');
    assert.ok(Number.isFinite(Date.parse(event.ts)));
    if (event.kind.startsWith('run.')) assert.equal(event.node, null);
    else {
      assert.equal(typeof event.node, 'string');
      assert.ok(event.node.length);
    }
    if (event.kind === 'node.fail') assert.equal(typeof event.error, 'string');
    if (event.kind === 'run.pause') {
      assert.ok(enteredSteps(events.slice(0, index)).includes(event.step));
      assert.equal(event.status, 'waiting');
    }
  }
});

test('frozen API documents every runtime export and erased public type', async () => {
  const api = await readFile(join(root, 'src/tier-2/canvas/API.md'), 'utf8');
  for (const name of Object.keys(kit)) assert.ok(api.includes(`\`${name}\``), `missing export ${name}`);
  const source = await readFile(join(root, 'src/tier-2/canvas/canvas.tsx'), 'utf8');
  for (const [, name] of source.matchAll(/export type (\w+)/g)) assert.ok(api.includes(`\`${name}\``), `missing type ${name}`);
  assert.match(api, /Status: frozen \(CLS-121, \d{4}-\d{2}-\d{2}\)/);
  assert.ok(api.includes('./canvas.css'));
});

test('empty and single-step streams have no edges and do not mutate their inputs', async () => {
  assert.deepEqual(view.runGraph([]), { nodes: [], edges: [] });
  const events = await fixture();
  const firstEnter = events.findIndex(event => event.kind === 'node.enter');
  const single = events.slice(0, firstEnter + 1).map(event => Object.freeze(event));
  const { nodes, edges } = view.runGraph(Object.freeze(single));
  assert.equal(nodes.length, 1);
  assert.deepEqual(edges, []);
  const snapshot = structuredClone(events);
  view.runGraph(events);
  assert.deepEqual(events, snapshot);
});
