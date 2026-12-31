// A card that is not in the repo, next to the real ones: the reader sees a copy of the folder with the card in it, and
// `findings` is what the format check says of that copy.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadRecipes } from '../../atelier-engine/lib/recipe.mjs';
import { formatFindings } from './format-findings.mjs';
import { recipes, root } from './written-cards.mjs';

// `cards` are texts. `change` gives a file of the format a new text: { 'defaults.yaml': (text) => text }.
export function withCards(cards, { change = {} } = {}) {
  const copy = mkdtempSync(path.join(tmpdir(), 'caelos-recipes-'));
  try {
    cpSync(path.join(root, 'recipes'), copy, { recursive: true });
    for (const text of cards) writeFileSync(path.join(copy, `${/^id: (.+)$/m.exec(text)[1]}.yaml`), text);
    for (const [name, make] of Object.entries(change)) writeFileSync(path.join(copy, name), make(readFileSync(path.join(copy, name), 'utf8')));
    return { ...loadRecipes(copy, { catalog: recipes.catalog }), findings: formatFindings(copy, recipes.catalog) };
  } finally { rmSync(copy, { recursive: true }); }
}

// A panel with a title, and one place for whatever the screen puts in it.
export const PANEL = `id: patterns.shared.panel
isVariantOf: none
description: A panel with a title, and whatever the screen puts in it.
tier: 4
platform: shared
lifecycle: draft
slots:
  title: { part: title, accepts: [text], min: 1, max: 1 }
  body: { part: body, accepts: [free-content], max: 1 }
props:
  selected: { type: boolean, default: false }
examples:
  default: { title: Usage, body: Contents }
fixed:
  anatomy:
    root: { contains: [title, body], display: grid }
    title: { font-weight: "{base.type.weight.medium}" }
    body: { padding: "{base.space.px-8}" }
  accessibility: { role: region, aria-labelledby: title }
`;

// A text field with its label, its placeholder and a description. Each state paints it another colour.
export const FIELD = `id: controls.shared.one-line
isVariantOf: none
description: One line that a person types in.
tier: 2
platform: desktop
lifecycle: draft
slots:
  label: { part: label, accepts: [text], min: 1, max: 1 }
  placeholder: { part: placeholder, accepts: [text], max: 1 }
  description: { part: description, accepts: [text], max: 1 }
props:
  disabled: { type: boolean, default: false }
  isLabelHidden: { type: boolean, default: false }
examples:
  default: { label: Name, placeholder: Your name, description: As on your passport }
fixed:
  anatomy:
    root: { contains: [label, body, description] }
    label: {}
    body: { contains: [input], color: "{primitives.shared.typography.tone.muted}" }
    input: { contains: [placeholder], width: 100%, min-height: "{base.size.px-44}" }
    placeholder: { color: "{primitives.shared.typography.tone.dim}" }
    description: {}
  rules:
    - { id: hover, when: { state: hover }, body: { color: "{primitives.shared.recipes-focus.foreground}" } }
    - { id: focus, when: { state: focus }, body: { color: "{primitives.shared.typography.tone.default}" } }
    - { id: off, when: { disabled: true }, body: { opacity: "{base.opacity.fraction-0-5}" } }
    - { id: only-field, when: { isLabelHidden: true }, label: { display: none } }
  accessibility: { input: { role: textbox, aria-labelledby: label, aria-describedby: description } }
`;

// The popover that an agent drafted from the phone's chat screen (2026-12-25). Four lines are open.
export const POPOVER = `id: overlays.shared.Popover
isVariantOf: none
description: A glass panel opens below the right edge of its anchor. A thin line separates groups of content.
tier: 3
platform: mobile
lifecycle: draft

slots:
  group: { part: group, accepts: [free-content], min: 1 }

props:
  aria-label: { type: string, required: true }

examples:
  default:
    aria-label: Usage
    group: ["32% used", "Balance low"]

fixed:
  anatomy:
    root:
      layerStyle: primitives.shared.glass
      contains: [group]
      position: absolute
      top: undecided
      right: 0
      z-index: undecided
      display: grid
      gap: "{sys.space.stack}"
      width: undecided
      padding: "{base.space.px-12}"
      border-radius: "{primitives.shared.surface.card-radius}"
      backdrop-filter: undecided
    group:
      display: grid
      gap: "{base.space.px-2}"
      padding-top: "{base.space.px-12}"
      border-top: "{primitives.shared.foundation.separator.thickness} solid {primitives.shared.foundation.separator.ink}"

  rules:
    - { id: first-group, when: { first: group }, group: { padding-top: 0, border-top: none } }

  behavior:
    open: The popover starts closed and opens on trigger activation without taking focus.
    activate: Activating the trigger again closes the popover.
    close: A pointer press outside both the popover and the trigger closes the popover.
    keyboard:
      Escape: Escape closes the popover and returns focus to the trigger.

  accessibility: { role: region }

  needs-from-host:
    place: The trigger and popover share a relatively positioned container.
    id: The trigger references the popover ID with aria-controls and reflects its visibility with aria-expanded.
`;
// The same card with the four lines decided.
export const DECIDED = POPOVER.replace('top: undecided', 'top: 0').replace('z-index: undecided', 'z-index: 1')
  .replace('width: undecided', 'width: 100%').replace('      backdrop-filter: undecided\n', '');
