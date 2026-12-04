import type { CatalogTier, ComponentCatalog } from './catalog';
import { categoryId } from './Contents';
import { StateCard } from './StateCard';

export function FigmaTierPage({ tier, components }: { tier: CatalogTier; components: ComponentCatalog }) {
  const figma = tier.figma!;
  return (
    <article className="tier-page tier-page--figma" data-tier-file={tier.file} data-figma-page={figma.page}>
      <header data-figma-guide="">
        <h2 data-block="guide-title">{figma.guide[0]}</h2>
        <p data-block="guide-summary">{figma.guide[1]}</p>
        <p data-block="guide-reading">{figma.guide[2]}</p>
      </header>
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
              {category.families.map((family) => (
                <section className="family-row" data-family={family.path} data-figma-family={family.figma!.name} data-states={JSON.stringify(family.states.map((state) => state.startsWith(`${family.path}.`) ? state.slice(family.path.length + 1) : state))} key={family.path}>
                  <div data-block="identity">
                    <h4 data-block="identity-name">{family.figma!.identityName}</h4>
                    <p data-block="identity-lines">{family.figma!.identityLines}</p>
                  </div>
                  <div data-block="variants">
                    {family.figma!.lines.map((line, lineIndex) => (
                      <div className="state-cards" data-line={lineIndex + 1} key={lineIndex}>
                        {line.map((state, slotIndex) => <StateCard key={state} family={family} state={state} stateId={state.startsWith(`${family.path}.`) ? state.slice(family.path.length + 1) : state} slot={slotIndex + 1} components={components} />)}
                      </div>
                    ))}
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
