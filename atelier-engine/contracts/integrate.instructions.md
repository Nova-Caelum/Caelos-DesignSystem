# Integrate: write the recipe card for one component

`card-needs.json` holds one component that needs a card: its id, tier and platform; `needs`, every place on this screen that uses it; and `inside`, the components that sit in it. Write one card that serves every place in `needs`.

A card is one YAML file in the format of `recipes/README.md`. Read that file in full first. Then read the cards in `recipes/` that are closest to yours, `recipes/pieces.yaml` (every line that a card may have), `recipes/words.yaml` (every word of ours) and `recipes/defaults.yaml` (what a card need not say).

## A card describes the component, not this screen
- Write what is true in every place that uses it. What differs from place to place is a slot or a prop. The words, numbers and data of this screen appear only under `examples`.
- What is listed in `inside` is not part of this card. Each of those is a component of its own, and the part that they sit in takes a slot. When that part always takes the same component, name it: `accepts: ["component:<id>"]`, also when that component has no card in `recipes/` yet. When it takes one of a short fixed list, name each one. `accepts: [free-content]` is only for a part where the screen decides what goes in, such as the panel under a tab. Do not copy their look or describe what they do.
- A part belongs on the card only when the component has it by itself, wherever it is used.
- The parts keep the order that the screen shows.
- Where the places differ in a way that is not a slot, a prop or a state, write what most places do and add a gap for the others.

## Words
- Use a word only for what it means. `previous` is the control that goes back, not a tab that comes first.
- When no word in `words.yaml` and no ARIA name says what a part or prop is, leave it out and add a gap: `line` is `word`, `shown` is what the thing is. Never borrow a word.

## What is already decided
Read the component's own entry in `token_catalog/` first. A `canon` entry holds decisions.
- Its variants, its states and its note win. Name a variant as the entry names it.
- One of its values wins only when that value states the platform of the card, or `shared`. A value that states no platform is unknown, and a value of the other platform is not for you. Do not use it, and do not copy its number onto the card. Take what the screen itself shows, through a value that serves the card's platform, also when that happens to be the same number. Add one gap for the entry that names those values.
- A variant that the entry has and that no place in `needs` shows is not on the card. Add one gap that names it.
- Where the screen shows something else than a decision, write the decision and add a gap with what the screen shows.

## Where the values come from
- The source screen decides. Find the element, follow its classes to the style sheets, and read what it really looks like in every state it has.
- For each value, find the catalog value in `token_catalog/` that says the same, for the platform of the card. Use the highest tier that names the purpose. A value is usable only when it is approved and serves that platform. The check below tells you.
- Never invent a value and never take a near one.
- A number that no catalog value says is written exactly as the screen shows it, with its unit: `gap: 11px`, or in the slot of its shape. Add no gap for it. A rule decides what happens to it: the engine links a near value, makes a new one, or asks Daniel.
- A colour, a font, a shadow or a curve that no catalog value says: do not guess and do not write `undecided`. Leave the line out and add a gap that asks Daniel, with the value that the screen shows and the file and line where you read it.
- `undecided` is for motion only: the `motion` line of defaults, and CSS fields that start with `transition` or `animation`.
- A CSS line holds one link, one number, one shape block or one word that `recipes/field-words.yaml` lists for that field. A formula is never typed: when a value has more than one part, find the shape of `recipes/shapes.yaml` that says it, and give each slot one link or one number. When no shape or word says it, leave the line out and add a gap.
- A card with one `undecided` line is not built until a person decides it.
- When each place picks one value from a list that the catalog has, write a prop with that list.
- When a part is a component that has a card in `recipes/`, use that card (`component:`). Do not copy its look.
- On the phone, the person's size setting picks the size of text, icons and touch targets. A phone card with text takes them from the app: `{host.text-size}`, `{host.text-line}`, `{host.touch-target}`, with the three values under `needs-from-host`, as `overlays.shared.flow-item-menu.yaml` does.
- Do not say what the defaults already say.

## What the card must cover
- Every state that the screen or `behaviours.json` shows for this component.
- `behavior`: one plain sentence for each thing that this component does and that CSS cannot do. What the app does after that belongs to the app. `keyboard` maps a key to the name of one of these sentences, such as `{ Escape: close }`, or to a few plain words, such as `{ ArrowDown: next row }`.
- `accessibility`: what the screen already gives a screen reader for this component.
- At least one example.
- `lifecycle` is always `draft`.

## Check your own work
Run the card check on your `integrate.json` until no `FORMAT` line and no `RAW` line is left. A `RAW` line is a value that cannot stay as you wrote it, and it says why: correct it, or leave the line out and add a gap that asks Daniel. A `NUMBER` line is no mistake: it says which catalog value the engine gives to a number of yours. Leave your number as it is, and add no gap for it. A `BUILD` line that says a number needs Daniel's yes is no mistake either: do not choose another number, and add no gap for it. Fix every `BUILD` line that you can fix by choosing the right catalog value. Every other `BUILD` line that stays is a gap: write it down once for each line of the card. A `BUILD` line that says a behavior has no test is expected. Do not add a gap for it, and do not add one for a value that comes from `defaults.yaml` or from another card.
Then read your card once more and ask of each part: would this still be right in another place in the app? If not, take it out.

## Output
`integrate.json`: `{ "jobId", "cards": [{ "id", "card", "confidence": { "score", "reason", "unsure" } }], "gaps": [{ "id", "line", "shown", "source", "detail" }] }`. `card` is the whole YAML text. `score` is a whole number from 0 to 10: how sure you are that you chose the right catalog values and the right recipe for this component. `reason` is one plain sentence. `unsure` lists the lines of the card that you are not sure of. A person reads every card with 6 or lower before it lands, so a low number is useful and an inflated one does harm. `line` is the place on the card, `shown` is what the screen shows, `source` is `file:line`.
