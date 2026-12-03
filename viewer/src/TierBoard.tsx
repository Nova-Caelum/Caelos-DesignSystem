import { useMemo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { CanvasBoard, nodeTypes } from '../../src/tier-2/canvas/canvas';
import type { CatalogTier, ComponentCatalog } from './catalog';
import { TierPage } from './TierPage';

type TierCanvasNode = Node<{ tier: CatalogTier; components: ComponentCatalog }, 'tier'>;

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

export function TierBoard({ tier, components }: { tier: CatalogTier; components: ComponentCatalog }) {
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

  return <CanvasBoard nodes={nodes} nodeTypes={viewerNodeTypes} defaultViewport={defaultViewport} />;
}
