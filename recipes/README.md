# How to read a recipe card

**Daniel reviewed:** yes, 2026-12-30

**Locked by Daniel, 2026-12-25.** chief-pm · 2026-12-24. This is the only recipe format. It covers every component at every tier. The default values in `defaults.yaml` are part of the lock. To change a rule here, ask Daniel.

**Changed on 2026-12-28:** the section "What a CSS field holds" and the lines that point to it. Daniel approved it on 2026-12-29.

**Changed on 2026-12-29, after that yes:** `undecided`, `platform`, the fields of a shape, `var()`, and the two lists "Ruled on 2026-12-29" and "Passes until Daniel rules it". Daniel approved it on 2026-12-29.

**Changed on 2026-12-30:** rules that only the checker knew are now written here, with five rules for props and the exact list of what a card can set on a card inside it. Daniel's yes is in `token_catalog/card-rules.exceptions.json`.

One file is one component. These rules are the same for every card, so no card repeats them.

## The files of this folder
- Each file is a card, a shared piece, `layerStyles.yaml`, a list or this file. A card has `fixed`, a piece has `styles`, and no file has both. Any other file, a folder and a symlink are refused.
- The lists are `defaults.yaml`, `shapes.yaml`, `field-words.yaml`, `scopes.yaml`, `allowed.yaml`, `pieces.yaml`, `words.yaml`, `aria-names.yaml` and `css-properties.yaml`. All of them must be there. Each list is YAML in one layout: a comment at the top that says what the list is for and who can change it, then the entries under named headings. A list in any other file type is refused.
- A card file is named after its `id`: `<id>.yaml`. An `id` has no spaces. No two cards, pieces or looks have the same `id`.
- The first word of an `id` matches its `tier`: `primitives` 1, `controls` 2, `overlays` 3, `patterns` 4, `units` 5, `regions` 6.
- YAML aliases and tags are refused. Write the value where it is used.
- `pieces.yaml` names each line of the shared pieces, the looks and the defaults. When you add or remove such a line, change the list too: the line can change many cards.
- `allowed.yaml` holds the exceptions, each with its reason: `owed` for links that point up a tier, `scopes` for values in a place that they are not made for, `written-by-hand` for typed values, and `families` for catalog values that no card uses. In a family that is listed there, each value is used by a card or has its reason. The first three can only get shorter.

## The lines of a card
- A card has all of these lines: `id`, `isVariantOf`, `description`, `tier`, `platform`, `lifecycle`, `slots`, `props`, `examples` and `fixed`. It has no other line.
- `fixed` takes only `anatomy`, `states`, `rules`, `behavior`, `accessibility` and `needs-from-host`.
- A shared piece has `id`, `description`, `tier` and `styles`, and can have `needs-from-host`. `styles` and a look take CSS names, `layerStyle`, `::before`, `@media (...)` and `@supports ...`. A look always says its `color`.
- `isVariantOf` is `none` or names the family of the card: another card, a shared piece or a catalog entry. It never names the card itself.
- A part takes only CSS names, `contains`, `component`, `slots`, `props`, `layerStyle`, `textContent` and `when`.
- A slot takes only `part`, `accepts`, `min` and `max`. `part` names a part of this card. `accepts` lists `text`, `free-content`, `component:` with a card, or another slot of this card.
- A prop takes only `enum`, `type`, `default` and `required`. A default is one of the values of its `enum`. The default of a `boolean` is `true` or `false`.
- Each line holds the kind of value that this page gives it: one value, a list or a map. The `min` and `max` of a slot are whole numbers, 0 or more, and `max` is not below `min`. The `type` of a prop is `boolean` or `string`, and its `required` is `true` or `false`.
- An example, or a part that holds another card, gives only slots and props that the card has, and only values that they take. A part can also give a prop a `{host.name}` value. An example and a part give each slot that has a `min` and each prop that is `required`. When a slot fills the part, the app gives them. A rule gives only what it changes. A `glyph` is a name from the icon list of the catalog.
- Each example has a name. The number of things that it puts in a slot is from `min` to `max`.
- A card that sets `isLabelHidden: true` on a card inside it also gives that card an icon, or a placeholder when it is a text field.
- A card can leave out `states`. It is one row of looks, or rows that each have the name of a variant or a prop. A row has a look for each state of the card and for no other: `default`, `hover`, `focus`, `pressed`, each of `disabled`, `success` and `selected` that is a prop of the card, and `confirming` when `confirm` is a prop.
- A rule takes only `id`, `when` and the parts that it changes. No two rules of a card have the same `id`.

## What the values mean
- `none` means that we decided it has none. In a CSS field it is a word of the list, so it passes only where the list has it. `undecided` means that we left it open on purpose. It is a value for motion only: see "`undecided` is for motion only". An empty value is a mistake. On a card or a shared piece, no value, `""`, only spaces and `[]` are all empty. `{}` on a part is not empty: it means that the defaults are enough.
- `{name}` is a link to a value in the token catalog. `component:` and `layerStyle:` are links to another card or look. A CSS field takes nothing else that is typed by hand: see the next section.
- A link to a card that cannot be read gives one error, on the line of the link. The error says why: the name is misspelled (it gives the likely name), the card is not there, the file is broken, or the file is not a card. The checker never changes a card.
- `{aria-posinset}` and `{aria-setsize}` are numbers that the card counts by itself: this one, and how many there are.
- `{host.name}` is a value that the app around the card supplies. `needs-from-host` lists them, with what our app gives today.
- When a card says nothing about something, `defaults.yaml` decides. When that also says nothing, it is the normal CSS starting value, not the browser's own look for a button.
- Each group of lines in `defaults.yaml` has a `platform` line. A `shared` group is for both platforms, and a group for `desktop` or `mobile` is used only there. A line in `defaults.yaml` can have its own value for one platform. On that platform it beats the shared line. A rule there asks only for the platform, and changes only lines that the defaults have.
- A card whose `root` names no look gets our standard one. From the overlays up that is the standard box, and an overlay gets it in glass. A button that has no `states` gets the look of the tonal Button. A card that wants neither names the look `plain`.
- The `platform` line of a card says `desktop`, `mobile` or `shared`. It never says `undecided`: if you do not know which, ask Daniel.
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

- Each shape lists the fields that take it, under `fields` in `shapes.yaml`. In any other field the shape is refused.
- Each shape has `made-for`, `text`, `slots` and `fields`. It has a slot, each of its slots is in the text, and a recipe uses it. A multiplication or a division in the text is inside `calc()`.
- A shape block is read as a shape only when it is the value of a CSS field. `shape` is also a prop name, and a prop with that name stays a prop.
- Each slot takes one link. `shapes.yaml` says which kind of link it takes.
- All shapes are flat. No slot holds a shape.
- The text of a shape holds no design value. A size, a colour, a strength or a time is a slot.
- The text of a shape holds no `var()`, also with a fallback. It takes a value from outside the catalog.
- The text of a shape can hold these numbers, which are layout or math: `50%`, `100%`, `100vh`, `1` and `-1`.
- The ceiling is 30 shapes. Only Daniel raises it.

### Words
The words of each field are in `field-words.yaml`.
- The list is closed. A new word or a new field needs Daniel's yes.
- The match is letter for letter. `FLEX` is not `flex`.
- A field that is not in the list takes no plain word.
- `100%` passes as a typed value only in `width`, `max-width` and `top`.

Zero is the token `{base.space.px-0}`. There is one typed zero: `flex-shrink: 0`. It is a factor, not a length.

### `undecided` is for motion only
A component can ship before we design its motion.
- `undecided` passes in the `motion` line of `defaults.yaml`.
- It passes in a CSS field whose name starts with `transition` or `animation`.
- It is refused in each other CSS field.
- It is refused in each slot of each shape.

Outside motion, give each field and each slot its value. If you do not know it, ask Daniel.

### Changes of the locked files
A change of `defaults.yaml`, `shapes.yaml`, `field-words.yaml`, `scopes.yaml`, `css-properties.yaml`, `aria-names.yaml` or this file needs Daniel's yes. His yes is an entry in `token_catalog/card-rules.exceptions.json` that is on main before the change.

### Ruled on 2026-12-29
These pass:
- A measure inside a sentence in `description` or `behavior`. A sentence is for people.

These are refused:
- A factor `1` or `-1` as the value of a field. In the text of a shape it is math.
- `flex-shrink: 1`. No recipe uses it. The word is added with Daniel's yes when one does.
- A measure inside a sentence in `needs-from-host`. The app reads that line.
- `undecided` on any other line of a card, such as a prop default, the `max` of a slot, `textContent` or a line of `needs-from-host`. Ask Daniel for the value.

### Passes until Daniel rules it
- `0`, `50%`, `100%` or a colour name in `needs-from-host`.

## Numbers
- A catalog number has no unit. The place where it is used decides the unit:
  - a strength in `color-mix`, and a stop or a size in a gradient, are percent, so 0.23 is 23%
  - an angle is degrees
  - space between letters or words is em
  - everywhere else the number is used as it is
- A link to a shadow gives the whole shadow. The design system writes it out in `generated/surface-elevation.json`.
- A font is a name. The design system loads the font file.

## Parts and slots
- `contains` gives the parts in order. The parts are one tree from `root`: each other part is in the `contains` of exactly one part. A slot with more than one thing makes one copy of its part for each thing.
- A slot that gets nothing is not there, and neither is a part that holds only empty slots. They take no space. Every other part is there, even with nothing inside, such as a thin line. A part with a `when` line is there only when that is true.
- When a slot takes another card, one plain word fills the one thing that card must have. For an icon that is `glyph`. For an answer that is `label`. When a card must have more than one thing, write their names.
- `free-content` means that the screen decides what goes in this part. It can be text, plain HTML such as a paragraph or a list, or our own components for the same platform. Its slot accepts nothing else, and its part is not another card. On a card, one plain word stands for each thing. When we have a component for something, use it and never a hand-made copy. When the part always takes the same thing, name that thing instead.
- Text defaults go on the component's `root`. The parts inside inherit them.

## Which line wins
Each step beats the steps before it.
1. The defaults.
2. The part.
3. The look of its state. When more than one state is true, `precedence` decides. In a card, it names each state of the card one time. A row of looks without its own `precedence` uses the one in the defaults.
4. The rules, from top to bottom. A later rule beats an earlier one. `state` in a rule is true whenever that state is true, even when another state gives the look: a Button that shows success still shrinks while you hold it down. While something is disabled, hover and pressed are never true.
5. The card that holds this one. It can set the props, the slots, what a screen reader hears, and the place: `justify-self`, `align-self`, `margin-left`, `margin-top` and `grid-column`. On `primitives.shared.icon` it can also set `width`, `height`, `color` and `opacity`, but never the stroke. On `controls.shared.button-menu-row` it can also set `min-height`, `font-size` and `line-height`. It sets no other CSS name, and no `contains`, `layerStyle` or `textContent`. What it sets replaces what was there.

## When
- `container` is the space that the app gives the card, not the space inside the card's edge.
- `first` and `last` are the first and last copy of a part.
- On a part, `when` names props only. In a rule of a card, it names props, `state`, `container`, `first` or `last`. The value of a prop is one that the prop can take, and `state` is a state of the card.

## Names
- Looks and layout use CSS names. `accessibility` uses W3C ARIA names. Any name from those two lists is allowed.
- A part name under `accessibility` means the words that the part shows now, in the copy that shows.
- `role` says what the thing is. `button` is pressed, `switch` is on or off, `textbox` is a field that people type in. What a person types is not a slot. It belongs to the app.
- Every other word must be in `words.yaml`, with where it is used, its source (the published format it comes from) and its status: standard or ours. When a new component needs a new name for a part or a prop, add the word there first. A word that no published format has needs Daniel's yes.

## Behavior
- `behavior` is plain sentences. Each one is under the name of a part, a prop or a word of `words.yaml`. They do not turn into code by script. An agent writes the code, and a test must check each sentence.

## Canon
- `lifecycle` is `draft` or `promoted`. `lifecycle: draft` means that the card is still in flux. `lifecycle: promoted` means that Daniel signed the component off. It is canon.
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
- The icon line is 1/12 of its frame, and a card writes it as that share. The catalog has two fixed line widths that give the same result at 20 and 24. A card does not use them for the icon line, because they do not follow the size of the frame.
- `behavior` is plain sentences. Daniel ruled this.
- A CSS field holds a link, a shape block or a listed word, and the two lists are closed. See "What a CSS field holds".
- `undecided` is for motion only, and `platform` does not take it. Daniel ruled this.
- `promoted` needs an entry in `token_catalog/signoffs.json`. Daniel ruled this.
- The files of this folder, what `pieces.yaml` and `allowed.yaml` hold, and the first word of an `id`.
