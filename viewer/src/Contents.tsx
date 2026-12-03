import type { CatalogTier } from './catalog';

export function categoryId(tierId: string, name: string) {
  return `${tierId}--${name.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}`;
}

export function Contents({ tiers, selected, onNavigate }: {
  tiers: CatalogTier[];
  selected: string | undefined;
  onNavigate: (id: string) => void;
}) {
  return (
    <nav className="contents" aria-label="Contents">
      {tiers.map((tier) => (
        <section key={tier.id} aria-current={selected === tier.id ? true : undefined}>
          <h2>{`${tier.file} · ${tier.title}`}</h2>
          <ul>
            {tier.categories.map((category) => {
              const id = categoryId(tier.id, category.name);
              return (
                <li key={id}>
                  <a href={`#${id}`} onClick={(event) => {
                    event.preventDefault();
                    onNavigate(id);
                  }}>{category.name}</a>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </nav>
  );
}
