# design-system-enforcer-gate

A Node gate that fails UI code whose visual values are not derived from the design-system package. Framework-agnostic: CSS, TSX/JSX/TS, Vue, Svelte, Tailwind arbitrary values, Panda escape hatches, inline styles. The page paint pass loads the repository's installed Style Dictionary package to reuse its token-name transform; it does not fetch packages when it runs.

## Difference from the source

The moved program and library files differ from the source in a reworded comment in `lib/values.mjs`, so the repository's palette check can read it, in the two catalog allowances under [What the app takes from the design system](#what-the-app-takes-from-the-design-system), in the `platform` rule, and in how the markup reader reads a prop. `npm run check:app` refuses a scan of 0 files or 0 tokens with exit 2.

```bash
node scripts/design-system-enforcer-gate/design-system-enforcer-gate.mjs [--config design-system-enforcer-gate.config.json] [--json] [--strict] [--only rule,rule] [repoDir]
```

Exit 1 on any error-severity finding (`--strict`: any finding). Exit 2 on a bad config or directory. Each finding prints as

```
file:line  [rule] what is wrong — the fix (nearest token when computable)
```

Warnings print `(warn)` before the message. Exemptions are listed at the end with their reasons. Without `--config` it reads `<repoDir>/design-system-enforcer-gate.config.json` if present. This repository's example config is `design-system-enforcer-gate.config.json`; app repositories keep their config at the same repository-root path.

`npm run check:app` runs the normal gate, then a page-only paint pass. The second pass is additive: `pages` and `pagePaint` are removed before the normal configuration is compiled. Add `pages` as a non-empty list of non-empty, repo-relative globs to select page folders; a missing or malformed value is a configuration error and exits 2. The paint pass reads and validates the catalog's paint families at run time, then rejects every page-owned `var(--…)` from those families regardless of the property, attribute, or custom-property alias that contains it. A page is still judged when an app token-source, scan, or class-index setting also names it; those settings can contribute definitions but cannot narrow the page set. Static app classes and generated theme utilities are both checked, so an app class with the same name cannot mask a theme utility. Page globs also select matching files below `build`, `out`, `dist`, and `coverage` directories; unselected output directories remain skipped.

## Config

| Key | Meaning |
|---|---|
| `scan.include` / `exclude` / `types` | Globs (repo-relative) and extensions to judge. |
| `pages` | App-only, non-empty list of non-empty page-folder globs used by `check:app` for its second, paint-only pass. Missing or invalid values exit 2. |
| `platform` | `mobile` or `desktop`: the platform of the app. It turns on the `platform` rule. Without it the rule is off; any other value exits 2. |
| `tokens.css` / `tokens.dtcg` | Token sources: CSS custom-property files and DTCG JSON. Paths or globs; `~/` and `../` allowed. A CSS var is `--` plus the DTCG path joined by `-` (`base.space.px-12` is `--base-space-px-12`). The normal pass does not judge token files; the paint pass still judges any matching page file. |
| `classIndex` | Extra CSS (e.g. the kit) used to resolve class names to declarations for the missing-value rules and the page paint pass. |
| `dimensions.<name>` | `enabled`, `kind`, `tokens` (allowed families: a `--prefix` or a `^regex`, primary family first; the first is also where "nearest token" looks), `properties` (array, or `{prop: kind}`), `allow` (extra keywords, or `/regex/`), `severity`. Built in: colour, spacing, size (off), radius, shadow, typography, motion, opacity, z-index (off). Add your own by name. |
| `customProperties` | `[{match, dimension, kind, hintProp}]`: judge definitions of app-local custom properties (`--app-line-body: 30px`). |
| `styledObjects` | `panda: true` treats bare strings (`'4'`, `'red.400'`) as token names; `shorthands: true` reads Panda `p`, `bg`, `rounded`. |
| `kit` | `requireClass`, `requireWrapper`, `fileRequires`, `projectRequires`: "use the kit class" rules. |
| `icons` | `allowedImports`, `forbiddenImports` (regex), `allowSvgIn` (globs), `strokeOnly`. |
| `missing.gap` / `typography` / `motion` | `severity` (`error`/`warn`/`off`) and rule options. Motion also needs `required: true`. |
| `severity` | Per-rule override, e.g. `{"missing-typography": "warn"}`. |

## Rules

Value rules (rule id = dimension): any literal in a governed property, whether in CSS, inline `style`, a styled object, `p-[13px]`, or `'[13px]'`, is a violation unless it is a `var(--token)`. A `var()` from the wrong family is also a violation (`padding: var(--sys-color-text)`). Allowed without a token: `0`, `none`, `inherit`-type keywords, `transparent`/`currentcolor`, `normal`, plus each dimension's `allow`. Unitless numbers inside `calc()` are fine. A colour function is fine when it contains a `var()` (`color-mix(in srgb, var(--x) 50%, transparent)`).

Others: `fallback` (`var(--x, 1px)`), `undefined` (`var(--x)` nobody defines), kit rules (ids from config), `icon-svg` (raw `<svg>`, `.svg` imports other than [catalog glyphs](#what-the-app-takes-from-the-design-system)), `icon-import` (non-allowed icon packages), `icon-fill` (non-`none` fill).

Missing-value rules, each with its own severity: `missing-gap` (flex/grid container with 2+ children and no gap, no `space-between` justify, no child margins), `missing-typography` (text element with no `font-size`/`font` from its own class/style, or from an ancestor in the same file when `inherit: "ancestors"`), `missing-motion` (button, `a[href]`, input, select, textarea, summary, `role=button` with no `transition`/`animation` using a motion token).

`platform`: a file names `caelos-design-system-catalog/components/<platform>` of the other platform, in an import, an export or a load.

An element that a page passes through a prop (`body={<button>}`, a list, a condition, `.map()`) is judged like every other element. Its parent is the component that has the prop, but it is not one of the children that `missing-gap` counts.

Exemptions: `data-ui-exempt="<reason>"` on the element (old `data-kit-exempt` accepted), and only for that element: not for its children or for the elements in its props, or `/* ui-exempt: <reason> */` / `// ui-exempt: <reason>` on the line or the line above. No reason, no exemption: it is reported as `exempt-reason`.

## What the app takes from the design system

The gate runs from a checkout of this repository, and reads two things from it so that using the design system is not reported as a violation. A copy of the gate without the files beside it allows neither.

- **Glyphs.** An import is not `icon-svg` when its specifier starts exactly with `caelos-design-system-catalog/glyphs/` and the rest, without its `?query`, names a file in `assets/icons/authored` (`…/glyphs/ColorPalette/default.svg?raw`). A relative path, a name with no file, a different letter case and a raw `<svg>` element still fail.
- **Token names.** When a CSS file the gate reads (scanned or in `classIndex`) has `@import "caelos-design-system-catalog/tokens.css"`, the names in `generated/tokens.css` count as defined. Only the `undefined` rule uses them: they add no token to the value rules, the nearest-token hints or the tier-0 list.

Limit: both are read from this checkout, not from the package version the app has installed. A name or glyph added here after the app's pinned version passes this gate although the app does not have it. A build fails on a missing glyph file; a missing token name needs a check in the app that reads the installed `tokens.css`.

## Known blind spots

- Static only. The page paint pass folds literal class expressions, no-substitution templates, literal concatenation, same-file literal constants, and string arguments to `clsx`/`cn`/`classnames`; it also reads application CSS, generated theme utilities, and page-imported CSS modules. For generated theme utilities it removes chained variant prefixes, a leading or trailing `!`, and a slash modifier before lookup. It recognises both `utility-(--token)` and `utility-(type:--token)` shorthand. Classes chosen from run-time data (`styles[variant]`, computed template substitutions, conditional/object combiners, or classes added by a library) remain invisible. The missing-value rules treat an unresolved class as declaring nothing (so they can over-report) and cannot see a gap set through a descendant selector (`.row > * + *`).
- `missing-gap` ignores wrapper components that render the flex container themselves and children inside a component you did not scan; it cannot see `grid-template` spacing tricks.
- `missing-typography` cannot see inheritance across files or from `body`/`:root`. `inherit: "ancestors"` follows only the same file's markup; `"none"` requires every text element to carry its own.
- `missing-motion` accepts any token-using `transition`/`animation` regardless of the property list, and cannot tell a control that should not animate.
- Styled objects are matched by key name, so a data object with a `color` or `padding` key reads as a style; TS union types and strings joined by `+` are skipped. JS expressions as a whole value (`padding: size`) are not judged.
- Tailwind normal value rules judge arbitrary values (`p-[13px]`, `p-(--x)`), not arbitrary scale utilities such as `p-4` or `text-sm`. Separately, the page paint pass judges statically visible generated theme utilities whose generated declaration reaches a catalog paint token; unrelated scale utilities still pass.
- CSS-in-JS template literals (`styled.div` and `css` tags) are not parsed. Svelte `style:prop=` directives and Vue `v-bind()` in CSS are not parsed. `@apply` is read as a Tailwind arbitrary value only.
- Nearest-token compares numbers, lengths (rem as 16px), durations and colours (RGB distance); it stays silent beyond a small distance and for dynamic `${…}` values.
- Outside the page paint pass, a local custom property that holds a literal (`--glow: 0.7`) is reported at its use site as "not a token" for the governed dimension, and judged at its definition only if `customProperties` maps it. In the page paint pass, an app custom property in a catalog path family is paint even when its value is literal, and any duplicate definition that aliases paint makes the property paint.
- JSX is read with a heuristic scanner, not a TypeScript parser: generics versus JSX is guessed, and JSX inside a template literal is not seen.

## Tier 0 list: what it can and cannot see

The JSON report's `namesNotReachingTier0` lists each used custom property that does not reach tier 0. A name reaches tier 0 only if every place that gives it a value does: every CSS rule in every scanned or token file, and every value set from script (`{"--x": v}`, `{["--x"]: v}`, `setProperty("--x", v)`, and `--x: v` inside a style string, a `<style>` block or a template). Each of those values must be a tier-0 literal or exactly `var(--other)` where `--other` reaches tier 0 by the same rule.

Every declaration is read three ways, and every reading is kept: with comments removed (as the other rules read the file), from the raw text with the value running on to the next `;`, `{` or `}`, and from the raw text with the value stopping before the first `*/`. Outside CSS a raw value also ends at a quote, `<`, `>` or the end of the line. No reading replaces another. A name reaches tier 0 only if every reading of it reaches tier 0 and each of the three readers read at least one declaration of it. A declaration in a DTCG token file is structured, not read from text, so it counts as read by every reader. Adding a reader can therefore only add names to the list, never remove one.

The raw readings include comments, so a comment the gate misreads does not hide a declaration, and a declaration inside a real comment counts: commenting out a raw value still lists its name, and a name declared only inside a comment is listed. A name can also be listed because of a reading that is not how a browser reads the value, and that is deliberate: `--x: var(--a)*/* note */2` is cut at the `*/` by one reader and runs on in another, and a name whose only declaration is `--x/**/: var(--a)` is seen only by the comment-free reader, so both names are listed.

The tier-0 literals themselves are read strictly: only from the configured tier-zero source, with its comments removed. A literal that appears only inside a comment there is not tier 0.

Not traced, so a raw value set this way is not listed:
- a name held in a variable or built at run time: `const k = "--x"; el.style.setProperty(k, "13px")`, `"--" + name`, `[name]: v`;
- a value continued on the next line: `"--x": "var(--a)"` followed by `.replace(…)` on a new line is read as `var(--a)` alone;
- a declaration written straight after a template substitution: `${mixin}--x: 13px`;
- an escaped name: `--x\-y: 13px` is not read as `--x-y`.

Listed because the gate cannot follow the value, even when the value would be fine. These err toward failing the job:
- a value set from script that is not a plain string: a variable, an expression, or a template with `${…}`;
- a comment inside or straight after a value (`--x: var(--a) /* note */;`, `"--x": "var(--a)" // note` as the last key), because the value read from the raw text is no longer exactly `var(--other)`;
- a quoted name followed by `:` outside a style object, which reads as a value it cannot follow: a ternary `c ? "--x" : "y"`, `case "--x":`, or a type member `"--x": string`;
- text that only mentions a declaration: a commented-out rule, or a string such as a message that says `--x: 13px`.

Known limit, older than this list and true of every gate rule: the uses this list starts from, and every other rule's findings, are read after comments are removed. The stripper treats a `//` or `/*` inside a quoted string, a template literal, a regular expression or an unquoted `url(...)` as text, and keeps the rest of the line when it is unsure. It can still misread ordinary source: a `/*` in markup text (`<p>src/*</p>`) is read as a comment that runs to the next `*/`, and telling a regular expression from a division is a guess. A use or a finding inside a span it misreads is missed.
