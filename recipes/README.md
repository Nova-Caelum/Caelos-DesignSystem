# How to read a recipe card

**Daniel reviewed:** no

**Locked by Daniel, 2026-12-25.** chief-pm · 2026-12-24. This is the only recipe format. It covers every component at every tier. The default values in `defaults.yaml` are not part of the lock. To change a rule here, ask Daniel.

**Changed on 2026-12-28, and waits for Daniel's yes:** the section "What a CSS field holds" and the lines that point to it. The lock of 2026-12-25 does not cover them.

One file is one component. These rules are the same for every card, so no card repeats them.

## What the values mean
- `none` means that we decided it has none. In a CSS field it is a word of the list, so it passes only where the list has it. `undecided` means that we left it open on purpose. An empty value is a mistake. `{}` on a part is not empty: it means that the defaults are enough.
- `{name}` is a link to a value in the token catalog. `component:` and `layerStyle:` are links to another card or look. A CSS field takes nothing else that is typed by hand: see the next section.
- `{aria-posinset}` and `{aria-setsize}` are numbers that the card counts by itself: this one, and how many there are.
- `{host.name}` is a value that the app around the card supplies. `needs-from-host` lists them, with what our app gives today.
- When a card says nothing about something, `defaults.yaml` decides. When that also says nothing, it is the normal CSS starting value, not the browser's own look for a button.
- A line in `defaults.yaml` can have its own value for one platform. On that platform it beats the shared line.
- `tier` is where the component sits: 0 raw values, 1 primitives, 2 controls, 3 overlays, 4 patterns, 5 product units, 6 regions of the screen. A card links only to its own tier or lower.
- When `layerStyle` names two looks, the second beats the first. The lines on the part itself beat both.
- A property takes only the values that are made for it. A font size links a type size, never a space or a corner. `scopes.yaml` has the list. Figma calls this the scope of a variable.

## What a CSS field holds
A CSS field holds one of three things:
- one link, such as `gap: "{base.space.px-8}"`
- one shape block
- one entry of the word list of that field

All other values are typed by hand. A typed value blocks the merge. `check:typed-values` names the file, the line and the reason.

### Shape blocks
A shape is a named formula. Its text is written one time, in `shapes.yaml`. A card does not type the formula. It names the shape and gives one link for each slot:

```yaml
padding:
  shape: sides-2
  block: "{base.space.px-8}"
  inline: "{base.space.px-15}"
```

- A shape block is read as a shape only when it is the value of a CSS field. `shape` is also a prop name, and a prop with that name stays a prop.
- Each slot takes one link. `shapes.yaml` says which kind of link it takes.
- All shapes are flat. No slot holds a shape.
- The text of a shape holds no design value. A size, a colour, a strength or a time is a slot.
- The ceiling is 30 shapes. Only Daniel raises it.

### Words
The words of each field are in `field-words.yaml`.
- The list is closed. A new word or a new field needs Daniel's yes.
- The match is letter for letter. `FLEX` is not `flex`.
- A field that is not in the list takes no plain word.
- `undecided` passes in every field.

Zero is the token `{base.space.px-0}`. There is one typed zero: `flex-shrink: 0`. It is a factor, not a length.

### Changes of the two lists
A change of `shapes.yaml`, of `field-words.yaml` or of this file needs Daniel's yes. His yes is an entry in `token_catalog/card-rules.exceptions.json` that is on main before the change.

### Passes until Daniel rules it
These typed things pass today. Daniel has not ruled them.
- `100%` as the whole value of `width`, `max-width` or `top` (`layout-numbers-not-ruled` in `field-words.yaml`).
- `100%`, `50%`, `100vh`, `1` and `-1` inside the text of a shape (`LAYOUT_NUMBERS` in `atelier-engine/lib/recipe.mjs`).
- `var()` inside the text of a shape.
- Which shapes a field takes. Today each field takes each shape, when the links fit. The CSS can then be wrong.
- A measure inside a sentence in `description` or `behavior`.
- `0`, `50%`, `100%` or a colour name in `needs-from-host`. A measure such as `14px` is refused there.

### Refused today, not ruled
The check refuses these today. Daniel has not ruled them, so a ruling can change them.
- `undecided` in a slot of a shape.
- A factor `1` or `-1` as the value of a field, such as `flex-shrink: 1`.
- A measure inside a sentence in `needs-from-host`.

## Numbers
- A catalog number has no unit. The place where it is used decides the unit:
  - a strength in `color-mix`, and a stop or a size in a gradient, are percent, so 0.23 is 23%
  - an angle is degrees
  - space between letters or words is em
  - everywhere else the number is used as it is
- A link to a shadow gives the whole shadow. The design system writes it out in `generated/surface-elevation.json`.
- A font is a name. The design system loads the font file.

## Parts and slots
- `contains` gives the parts in order. A slot with more than one thing makes one copy of its part for each thing.
- A slot that gets nothing is not there, and neither is a part that holds only empty slots. They take no space. Every other part is there, even with nothing inside, such as a thin line. A part with a `when` line is there only when that is true.
- When a slot takes another card, one plain word fills the one thing that card must have. For an icon that is `glyph`. For an answer that is `label`. When a card must have more than one thing, write their names.
- `free-content` means that the screen decides what goes in this part. It can be text, plain HTML such as a paragraph or a list, or our own components for the same platform. When we have a component for something, use it and never a hand-made copy. When the part always takes the same thing, name that thing instead.
- Text defaults go on the component's `root`. The parts inside inherit them.

## Which line wins
Each step beats the steps before it.
1. The defaults.
2. The part.
3. The look of its state. When more than one state is true, `precedence` decides. A row of looks without its own `precedence` uses the one in the defaults.
4. The rules, from top to bottom. A later rule beats an earlier one. `state` in a rule is true whenever that state is true, even when another state gives the look: a Button that shows success still shrinks while you hold it down. While something is disabled, hover and pressed are never true.
5. The card that holds this one. It can set the place, the props, the slots and what a screen reader hears. On an icon it can also set the size, colour and strength. On a menu row it can also set the height and the text size. What it sets replaces what was there.

## When
- `container` is the space that the app gives the card, not the space inside the card's edge.
- `first` and `last` are the first and last copy of a part.

## Names
- Looks and layout use CSS names. `accessibility` uses W3C ARIA names. Any name from those two lists is allowed.
- A part name under `accessibility` means the words that the part shows now, in the copy that shows.
- `role` says what the thing is. `button` is pressed, `switch` is on or off, `textbox` is a field that people type in. What a person types is not a slot. It belongs to the app.
- Every other word must be in `words.csv`, with the published format it comes from. When a new component needs a new name for a part or a prop, add the word there first. A word that no published format has needs Daniel's yes.

## Behavior
- `behavior` is plain sentences. They do not turn into code by script. An agent writes the code, and a test must check each sentence.

## Canon
- `lifecycle: draft` means that the card is still in flux. `lifecycle: promoted` means that Daniel signed the component off. It is canon.
- `token_catalog/signoffs.json` has one entry for each sign-off: the card, the platform, the date, Daniel's words, the agent, the session and the evidence. An entry never changes and never goes away.
- An entry also has a fingerprint of all that the component is made of: its card, its code, its values and the parts inside it. When one of these changes, the component needs a new sign-off.

## Which of these rules are ours
Most rules here come from CSS, W3C ARIA or Tokens Studio. These do not:
- `none`, `undecided` and "an empty value is a mistake". Daniel ruled this.
- `precedence`: one list says which state gives the look. In Tokens Studio, the order of the rules says it.
- `layerStyle`, when it names two looks. The second one wins, as a later line wins in CSS.
- The units of catalog numbers. The catalog stores bare numbers, so a rule must say the unit.
- One plain word that fills a slot. In Tokens Studio you write the whole thing out.
- A card can set the colour and strength of an icon inside it, and the text size of a menu row inside it. Tokens Studio lets it set only the place, the size, the props and the slots.
- Every part starts on its own line, text too. In Tokens Studio, text runs on in the line.
- The icon line is 1/12 of its frame. The catalog has two fixed line widths that give the same result at 20 and 24.
- `behavior` is plain sentences. Daniel ruled this.
- A CSS field holds a link, a shape block or a listed word, and the two lists are closed. See "What a CSS field holds".
- `promoted` needs an entry in `token_catalog/signoffs.json`. Daniel ruled this.
