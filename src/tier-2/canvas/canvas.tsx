"use client";
import type { ReactNode } from 'react';
import {
  BaseEdge, Handle, PanOnScrollMode, Position, ReactFlow, getSmoothStepPath,
  type Edge, type EdgeProps, type Node, type NodeProps, type ReactFlowProps, type XYPosition,
} from '@xyflow/react';

export const figmaControls = {
  panOnScroll: true,
  panOnScrollMode: PanOnScrollMode.Free,
  zoomOnScroll: false,
  zoomActivationKeyCode: 'Meta',
  zoomOnPinch: true,
  panOnDrag: true,
};

export const readOnly = {
  nodesDraggable: false,
  nodesConnectable: false,
  nodesFocusable: false,
};

export type FrameNodeData = {
  title?: string;
  children: ReactNode;
  handles?: boolean;
};
export type FrameNode = Node<FrameNodeData, 'frame'>;
export type NodeFrameProps = NodeProps<FrameNode>;
export type FrameNodeOptions = FrameNodeData & {
  id: string;
  position: XYPosition;
  width: number;
  height: number;
};

export function NodeFrame({ data }: NodeFrameProps) {
  return (
    <div className="caelos-canvas-frame" data-canvas-frame>
      {data.title != null && <div className="caelos-canvas-frame__title">{data.title}</div>}
      <div className="caelos-canvas-frame__body nodrag nopan">{data.children}</div>
      {data.handles && <Handle type="target" position={Position.Top} />}
      {data.handles && <Handle type="source" position={Position.Bottom} />}
    </div>
  );
}

export function frameNode({ id, position, width, height, title, children, handles = false }: FrameNodeOptions): FrameNode {
  return {
    id,
    type: 'frame',
    position,
    width,
    height,
    data: { title, children, handles },
    ...(handles ? {} : { handles: [] }),
  };
}

export type CanvasEdgeProps = EdgeProps;

export function CanvasEdge(props: CanvasEdgeProps) {
  const [path, labelX, labelY] = getSmoothStepPath(props);
  return (
    <BaseEdge
      id={props.id}
      path={path}
      className="caelos-canvas-edge"
      markerStart={props.markerStart}
      markerEnd={props.markerEnd}
      interactionWidth={props.interactionWidth}
      label={props.label}
      labelX={labelX}
      labelY={labelY}
      labelStyle={props.labelStyle}
      labelShowBg={props.labelShowBg}
      labelBgStyle={props.labelBgStyle}
      labelBgPadding={props.labelBgPadding}
      labelBgBorderRadius={props.labelBgBorderRadius}
      style={props.style}
    />
  );
}

export const nodeTypes = { frame: NodeFrame };
export const edgeTypes = { canvas: CanvasEdge };

export type CanvasBoardProps<NodeType extends Node = Node, EdgeType extends Edge = Edge> =
  Omit<ReactFlowProps<NodeType, EdgeType>, 'nodes' | 'defaultNodes' | 'width' | 'height'> & {
    nodes: NodeType[];
    width?: number;
    height?: number;
  };

export function CanvasBoard<NodeType extends Node = Node, EdgeType extends Edge = Edge>({
  nodes,
  edges = [],
  width,
  height,
  defaultViewport,
  onNodesChange,
  ...overrides
}: CanvasBoardProps<NodeType, EdgeType>) {
  return (
    <div className="caelos-canvas" style={{ width, height }}>
      <ReactFlow<NodeType, EdgeType>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        width={width}
        height={height}
        defaultViewport={defaultViewport}
        onNodesChange={onNodesChange}
        {...figmaControls}
        {...readOnly}
        {...overrides}
      />
    </div>
  );
}
