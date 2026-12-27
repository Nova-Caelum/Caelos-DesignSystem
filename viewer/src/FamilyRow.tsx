import type { CatalogFamily, ComponentCatalog } from './catalog';
import { StateCard } from './StateCard';

export function FamilyRow({ family, components }: { family: CatalogFamily; components: ComponentCatalog }) {
  return (
    <section className="family-row" data-family={family.path} data-states={JSON.stringify(family.states)}>
      <div className="family-identity">
        <p className="eyebrow">Identity</p>
        <h3>{family.title}</h3>
        <code>{family.path}</code>
        {family.lifecycle && <p data-lifecycle={family.lifecycle}>
          {family.canon ? <>{`Canon since ${family.canon.since} · `}<a href={family.canon.href}>Sign-off log</a></> : <>Lifecycle: {family.lifecycle}</>}
        </p>}
        {family.inventory && <p>{family.states.length} records</p>}
        {family.skipReason && <p className="unavailable">Component not generated: {family.skipReason}</p>}
        {family.leftOut?.map(({ glyph, reason }) => <p className="unavailable" key={glyph}>Has no {glyph}: {reason}</p>)}
        {family.incomplete && <p className="unavailable">incomplete record</p>}
        <details className="recipe-preview">
          <summary>Recipe preview</summary>
          <pre>{family.recipe}</pre>
        </details>
      </div>
      <div className="state-cards">
        {family.states.map((state) => <StateCard key={state} family={family} state={state} components={components} />)}
      </div>
    </section>
  );
}
