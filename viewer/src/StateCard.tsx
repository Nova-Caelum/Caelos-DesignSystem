import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { CatalogFamily, ComponentCatalog } from './catalog';
import { tokenCssVariable } from './tokenVar';

export function StateCard({ family, state, components }: {
  family: CatalogFamily;
  state: string;
  components: ComponentCatalog;
}) {
  const liveRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState('Measuring');
  const [events, setEvents] = useState({ click: 0, key: 0 });
  const Component = family.componentName ? components[family.componentName] : undefined;
  const card = family.cards[state];
  const colorTokens = card.tokens.filter((token) => token.type === 'color');
  const disabled = state === 'disabled';

  function handleClick() {
    setEvents((current) => ({ ...current, click: current.click + 1 }));
  }

  function handleKeyDown(event: ReactKeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      setEvents((current) => ({ ...current, key: current.key + 1 }));
    }
  }

  useEffect(() => {
    const element = liveRef.current?.firstElementChild;
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    setSize(`${Math.round(bounds.width)} × ${Math.round(bounds.height)} px`);
  }, [Component, state]);
  return (
    <article
      className="state-card"
      data-state-card={state}
      data-preview={Component ? 'live' : card.tokens.length > 0 ? 'specimen' : 'none'}
      data-events-click={events.click}
      data-events-key={events.key}
    >
      <header className="card-heading"><h4>{state}</h4><span>{size}</span></header>
      {card.title && <p className="card-title">{card.title}</p>}
      <div className="live-component" ref={liveRef}>
        {Component ? (
          <Component
            variant={state}
            disabled={disabled}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
          >
            {family.title}
          </Component>
        ) : colorTokens.length > 0 ? (
          <>
            <ul className="swatch-list">
              {colorTokens.map((token) => (
                <li
                  key={token.path}
                  className="swatch"
                  data-swatch=""
                  data-token-path={token.path}
                  aria-label={token.path}
                  style={{ background: `var(${tokenCssVariable(token.path)})` }}
                />
              ))}
            </ul>
            {card.alias && <p>→ {card.alias}</p>}
          </>
        ) : card.tokens.length > 0 ? (
          <div data-specimen="value" data-token-path={card.tokens[0].path}>
            <code>{card.tokens[0].value}</code>
            {card.alias && <p>→ {card.alias}</p>}
          </div>
        ) : card.record ? (
          <div className="inventory-record">
            {card.record.description && <small>{card.record.description}</small>}
            <p>Status: {card.record.status}</p>
            {card.record.slots && <p>Slots: {card.record.slots.join(', ')}</p>}
            {card.record.variants && <p>Variants: {Object.entries(card.record.variants)
              .map(([axis, values]) => `${axis}: ${values.join(', ')}`).join('; ')}</p>}
            {card.record.states && <p>States: {card.record.states.join(', ')}</p>}
            {card.record.incomplete && <p className="unavailable">incomplete record</p>}
            <p className="unavailable">{card.record.skipReason
              ? `Component not generated: ${card.record.skipReason}`
              : 'Not specified yet: the catalog holds no values for this entry'}</p>
          </div>
        ) : null}
      </div>
      <small data-event-readout>
        click {events.click} · key {events.key}
      </small>
      <p className="lifecycle" data-lifecycle={card.lifecycle}>
        {`Lifecycle: ${card.lifecycle === 'not-recorded' ? 'not recorded' : card.lifecycle}`}
      </p>
      <p className="source-line">Source: <a href={card.sourceHref} data-source-path={card.sourcePath}>{card.source}</a></p>
      <ul className="token-list">
        {card.tokens.map((token) => (
          <li key={token.path}>
            <a href={token.href} data-token-path={token.path} data-token-value={token.value} data-token-tier={token.tier}>
              <code>{token.path}</code><span>{token.value}</span><span>Tier {token.tier}</span>
            </a>
          </li>
        ))}
      </ul>
    </article>
  );
}
