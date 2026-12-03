# Assemble

Read the handed or crafted wireframe, the original screen, `generated-components.json`, and `scripts/design-system-enforcer-gate/README.md`. Read the gate rules there; do not restate them. When a backend contract folder is supplied, read data only through its entry file.

Write the requested page `.tsx`. Import components from `caelos-design-system-catalog/components`, by the exported component name. Every need listed in `needComponents` renders with that component, passing its variant and props. Any component whose template contract has `contentSlot: true` takes the original element's visible content, including glyphs and text, as children. A component must never replace visible content with nothing. Pass `aria-*`, handlers, and other native props through components that spread native props.

A need not listed in `needComponents` keeps the original screen's markup and classes for that element exactly as the original has them, including app-kit classes such as `kit-button` plus its variant and `kit-input`. Keep the original page's app ground classes, such as `kit-material-graph`. “Without local paint” means do not add new hand-written values; existing kit classes are not local paint. Do not copy recipes or add inline overrides.

Preserve every behavior named by the job's behavior list and keep unavailable controls present with disabled interaction.

Return `assemble.json` matching the schema with the exact page path and source, every imported entry, every action handler, and `keptMarkup: [{ need, reason }]` listing each need rendered without a catalog component. The following handler-count step is the authority on missing handlers.
