import type { CatalogTier, ComponentCatalog } from './catalog';
import { categoryId } from './Contents';
import { StateCard } from './StateCard';

export function FigmaTierPage({ tier, components }: { tier: CatalogTier; components: ComponentCatalog }) {
  const figma = tier.figma!;
  return (
    <article className="tier-page tier-page--figma" data-tier-file={tier.file} data-figma-page={figma.page} data-figma-controls-layout={figma.controlsLayout ? '' : undefined}>
      {figma.guide ? (
        <header data-figma-guide="" data-guide-scale={figma.guide[0].size}>
          <h2 data-block="guide-title" data-guide-size={figma.guide[0].size} data-guide-tone={figma.guide[0].tone}>{figma.guide[0].text}</h2>
          <p data-block="guide-summary" data-guide-size={figma.guide[1].size} data-guide-tone={figma.guide[1].tone}>{figma.guide[1].text}</p>
          <p data-block="guide-reading" data-guide-size={figma.guide[2].size} data-guide-tone={figma.guide[2].tone}>{figma.guide[2].text}</p>
        </header>
      ) : null}
      <div className="figma-columns">
        {Array.from({ length: figma.columns }, (_, column) => (
          <div data-figma-column={column} key={column}>
          {tier.categories.filter((category) => category.figma?.column === column).map((category) => (
            <section
              className="category-section"
              id={categoryId(tier.id, category.name)}
              data-figma-category={category.figma!.name}
              key={category.name}
            >
              <h3 className="category-title" data-block="heading">{category.figma!.heading}</h3>
              <p data-block="description">{category.figma!.description}</p>
              <p data-block="status">{category.figma!.status}</p>
              {category.families.map((family) => family.figma!.kind === 'artwork' ? (
                <section className="family-row family-row--artwork" data-artwork-width={family.figma!.artworkWidth} data-family={family.path} data-figma-family={family.figma!.name} data-figma-family-id={family.figma!.id} key={family.path}>
                  <div className="figma-recipe-gap">No catalog recipe yet</div>
                </section>
              ) : (
                <section className="family-row" data-family={family.path} data-figma-family={family.figma!.name} data-figma-family-id={family.figma!.id} data-states={JSON.stringify(family.states.map((state) => state.startsWith(`${family.path}.`) ? state.slice(family.path.length + 1) : state))} key={family.path}>
                  <div data-block="identity">
                    <h4 data-block="identity-name">{family.figma!.identityName}</h4>
                    <p data-block="identity-lines">{family.figma!.identityLines}</p>
                  </div>
                  <div data-block="variants" data-variants-gap={family.figma!.variantsGap}
                    className={figma.controlsLayout && family.figma!.items?.some((item) => item.kind === 'card') ? 'state-cards' : undefined}
                    data-line-capacity={figma.controlsLayout && family.figma!.items?.some((item) => item.kind === 'card') ? 1 : undefined}>
                    {(family.figma!.items ?? family.figma!.lines!.map((line) => ({ kind: 'line' as const, cards: line.map((state) => ({ state })) }))).map((item, itemIndex) => item.kind === 'line' ? (
                      <div className="state-cards" data-line={(family.figma!.items ?? []).slice(0, itemIndex + 1).filter((candidate) => candidate.kind === 'line').length || itemIndex + 1} data-line-capacity={item.cards.length} key={itemIndex}>
                        {figma.controlsLayout && itemIndex === family.figma!.items?.findIndex((entry) => entry.kind === 'line')
                          ? family.figma!.items.map((entry, index) => entry.proofShift !== undefined
                            ? <span key={index} aria-hidden="true" data-figma-growth-scope={index} data-figma-growth={entry.proofShift} /> : null) : null}
                        {item.cards.map(({ state }, slotIndex) => <StateCard key={state} family={family} state={state} stateId={state.startsWith(`${family.path}.`) ? state.slice(family.path.length + 1) : state} slot={slotIndex + 1} components={components} />)}
                      </div>
                    ) : item.kind === 'card' ? <StateCard key={item.card.state} family={family} state={item.card.state} components={components} />
                      : item.kind === 'label' ? <p data-figma-label={(family.figma!.items ?? []).slice(0, itemIndex + 1).filter((candidate) => candidate.kind === 'label').length} key={itemIndex}>{item.text}</p>
                      : <div data-figma-block={(family.figma!.items ?? []).slice(0, itemIndex + 1).filter((candidate) => candidate.kind === 'block').length} data-block-inset={item.inset} key={itemIndex}>
                        {item.texts.map(({ text }, textIndex) => <p data-block={`block-text-${textIndex + 1}`} key={textIndex}>{text}</p>)}
                        <div className="figma-recipe-gap">No catalog recipe yet</div>
                      </div>)}
                  </div>
                </section>
              ))}
            </section>
          ))}
          </div>
        ))}
      </div>
    </article>
  );
}
