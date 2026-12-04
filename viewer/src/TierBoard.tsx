import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Node, NodeProps, ReactFlowInstance } from '@xyflow/react';
import { CanvasBoard, nodeTypes } from '../../src/tier-2/canvas/canvas';
import type { CatalogTier, ComponentCatalog } from './catalog';
import { TierPage } from './TierPage';

type TierCanvasNode = Node<{ tier: CatalogTier; components: ComponentCatalog }, 'tier'>;
export type TierBoardInstance = ReactFlowInstance<TierCanvasNode>;

function TierNode({ data }: NodeProps<TierCanvasNode>) {
  return (
    <div className="caelos-canvas-frame__body nodrag nopan">
      <TierPage tier={data.tier} components={data.components} />
    </div>
  );
}

const viewerNodeTypes = { ...nodeTypes, tier: TierNode };
const x = 24;
const y = 24;
const zoom = 1;
const defaultViewport = { x, y, zoom };
const origin = 0;

export function TierBoard({ tier, components, onInit }: {
  tier: CatalogTier;
  components: ComponentCatalog;
  onInit: (tierId: string, instance: TierBoardInstance) => void;
}) {
  const instanceRef = useRef<TierBoardInstance | null>(null);
  const register = useCallback((instance: TierBoardInstance) => {
    instanceRef.current = instance;
    onInit(tier.id, instance);
  }, [tier.id, onInit]);
  // The board clips its DOM, so the browser cannot reveal a card by scrolling: content panned
  // above or left of the board is out of native scroll's reach, and a scroll down or right
  // moves content the canvas then snaps back. Reveal through the canvas instead. A bubbling
  // `reveal` event on any element pans its top-left to the board's top-left (done-proof sends
  // one before each crop), and a native scroll (scrollIntoView, find-in-page) becomes a pan.
  useEffect(() => {
    const board = document.getElementById(`board-${tier.id}`);
    if (!board) return;
    const panBy = (dx: number, dy: number) => {
      const instance = instanceRef.current;
      if (!instance || (!dx && !dy)) return;
      const current = instance.getViewport();
      const next = { ...current, x: current.x + dx, y: current.y + dy };
      // Write the transform now as well, so content never shows a frame at its old place
      // while the canvas state catches up (an element must not move after it is revealed).
      const layer = board.querySelector<HTMLElement>('.react-flow__viewport');
      if (layer) layer.style.transform = `translate(${next.x}px,${next.y}px) scale(${next.zoom})`;
      void instance.setViewport(next);
    };
    const toPan = () => {
      const { scrollLeft, scrollTop } = board;
      board.scrollLeft = 0;
      board.scrollTop = 0;
      panBy(-scrollLeft, -scrollTop);
    };
    const reveal = (event: Event) => {
      const target = (event.target as Element).getBoundingClientRect();
      const frame = board.getBoundingClientRect();
      const inside = target.left >= frame.left && target.top >= frame.top && target.right <= frame.right && target.bottom <= frame.bottom;
      if (!inside) panBy(frame.left - target.left, frame.top - target.top);
    };
    board.addEventListener('scroll', toPan, { capture: true });
    board.addEventListener('reveal', reveal);
    return () => {
      board.removeEventListener('scroll', toPan, { capture: true });
      board.removeEventListener('reveal', reveal);
    };
  }, [tier.id]);
  const nodes = useMemo<TierCanvasNode[]>(() => {
    const x = origin;
    const y = origin;
    return [{
      id: tier.id,
      type: 'tier',
      position: { x, y },
      initialWidth: 1800,
      initialHeight: 1200,
      data: { tier, components },
    }];
  }, [tier, components]);

  return <CanvasBoard id={`board-${tier.id}`} nodes={nodes} nodeTypes={viewerNodeTypes} defaultViewport={defaultViewport} onInit={register} />;
}
