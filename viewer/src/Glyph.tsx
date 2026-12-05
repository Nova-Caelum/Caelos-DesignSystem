import type { CatalogCard } from './catalog';

type GlyphData = NonNullable<CatalogCard['glyph']>;

function profileNotes(profile: GlyphData['profiles'][number]) {
  return [
    `Frame ${profile.frame.join(' × ')} px${profile.art ? ` · Art ${profile.art.join(' × ')} px` : ''}`,
    profile.sourceNote && 'Comfortable not fitted in Figma',
    profile.strokeNote,
    profile.derivedFrom && `Drawn from ${profile.derivedFrom}, turned ${profile.degrees}°`,
  ].filter((note): note is string => Boolean(note));
}

function glyphNotes(glyph: GlyphData) {
  return [!glyph.inGallery && 'Not in the Figma gallery', ...glyph.meanings, glyph.harnessStatus]
    .filter((note): note is string => Boolean(note));
}

// On a Figma board the card shows only the paired drawings, as Figma does; the catalog facts
// about each glyph move into the card's collapsed details (GlyphNotes).
export function Glyph({ glyph, figma = false }: { glyph: GlyphData; figma?: boolean }) {
  return <div className="glyph-content">
    <div className="glyph-profiles">{glyph.profiles.map((profile) => <figure data-glyph-profile={profile.profile} key={profile.profile}>
      <figcaption>{profile.label}</figcaption>
      <div className="glyph-tile">
        <div data-specimen="glyph" data-profile={profile.profile}
          role="img" aria-label={`${glyph.name} · ${profile.label}`}
          style={{ inlineSize: profile.inlineSize, blockSize: profile.blockSize }}
          dangerouslySetInnerHTML={{ __html: profile.markup }} />
      </div>
      {!figma && profileNotes(profile).map((note) => <p key={note}>{note}</p>)}
    </figure>)}</div>
    {!figma && glyphNotes(glyph).map((note) => <p key={note}>{note}</p>)}
  </div>;
}

export function GlyphNotes({ glyph }: { glyph: GlyphData }) {
  return <aside data-block="glyph-notes">
    {glyph.profiles.map((profile) => <div data-notes-profile={profile.profile} key={profile.profile}>
      <h5>{profile.label}</h5>
      {profileNotes(profile).map((note) => <p key={note}>{note}</p>)}
    </div>)}
    {glyphNotes(glyph).map((note) => <p key={note}>{note}</p>)}
  </aside>;
}
