# Craft

Read the supplied screen, harvested material, or brief. Write `wireframe.json` matching the schema.

For a JSX source-screen, ground each need in a distinct element. Derive its id from the element's label, id, data-part, or named handler (omit handle/on), using kebab case. For an unnamed element use its tag. A role suffix is optional. A loop template is one need, and changing text or images are copy content. Use -1, -2, etc. only for separate source sites with the same name. A trigger or a phrase in behaviours.json alone never establishes an element.

Describe the arrangement, then inventory every visible or interactive need. Include controls, passive status indicators, tabs, dots, and state indicators as separate needs when their purposes differ. For each need state what it is, what purpose it serves, all relevant states, and what it triggers. Use `none` as the sole trigger when it triggers nothing.

Emit a need for each structurally distinct region, such as the composer, top bar, or message list. Mark it with `region: true` and use the most specific role from `region`, `form`, `toolbar`, `banner`, or `navigation`. Give every other need inside that region `parent: <region need id>`.

Give every need a signature. `role` is the WAI-ARIA role of its defining element, or `visual` for a passive element whose look matters, such as a badge, read-only chip, card, or message bubble. Never use `generic`. A clickable chip is a `button`. `states` contains only states that element visibly or behaviourally has from that role's supported states.

Read `templates/*.mjs` and use in `parts` only names declared by the template contracts' `parts` arrays. Put any other structural part in `newParts`, using a plain one- or two-word name. `parent` places a need in a region. `partOf` stays reserved for pieces of one control: a need may use `partOf: <need id>` when it is a piece of another need, such as a message's author, body, or timestamp; the named need must exist, and the piece's parts fold into it. Use `markup: true` for pure layout with no visual identity; Assemble builds it from tokens without a template.

For repeated controls, use `observedAs: { "role": "button", "within": { "role": "navigation", "name": "Flows" } }` to find every element of the need's role in one source owner, which must match exactly once.
For a child without its own role, use `observedAs: { "tag": "svg", "inside": "<need id>" }` or `{ "part": "<data-part>", "inside": "<need id>" }` to find that child in every `within` copy, using a lowercase tag or `data-part` value. Each copy has at least one, and children of one copy that look different are separate needs. List every state attribute of the copies in `states`: one that is not listed names no state.
Otherwise copy a step's `role` and `name` from `behaviours.json` into `observedAs` and give the need that role, or use `{ "part": "<name>" }` for a name in its `parts` and keep the need's own role.

Use `plain` when the wireframe has no catalog container. Do not choose catalog entries in this step.
