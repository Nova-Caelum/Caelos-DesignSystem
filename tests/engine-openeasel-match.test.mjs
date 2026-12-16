import test from "node:test"
import assert from "node:assert/strict"
import {match} from "../atelier-engine/lib/openeasel-match.mjs"

const place = {file: "sample", start: 10, end: 21, part: "marker", property: "color",
  raw: "color: #abc", value: "#abc", variant: ["quiet"], state: [], condition: [], occurrence: "a1"}
const metadata = {platform: "desktop", part: "marker", property: "color", variant: "quiet", state: []}
const sampleLeaf = (meta, value = "{base.ink}") => ({
  $type: "color", $value: value, $extensions: {"app.caelos": meta}
})
const base = {
  $extensions: {"app.caelos": {tier: "foundation"}}, $type: "color",
  ink: {$value: "#AABBCC", $extensions: {"app.caelos": {platform: "shared"}}}
}
const run = (catalog, places = [place], platform = "desktop", gaps = []) =>
  match({draft: {version: 1, inventory: [], places, gaps}, catalog: {base, ...catalog}, platform})
const only = (catalog, row = place, platform) => run(catalog, [row], platform).rows[0]

test("switching roles at identical values changes the sole candidate", () => {
  const catalog = {first: sampleLeaf(metadata), second: sampleLeaf({...metadata, part: "caption"})}
  const {rows} = run(catalog, [place, {...place, part: "caption"}])
  assert.deepEqual(rows.map(row => row.proposals.map(p => p.path)), [["first"], ["second"]])
})

test("evidence traces each link and retains the input and unresolved inventory", () => {
  const catalog = {owner: sampleLeaf(metadata, "{middle}"), middle: sampleLeaf({platform: "desktop"})}
  const report = run(catalog, [place], "desktop", [{occurrence: "missing"}])
  assert.equal(report.status, "blocked")
  assert.deepEqual(report.gaps, [{occurrence: "missing"}])
  const [row] = report.rows
  assert.equal(row.status, "review")
  for (const [k, v] of Object.entries(place)) assert.deepEqual(row[k], v)
  assert.equal(row.proposals[0].status, "uncertain")
  assert.deepEqual(row.proposals[0].chain.map(x => x.path), ["owner", "middle", "base.ink"])
  assert.equal(row.proposals[0].chain.at(-1).tier, "foundation")
  assert.equal(run(catalog).status, "review")
})

test("unknown or incompatible platforms never cross the chain", () => {
  for (const platform of ["mobile", undefined, "other"]) {
    assert.equal(only({owner: sampleLeaf({...metadata, platform})}).status, "unmatched")
    const catalog = {owner: sampleLeaf(metadata, "{link}"), link: sampleLeaf({platform})}
    assert.equal(only(catalog).issues.length, 1)
  }
  assert.throws(() => run({}, [], "shared"), TypeError)
  assert.equal(only({owner: sampleLeaf({...metadata, platform: "shared"})}, place, "mobile").status, "review")
  assert.equal(only({owner: sampleLeaf(metadata)}, place, "mobile").status, "unmatched")
})

test("matching values cannot excuse explicit context conflicts", () => {
  for (const field of [{state: "hover"}, {variant: "loud"}, {condition: ["wide"]},
    {property: "fill"}, {part: "caption"}]) {
    const row = only({marker: sampleLeaf({...metadata, ...field})})
    assert.deepEqual([row.proposals, row.alternatives], [[], []])
  }
  const meta = {...metadata, property: "background-color", state: "hover", condition: ["wide"]}
  const row = {...place, property: "backgroundColor", state: [":hover"], condition: ["wide"]}
  assert.equal(only({owner: sampleLeaf(meta)}, row).status, "review")
})

test("ties fail closed even if only one owner has the exact value", () => {
  for (const value of ["#abc", "#000"]) {
    const a = sampleLeaf(metadata)
    const z = sampleLeaf({...metadata, tier: "foundation"}, value)
    const row = only({z, a})
    assert.equal(row.status, "ambiguous")
    assert.deepEqual(row.proposals, [])
    assert.deepEqual(row.alternatives.map(x => x.path), ["a", "z"])
    assert.deepEqual(row, only({a, z}))
  }
})

test("missing declarations and lexical clues support alternatives only", () => {
  for (const key of ["part", "state", "property", "variant"]) {
    const row = only({marker: sampleLeaf({...metadata, [key]: undefined})})
    assert.equal(row.status, "unmatched")
    assert.ok(row.alternatives[0].missing.length)
  }
  const sparse = {platform: "desktop", description: "Idle marker foreground"}
  assert.equal(only({other: sampleLeaf(sparse)}).alternatives[0].path, "other")
  assert.deepEqual(only({other: sampleLeaf({platform: "desktop"})}).alternatives, [])
  assert.equal(only({owner: sampleLeaf(metadata, "#abc")}).status, "unmatched")
})

test("invalid references, cycles, type mismatches and retired links yield diagnostics", () => {
  for (const link of [sampleLeaf({platform: "desktop"}, "{owner}"), sampleLeaf({platform: "desktop"}, "{unknown}"),
    {...sampleLeaf({platform: "desktop"}), $type: "number"}, sampleLeaf({platform: "shared", lifecycle: "retired"})]) {
    const row = only({owner: sampleLeaf(metadata, "{link}"), link})
    assert.equal(row.status, "unmatched")
    assert.equal(row.issues.length, 1)
    assert.deepEqual(row.proposals, [])
  }
})

test("unmatched source occurrences and their exact raw strings survive serialization", () => {
  const places = [null, "marker", "caption"].map((part, i) =>
    ({...place, part, occurrence: String(i), raw: " color : #000 ", value: "#000"}))
  const report = JSON.parse(JSON.stringify(run({owner: sampleLeaf(metadata)}, places)))
  assert.equal(report.status, "blocked")
  assert.equal(report.gaps.length, places.length)
  assert.deepEqual(report.rows.map(x => x.raw), places.map(x => x.raw))
  assert.equal(report.rows[1].alternatives[0].sameValue, false)
  assert.equal(run({}, []).status, "blocked")
})

test("dimension literals require exact units and explicit roles", () => {
  const meta = {...metadata, property: "width", tier: "foundation", part: undefined, purpose: "marker"}
  const owner = {...sampleLeaf(meta, {value: 2, unit: "rem"}), $type: "dimension"}
  const row = {...place, property: "width", raw: "width: 2rem", value: "2rem"}
  assert.equal(only({owner}, row).status, "review")
  assert.equal(only({owner}, {...row, value: "2px"}).status, "unmatched")
})

test("evidence identifies the source of the role and the observed qualifiers", () => {
  const hint = {platform: "desktop", inventoryName: "soft marker"}
  const row = only({other: sampleLeaf(hint), exact: sampleLeaf(metadata)})
  assert.equal(row.proposals[0].basis.field, "part")
  assert.deepEqual(row.proposals[0].basis.state, [])
  assert.equal(row.alternatives[0].basis.field, "inventoryName")
  assert.equal(row.alternatives[0].basis.text, "soft marker")
  const purpose = {...place, purpose: "warning"}
  const first = sampleLeaf({...metadata, purpose: "warning"})
  const second = sampleLeaf({...metadata, purpose: "neutral"})
  assert.equal(only({first, second}, purpose).proposals[0].path, "first")
  assert.equal(only({first, second}).status, "ambiguous")
})

test("raw-only literals and exact sRGB are supported without guessing alpha or rounding", () => {
  const {value, ...source} = place
  const input = {...source, raw: "#ff00ff"}
  const color = {colorSpace: "srgb", components: [1, 0, 1]}
  const withColor = data => only({owner: sampleLeaf({...metadata, tier: "foundation"}, data)}, input)
  assert.equal(withColor(color).status, "review")
  assert.equal(withColor({...color, alpha: 0}).status, "unmatched")
  assert.equal(withColor({...color, hex: "#F0Ff"}).status, "review")
  assert.equal(withColor({...color, hex: "#000"}).status, "unmatched")
  assert.equal(withColor({...color, hex: "#ff00ff00"}).status, "unmatched")
  assert.equal(withColor({...color, components: [1, 0.0001, 1]}).status, "unmatched")
  assert.equal(withColor({...color, colorSpace: "display-p3"}).status, "unmatched")
})

test("numeric tier zero is retained and malformed metadata cannot authorize a proposal", () => {
  const numeric = {...base, $extensions: {"app.caelos": {tier: 0}}}
  const owner = sampleLeaf(metadata)
  const row = only({owner, base: numeric})
  assert.equal(row.proposals[0].chain.at(-1).tier, 0)
  for (const invalid of [{}, ["desktop", "mobile"], true, ["foundation"], ["color"]]) {
    for (const key of ["tier", "state", "platform", "property", "part", "variant", "status"]) {
      const bad = sampleLeaf({...metadata, tier: 0, [key]: invalid}, "#abc")
      assert.deepEqual(only({owner: bad}).proposals, [])
    }
    assert.deepEqual(only({owner: {...owner, $type: invalid}}).proposals, [])
    assert.deepEqual(only({owner}, {...place, condition: invalid}).proposals, [])
  }
})

// One platform rule (catalog-platform.mjs): a value takes the platform its nearest
// declaring entry states, and a value nothing declares is unknown, never compatible.
test("a value inherits its entry's platform, and an undeclared value is never compatible", () => {
  const {platform: _, ...unstated} = metadata
  const entry = (platform) => ({$extensions: {"app.caelos": platform ? {platform} : {}}, owner: sampleLeaf(unstated)})
  assert.deepEqual(only({group: entry("shared")}).proposals.map(p => p.path), ["group.owner"])
  assert.deepEqual(only({group: entry("desktop")}).proposals.map(p => p.path), ["group.owner"])
  assert.deepEqual(only({group: entry("desktop")}, place, "mobile").proposals, [])
  assert.deepEqual(only({group: entry(null)}).proposals, [])
  const middle = {owner: sampleLeaf(metadata, "{middle}"), middle: sampleLeaf({})}
  assert.match(only(middle).issues.map(i => i.reason).join(), /unknown or incompatible platform at middle/)
})
