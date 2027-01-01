# Caelos Canon icon artwork

This artwork comes from the Caelos Canon Figma library, Tier 1 Clean icon gallery,
fitted to the 95% coverage rule in [GLYPH-SIZING.md](../../GLYPH-SIZING.md), including
its intrinsic Dot variant. The SVGs preserve the exported geometry, crop the canvas to each glyph frame, and use `currentColor` for icon ink.

The following 57 glyphs are from Lucide 0.487.0, each checked against that version
by the controller, under the [ISC licence](LICENSE-Lucide-0.487.0.txt):

Zap, Flame, Wrench, Globe, ChevronDown, ChevronRight, ChevronLeft, ChevronsRight,
Maximize2, Minimize2, PanelLeft, PanelRight, Pencil, Check, Copy, Download, Undo2,
Redo2, RotateCcw, ThumbsUp, ThumbsDown, ArrowUpRight, ArrowDown, X, Play, Pause,
Folder, Goal, Captions, Plus, Mic, Brain, MessageSquare, AudioLines, ArrowUp,
Square, KeyRound, Volume2, FileText, Bot, Feather, BookOpen, Terminal, Search,
Settings, TrendingUp, FolderOpen, Layers, FolderPen, ListFilter, Atom,
GripVertical, Dot, Ellipsis, Bell, Star, Archive.

LayersPlus, RotateCcwClock, GraphStar and StickyNotePlus are from Lucide 1.87.0;
see [its licence notice](LICENSE-Lucide-1.87.0.txt).

Claude, ChatGPT, OpenRouter, GitHub, PydanticGraph and PydanticAgent are credited
in the [brand artwork notice](../brands/NOTICE.md).

OMP and Aelpha are original artwork; see [the harness artwork](../harnesses/).

Hermes, ClaudeCode and Codex identify third-party products and are their owners'
trademarks; their artwork is as drawn in the Canon library.

Mic and ArrowUp are not yet fitted in the Comfortable profile in Figma; their
exported artwork is preserved as-is and their manifest entries retain the source notes.

The derived glyph X is not imported from its own Figma drawing: it is Plus turned
about the frame centre, as `artworkSizing.derivedGlyphs` records, and its art box
follows from that turn.

To refresh, export the Canon gallery again with its manifest, then run
`node scripts/import-figma-icons.mjs <exportDir>` from the repository root.

## Stroke weight

The files carry no stroke thickness. A consumer sets `stroke-width` on the `<svg>`
from `primitives.shared.icon.stroke-weight.default` (20 px frame) or
`primitives.shared.icon.stroke-weight.comfortable` (24 px frame). Without it, a
browser draws the strokes at 1 px.

In Figma, each glyph's strokes are bound to its profile's stroke-weight variable.
Every Comfortable glyph is drawn at the Comfortable stroke weight. If a later export
draws a glyph at another weight, the importer gives it a `strokeNote`, and it still
renders at the profile weight.

## Catalog-authored glyphs

`authored/LeftEdgeTab` is adapted from Daniel's edited Lucide Studio
`align-horizontal-distribute-start` drawing supplied on 2026-12-06. The tab
meets its stem with straight horizontal segments; only the outer corners round.
Both profiles use the shared frame, coverage and stroke tokens. These drawings
are catalog additions, not exports from the Figma snapshot.

`authored/Obsidian` is the four-facet monochrome vector adaptation approved by
Daniel on 2026-12-06. See the [brand notice](../brands/NOTICE.md). It preserves
the approved silhouette and internal gaps at both profile sizes.

ColorPalette, PartyPopper, PushPin, PlayingCardsFan, GamepadDirectional,
GraphPath, MessageCircle, MessagesCircle, BotCheck, BotPlus, Database,
DatabasePlus and DatabaseCog adapt the supplied
[Lucide 1.87.0 drawings](https://github.com/lucide-icons/lucide/tree/1.87.0/icons)
under the [Lucide licence](LICENSE-Lucide-1.87.0.txt), including the Feather
attribution for Database. Both profiles preserve the supplied geometry and
use the shared frame, coverage and stroke tokens.

The package exposes these SVG assets through `./glyphs/*`. Inline the SVG in
the shared icon recipe so `currentColor` and the profile stroke token inherit;
use the established decorative or labelled wrapper for accessibility.

Gauge is adapted from the user-supplied Lucide Gauge SVG, under the Lucide ISC license (see `LICENSE-Lucide-1.87.0.txt`). Its geometry is uniformly fitted and centered to the shared artwork-coverage rule; stroke and ink inherit the existing icon profile tokens.

Drone is adapted from the user-supplied Lucide Drone SVG, under the Lucide ISC license (see `LICENSE-Lucide-1.87.0.txt`). Its geometry is uniformly fitted and centered to the shared artwork-coverage rule; stroke and ink inherit the existing icon profile tokens.

Command and CornerDownLeft are adapted from the Lucide 1.87.0 drawings, under the Lucide ISC and Feather MIT licenses (see `LICENSE-Lucide-1.87.0.txt`). Their geometry is uniformly fitted and centered to the shared artwork-coverage rule. Stroke and ink inherit the existing icon profile tokens.

MessageCircleQuestion is adapted from the Lucide 0.487.0 drawing, the one in the approved Question Alert, under the ISC license (see `LICENSE-Lucide-0.487.0.txt`).

FolderInput is adapted from the Lucide 0.487.0 drawing, under the ISC license (see `LICENSE-Lucide-0.487.0.txt`). Its geometry is uniformly fitted and centered to the shared artwork-coverage rule. Stroke and ink inherit the existing icon profile tokens.
