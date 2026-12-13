# OpenEasel draft workflow

**Daniel reviewed:** no

Use the pinned Node environment, Chromium and guide dependencies from unit CI. Run from a code checkout. Store each run in a fresh, private directory outside the Obsidian vault. Requests and responses are JSON. Keep the job and the checkpoint sequence. Never send private transcripts as component metadata.

## Separate observation from catalog matching

Run `survey` with only source, region, platform, revision and environment from the analysis request below. Use one supported JSX module, its single CSS import, browser-default fonts, the exact Chromium revision and up to twelve labeled samples. Each sample supplies id, width, height and host. An optional desktop action targets a part by ID for hover, focus or press. Do not supply a DOM, catalog, policy or expected answer. A complete observation exits 2 with status draft. A missing observation, a rule that never matches or a winner seen only while hidden leaves the survey incomplete.

Record requestPin and draftPin separately. A custodian must check the actual source, environment and observation receipt, isolate the processes, and supply the trusted draftPin and catalogPin independently. Both use SHA-256 of recursively key-sorted compact JSON in UTF-8. File pins use the exact UTF-8 source. Hashes alone establish neither provenance nor authorization.

Send exactly draft, draftPin, catalog, catalogPin and platform to `match`. Send those same five fields plus the returned match object and optional additions to `integrate`. Each phase reads stdin and writes JSON. A review exits 2 and grants no approval. Frame records distinguish an inactive selector from a matched loser and identify the winner by source occurrence. Visible means the sampled element has a visible box. Occlusion, pixel parity and semantic ownership need separate checks. The test in tests/engine-openeasel-survey.test.mjs demonstrates the process handoff and invalid receipts. Use the public data there for practice only.

## What an Integrate result proves

The current `integrate` review can reconcile a proposed change in an isolated snapshot. It cannot establish that a later job will discover a saved repair. Survey, Match and review have no permission to publish or edit a user's active catalog.

For the [V1 persistence proof](https://github.com/Nova-Caelum/Obs_vault/blob/main/workspace/caelos-launch/component-systemization/Atelier_Integrate_Intent_2026-12-13.md#evidence-required-before-v1-acceptance), start from an independently checked public reference. Work on a disposable copy. Distinguish a missing role from an existing role whose interaction binding was dropped. Only the former needs a catalog addition. Check the saved draft, the installed library and reuse in a new job without the original transcript or outputs. Test interrupted saves, concurrent edits, rejection and release isolation. A proposed delta or a passing comparison in the original job alone leaves the proof open.

## Verify button states

Use a single class per part. Supported button states include hover, keyboard focus-visible, active and disabled. Record a separate sample for each winner. Use action types hover, focus and press with the part ID. For disabled, set host.disabled to true. A pointer press can also match hover. Supply the full renderer object in environment for dark high-density measurement, e.g. `{"colorScheme":"dark","deviceScaleFactor":2,"reducedMotion":"reduce"}`. Light and scale 1 remain the defaults. Renderer settings apply to both source and candidate. Other resource loads remain blocked.

Run the distribution proof with OPENEASEL_INTERACTIONS=1 and use its result with browser.mjs. This public fixture exercises a state-specific role with the same value as the resting role. A temporary hover variable probe between screenshots verifies that the installed selector uses that role. The public fixture uses browser-default fonts. It does not demonstrate fidelity for external fonts, shared imports, compound selectors or unobserved state combinations.

For each enabled identity the installed comparison checks focus, Space and pointer feedback inside the button bounds. The Space and pointer tests require the prior appearance to return on release. A changed pixel elsewhere in the frame cannot satisfy these checks. Full-frame equality between baseline and installed output remains a separate requirement. A positive count alone cannot establish perceptual quality or design approval.

## Start with source and an existing catalog

For a supported JSX module and its stylesheet, submit just run, name, analysis and deferrals. Analysis contains source (entry and files), region, platform, revision, environment, catalog, catalogPin and optional policy. Supply all policy restrictions in analysis. Keep the same request across resumes. No target style map, rewritten CSS or generated answers are inputs. The following public example deliberately omits them. Use a fresh existing private directory outside the vault for RUN.

```sh
node --input-type=module -e "import {responsive} from './tests/fixtures/openeasel-responsive.mjs'
const {run,name,analysis,deferrals}=responsive()
console.log(JSON.stringify({job:{run,name,analysis,deferrals}}))" |
  node atelier-engine/cli.mjs workflow --job "$RUN"
```

For independent analysis, send only analysis to the analyze command. A review report can contain preparation.input for convert, or preparation.gaps. Read both before proceeding. A review still exits 2. Each candidate requires an existing qualified role with a single catalog purpose, one visible winning part and distinct observations across samples. A matching value by itself cannot select a role. An unresolved purpose may be investigated by its exact occurrence. No runtime checks or approval are available from that hold. A proposed addition still requires a separately reviewed snapshot via the full imported route below.

The source-only workflow reuses its saved analysis across processes, then performs conversion, lint, browser comparison, integration, generation and delivery checks. The explicit path also checks any declared source policy against the snapshot policy. The snapshot can bind the reviewed catalog revision. It cannot remove policy restrictions. For the public installed example run the distribution proof with OPENEASEL_SOURCE_ONLY=1, then run browser.mjs with the resulting proof directory. See tests/engine-openeasel-prepare.test.mjs and tests/guide/width.check.mjs for regression cases.

## Reproduce a public conversion

The executable examples build their inputs from tests/fixtures/openeasel-scoped.mjs. Run these from the repository root.

```sh
node --test tests/engine-openeasel-workflow.test.mjs
node --test tests/guide/investigate.check.mjs
```

To use your own job, replace the fixture with a supported JSX region, scoped stylesheet, pinned catalog and approved part bindings. Use a concrete desktop platform, revision, CSS selector, part, state, purpose pointer and property per binding. A job includes run, name, input, environment, additions and deferrals. Pin input.policy.catalogPin using hash from openeasel-lint.mjs. Pin environment.browser to the Chromium version and fonts to browser-default. Supply samples with id, width, height and host values including id, label, name and disabled. The tests show the exact input and expected result. Each deferral needs a nonblank scope and reason plus a list of unique occurrence IDs. Use [] when the issue affects zero places. Any deferral holds the draft at handoff and prevents approval.

```sh
node atelier-engine/cli.mjs workflow --job "$RUN" < start.json
node atelier-engine/cli.mjs workflow --job "$RUN" < resume.json
```

Start with {job, action:"start", until:"lint"}. Resume with {job, action:"resume", seq:3} using the returned seq. Other checkpoints are convert, measure, generate, audit and handoff. Query with {job, action:"status"} after a crash. Pass the last seq to cancel. A held run retains its gaps. Correct changed inputs in a new job. A clean handoff is a draft for review. The Canvas section lists observations and unresolved work, Palette carries the request and output for packaging, and Engine retains check and event metadata.

## Investigation and independent checks

Use the same directory with `node atelier-engine/cli.mjs investigate --job "$RUN"`. Submit {job, part, question, choices, adapter, caps, command}. Pin two to eight catalog alternatives. The adapter is pydantic or pi. Set explicit zero cost and caps as in investigate.check.mjs. Start once with command {action:"start"}. Use the guide's separate seq on later commands. Supply scripted replies to turn. Inspect first, then request only granted checks. Use the returned scope evidence digest, kind, confidence and owner for ask. Answer by decision id. A matching propose followed by resume writes one draft receipt. It grants no approval. See tests/guide/TRIAL.md for isolated comparisons.

The guide's render check replays the first visible winning sample for the bound declaration, including the recorded host, viewport, renderer and any hover, focus or held press. It checks the generated part's visibility and computed property. Equal values can hide differences in token identity. The interact check also opens a fresh page to test disabled behavior and the Enter callback with duplicate labels. These checks cover a single observation and do not replace installed comparisons or approval.

Use convert and generate independently on stdin. Feed the handoff palette.request plus type "delivery", platform and artifact set to palette.output into lint. Use type "recipe" for the IR. Use cascade for bounded DOM samples. For broader source closures, use extract, match and integrate to produce an inventory and proposed ownership for review. These reports cannot authorize generation. Unsupported syntax, unresolved purposes, missing measurements or changed inputs require review.

Final review is an Engine-only API. It checks a trusted Ed25519 public key and a signed digest binding the candidate and additions to installed, visual, behavior, accessibility and compatibility evidence. A guided run also requires verification.guide matching the completed decision receipt and a consistent owner. Changed owners require a new candidate. No CLI action grants approval, activates tokens, publishes a package or deploys a consumer. The test signature uses an ephemeral key.

Every candidate requires verification.catalog with status passed, an evidence digest and scope set to hash(handoff.palette.integration) for imported work, or hash(handoff.palette.request.catalog) for a direct job. A self-supplied catalog pin proves identity only.

## Bind one question to one declaration

For a converted job, supply the part and its exact binding pointer from handoff.canvas.ownership. A single binding can omit the pointer. Multiple bindings on the same part require a pointer. The choice is fixed for this guide conversation. A different pointer cannot reuse an answer. A pre-conversion CSS question uses its occurrence as part and omits the pointer. Run node --test tests/guide/width.check.mjs to exercise both adapters offline.

For a width variant keep one base declaration and a separate binding for each override in source order. Carry the same condition array through the rule, binding, approved role and style. A supported condition has one inclusive min-width or max-width in whole CSS pixels. Sample both sides and the exact boundary. Every declaration must win at least once. See tests/fixtures/openeasel-responsive.mjs and tests/engine-openeasel-responsive.test.mjs. The handoff separates inactive rules from losing declarations.

## Analyze an imported module

```sh
node --input-type=module -e "import {practice} from './tests/fixtures/openeasel-analysis.mjs';console.log(JSON.stringify(practice().analysis))" | node atelier-engine/cli.mjs analyze
```

Expect exit 2 for review. Inspect the recipe draft, structure, host context, exact source spans, observed styles, matching, draft additions and rewritten CSS. Supported here is a two-file JSX module with one literal CSS import, a named arrow export wrapping the scoped region and static class names. Unresolved evidence holds the job.

Pass the full practice() job to workflow for the imported route. The analyze checkpoint precedes convert. After measure, integrate binds the supplied snapshot, exact proposed roles and browser observations before generation. Always read seq from the last checkpoint. For an unmatched or ambiguous analysis hold, use the exact CSS occurrence as investigate part and choices from the baseline catalog. Inspection, questions and proposals remain available. Validation, generation and browser checks require a conversion. Start a fresh job with corrected inputs. To compare the installed output to the original module, run the distribution proof with OPENEASEL_IMPORTED=1 and use its returned folder with browser.mjs.
