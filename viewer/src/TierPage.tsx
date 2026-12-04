import type { CatalogTier, ComponentCatalog } from './catalog';
import { FamilyRow } from './FamilyRow';
import { categoryId } from './Contents';
import { FigmaTierPage } from './FigmaTierPage';

export function TierPage({ tier, components }: { tier: CatalogTier; components: ComponentCatalog }) {
  if (tier.figma) return <FigmaTierPage tier={tier} components={components} />;
  return (
    <article className="tier-page" data-tier-file={tier.file}>
      <header className="tier-heading"><p className="eyebrow">{tier.file}</p><h2>{tier.title}</h2></header>
      {tier.categories.map((category) => (
        <div className="category-section" id={categoryId(tier.id, category.name)} key={category.name}>
          <h3 className="category-title">{category.name}</h3>
          {category.families.map((family) => <FamilyRow key={family.path} family={family} components={components} />)}
        </div>
      ))}
    </article>
  );
}
