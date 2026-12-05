# Match

Read `wireframe.json` and the catalog. Write `match.json` matching the schema, with one row for every need and no extra rows.

Use an entry name when an existing entry serves the need's purpose. Compare passive indicators and state indicators by purpose as carefully as controls. Use the nearest purpose-fit entry rather than inventing a new one.

Match regions first. For every region and part, try the highest tier first: units, then patterns, overlays, and controls. Prefer a `canon` or `partial` entry with `slotRoles` over an `open` placeholder.

For a part of a matched region, set `parent` to the region need and choose the `slot` in the parent entry's `slotRoles` that the part fills. Fall to a lower tier only for parts that no parent slot explains, and match those parts inside the parent's context.

Every row with a `slot` carries `roles`: how that slot paints the part. Key `roles` by element state: `default` for the part's enabled look, and `disabled` for its disabled look when the part can be disabled. Under each key, map a CSS property to the `slotRoles` path that paints it, for example `{"default": {"background-color": "toolbar.sendFill", "color": "toolbar.sendForeground"}, "disabled": {"color": "toolbar.disabled"}}`. Use only these properties: `background-color`, `color`, `border-top-color`, `border-top-width`, `border-top-left-radius`, `width`, `height`, `padding-top`, `padding-left`, `font-size`, `font-weight`, `line-height`, `opacity`. Map `width` to a size role only for a control with no visible text. A labelled control's width is never mapped. Every role path must exist under the parent entry's `slotRoles`; map only properties a role actually names.

Copy the matched entry's namespace tier into `tier`: `base` and `sys` are 0, `primitives` is 1, `controls` is 2, `overlays` is 3, `patterns` is 4, and `units` is 5. Mark region rows with `region: true`.

Use `none` only when no existing entry serves the purpose. Use `none, new kind` only when the need requires a genuinely new structural or behavioral kind, and name that kind.
