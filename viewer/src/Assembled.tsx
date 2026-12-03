import { useLayoutEffect, useRef } from 'react';
import type { CatalogCard } from './catalog';

export function Assembled({ specimen }: { specimen: NonNullable<CatalogCard['assembled']> }) {
  const ground = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ground.current?.closest<HTMLElement>('.tier-panel');
    if (panel?.id === 'panel-tier-00-semantic-light-tokens-json') panel.dataset.theme = 'light';
  }, []);
  return (
    <div className="assembled-ground" ref={ground}>
      <div
        className={`assembled-${specimen.kind}`}
        data-specimen={specimen.kind}
        data-texture={specimen.texture}
        data-reduced={specimen.reduced ? '' : undefined}
        data-state={specimen.state}
      >
        {specimen.kind === 'focus' ? 'Model settings'
          : specimen.texture === 'graph' ? 'Quiet canvas · Readable content'
            : specimen.kind === 'cloud' ? 'Cloud surface' : 'Surface finish'}
      </div>
    </div>
  );
}
