# Integrate

Read the job id, `wireframe.json`, `match.json`, the reference, the recipe schema, and `recipe-requirements.json`. Return draft objects only inside `integrate.json`; the generate step lands them in the appropriate catalog tier files. `integrate.json` must match the schema. `draftedBy` is the job id on every draft.

Read `recipe-requirements.json` and fill every missing required field for each recipe using the gap rule: reference first, then the nearest entry, then a marked placeholder. Set `kind` only when every required field for that kind is filled; otherwise leave `kind` out and record the gap.

An entry with `needsKind: true` has no kind yet. Set `kind` only to a template whose component is the same kind of thing the need is (a button template renders a button). If no template is, never borrow one: leave `kind` out and record a gap with `neededKind` naming the honest kind, for example `avatar`.

An empty Match result means Integrate writes `integrate.json` with no entries and stops. The Apply chain needs no conditional for this case.

Apply the gap rule in this order: use the reference value as a draft; otherwise use the nearest entry and flag it; otherwise use a marked placeholder. A gap must never stop the job. Record every choice in `gaps` and in the recipe's `gapFill`. The gap rule fills field values. It never chooses a kind.

When new paint is needed by an entry above tier 2, make two drafts: a paint draft at tier 1 or 2 and the higher-tier entry draft that uses it.

For an existing entry whose generator recipe is incomplete, fill only its missing recipe fields from the reference as drafts. Set `lifecycle` to `draft`, set `draftedBy` to the job id, set `gapFill`, use the `complete-existing` case, and list it for sign-off. Use only fields defined by the recipe schema. Follow the named requirements diagnostic; do not restate its refusal rules.

Do not write a generator template for a missing kind. Fill and flag that gap instead.
