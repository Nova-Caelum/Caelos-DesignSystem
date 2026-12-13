# Token catalog

The source of truth for every Caelos design token, one file per tier, in the Design Tokens format (DTCG 2025.10). Product colours start in the product palette record. Each foundation colour declares its palette role and follows its value. All other values start in this catalog. Decisions come from the decision ledger.

| File | Root | Holds |
|---|---|---|
| `00-foundations.tokens.json` | `base` | Every raw value in the system |
| `00-semantic.dark.tokens.json`, `00-semantic.light.tokens.json` | `sys` | Roles, one file per mode, with the same paths |
| `01-primitives` … `05-product-units` | `primitives`, `controls`, `overlays`, `patterns`, `units` | Recipes per tier, grouped by surface: `shared`, `chat`, `task-graph`, `dashboard` |
| `06-regions` | `regions` | The viewer lists the desktop chat host `regions.chat.alertStage` in the open inventory. It contains no token values. |

## Rules

`tests/token-catalog.test.mjs` enforces these on every pull request:
- Raw values live only in `00-foundations`.
- Every other token is a single alias to a token in a lower tier.
- The light file holds no path the dark file lacks.
- Every token carries a status.

## Status

Each token's status is in `$extensions["app.caelos"].status`:
- `canon`: traces to a recorded decision (its D-number is in `decision`) or to the product palette record.
- `composer-derived`: measured from the approved Composer, not written down as its own decision.
- `provisional`: filled, with no decision behind it.

An undecided item has no token. Each file lists its undecided items under `$extensions["app.caelos"].open`.

A recipe with no values yet has status `open` and lists its slots, variants, states and modes, so every gap stays visible.

`figmaName` maps a token to its variable in the Figma library.

Decision IDs (D01–D83, G01–G09) refer to the Nova Caelum design decision ledger.

## Counts at creation, 2026-11-09

| File | Canon | Composer-derived | Provisional | Recipes (with values) |
|---|---:|---:|---:|---:|
| 00-foundations | 89 | 13 | 20 | — |
| 00-semantic.dark | 46 | 0 | 1 | — |
| 00-semantic.light | 9 | 0 | 1 | — |
| 01-primitives | 6 | 0 | 0 | 111 (1) |
| 02-controls | 2 | 0 | 0 | 18 (1) |
| 03-overlays | 17 | 4 | 0 | 48 (4) |
| 04-patterns | 0 | 0 | 0 | 36 (0) |
| 05-product-units | 28 | 13 | 2 | 168 (1) |

Tiers were assigned from source folders and names, and are unverified. 54 product-specific components were moved to tier 5 from tiers 3 and 4; each carries `movedFromTier`.

## Not here yet

- Tier 6 host implementation and Tier 7 screens.
- The build that turns this catalog into the package Caelos apps install.

## Recovered chat patterns awaiting review

The open Tier 4 entries `patterns.shared.fusionCard` and `patterns.shared.actionBar` record behaviors from the React 19 prototype. Their slots, states and material choices are review inputs. Neither entry introduces a foundation value.

The same prototype contains a **ChatInterface** candidate for the regions inventory. Its three variants are full conversation, single agent and dashboard. All three compose a header, a scrollable transcript and a composer. The full view keeps the header sticky inside the scrolling viewport, measures transcript and composer widths separately and includes a marker for header occlusion. The compact views place the header outside the scrolling viewport. Streaming follows the latest message while the reader is at the bottom, pauses when the reader scrolls back and resumes when they return. Review these variants with the existing header, transcript and composer when the regions tier opens.

The historical implementation is identifiable at revision `e6cef8dff0`, in `packages/ui/src/FusionCard.tsx`, `components/action-bar/` and `packages/ui/src/ChatInterface.tsx`. The action-bar preview uses sample data. Authenticated history, keyboard behavior and rendered material transitions still need verification in the host.

## Side-panel list candidates awaiting a kind

The mobile prototype's side panel (Nova-Caelum/caelos-mobile-prototype, `components/side-panel/`) lists files, projects and chats on one shared row. Each should become a record once the catalog has a template kind that fits. The kind gate admits new records only with a kind that has a template. Today's templates are button, disclosure, input, menu, sheet and tabs, and none of them renders a tree or a list of rows. Until a tree or list kind exists, the candidates are recorded here and not in the tier files.

| Proposed record | Tier | Slots | Variants | States | Source |
|---|---|---|---|---|---|
| `patterns.shared.treeRow` | 4 | root, chevron, icon, label, trailing, status, statusMenu | `disclosure`: tree, flat | rest, hover, focus-visible, selected, current, expanded, status-revealed | `components/side-panel/tree-row.tsx` |
| `patterns.shared.fileTree` | 4 | root, row (treeRow), chevron, typeIcon, name | none | rest, hover, focus-visible, selected, expanded | `components/side-panel/file-tree.tsx` |
| `units.task-graph.projectTree` | 5 | root, projectRow, moduleRow, taskRow, statusChip, note, announcement | `kind`: project, module, task | rest, selected, current, expanded, saving, hidden | `components/side-panel/project-tree.tsx` |
| `units.chat.chatList` | 5 | root, chatRow, signal, statusChip, note, announcement | `signal`: question, working, unread, none; `status`: open, done | rest, selected, current, saving, hidden, loading, error, empty | `components/side-panel/chat-list.tsx` |

All four use the modes dark, reduced-motion and forced-colors. Every value is already a token, and none of them introduces a foundation value. Review notes:

- The tree row is a full-width text kit button. Hover fills the item with elevated. Selected or current fills it with top. The status chip is an elevated-2 pill inside a 44px tonal small button. On pointer hover it shows compact at the end of the row. On selection or focus it shows in full on its own line. While hidden it stays in the tab order and in the accessibility tree.
- File rows hold no controls, so the file tree can stay a WAI-ARIA tree. Project and chat rows hold a status chip, so they are disclosure lists of buttons.
- Done or archived rows leave the project tree and chat list. A hidden task stays while an open sub-task is under it, and the current row always stays. After a save, a status line announces the result, and focus moves to the next row, then the previous row, then the parent.
- The chat signal is one cue, most urgent first: a question is waiting (ready), a turn is running (progress, and it breathes), or there are unread replies (atmospheric).
- Glyph gap: chat rows use `MessageCircle`, which the app's chat list sheet also uses, but the icon manifest has no entry for it yet.

A generic copy of the tree row, project tree and chat list ships in the v0 Caelos skill starter (`components/caelos/tree-row.tsx`, `project-tree.tsx`, `chat-list.tsx`, `choice-menu.tsx`). It passes `scripts/check-app.mjs` with no errors.

## Flow item crest candidate awaiting a kind

The mobile prototype's header for being inside one chat, project, module, task or file (Nova-Caelum/caelos-mobile-prototype, `components/crest/`) is a Tier 4 pattern: it coordinates several controls as one. It is recorded here, and not in `04-patterns.tokens.json`, for the same reason as the side-panel lists: the kind gate admits new records only with a kind that has a template, and no template renders a floating header with two drop-down surfaces.

| Proposed record | Tier | Slots | Variants | States | Source |
|---|---|---|---|---|---|
| `patterns.shared.flowItemCrest` | 4 | root, scrim, back, mark, title, subtitle, info, menuButton, detailCard, menu | `kind`: chat, project, module, task, file | rest, hover, focus-visible, pressed, title-overflow, detail-open, menu-open, confirming | `components/crest/flow-item-crest.tsx` |

It uses the modes dark and reduced-transparency. It has no motion of its own, and forced-colors styling has not been reviewed. Every value is already a token, and it introduces no foundation value. Review notes:

- The back and three-dot buttons are small tonal circles, 40px (`base.size.px-40`), each with a 44px tap area from an invisible layer around the circle. The title block is a borderless text button with no chevron, so the back button's chevron is the only one in the header.
- The title is one type step below body (`base.type.size.px-18`, semibold) so there is room between the mark and the back button. The subtitle is `base.type.size.px-14` in supporting ink and ends in an ellipsis. A title that overflows fades out over its last 24px; one that fits is left whole.
- The crest floats over scrolling content. Its scrim is a soft blur and a ground tint under a mask, reaching up past the status bar. Pointer events pass through the gaps. Under reduced transparency the blur goes and the tint turns solid.
- The info slot holds a chip that is absent until it has something to report. A chip with an action is a text button; without one it only informs.
- The title block opens a `kit-material-portal` info card with the full title, then label and value rows. The three-dot button opens a `kit-material-portal` menu of groups split by hairlines. Opening one closes the other, a press outside or Escape closes it, and Escape returns focus to the trigger.
- The menu keeps WAI-ARIA menu keyboard behaviour. A row marked as confirming turns into "Are you sure?" in `sys.color.danger` and runs on the second activation. Danger text on an elevated surface is a known departure from the colour rules and needs a decision when the confirm step is designed.
- Glyph gap: chat uses `MessagesCircle` and task uses `GraphPath`, both authored icons under `assets/icons/authored/`, which the generic starter does not carry. The starter uses `MessageCircle` and `Dot` and takes a `mark` override.

A generic copy ships in the v0 Caelos skill starter (`components/caelos/flow-item-crest.tsx`, `flow-item-info-card.tsx`, `flow-item-menu.tsx`). It passes `scripts/check-ui.mjs` and was checked in the browser at 402px.

## Sync the merged catalog to Figma

A signed-in Codex client with the Figma connector and edit access runs the sync. Set `CAELOS_FIGMA_FILE` locally to the destination file key. Set `CODEX_BIN` if the executable is outside PATH. Keep these settings outside the repository.

Run `python3 scripts/figma-catalog.py watch` on the signed-in host. It fetches main at startup and every minute, applies each newly observed main revision and reads back all three collections. The host must be awake and connected. For a single update use `sync`. For a read-only comparison use `check`. A one-shot command exits 0 for identical collections, 1 for differences and 2 if verification could not run.

The comparison includes legacy variables, mode names, values and collection-qualified alias targets. Variables without counterparts remain intact for binding review. A Figma default in a catalog role with no Light decision is reported as drift. The sync does not publish library updates to downstream design files.
