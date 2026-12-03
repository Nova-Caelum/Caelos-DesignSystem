import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { CatalogFamily, ComponentCatalog } from './catalog';
import { Assembled } from './Assembled';
import { Glyph } from './Glyph';
import { identifierText } from './Identifier';
import { Specimen, formatTokenValue } from './Specimen';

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
      data-preview={card.assembled ? 'assembled' : Component ? 'live' : card.tokens.length > 0 ? 'specimen' : 'none'}
      data-events-click={events.click}
      data-events-key={events.key}
    >
      <header className="card-heading"><h4>{identifierText(state)}</h4><span>{size}</span></header>
      <div className="live-component" ref={liveRef}>
        {card.glyph ? <Glyph glyph={card.glyph} /> : card.textOnly ? (
          <span data-specimen="text-only">{card.textOnly}</span>
        ) : card.statusReference ? (
          <div><p>Drawn by component {card.statusReference.component}; not a glyph</p><p>{card.statusReference.action}</p></div>
        ) : card.assembled ? (
          <Assembled specimen={card.assembled} />
        ) : Component ? (
          <Component
            variant={state}
            disabled={disabled}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
          >
            {family.title}
          </Component>
        ) : card.tokens.length > 0 ? (
          <Specimen card={card} family={family.path} />
        ) : card.record ? (
          <div className="inventory-record">
            {card.record.description && <small>{card.record.description}</small>}
            <p>Status: {card.record.status}</p>
            {card.record.slots && <p>Slots: {identifierText(card.record.slots.join(', '))}</p>}
            {card.record.variants && <p>Variants: {identifierText(Object.entries(card.record.variants)
              .map(([axis, values]) => `${axis}: ${values.join(', ')}`).join('; '))}</p>}
            {card.record.states && <p>States: {identifierText(card.record.states.join(', '))}</p>}
            {card.record.incomplete && <p className="unavailable">incomplete record</p>}
            <p className="unavailable">{card.record.skipReason
              ? `Component not generated: ${card.record.skipReason}`
              : 'Not specified yet: the catalog holds no values for this entry'}</p>
          </div>
        ) : null}
      </div>
      <p className="card-title">{card.title ?? ''}</p>
      <small data-event-readout>
        click {events.click} · key {events.key}
      </small>
      <details data-block="details">
        <summary>{card.assembled ? 'Lifecycle, source and reads' : 'Lifecycle, source and tokens'}</summary>
        {card.assembled && <p data-recipe={card.assembled.recipe} data-forced-selector={card.assembled.selector}>
          {identifierText(card.assembled.recipe)} · {identifierText(card.assembled.variant)}
        </p>}
        <p className="lifecycle" data-lifecycle={card.lifecycle}>
          {`Lifecycle: ${card.lifecycle === 'not-recorded' ? 'not recorded' : card.lifecycle}`}
        </p>
        <p className="source-line">Source: <a href={card.sourceHref} data-source-path={card.sourcePath}>{identifierText(card.source)}</a>
          {card.glyph?.profiles.slice(1).map((profile) => <span key={profile.profile}> · <a href={profile.sourceHref} data-source-path={card.sourcePath}>{identifierText(profile.source)}</a></span>)}
        </p>
        {card.assembled ? <div>
          <p>Reads</p>
          <ul className="token-list" aria-label="Reads">
            {card.assembled.reads.map((variable) => <li key={variable}><code>{identifierText(variable)}</code></li>)}
          </ul>
        </div> : <ul className="token-list">
          {card.tokens.map((token) => (
            <li key={token.path}>
              <a href={token.href} data-token-path={token.path} data-token-value={token.value} data-token-tier={token.tier}>
                <code>{identifierText(token.path)}</code><span>{identifierText(formatTokenValue(token.value, token.type))}</span><span>Tier {token.tier}</span>
              </a>
            </li>
          ))}
        </ul>}
      </details>
    </article>
  );
}
