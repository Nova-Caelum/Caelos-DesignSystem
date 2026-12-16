import {readFileSync} from 'node:fs'
import {captureDeclarations} from './openeasel-improve.mjs'
import {attributeScope,attributePrepared} from './openeasel-attribution.mjs'
import {ownershipIndex,variableIndex} from './openeasel-ownership.mjs'
import {validSurvey} from './openeasel-receipt.mjs'
import {hash} from "./openeasel-hash.mjs"
import {platformOf,serves} from "./catalog-platform.mjs"

// Only literal, typed values and whole-token aliases are supported. No substitutions.
const words = value => typeof value === "string"
  ? value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") || ""
  : ""
const includesPhrase = (text, phrase) => phrase && (" " + text + " ").includes(" " + phrase + " ")
const cssProperty = key => key.startsWith("--") ? key : key.replace(/[A-Z]/g, c => "-" + c.toLowerCase())

function indexCatalog(catalog, platform, mode) {
  const groups = new Map()
  const entries = new Map()
  function walk(node, path, type, tier, segments) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return
    const meta = node.$extensions?.["app.caelos"] ?? {}
    type = node.$type ?? type
    tier = meta.tier ?? tier
    if (Object.hasOwn(node, "$value")) {
      entries.set(path, {path, type, tier, meta, platform: platformOf(catalog, segments),
        description: node.$description, value: node.$value})
      return
    }
    if (node.$extensions?.['app.caelos']) groups.set(path,meta)
    for (const key of Object.keys(node).sort()) {
      if (key === "$root") walk(node[key], path, type, tier, [...segments, key])
      else if (!key.startsWith("$") && !key.includes(".")) {
        walk(node[key], path ? path + "." + key : key, type, tier, [...segments, key])
      }
    }
  }
  walk(catalog, "", undefined, undefined, [])
  return {entries, groups, discover:ownershipIndex(entries,groups,platform,mode,{resolve,scalar,plausibleType})}
}

// A compiled variable may sit between a declaration and the first catalog
// token. Record literal one-hop edges only. Even agreement is not ownership.
export function installedEdges(catalog,platform) {
  const {entries} = indexCatalog(catalog,platform,null)
  const names = variableIndex(entries)
  return ({name,value,file})=>{
    const paths = names.get(name) ?? []
    const direct = typeof value==='string' && /^var\(\s*(--[\w-]+)\s*\)$/.exec(value.trim())?.[1] || null
    const targets = names.get(direct) ?? []
    const entry = paths.length===1 && entries.get(paths[0])
    const expected = typeof entry?.value==='string' && /^\{([\w.-]+)\}$/.exec(entry.value)?.[1] || null
    const status = paths.length>1 || targets.length>1 ? 'collision' :
      !entry ? direct && targets.length ? 'external alias' : 'external definition' :
      !expected ? direct ? 'unexpected reference' : 'terminal' :
      !targets.length ? 'unverified reference' :
      targets[0]===expected ? 'same reference' : 'different reference'
    const issues = []
    for (const path of new Set([...paths,...targets])) {
      const {error} = resolve(entries.get(path),entries,platform)
      if (error) issues.push({path,error})
    }
    return {name,file,value,paths,direct,targets,expected,status,issues}
  }
}

export function installedFamilies(catalog,platform) {
  const {discover,groups} = indexCatalog(catalog,platform,null)
  return element=>discover({},'',element).hints.map(hint=>{
    const meta = groups.get(hint.component)
    return {...hint,platform:meta.platform ?? null,status:meta.status ?? null,lifecycle:meta.lifecycle ?? null}
  })
}

function resolve(entry, entries, platform) {
  const seen = new Set()
  const chain = []
  let error
  let current = entry
  while (current) {
    const {path, type, tier, meta, value} = current
    if (seen.has(path)) return {chain,error: "alias cycle at " + path}
    // A value serves the job only by its declared platform (catalog-platform.mjs).
    if (!serves(current.platform, platform)) error ??= "unknown or incompatible platform at " + path
    if (typeof type !== "string" || !type.trim() || type !== entry.type) error ??= "missing or inconsistent type at " + path
    if ([meta.lifecycle, meta.status].some(s => s != null &&
        (typeof s !== "string" || ["retired", "deprecated"].includes(words(s))))) {
      error ??= "inactive token at " + path
    }
    seen.add(path)
    chain.push({path, type, tier: tier ?? null, platform: current.platform, value})
    const alias = typeof value === "string" && /^\{([^{}]+)\}$/.exec(value)
    if (!alias) return {chain, value, tier, error}
    current = entries.get(alias[1])
    if (!current) return {chain,error: "missing reference " + alias[1]}
  }
}

function scalar(value, type) {
  if (type === "dimension" && Number.isFinite(value?.value) && ["px", "rem"].includes(value.unit)) {
    return String(value.value) + value.unit
  }
  if (type === "color" && value?.colorSpace === "srgb" && Array.isArray(value.components) &&
      value.components.length === 3) {
    const channels = [...value.components]
    if (value.alpha !== undefined && value.alpha !== 1) channels.push(value.alpha)
    if (!channels.every(c => Number.isFinite(c) && c >= 0 && c <= 1 && Number.isInteger(c * 255))) return null
    const computed = "#" + channels.map(c => (c * 255).toString(16).padStart(2, "0")).join("")
    if (value.hex !== undefined) {
      if (typeof value.hex !== "string" || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value.hex) ||
        scalar(value.hex, type).padEnd(9, "f") !== computed.padEnd(9, "f")) return null
    }
    return computed
  }
  if (typeof value === "number" && Number.isFinite(value) && type !== "color") return String(value)
  if (typeof value !== "string" || !value.trim() || /[{}]/.test(value)) return null
  const text = value.trim()
  if (type === "color" && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text)) {
    return (text.length <= 5 ? text.replace(/[0-9a-f]/gi, c => c + c) : text).toLowerCase()
  }
  return text
}

function sameQualifier(a, b, key) {
  const list = x => Array.isArray(x) ? x : [x]
  const left = list(a)
  const right = list(b)
  return left.length === right.length && left.every((item, i) => {
    if (typeof item !== "string" || !item || typeof right[i] !== "string") return false
    if (key === "state") return item.replace(/^:/, "") === right[i].replace(/^:/, "")
    return item === right[i]
  })
}

// A type narrows a search for alternatives. It never establishes a property match.
function plausibleType(property, type) {
  if (/^(?:color|background-color|.*-color|fill|stroke)$/.test(property)) return type === "color"
  if (/^(?:(?:min-|max-)?(?:width|height)|gap|font-size|padding.*|margin.*|.*-radius)$/.test(property)) {
    return type === "dimension"
  }
  if (property === "opacity") return type === "number"
  return true
}

function evidence(place, entry, role, part, property) {
  const {path, meta, type, description} = entry
  if (!plausibleType(property, type)) return
  if (meta.property != null && (typeof meta.property !== "string" || cssProperty(meta.property) !== property)) return
  if (meta.part != null && (!part || words(meta.part) !== part)) return
  if (place.purpose != null && meta.purpose != null && words(meta.purpose) !== role) return
  const declared = words(meta.purpose) === role ? "purpose"
    : meta.part != null && place.purpose == null ? "part" : null
  const hints = {path, inventoryName: meta.inventoryName, purpose: meta.purpose,
    $description: description, description: meta.description}
  const field = declared ?? Object.keys(hints).find(key => includesPhrase(words(hints[key]), role))
  if (!field) return
  const missing = []
  if (!declared) missing.push("explicit role")
  if (meta.property == null) missing.push("property")
  for (const key of ["state", "variant", "condition"]) {
    const actual = place[key] ?? []
    if (typeof actual !== "string" && !Array.isArray(actual)) return
    if (meta[key] == null) {
      if (key === "state" || actual.length) missing.push(key)
    } else if (!sameQualifier(actual, meta[key], key)) return
  }
  return {missing, basis: {field, text: declared ? meta[field] : hints[field],
    property: meta.property ?? null, state: meta.state ?? null,
    variant: meta.variant ?? null, condition: meta.condition ?? null}}
}

function matchPlace(place, {entries,discover}, platform, element) {
  const property = typeof place.property === 'string' ? cssProperty(place.property) : ''
  const discovery = discover(place,property,element)
  const candidates = []
  const issues = []
  const result = (status, reason, proposal) => ({
    ...place, discovery, status, reason, proposals: proposal ? [proposal] : [],
    alternatives: candidates.filter(item => item !== proposal), issues
  })
  const role = words(place.purpose ?? place.part)
  if (!role || typeof place.property !== "string" || !place.property.trim() ||
      place.state == null || (place.platform != null && !serves(place.platform, platform))) {
    return result("unmatched", "Missing role, property or state, or incompatible place platform.")
  }

  const part = words(place.part)
  const source = Object.hasOwn(place, "value") ? place.value : place.raw
  for (const entry of entries.values()) {
    const {path, type, meta} = entry
    if (!serves(entry.platform, platform)) continue
    const context = evidence(place, entry, role, part, property)
    if (!context) continue
    const resolved = resolve(entry, entries, platform)
    if (resolved.error) {
      issues.push({path, reason: resolved.error})
      continue
    }
    const {missing, basis} = context
    if (resolved.tier !== 0 && words(resolved.tier) !== "foundation") missing.push("foundation tier")
    const value = scalar(resolved.value, type)
    const exactRole = discovery.direct === path && !place.dynamic && !discovery.references[0].error
    const sameValue = value !== null && (exactRole || scalar(source, type) === value)
    const rationale = [
      (missing.includes("explicit role") ? "Possible role " : "Declared role ") + role + " from " + basis.field,
      (meta.property ? "Declared property" : "Unconfirmed property") + " " + property,
      "Chain compatible with " + platform,
      value === null ? "Unsupported value" : exactRole ? "Exact role reference" : sameValue ? "Equal value" : "Different value"
    ]
    candidates.push({path, status: "uncertain", basis, missing, sameValue, rationale, chain: resolved.chain})
  }
  const qualified = candidates.filter(a => !a.missing.length)
  if (qualified.length > 1) return result("ambiguous", "Multiple qualified owners. Value cannot decide ownership.")
  if (qualified[0]?.sameValue && !issues.length) {
    return result("review", "One supported candidate. Review required.", qualified[0])
  }
  return result("unmatched", issues.length ? "Invalid catalog dependencies." :
    candidates.length ? "Incomplete context or unequal value." : "No compatible owner.")
}

// Pins are supplied by the custodian, outside the draft. They establish
// continuity, never approval. Legacy static drafts carry no survey receipt.
export function match(input) {
  const {draft, catalog, platform, draftPin, catalogPin} = input
  const measured = ['kind','requestPin','renderer','samples','recipe'].some(k => Object.hasOwn(draft,k)) ||
    draft.places.some(p => Object.hasOwn(p,'frames') || Object.hasOwn(p,'coverage'))
  if (measured) {
    if (!validSurvey(draft,platform) || !catalog || typeof catalog !== 'object' || Array.isArray(catalog) ||
        draftPin !== hash(draft) || catalogPin !== hash(catalog) ||
        Object.keys(input).some(k => !['draft','catalog','platform','draftPin','catalogPin'].includes(k))) {
      throw Error('invalid survey or stale exchange pins')
    }
  } else if ((draftPin !== undefined && draftPin !== hash(draft)) ||
             (catalogPin !== undefined && catalogPin !== hash(catalog))) {
    throw Error('stale static exchange pins')
  }
  if (!["desktop", "mobile"].includes(platform)) throw new TypeError("Expected desktop or mobile")
  const index = indexCatalog(catalog,platform,draft.renderer?.colorScheme)
  const rows = draft.places.map(place => matchPlace(place, index, platform))
  const gaps = [...(draft.gaps ?? [])]
  for (const row of rows) {
    if (row.status !== "review") gaps.push({occurrence: row.occurrence, status: row.status, reason: row.reason})
  }
  return {version: draft.version, platform, ...(measured ? {draftPin,catalogPin} : {inventory:draft.inventory}), rows, gaps,
    status: gaps.length || !rows.length ? "blocked" : "review"}
}

// Diagnostics only. A live part can narrow the candidates, but cannot
// establish the winning rule, the component owner or a generation binding.
export function inspectMountedRoles(observation, catalog) {
  const {kind,platform,declarations,elements,rows} = observation
  if (kind !== 'matched-rules' || !['desktop','mobile'].includes(platform))
    throw Error('expected mounted observation')
  const dark = observation.renderer?.dark
  const index = indexCatalog(catalog,platform,typeof dark === 'boolean' ? (dark ? 'dark' : 'light') : null)
  const byId = new Map(declarations.map(p => [p.occurrence,p]))
  const results = rows.map(({ordinal,occurrence}) => {
    const p = byId.get(occurrence)
    const element = elements[ordinal]
    if (!p || !element) throw Error('unknown mounted occurrence')
    const place = {...p, part:element.part || p.part}
    const {status,proposals,reason,issues,discovery} = matchPlace(place,index,platform,element)
    return {ordinal,occurrence,status,reason,issues,discovery,candidates:proposals.map(p => p.path)}
  })
  return {status:'diagnostic',sample:observation.sample,platform,catalogPin:hash(catalog),results}
}

// Match only the sealed extraction with an independently pinned catalog.
// A successful transfer is still diagnostic, without any ownership approval.
export function matchProject(input) {
  const {draft,catalog,draftPin,catalogPin} = input
  if (draft?.kind!=='project-observations' || !catalog || typeof catalog!=='object' ||
      Array.isArray(catalog) || draftPin!==hash(draft) || catalogPin!==hash(catalog) ||
      Object.keys(input).some(k=>!['draft','catalog','draftPin','catalogPin'].includes(k)) ||
      Object.keys(draft).some(k=>!['kind','replay','sites','scopes'].includes(k)))
    throw Error('invalid project exchange')
  const {replay,sites,scopes} = draft
  if (replay.status!=='diagnostic' || !Array.isArray(sites) ||
      !/^[a-f0-9]{64}$/.test(replay.closurePin) ||
      Object.keys(replay).some(k=>!['status','revision','platform','pins','scopePin','views','closurePin'].includes(k)) ||
      !scopes.length || scopes.length!==replay.views.length ||
      scopes.some(({frame,facts,scopePin,observation},i)=>scopePin!==replay.scopePin ||
        observation!==hash({frame,facts,scopePin}) ||
        frame.platform!==replay.platform || frame.revision!==replay.revision ||
        frame.sample!==replay.views[i].sample || observation!==replay.views[i].observation))
    throw Error('incomplete project exchange')
  const reports = scopes.map(scope=>
    attributePrepared(scope,sites,inspectMountedRoles(scope.frame,catalog)))
  return {status:'diagnostic',draftPin,catalogPin,reports}
}

// Installed declarations can belong to a local host even when the child is a
// shared control. This API cannot produce a review or an integration receipt.
export function inspectScopedRoles({folder, scopes, source, catalog}) {
  if (scopes.some(s=>s.scopePin!==scopes[0].scopePin || s.frame.revision!==scopes[0].frame.revision ||
      s.frame.platform!==scopes[0].frame.platform)) throw Error('mixed installed scopes')
  const version = hash(['match','attribution','scope','ownership','mounted','improve',
    'closure','draft','inventory','interactions','paths'].map(name=>
    hash(readFileSync(new URL('./openeasel-'+name+'.mjs',import.meta.url),'utf8'))))
  const reports = scopes.map(scope=>attributeScope(scope,source,inspectMountedRoles(scope.frame,catalog)))
  const batch = {version,reports,pin:hash({version,reports})}
  captureDeclarations(folder,batch)
  return batch
}
