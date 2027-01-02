import { useEffect, useRef, useState, Fragment, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CatalogFamily, ComponentCatalog } from './catalog';
import { Assembled } from './Assembled';
import { Glyph, GlyphNotes } from './Glyph';
import { identifierText } from './Identifier';
import { FigmaSpecimen, FigmaTierOneSpecimen, Specimen, formatTokenValue } from './Specimen';

// The app around a card that has a behavior file. There is none here: there is no message box for the keyboard to go
// to, and whatever else the card calls does nothing.
const nothing = () => {};
const quietApp = new Proxy({ messageBox: { focus: nothing } }, {
  get: (app, name) => Reflect.get(app, name) ?? nothing,
});

export function StateCard({ family, state, stateId, components, slot }: {
  family: CatalogFamily;
  state: string;
  stateId?: string;
  components: ComponentCatalog;
  slot?: number;
}) {
  const liveRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState('Measuring');
  const [events, setEvents] = useState({ click: 0, key: 0 });
  const Component = family.componentName ? components[family.componentName] : undefined;
  const card = family.cards[state];
  const figma = card.figma;
  const hasReadout = figma?.hasReadout ?? Boolean(figma?.readout);
  const figmaTitle = figma && (family.path.startsWith('figma.tier-2.') ? identifierText(figma.title) : figma.title);
  const Panel = figma?.blocks ? 'div' : Fragment;
  const hasSpecimen = figma?.hasSpecimen ?? true;

  function handleClick() {
    setEvents((current) => ({ ...current, click: current.click + 1 }));
  }

  function handleKeyDown(event: ReactKeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      setEvents((current) => ({ ...current, key: current.key + 1 }));
    }
  }

  useEffect(() => {
    const place = liveRef.current;
    const element = place?.firstElementChild;
    if (!place || !element) return;
    const show = (bounds: { width: number; height: number }) => setSize(`${Math.round(bounds.width)} × ${Math.round(bounds.height)} px`);
    // A card with its own space, or one that is too wide for this place, as the bar of the phone.
    const wide = element instanceof HTMLElement && (getComputedStyle(element).containerType !== 'normal' || element.scrollWidth > element.clientWidth);
    if (!wide) return show(element.getBoundingClientRect());
    // With this mark it gets the width in viewer.css, which is wider than its place.
    place.dataset.ownSpace = '';
    const { paddingLeft, paddingRight } = getComputedStyle(place);
    const room = place.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
    const watch = new ResizeObserver(([{ borderBoxSize: [{ inlineSize: width, blockSize: height }] }]) => {
      // A scale changes no layout, so the margins take away the space that the card leaves empty. `zoom` needs no
      // margins, but it changes the card: in Safari the text stays larger, and the lines break in other places.
      element.style.scale = String(room / width);
      element.style.marginRight = `${room - width}px`;
      element.style.marginBottom = `${height * room / width - height}px`;
      show({ width, height });
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [Component, state]);
  const specimen = card.still && Component ? (
    <div className="live-component" ref={liveRef} data-still dangerouslySetInnerHTML={{ __html: renderToStaticMarkup(<Component {...card.props} behavior={quietApp} />) }} />
  ) : (<div className="live-component" ref={liveRef} data-block={figma ? 'specimen' : undefined}>
        {card.figmaSpecimen ? <FigmaTierOneSpecimen card={card} /> : figma && ['color', 'space', 'size', 'radius', 'opacity', 'type / size', 'type / line', 'type / weight'].includes(figma.family) ? (
          <FigmaSpecimen card={card} family={figma.family} />
        ) : card.glyph ? <Glyph glyph={card.glyph} figma={Boolean(figma)} /> : card.textOnly ? (
          <span data-specimen="text-only">{card.textOnly}</span>
        ) : card.statusReference ? (
          <div className="status-reference"><p>Drawn by component {card.statusReference.component}; not a glyph</p><p>{card.statusReference.action}</p></div>
        ) : card.assembled ? (
          <Assembled specimen={card.assembled} />
        ) : Component ? (
          <Component
            {...(card.props ?? { variant: state, disabled: state === 'disabled', children: family.title })}
            {...(card.props?.behavior ? { behavior: quietApp } : {})}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
          />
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
      </div>);
  return (
    <article
      className="state-card"
      data-state-card={stateId ?? state}
      data-figma-card={figma?.path}
      data-figma-status={figma?.status}
      data-figma-specimen-height={figma?.specimenHeight}
      data-has-readout={hasReadout ? 'true' : undefined}
      data-section-count={figma?.sections ? figma.sections.length + 1 : undefined}
      data-slot={slot}
      data-preview={figma && !hasSpecimen ? 'none' : card.assembled ? 'assembled' : Component ? 'live' : card.tokens.length > 0 ? 'specimen' : 'none'}
      data-events-click={events.click}
      data-events-key={events.key}
    >
      {figma?.blocks ? <>
        <header className="card-heading">{figma.blocks.filter(({ role }) => role === 'title' || role === 'readout').map((block) => block.role === 'title'
          ? <h4 key={block.role} data-block="title">{identifierText(block.text ?? '')}</h4>
          : <span key={block.role} data-block="readout" data-readout-size={figma.readoutSize}>{block.text}</span>)}</header>
        {(figma.sections ?? figma.blocks.filter(({ role }) => role !== 'title' && role !== 'readout').map(({ role }) => role)).map((role) => {
          const block = figma.blocks!.find((block) => block.role === role);
          return !block ? <div key={role} className={`figma-section-${role}`} aria-hidden="true" />
            : role === 'specimen' || role === 'pair' ? <Fragment key={role}>{specimen}</Fragment>
            : role === 'density-labels' ? <div key={role} className={`figma-section-${role}`} data-block={role}>{block.labels?.map((label) => <span key={label}>{label}</span>)}</div>
            : <p key={role} className={`figma-section-${role} ${role === 'status' ? 'card-title' : 'figma-card-copy'}`} data-block={role} data-copy-size={block.size}>{block.text}</p>;
        })}
      </> : <>
      <header className="card-heading">{figma ? <><h4 data-block="title">{figmaTitle}</h4>{hasReadout && <span data-block="readout" data-readout-size={figma.readoutSize}>{figma.readout}</span>}</> : <><h4>{identifierText(state)}</h4><span>{size}</span></>}</header>
      {hasSpecimen && specimen}
      <p className="card-title" data-block={figma ? 'status' : undefined}>{figma?.status ?? card.title ?? ''}</p>
      {figma && !hasSpecimen && card.record?.description && <p className="figma-card-description">{card.record.description}</p>}
      <small {...(figma ? { 'data-block': 'source', 'data-source-lines': figma.sourceLines } : { 'data-event-readout': 'true' })}>
        {figma ? figma.source : <>click {events.click} · key {events.key}</>}
      </small>
      </>}
      <details data-block="details" data-overlay={figma?.blocks ? 'true' : undefined}>
        <summary aria-label={figma?.blocks ? 'Lifecycle, source and tokens' : undefined}>{figma?.blocks ? <span aria-hidden="true">⋯</span> : card.assembled ? 'Lifecycle, source and reads' : 'Lifecycle, source and tokens'}</summary>
        <Panel {...(figma?.blocks ? { className: 'figma-provenance-panel' } : {})}>
        {figma?.construction && <p data-block="construction">{figma.construction}</p>}
        {figma?.evidence && <p data-block="evidence">{figma.evidence}</p>}
        {figma?.usedBy && <p data-block="used-by">{figma.usedBy}</p>}
        {figma?.former && <p data-block="former">{figma.former}</p>}
        {figma && card.glyph && <GlyphNotes glyph={card.glyph} />}
        {card.assembled && <p data-recipe={card.assembled.recipe} data-forced-selector={card.assembled.selector}>
          {identifierText(card.assembled.recipe)} · {identifierText(card.assembled.variant)}
        </p>}
        <p className="lifecycle" data-lifecycle={card.lifecycle}>
          {`Lifecycle: ${card.lifecycle === 'not-recorded' ? 'not recorded' : card.lifecycle}`}
        </p>
        <p className="source-line">Source: <a href={card.sourceHref} data-source-path={card.sourcePath}>{identifierText(card.source)}</a>
          {card.glyph?.profiles.slice(1).map((profile) => <span className="source-continuation" key={profile.profile}> · <a href={profile.sourceHref} data-source-path={card.sourcePath}>{identifierText(profile.source)}</a></span>)}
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
        </Panel>
      </details>
    </article>
  );
}
