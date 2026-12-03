import type { ComponentCatalog, ViewerCatalog } from './catalog';
import { TierTabs } from './TierTabs';

export function App({ catalog, components }: { catalog: ViewerCatalog; components: ComponentCatalog }) {
  return (
    <main className="viewer-shell">
      <TierTabs catalog={catalog} components={components} />
    </main>
  );
}
