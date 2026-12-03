import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import type { ComponentCatalog, ViewerCatalog } from './catalog';
import { FirstScreen } from './FirstScreen';
import { TierBoard, type TierBoardInstance } from './TierBoard';
import { Contents, categoryId } from './Contents';

export function TierTabs({ catalog, components }: { catalog: ViewerCatalog; components: ComponentCatalog }) {
  const { tiers } = catalog;
  const [destination, setDestination] = useState<{ tierId: string | undefined; category?: string }>({ tierId: tiers[0]?.id });
  const selected = destination.tierId;
  const [boards, setBoards] = useState(() => new Map<string, TierBoardInstance>());
  const registerBoard = useCallback((tierId: string, instance: TierBoardInstance) => {
    setBoards((previous) => new Map(previous).set(tierId, instance));
  }, []);

  const selectAddress = useCallback((id: string) => {
    const tier = tiers.find((entry) => entry.id === id || entry.categories.some((category) => categoryId(entry.id, category.name) === id));
    setDestination({ tierId: tier?.id ?? tiers[0]?.id, category: tier && tier.id !== id ? id : undefined });
  }, [tiers]);

  function navigate(id: string) {
    window.history.pushState(null, '', `#${id}`);
    selectAddress(id);
  }

  useEffect(() => {
    function selectHash() {
      selectAddress(window.location.hash.slice(1));
    }
    selectHash();
    window.addEventListener('hashchange', selectHash);
    window.addEventListener('popstate', selectHash);
    return () => {
      window.removeEventListener('hashchange', selectHash);
      window.removeEventListener('popstate', selectHash);
    };
  }, [selectAddress]);

  useEffect(() => {
    if (!selected || !destination.category) return;
    const instance = boards.get(selected);
    if (!instance) return;
    const category = destination.category;
    const frame = requestAnimationFrame(() => {
      const section = document.getElementById(category);
      const nodeElement = section?.closest<HTMLElement>('.react-flow__node');
      const boardElement = section?.closest<HTMLElement>('.react-flow');
      const node = instance.getNode(selected);
      if (!section || !nodeElement || !boardElement || !node) return;
      // Fragment loads may scroll the clipped DOM before hydration. Only the
      // canvas viewport should move; measure after restoring its scroll origin.
      boardElement.scrollTop = 0;
      boardElement.scrollLeft = 0;
      const zoom = instance.getZoom();
      const sectionBounds = section.getBoundingClientRect();
      const nodeBounds = nodeElement.getBoundingClientRect();
      const canvasX = (sectionBounds.left - nodeBounds.left) / zoom + node.position.x;
      const canvasY = (sectionBounds.top - nodeBounds.top) / zoom + node.position.y;
      const inset = Number.parseFloat(getComputedStyle(boardElement).getPropertyValue('--sys-space-inset-default'));
      void instance.setViewport({ x: inset - canvasX * zoom, y: inset - canvasY * zoom, zoom });
    });
    return () => cancelAnimationFrame(frame);
  }, [destination, selected, boards]);

  function handleKeyDown(event: KeyboardEvent<HTMLAnchorElement>, index: number) {
    let next;
    if (event.key === 'ArrowRight') next = (index + 1) % tiers.length;
    else if (event.key === 'ArrowLeft') next = (index + tiers.length - 1) % tiers.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tiers.length - 1;
    else return;
    event.preventDefault();
    const id = tiers[next].id;
    navigate(id);
    document.getElementById(`tab-${id}`)?.focus();
  }

  return (
    <>
      <nav className="tier-tabs" role="tablist" aria-label="Catalog tiers">
        {tiers.map((tier, index) => (
          <a
            key={tier.id}
            id={`tab-${tier.id}`}
            role="tab"
            href={`#${tier.id}`}
            aria-controls={`panel-${tier.id}`}
            aria-selected={selected === tier.id}
            tabIndex={selected === tier.id ? 0 : -1}
            onClick={(event) => {
              event.preventDefault();
              navigate(tier.id);
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {tier.file} · {tier.title}
          </a>
        ))}
      </nav>
      <div className="viewer-workspace">
        <aside className="viewer-sidebar">
          <FirstScreen catalog={catalog} />
          <Contents tiers={tiers} selected={selected} onNavigate={navigate} />
        </aside>
        <div className="tier-boards">
          {tiers.map((tier) => (
            <section
              key={tier.id}
              id={`panel-${tier.id}`}
              className="tier-panel"
              role="tabpanel"
              aria-labelledby={`tab-${tier.id}`}
              data-inactive={selected !== tier.id ? '' : undefined}
              inert={selected !== tier.id}
            >
              <TierBoard tier={tier} components={components} onInit={registerBoard} />
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
