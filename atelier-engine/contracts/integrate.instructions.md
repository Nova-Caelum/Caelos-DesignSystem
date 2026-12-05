# Integrate

draft only fields whose dispositions row is `fill`

Read the job id, `wireframe.json`, `match.json`, the reference, the recipe schema, and `recipe-requirements.json`. Return draft objects only inside `integrate.json`; the generate step lands them in the appropriate catalog tier files. `integrate.json` must match the schema. `draftedBy` is the job id on every draft.

Read `recipe-requirements.json` and fill every missing required field for each recipe from the reference screen. Use a reference value as a draft. If the reference does not show a value, record a gap for that field and leave the draft out. A marked placeholder may be drafted only when the reference itself supplies that placeholder. Set `kind` only when every required field for that kind is filled; otherwise leave `kind` out and record the gap.

Take every `kind` from `kind-decisions.json`: a need decided `reuse <kind>` takes that kind; a need decided `new <kind>` or `extend <template>` takes it only if `template-land.json` lists it under `landed`. Any other need gets no `kind` and a gap with `neededKind`. Never choose a kind yourself.

An empty Match result means Integrate writes `integrate.json` with no entries and stops. The Apply chain needs no conditional for this case.

Never copy another entry's `madeOf`, variants, paints, or layers. A `madeOf` lists only entries that the reference shows this component is built from; otherwise leave `madeOf` out. Draft a variant only when the reference supplies its values; otherwise record a gap and leave the draft out. Do not draft empty variants or empty entries.

Layer and content names are identifiers. Convert a part named with two or more words to kebab-case, so `status icon` becomes `status-icon`.

A gap must never stop the job. Record every drafted reference or placeholder choice in `gaps` and in the recipe's `gapFill`. The gap rule fills field values. It never chooses a kind.

When new paint is needed by an entry above tier 2, make two drafts: a paint draft at tier 1 or 2 and the higher-tier entry draft that uses it.

For an existing entry whose generator recipe is incomplete, fill only its missing recipe fields from the reference as drafts. Set `lifecycle` to `draft`, set `draftedBy` to the job id, set `gapFill`, use the `complete-existing` case, and list it for sign-off. Use only fields defined by the recipe schema. Follow the named requirements diagnostic; do not restate its refusal rules.

Do not write a generator template for a missing kind. Fill and flag that gap instead.
