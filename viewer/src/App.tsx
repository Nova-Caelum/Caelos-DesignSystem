import type { ComponentCatalog, ViewerCatalog } from './catalog';
import { TierTabs } from './TierTabs';
import { StaleBanner } from './StaleBanner';

export function App({ catalog, components }: { catalog: ViewerCatalog; components: ComponentCatalog }) {
  return (
    <main className="viewer-shell" data-build-commit={catalog.build.commit}>
      <StaleBanner build={catalog.build} />
      <TierTabs catalog={catalog} components={components} />
    </main>
  );
}
