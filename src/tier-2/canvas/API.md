# Canvas kit API

Status: frozen (CLS-121, 2026-12-02)
Amended: optional board size (2026-12-02), before the kit's first merge.

The package subpath `./canvas` exports the runtime values and TypeScript types
below. `./canvas.css` is a separate side-effect stylesheet, with no JavaScript
exports. Consumers load the package's generated token stylesheet and
`./canvas.css` once in their application. The canvas module does not load CSS.
For the current package name, those imports are:

```tsx
import { CanvasBoard, frameNode } from 'caelos-design-system-catalog/canvas';
import 'caelos-design-system-catalog/tokens.css';
import 'caelos-design-system-catalog/canvas.css';
```

React and `@xyflow/react` must be available in the consuming application; the
kit declares xyflow as an optional peer, required when using the canvas.
The current xyflow peer range is `^13.0.3`; consult `package.json` for dependency
requirements. This freeze was tested with xyflow 13.0.3 and React 19.3.1; the
package does not declare a React peer range.
All `Node`, `Edge`, `NodeProps`, `EdgeProps`, `ReactFlowProps`, `XYPosition`, and
`PanOnScrollMode` types below come from `@xyflow/react`; `ReactNode` comes from React.

## Runtime exports from `./canvas`

| Export | Signature or fields | Contract |
| --- | --- | --- |
| `CanvasBoard` | `<N extends Node = Node, E extends Edge = Edge>(props: CanvasBoardProps<N, E>) => JSX.Element` | Controlled `nodes: N[]`; optional `width?: number`, `height?: number` in pixels. Given, they fix the wrapper's size and are passed to ReactFlow, which is how a server-rendered board gets a fixed size. Omitted, the wrapper carries no inline size and the page's CSS must give it a definite size (for example a grid cell that stretches it). `edges?: E[]` defaults to `[]`. Registers the kit renderers and spreads `figmaControls` and `readOnly`. All remaining ReactFlow props are forwarded last, allowing caller overrides. Does not perform layout or update nodes itself. |
| `NodeFrame` | `(props: NodeFrameProps) => JSX.Element` | Renders `data.title` when not null, then `data.children`. When `data.handles` is truthy, renders a top target and bottom source handle. Register through `nodeTypes`, rather than rendering outside a flow context. |
| `frameNode` | `(options: FrameNodeOptions) => FrameNode` | Preserves supplied ID, top-left position, dimensions and children. Sets `type: 'frame'` and `data: { title, children, handles }`. `handles` defaults to false; false also sets the node-level `handles: []`. True leaves node-level handle discovery to xyflow. |
| `CanvasEdge` | `(props: CanvasEdgeProps) => JSX.Element` | Calls `getSmoothStepPath(props)` and renders `BaseEdge` with class `caelos-canvas-edge`. Forwards ID, markers, interaction width, label and label styling/background props, and style; label coordinates come from the path. Register edges with `type: 'canvas'`. |
| `figmaControls` | `{ panOnScroll: boolean; panOnScrollMode: PanOnScrollMode; zoomOnScroll: boolean; zoomActivationKeyCode: string; zoomOnPinch: boolean; panOnDrag: boolean }` | Defaults respectively to `true`, `PanOnScrollMode.Free`, `false`, `'Meta'`, `true`, `true`. Scroll pans, Meta+scroll zooms, pinch zooms and drag pans. |
| `readOnly` | `{ nodesDraggable: boolean; nodesConnectable: boolean; nodesFocusable: boolean }` | All three default to `false`. Does not set `elementsSelectable`; frame children remain interactive. |
| `nodeTypes` | `{ frame: typeof NodeFrame }` | Default node renderer registration. Caller replacement maps must retain `frame` when using frame nodes. |
| `edgeTypes` | `{ canvas: typeof CanvasEdge }` | Default edge renderer registration. Caller replacement maps must retain `canvas` when using canvas edges. |

`CanvasBoard` forwards `defaultViewport?: { x: number; y: number; zoom: number }`
and `onNodesChange?: OnNodesChange<N>` (xyflow 13's callback receiving a
`NodeChangeset<N>`, not a change array).
Supply new `nodes` when data or positions change; a change callback alone does
not mutate controlled state. A caller's `className` goes to ReactFlow; the outer
wrapper always retains `caelos-canvas`, keeping the scoped CSS active.
Explicit node and board dimensions support SSR of frame content. This contract
does not promise server-rendered edges: `handles: true` renders handle elements,
but does not supply their measured bounds to the server. The run-graph tests
verify edge data and SSR frames, not browser edge painting or interaction.
Layout engines belong in consumers: dagre is used by the run-graph example,
not imported by the kit. Dagre center coordinates must be converted to top-left
positions by subtracting half the frame width and height.

## Type exports from `./canvas`

| Export | Definition |
| --- | --- |
| `FrameNodeData` | `{ title?: string; children: ReactNode; handles?: boolean }` |
| `FrameNode` | `Node<FrameNodeData, 'frame'>` (xyflow node fields plus the frame data and type) |
| `NodeFrameProps` | `NodeProps<FrameNode>` (xyflow renderer props, including `data: FrameNodeData`) |
| `FrameNodeOptions` | `FrameNodeData & { id: string; position: XYPosition; width: number; height: number }`; `XYPosition` is `{ x: number; y: number }` in canvas coordinates. |
| `CanvasEdgeProps` | `EdgeProps` from xyflow: includes `id: string`, endpoint coordinates `sourceX`, `sourceY`, `targetX`, `targetY: number`, endpoint positions, and optional markers, labels, interaction and style fields. The full upstream type is retained. |
| `CanvasBoardProps` | `<N extends Node = Node, E extends Edge = Edge> = Omit<ReactFlowProps<N, E>, 'nodes' \| 'defaultNodes' \| 'width' \| 'height'> & { nodes: N[]; width?: number; height?: number }` |

## Stylesheet export `./canvas.css`

Imports only `@xyflow/react/dist/base.css`. It supplies these class contracts;
there are no CSS-module objects or callable exports:

- `.caelos-canvas`: board background and xyflow background, edge, selected-edge
  and handle color variables.
- `.caelos-canvas .react-flow__node-frame`: border-box sizing, frame fill and
  border on xyflow's sized wrapper, not the inner content element.
- `.caelos-canvas-frame__title`: title foreground.
- `.caelos-canvas-frame__body`: selectable text, including WebKit selection.
- `.caelos-canvas .caelos-canvas-edge`: edge stroke.
- `.caelos-canvas .react-flow__handle`: handle fill and border.

The inner frame also has class `caelos-canvas-frame` and attribute
`data-canvas-frame`; its body adds `nodrag nopan`. Paint comes from CSS custom
properties `--primitives-shared-canvas-{board-background,frame-fill,frame-border,
frame-title,edge-stroke,handle-fill,handle-border}` and border thickness from
`--primitives-shared-foundation-separator-thickness`. These are CSS values,
not numeric JavaScript fields. The stylesheet supplies no intrinsic dimensions.

## Two interaction traps avoided

1. With no node mouse callbacks, disabling `nodesDraggable`, `nodesConnectable`
   and `elementsSelectable` together makes xyflow node wrappers ignore pointer
   events. `readOnly` leaves
   `elementsSelectable` alone so controls inside frames remain usable. Caller
   overrides can reintroduce this trap.
2. Frame content must protect child interactions without trapping wheel input.
   The body uses `nodrag nopan`, never `nowheel`, and permits text selection.
   Pointer interaction with a child does not drag the node or pan the board;
   wheel gestures can still reach the canvas.

This freeze records the kit interface as exercised by the run-graph fixture
tests. It is not production integration or tier signoff; the review board is
the next consumer. The run-graph fixture uses the engine's own event shape and
passes the engine reader `readEvents` unchanged (sequence from 1, no gap).
