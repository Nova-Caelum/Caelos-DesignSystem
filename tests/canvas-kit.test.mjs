import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

// Resolve through require so the hook snapshot can use NODE_PATH.
const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const resolveModuleUrl = name => pathToFileURL(require.resolve(name)).href;
const { createElement } = await import(resolveModuleUrl('react'));
const { renderToString } = await import(resolveModuleUrl('react-dom/server'));
const { BaseEdge, Handle, PanOnScrollMode, Position, ReactFlow, getSmoothStepPath } = await import(resolveModuleUrl('@xyflow/react'));

const boardWidth = 400;
const boardHeight = 300;
const frameWidth = 200;
const frameHeight = 100;
const x = 0;
const y = 0;

function dimensions(width, height) {
  return { width, height };
}

const root = fileURLToPath(new URL('../', import.meta.url));
let kit;
let temporary;
before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'canvas-kit-'));
  const outfile = join(temporary, 'canvas.mjs');
  await build({
    entryPoints: [join(root, 'src/tier-2/canvas/canvas.tsx')],
    outfile,
    format: 'esm',
    platform: 'node',
    bundle: true,
    jsx: 'automatic',
    plugins: [{
      name: 'shared-test-dependencies',
      setup(builder) {
        builder.onResolve({ filter: /^(?:react(?:\/jsx-runtime)?|react-dom(?:\/server)?|@xyflow\/react)$/ }, ({ path }) => ({
          path: resolveModuleUrl(path),
          external: true,
        }));
      },
    }],
  });
  kit = await import(pathToFileURL(outfile).href);
});
after(async () => {
  if (!temporary) return;
  await unlink(join(temporary, 'canvas.mjs')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  await rmdir(temporary);
});

function flowProps(props = {}) {
  const board = kit.CanvasBoard({ nodes: [], ...dimensions(boardWidth, boardHeight), ...props });
  assert.equal(board.props.className, 'caelos-canvas');
  assert.deepEqual(board.props.style, { ...dimensions(boardWidth, boardHeight) });
  assert.equal(board.props.children.type, ReactFlow);
  return board.props.children.props;
}

test('package exposes the canvas kit with an optional xyflow peer', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./canvas'], './src/tier-2/canvas/canvas.tsx');
  assert.equal(pkg.exports['./canvas.css'], './src/tier-2/canvas/canvas.css');
  assert.ok(pkg.files.includes('src/tier-2/canvas/'));
  assert.equal(pkg.peerDependencies['@xyflow/react'], '^13.0.3');
  assert.equal(pkg.peerDependenciesMeta['@xyflow/react'].optional, true);
  assert.equal(pkg.devDependencies['@xyflow/react'], '13.0.3');
});

test('board supplies Figma controls, controlled nodes, registrations and caller overrides', () => {
  const nodes = [];
  const x = 20;
  const y = 30;
  const zoom = 1;
  const defaultViewport = { x, y, zoom };
  const onNodesChange = () => {};
  const props = flowProps({ nodes, defaultViewport, onNodesChange });
  assert.equal(props.panOnScroll, true);
  assert.equal(props.panOnScrollMode, PanOnScrollMode.Free);
  assert.equal(props.panOnScrollMode, 'free');
  assert.equal(props.zoomOnScroll, false);
  assert.equal(props.zoomActivationKeyCode, 'Meta');
  assert.equal(props.zoomOnPinch, true);
  assert.equal(props.panOnDrag, true);
  assert.equal(props.nodes, nodes);
  assert.equal('defaultNodes' in props, false);
  assert.deepEqual(props.edges, []);
  assert.equal(props.width, 400);
  assert.equal(props.height, 300);
  assert.equal(props.defaultViewport, defaultViewport);
  assert.equal(props.onNodesChange, onNodesChange);
  assert.equal(props.nodeTypes, kit.nodeTypes);
  assert.equal(props.edgeTypes, kit.edgeTypes);
  assert.equal(kit.nodeTypes.frame, kit.NodeFrame);
  assert.equal(kit.edgeTypes.canvas, kit.CanvasEdge);
  const customNodes = {};
  const edges = [];
  const overrides = flowProps({ nodesDraggable: true, panOnScroll: false, nodeTypes: customNodes, edges });
  assert.equal(overrides.nodesDraggable, true);
  assert.equal(overrides.panOnScroll, false);
  assert.equal(overrides.nodeTypes, customNodes);
  assert.equal(overrides.edges, edges);
});

test('read-only defaults never disable the three node mouse flags together (trap 1)', () => {
  assert.deepEqual(kit.readOnly, {
    nodesDraggable: false, nodesConnectable: false, nodesFocusable: false,
  });
  for (const props of [kit.readOnly, { ...kit.figmaControls, ...kit.readOnly }, flowProps()]) {
    assert.equal(
      ['nodesDraggable', 'nodesConnectable', 'elementsSelectable'].every(key => props[key] === false),
      false,
    );
  }
});

test('frame helper preserves children and sizes; handles are opt-in', () => {
  const children = createElement('button', null, 'Press');
  const node = kit.frameNode({ id: 'card', position: { x, y }, ...dimensions(frameWidth, frameHeight), title: 'Card', children });
  assert.equal(node.type, 'frame');
  assert.equal(node.width, 200);
  assert.equal(node.height, 100);
  assert.deepEqual(node.handles, []);
  assert.equal(node.data.children, children);
  const frame = kit.NodeFrame({ data: node.data });
  const body = frame.props.children.flat().find(child => child?.props?.className?.includes('caelos-canvas-frame__body'));
  assert.equal(body.props.children, children);
  const enabled = kit.NodeFrame({ data: { ...node.data, handles: true } });
  const handles = enabled.props.children.flat().filter(child => child?.type === Handle);
  assert.equal(handles.length, 2);
  assert.ok(handles.some(handle => handle.props.type === 'target' && handle.props.position === Position.Top));
  assert.ok(handles.some(handle => handle.props.type === 'source' && handle.props.position === Position.Bottom));
});

test('SSR retains usable frame children with nodrag and nopan, never nowheel (trap 2)', () => {
  const node = kit.frameNode({
    id: 'card', position: { x, y }, ...dimensions(frameWidth, frameHeight),
    title: 'Card', children: createElement('button', null, 'Press'),
  });
  const html = renderToString(createElement(kit.CanvasBoard, {
    nodes: [node], ...dimensions(boardWidth, boardHeight), nodesDraggable: false,
  }));
  assert.match(html, /<button>Press<\/button>/);
  const ancestors = [];
  let protectedButton = false;
  let frameSeen = false;
  for (const match of html.matchAll(/<(\/)?([a-z][\w-]*)\b([^>]*)>/gi)) {
    const [, closing, tag, attributes] = match;
    if (closing) { ancestors.pop(); continue; }
    const classes = (attributes.match(/\bclass="([^"]*)"/)?.[1] ?? '').split(/\s+/);
    const frame = /\bdata-canvas-frame(?:=|\s|$)/.test(attributes);
    frameSeen ||= frame;
    if (frame || ancestors.some(parent => parent.frame)) assert.ok(!classes.includes('nowheel'));
    if (tag === 'button') {
      protectedButton = ancestors.some(parent => parent.frame)
        && ancestors.some(parent => parent.classes.includes('nodrag') && parent.classes.includes('nopan'));
    }
    if (!/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag) && !attributes.endsWith('/')) {
      ancestors.push({ frame, classes });
    }
  }
  assert.ok(frameSeen);
  assert.ok(protectedButton, 'button must descend from the frame and its nodrag nopan body');
});

test('board without width and height leaves its size to page CSS and still renders every frame', () => {
  const nodes = ['first', 'second'].map(id => kit.frameNode({
    id, position: { x, y }, ...dimensions(frameWidth, frameHeight),
    title: id, children: createElement('span', null, `${id}-body`),
  }));
  const html = renderToString(createElement(kit.CanvasBoard, { nodes }));
  const wrapper = html.match(/<div class="caelos-canvas"[^>]*>/)?.[0];
  assert.ok(wrapper, 'board wrapper rendered');
  assert.doesNotMatch(wrapper, /\bstyle=/, 'no inline size on the wrapper');
  assert.equal((html.match(/react-flow__node-frame/g) ?? []).length, nodes.length);
  for (const id of ['first', 'second']) assert.ok(html.includes(`${id}-body`));
  const sized = renderToString(createElement(kit.CanvasBoard, { nodes, ...dimensions(boardWidth, boardHeight) }));
  assert.match(sized.match(/<div class="caelos-canvas"[^>]*>/)[0], /style="width:\d+px;height:\d+px"/);
});

test('canvas edge delegates a smooth-step path and markers to BaseEdge', () => {
  const sourceX = 0;
  const sourceY = 0;
  const targetX = 100;
  const targetY = 100;
  const interactionWidth = 24;
  const props = {
    id: 'edge', sourceX, sourceY, targetX, targetY,
    sourcePosition: Position.Bottom, targetPosition: Position.Top,
    markerEnd: 'url(#arrow)', interactionWidth,
  };
  const edge = kit.CanvasEdge(props);
  assert.equal(edge.type, BaseEdge);
  assert.equal(edge.props.path, getSmoothStepPath(props)[0]);
  assert.equal(edge.props.className, 'caelos-canvas-edge');
  assert.equal(edge.props.markerEnd, props.markerEnd);
  assert.equal(edge.props.interactionWidth, 24);
});

test('canvas stylesheet imports only xyflow base and paints exclusively with declared tokens', async () => {
  const css = await readFile(join(root, 'src/tier-2/canvas/canvas.css'), 'utf8');
  const tokens = await readFile(join(root, 'generated/tokens.css'), 'utf8');
  assert.equal(css.split('\n')[0], '@import "@xyflow/react/dist/base.css";');
  assert.deepEqual([...css.matchAll(/@import\s+[^;]+;/g)].map(match => match[0]), ['@import "@xyflow/react/dist/base.css";']);
  const declared = new Set([...tokens.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
  const aliases = new Map([...css.matchAll(/(--xy-[\w-]+)\s*:\s*var\((--[\w-]+)\)\s*;/g)].map(match => [match[1], match[2]]));
  for (const [, variable] of css.matchAll(/var\((--[\w-]+)/g)) {
    assert.ok(declared.has(variable) || declared.has(aliases.get(variable)), `undeclared variable: ${variable}`);
  }
  for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)(?=;|})/gm)) {
    if (!/^(?:color|background(?:-color)?|border[\w-]*|box-shadow|fill|stroke|outline[\w-]*)$/.test(property)) continue;
    assert.doesNotMatch(value, /#[\da-f]{3,8}\b|(?:rgb|hsl)a?\s*\(/i);
    const remaining = value.replace(/var\(--[\w-]+\)/g, '').replace(/\b(?:solid|none|transparent)\b/g, '').trim();
    assert.equal(remaining, '', `${property} must use token variables or approved keywords: ${value}`);
  }
  for (const name of ['board-background', 'frame-fill', 'frame-border', 'frame-title', 'edge-stroke', 'handle-fill', 'handle-border']) {
    assert.ok(css.includes(`var(--primitives-shared-canvas-${name})`), `missing canvas paint: ${name}`);
  }
  assert.match(css, /var\(--primitives-shared-foundation-separator-thickness\)/);
  const bodyRule = css.match(/\.caelos-canvas-frame__body\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(bodyRule, /(?:^|;)\s*user-select:\s*text\s*;/);
  assert.match(bodyRule, /(?:^|;)\s*-webkit-user-select:\s*text\s*;/);
});

test('frame paint targets the sized xyflow wrapper rendered by the board', async () => {
  const node = kit.frameNode({
    id: 'painted-frame', position: { x, y }, ...dimensions(frameWidth, frameHeight),
    children: createElement('button', null, 'Press'),
  });
  const html = renderToString(createElement(kit.CanvasBoard, {
    nodes: [node], ...dimensions(boardWidth, boardHeight),
  }));
  const wrapper = [...html.matchAll(/<div\b[^>]*>/g)].find(([tag]) =>
    (tag.match(/\bclass="([^"]*)"/)?.[1] ?? '').split(/\s+/).includes('react-flow__node-frame'))?.[0];
  assert.ok(wrapper, 'SSR must contain the frame node wrapper');
  assert.ok(wrapper.includes(`width:${frameWidth}px`), 'frame wrapper carries node width');
  assert.ok(wrapper.includes(`height:${frameHeight}px`), 'frame wrapper carries node height');
  const css = await readFile(join(root, 'src/tier-2/canvas/canvas.css'), 'utf8');
  const frameRule = css.match(/\.caelos-canvas\s+\.react-flow__node-frame\s*\{([^}]+)\}/)?.[1] ?? '';
  assert.match(frameRule, /(?:^|;)\s*background:\s*var\(--primitives-shared-canvas-frame-fill\)\s*;/);
  assert.match(frameRule, /(?:^|;)\s*border:\s*var\(--primitives-shared-foundation-separator-thickness\)\s+solid\s+var\(--primitives-shared-canvas-frame-border\)\s*;/);
  assert.doesNotMatch(css, /\d/);
  assert.doesNotMatch(css, /(?:^|[;{])\s*(?:width|height|flex|min-height)\s*:/);
});
