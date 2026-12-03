# Craft

Read the supplied screen, harvested material, or brief. Write `wireframe.json` matching the schema.

Describe the arrangement, then inventory every visible or interactive need. Include controls, passive status indicators, tabs, dots, and state indicators as separate needs when their purposes differ. For each need state what it is, what purpose it serves, all relevant states, and what it triggers. Use `none` as the sole trigger when it triggers nothing.

Give every need a signature. `role` is the WAI-ARIA role of its defining element, or `visual` for a passive element whose look matters, such as a badge, read-only chip, card, or message bubble. Never use `generic`. A clickable chip is a `button`. `states` contains only states that element visibly or behaviourally has from that role's supported states.

Read `templates/*.mjs` and use in `parts` only names declared by the template contracts' `parts` arrays. Put any other structural part in `newParts`, using a plain one- or two-word name. A need may use `partOf: <need id>` when it is a piece of another need, such as a message's author, body, or timestamp; the named need must exist, and the piece's parts fold into it. Use `markup: true` for pure layout with no visual identity; Assemble builds it from tokens without a template.

When the element appears in `behaviours.json`, copy that step's `role` and `name` into `observedAs` and use the same role for the need.

Use `plain` when the wireframe has no catalog container. Do not choose catalog entries in this step.
