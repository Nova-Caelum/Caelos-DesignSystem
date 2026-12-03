"use client";
import dagre from '@dagrejs/dagre';
import type { Edge } from '@xyflow/react';
import { CanvasBoard, frameNode, type FrameNode } from '../../src/tier-2/canvas/canvas';

type RunEvent = {
  seq: number;
  kind: 'run.start' | 'run.pause' | 'run.resume' | 'run.stop' | 'run.end'
    | 'node.enter' | 'node.exit' | 'node.fail';
  run_id: string;
  node: string | null;
  ts: string;
  error?: string;
  step?: string;
  status?: string;
};
type Outcome = 'passed' | 'failed' | 'paused' | 'running';

// Intrinsic frame measurements supplied to both dagre and the canvas kit.
const width = 240;
const height = 80;

export function runGraph(events: readonly RunEvent[]): { nodes: FrameNode[]; edges: Edge[] } {
  const outcomes = new Map<string, Outcome>();
  for (const event of events) {
    if (event.kind === 'node.enter' && event.node !== null) {
      outcomes.set(event.node, 'running');
    } else if (event.node !== null && outcomes.has(event.node)) {
      if (event.kind === 'node.exit') outcomes.set(event.node, 'passed');
      if (event.kind === 'node.fail') outcomes.set(event.node, 'failed');
    } else if (event.kind === 'run.pause' && event.step && outcomes.has(event.step)) {
      outcomes.set(event.step, 'paused');
    }
  }

  const steps = [...outcomes.keys()];
  const edges = steps.slice(1).map((target, index) => ({
    id: `${steps[index]}->${target}`, source: steps[index], target, type: 'canvas',
  }));
  const graph = new dagre.graphlib.Graph().setGraph({ rankdir: 'TB' }).setDefaultEdgeLabel(() => ({}));
  for (const step of steps) graph.setNode(step, { width, height });
  for (const { source, target } of edges) graph.setEdge(source, target);
  dagre.layout(graph);

  const nodes = steps.map(step => {
    const center = graph.node(step);
    const x = center.x - width / 2;
    const y = center.y - height / 2;
    return frameNode({
      id: step, position: { x, y }, width, height,
      title: step, children: outcomes.get(step), handles: true,
    });
  });
  return { nodes, edges };
}

export function RunGraph({ events, width: boardWidth, height: boardHeight }: {
  events: readonly RunEvent[];
  width: number;
  height: number;
}) {
  const { nodes, edges } = runGraph(events);
  return <CanvasBoard nodes={nodes} edges={edges} width={boardWidth} height={boardHeight} />;
}
