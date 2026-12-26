# Assemble

Read the handed or crafted wireframe, the original screen, `generated-components.json`, `dispositions.json`, and `scripts/design-system-enforcer-gate/README.md`. Read the gate rules there; do not restate them. When a backend contract folder is supplied, read data only through its entry file.

Write the requested page `.tsx`. The components that exist for this job are the `components` of `generated-components.json`. Import each one by that name from `caelos-design-system-catalog/components/<platform>`, where `<platform>` is the `platform` of that file. Use no other component: a component of the other platform is not for this screen. `generated/components/<platform>/<name>.tsx` in the checkout shows its props.

A `needComponents` row with a `component` renders with that component, passing its variant and props, unless an apply disposition below requires the original element. A slot that takes free content gets the original content of that place: the same elements in the same order, with their glyphs and their text. A component must never replace visible content with nothing.

A component with a `behavior` in `generated-components.json` does nothing without the prop `behavior`. That file has its type, `BehaviorProps`. Give every member of it, from what the original screen already has. When the screen has no such thing, do not invent one and do not leave the prop out: keep the original element of that need, and say in `keptMarkup` which member the app has to give first.

Pass `aria-*`, handlers, and other native props through components that spread native props.

For every need with an `apply` row in `dispositions.json`, add `data-caelos-slot="<entry>/<slot>"` to the original element and change nothing else. An apply-row element with no visible text (its name comes only from `aria-label` or a glyph) also gets `data-caelos-shape="icon"`. Mark the need's own element, never a container of other marked elements. An apply row keeps the element's structure and the app gate's required `kit-button` plus variant classes. An apply row keeps the app gate's required `kit-input` class. List its entry's generated slot stylesheet in `slotStylesheets`, one per entry with apply rows. A need with only match, tokenize, or fill rows keeps its original element unchanged.

A `needComponents` row without a `component`, or any other need without one, keeps the original screen's markup and classes for that element exactly as the original has them, including app-kit classes such as `kit-button` plus its variant and `kit-input`. Keep the original page's app ground classes, such as `kit-material-graph`. “Without local paint” means do not add new hand-written values; existing kit classes are not local paint. Do not copy recipes or add inline overrides.
Keep every `data-part` attribute on the element that carries it in the original screen, including when a component renders that element.

Preserve every behavior named by the job's behavior list and keep unavailable controls present with disabled interaction.

Return `assemble.json` matching the schema with the exact page path and source, every imported entry, the unique `slotStylesheets` paths, every action handler, and `keptMarkup: [{ need, reason }]` listing each need rendered without a catalog component. The following handler-count step is the authority on missing handlers.
