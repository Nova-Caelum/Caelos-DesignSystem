import type { CatalogCard } from './catalog';

export function Glyph({ glyph }: { glyph: NonNullable<CatalogCard['glyph']> }) {
  return <div className="glyph-content">
    <div className="glyph-profiles">{glyph.profiles.map((profile) => <figure data-glyph-profile={profile.profile} key={profile.profile}>
      <figcaption>{profile.label}</figcaption>
      <div className="glyph-tile">
        <div data-specimen="glyph" data-profile={profile.profile}
          role="img" aria-label={`${glyph.name} · ${profile.label}`}
          style={{ inlineSize: profile.inlineSize, blockSize: profile.blockSize }}
          dangerouslySetInnerHTML={{ __html: profile.markup }} />
      </div>
      <p>Frame {profile.frame.join(' × ')} px{profile.art && ` · Art ${profile.art.join(' × ')} px`}</p>
      {profile.sourceNote && <p>Comfortable not fitted in Figma</p>}
      {profile.strokeNote && <p>{profile.strokeNote}</p>}
      {profile.derivedFrom && <p>Drawn from {profile.derivedFrom}, turned {profile.degrees}°</p>}
    </figure>)}</div>
    {!glyph.inGallery && <p>Not in the Figma gallery</p>}
    {glyph.meanings.map((meaning) => <p key={meaning}>{meaning}</p>)}
    {glyph.harnessStatus && <p>{glyph.harnessStatus}</p>}
  </div>;
}
