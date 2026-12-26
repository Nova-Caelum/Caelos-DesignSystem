# Caelos Design System

The single source of truth for Caelos design tokens and components. Caelos apps install it as a versioned package and keep no copies of their own.

Raw values live only in the bottom tier. Every tier above it uses only tokens and components from the tiers below.

**Status:** the token catalog is in. [`token_catalog/`](token_catalog/README.md) lists every token from tier 0 to tier 5, with its value where one is decided, its status, and the items still undecided. `src/tokens.ts` holds the product colours for code, one token per colour, and the palette job keeps it identical to the palette record. The Tier 1 material preset is available for review.

Copyright 2026 Nova Caelum & Co. All rights reserved. See [LICENSE](LICENSE).

## OpenEasel and the catalog · 13 December 2026
**Daniel reviewed:** no

The [architecture sign-off](https://github.com/Nova-Caelum/Obs_vault/blob/main/workspace/caelos-launch/component-systemization/handoffs/Signoff_ComponentWorkflow_Codex_2026-12-13.md) and [requirements](https://github.com/Nova-Caelum/Obs_vault/blob/main/workspace/caelos-launch/component-systemization/handoffs/PRD_ComponentWorkflow_Codex_2026-12-13.md) define OpenEasel, the component compiler and semantic linter within Atelier Engine. Its converter produces a portable JSON recipe from React. Its generator emits React and styles from a validated recipe without reading the original source. Its linter checks source, recipes and emitted results against the same ownership rules. Atelier Agent investigates ambiguous findings.

Atelier Palette owns the versioned catalog, its build and distribution. OpenEasel consumes a pinned snapshot and returns component output and proposed changes for review. The package offers the components of one platform at a time, at `caelos-design-system-catalog/components/desktop` and `caelos-design-system-catalog/components/mobile`. `npm run build:components` writes them from the cards in `recipes/`. A card that does not build yet is in `token_catalog/cards-not-built.json`, with its reason. Partial recipes can omit `kind`. Existing active generation and template checks still apply.

On the planned path, `kind` is optional descriptive metadata. A versioned recipe will select complete shared components, typed behavior and styles. The generator must handle new combinations without a template per component. The delivery target is compiled React JavaScript and TypeScript declarations at the components export of its platform, with `components.css` alongside `tokens.css`. Verify the installed package in a consumer before changing defaults.

The `ae` runner retains execution, checks, budgets and approvals. Each guided run uses one Atelier Agent conversation through either Pydantic AI or Pi core. Scripts must work without a model on deterministic cases. A guide can propose a change and request checks. Only reviewed changes may enter the catalog. Keep existing safeguards until the replacement path passes independent conversion, generation, behavior and generality tests. This decision changes no exports, runtime dependencies or application code.

### When a design-system gap is resolved

Expect an evolving catalog. Check approved design evidence, the catalog and the actual shared control before proposing a new value. An existing design can be missing from the inventory or from the implementation. Repair the omission at its owner. Keep unrelated work moving and flag what still depends on the gap.

**Available today.** OpenEasel can identify a gap and validate proposed additions in a review copy. The Engine can write recipe drafts. The [draft workflow](tests/distribution/WORKFLOW.md) explains the boundary of each result.

**Required for V1.** Connect those capabilities through the Engine’s authorized writer. Save the exact approved draft in the project catalog, read it back, regenerate and install its library, compare behavior and appearance with independent evidence, then reuse the same draft from a clean job. Preserve the last verified pair and the released version. The guide can recommend a repair. Only the Engine can authorize and record effects. The [Integrate requirements](https://github.com/Nova-Caelum/Obs_vault/blob/main/workspace/caelos-launch/component-systemization/Atelier_Integrate_Intent_2026-12-13.md) and [current build order](https://github.com/Nova-Caelum/Obs_vault/blob/main/workspace/caelos-launch/component-systemization/handoffs/Resume_OpenEasel_Codex_2026-12-13.md) govern this work. The connected proof remains open.

## Setup

After cloning, run `npm run hooks` once to install the pre-commit hook. A commit runs only the checks that `.commit-checks` lists for its files. GitHub runs every test before a merge (the required check `unit`). To run every test on your own computer, use `npm test`.

## Use the Tier 1 materials

Add `materialPreset` from [src/material-preset.mjs](src/material-preset.mjs) to the Panda configuration's presets. Use the generated `material({ layer: 'ground', texture: 'auto' })` recipe. Auto selects graph or glass by layer. Choose plain, cloud, graph, glass, or sage for an explicit finish. Set `data-theme="light"` on a containing element for the light theme. Reduced transparency uses a solid fill for each glass finish.

For shared glass, the host sets `--sys-glass-auto-blur` **on the material element** to the measured fraction of content behind it. Clear, partial and full overlap interpolate between no filtering and the finish’s catalog blur and saturation. Unmeasured surfaces keep full filtering. Body opacity and tint stay fixed; reduced transparency stays opaque. Each nested material starts with its own default. Glass uses 125% background saturation. Former `portal` consumers now use `glass`; former `panel-*` and `menu-*` material CSS variables are unified as `glass-*`.

## Palette check

Every colour in this repository, outside the top-level `tests/` folder, must be in the Caelos product palette held in the Nova Caelum brand library. Test data is not product and is not scanned; a folder named `tests` anywhere else is. `scripts/check-palette.mjs` reads that palette at run time through the vault gateway and fails the pull request on any other colour. The `palette` job runs it from `main` on every pull request and on every push to `main`: the change under review is checked out as data and never executed. The same job fails if `src/tokens.ts` differs from the product palette record in any role or value, so the tokens cannot drift from the brand library. The `unit` job runs the check's own tests.

    node --test                     # offline tests
    node scripts/check-palette.mjs [--root DIR] [--tokens FILE]  # needs GAETWAY_URL, GAETWAY_SERVICE and GAETWAY_SERVICE_KEY

Exit 0 passes. Exit 1 means a colour is outside the palette (the output names the file, line and value) the palette document holds a hex code, or the tokens file differs from the palette record. Exit 2 means the check could not run, which is never a pass.
