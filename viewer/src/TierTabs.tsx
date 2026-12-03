import { useEffect, useState, type KeyboardEvent } from 'react';
import type { ComponentCatalog, ViewerCatalog } from './catalog';
import { FirstScreen } from './FirstScreen';
import { TierBoard } from './TierBoard';

export function TierTabs({ catalog, components }: { catalog: ViewerCatalog; components: ComponentCatalog }) {
  const { tiers } = catalog;
  const [selected, setSelected] = useState(tiers[0]?.id);

  useEffect(() => {
    function selectHash() {
      const id = window.location.hash.slice(1);
      setSelected(tiers.find((tier) => tier.id === id)?.id ?? tiers[0]?.id);
    }
    selectHash();
    window.addEventListener('hashchange', selectHash);
    return () => window.removeEventListener('hashchange', selectHash);
  }, [tiers]);

  function handleKeyDown(event: KeyboardEvent<HTMLAnchorElement>, index: number) {
    let next;
    if (event.key === 'ArrowRight') next = (index + 1) % tiers.length;
    else if (event.key === 'ArrowLeft') next = (index + tiers.length - 1) % tiers.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tiers.length - 1;
    else return;
    event.preventDefault();
    const id = tiers[next].id;
    setSelected(id);
    window.location.hash = id;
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
            onClick={() => setSelected(tier.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {tier.file} · {tier.title}
          </a>
        ))}
      </nav>
      <div className="viewer-workspace">
        <aside className="viewer-sidebar"><FirstScreen catalog={catalog} /></aside>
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
              <TierBoard tier={tier} components={components} />
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
