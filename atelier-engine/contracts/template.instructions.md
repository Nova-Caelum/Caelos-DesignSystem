Write `template-drafts.json` with one draft for each `new <kind>` or `extend <template>` decision in `kind-decisions.json`, and no draft for any other decision. An empty `drafts` array is valid.

- Follow an existing template's structure.
- Set `contract.role` to the decision's role from `kind-matches.json`. Set `roleAt`, `layers`, states, and parts by the contract rules in `atelier-engine/lib/kind-vocabulary.mjs`.
- Use catalog token variables only in CSS.
- Include `outline: none` in every focus rule; the catalog paints focus.
- For `extend`, output the full updated source of the existing template. Add only the confirmed states or parts and change nothing else.
- Never write a template for a kind not confirmed in `kind-decisions.json`.
- Make `sample` a recipe that passes the drafted template's own `validate` function.
