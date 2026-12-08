# Assemble

Read the handed or crafted wireframe, the original screen, `generated-components.json`, `dispositions.json`, and `scripts/design-system-enforcer-gate/README.md`. Read the gate rules there; do not restate them. When a backend contract folder is supplied, read data only through its entry file.

Write the requested page `.tsx`. Import usable components from `caelos-design-system-catalog/components`, by the exported component name. A `needComponents` row with a component renders with that component, passing its variant and props, unless an apply disposition below requires the original element. Never import or render an entry listed in `emptyComponents`. Any component whose template contract has `contentSlot: true` takes the original element's visible content, including glyphs and text, as children. A component must never replace visible content with nothing. Pass `aria-*`, handlers, and other native props through components that spread native props.

For every need with an `apply` row in `dispositions.json`, add `data-caelos-slot="<entry>/<slot>"` to the original element and change nothing else. An apply-row element with no visible text (its name comes only from `aria-label` or a glyph) also gets `data-caelos-shape="icon"`. Mark the need's own element, never a container of other marked elements. An apply row keeps the element's structure and the app gate's required `kit-button` plus variant classes. An apply row keeps the app gate's required `kit-input` class. List its entry's generated slot stylesheet in `slotStylesheets`, one per entry with apply rows. A need with only match, tokenize, or fill rows keeps its original element unchanged.

A `needComponents` row whose `via` is `kept`, or a need otherwise lacking a usable component, keeps the original screen's markup and classes for that element exactly as the original has them, including app-kit classes such as `kit-button` plus its variant and `kit-input`. Keep the original page's app ground classes, such as `kit-material-graph`. “Without local paint” means do not add new hand-written values; existing kit classes are not local paint. Do not copy recipes or add inline overrides.
Keep every `data-part` attribute on the element that carries it in the original screen, including when a component renders that element.

Preserve every behavior named by the job's behavior list and keep unavailable controls present with disabled interaction.

Return `assemble.json` matching the schema with the exact page path and source, every imported entry, the unique `slotStylesheets` paths, every action handler, and `keptMarkup: [{ need, reason }]` listing each need rendered without a catalog component. The following handler-count step is the authority on missing handlers.
