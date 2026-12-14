import {tokenName} from './openeasel-lint.mjs'
import {rawSelector} from './openeasel-states.mjs'

const pairs = obj => obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.entries(obj) : []
const alias = value => typeof value === 'string' && /^\{([\w.-]+)\}$/.exec(value)?.[1]
const fields = new Map(Object.entries({
  foreground:'color', ink:'color', fill:'background-color', radius:'border-radius',
  minimumHeight:'min-height', family:'font-family', font:'font-family', size:'font-size',
  weight:'font-weight', tracking:'letter-spacing', 'type-size':'font-size', 'type-line':'line-height',
  'type-family':'font-family', 'type-weight':'font-weight', 'pad-x':'padding-inline', 'pad-y':'padding-block'
}))
function add(map, key, item) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(item)
}

// Follow only declared recipe edges. Notes, inventory names and madeOf lists
// cannot say which part uses a token. Keep the host distinct from its child.
function recipeRoles(groups, entries) {
  const roles = []
  const parents = new Map()
  const names = new Map()
  for (const {path,meta} of entries.values()) {
    if (meta.figmaName) add(names,meta.figmaName,path)
  }
  const pressVariants = new Map()
  for (const [path,meta] of groups) {
    const match = /^(.+)\.press\.(\w+)$/.exec(path)
    if (match && meta.held) add(pressVariants,match[1],match[2])
  }
  for (const [component,meta] of groups) {
    const shared = groups.get(component.split('.')[0])?.sharedConstruction
    function role(slot,part,field,ref,scope={}) {
      if (typeof ref !== 'string') return
      const token = alias(ref) || ref
      const property = fields.get(field) ?? field.replace(/[A-Z]/g,c => '-'+c.toLowerCase())
      roles.push({component,slot,part,property,token,...scope})
    }
    function contents(node,slot,variant) {
      if (typeof node?.variant === 'string') variant = node.variant
      if (typeof node?.owner === 'string') {
        add(parents,node.owner,{host:component,slot,variant:variant??null,layout:node.layout??null,...(node.press ? {press:node.press} : {})})
      }
      for (const [field,v] of pairs(node)) {
        const path = slot+'.'+field
        if (typeof v === 'object') contents(v,path,variant)
        else if (alias(v) || entries.has(v)) role(path,slot.split('.').at(-1),field,v,variant ? {variant} : {})
      }
    }
    contents(meta.contents,'contents')
    contents(meta.composition,'composition')
    for (const [part,slots] of pairs(meta.slotRoles)) {
      for (const [field,key] of pairs(slots)) {
        const refs = names.get(key)?.filter(path => path.startsWith(component+'.')) ?? []
        for (const ref of refs) role('slotRoles.'+part+'.'+field,part,field,ref)
      }
    }
    for (const [variant,states] of pairs(meta.statePaints)) {
      const stateMap = typeof states === 'string' ? [[variant,states]] : pairs(states)
      for (const [state,paint] of stateMap) {
        const scope = {state,paint,...(typeof states === 'string' ? {} : {variant})}
        const slot = 'statePaints.'+(scope.variant ? variant+'.' : '')+state
        for (const [field,ref] of pairs(shared?.paints?.[paint])) {
          if (alias(ref)) role(slot+'.'+field,'root',field,ref,scope)
        }
      }
    }
    // Press variants are selected by the host context, independently of
    // the default text paint. Runtime names are hints, never palette aliases.
    for (const press of pressVariants.get(component) ?? []) {
      const spec = groups.get(component+'.press.'+press)
      const held = spec?.held
      if (!held) continue
      const scope = {state:'pressed',variant:spec.variant,press}
      role('press.'+press+'.foreground','root','foreground',held.ink ?? held.foreground,
        {...scope,runtime:[held.foreground,held.source]})
      role('press.'+press+'.glowOpacity','before','opacity',held.glowOpacity,{...scope,runtime:[held.glow]})
    }
    for (const [field,choice] of pairs(meta.construction)) {
      if (typeof choice !== 'string') continue
      const [group,key,extra] = choice.split('/')
      if (!key || extra !== undefined) continue
      const ref = shared?.parameters?.[group]?.[key]
      if (alias(ref)) role('construction.'+field,'root',field,ref)
    }
    for (const [layout,choice] of pairs(meta)) {
      if (!layout.endsWith('Layout')) continue
      for (const [field,ref] of pairs(choice?.geometry)) {
        if (alias(ref)) role(layout+'.geometry.'+field,'root',field,ref,{layout,variant:choice.variant})
      }
    }
  }
  return {roles,parents}
}

export function variableIndex(entries) {
  const variables = new Map()
  for (const path of entries.keys()) add(variables,tokenName(path.split('.')),path)
  return variables
}

// This index is diagnostic. It never substitutes a sibling with the same
// resolved value and never promotes a recipe hint to a generation binding.
export function ownershipIndex(entries, groups, platform, mode, {resolve,scalar,plausibleType}) {
  const variables = variableIndex(entries)
  const {roles,parents} = recipeRoles(groups,entries)
  const byToken = new Map(), byPart = new Map(), byClass = new Map()
  const kit = new Map()
  for (const [component,meta] of groups) {
    if (typeof meta.kind === 'string' && meta.statePaints) add(kit,'kit-'+meta.kind,component)
  }
  const cache = new Map()
  function trace(path) {
    if (!cache.has(path)) {
      const entry = entries.get(path)
      const result = entry ? resolve(entry,entries,platform) : {error:'missing reference '+path}
      cache.set(path,result)
    }
    return cache.get(path)
  }
  for (const role of roles) {
    const result = trace(role.token)
    for (const link of result.chain ?? []) add(byToken,link.path,role)
    for (const name of role.runtime ?? []) add(byToken,name,role)
    add(byPart,role.part,role)
    const selector = groups.get(role.component).implementation?.selector
    if (selector) add(byClass,selector,role)
    add(byClass,'.caelos-'+tokenName(role.component.split('.')).slice(2),role)
  }
  function reference(name) {
    const paths = name.startsWith('--') ? variables.get(name) ?? [] : [name]
    if (paths.length !== 1) return {name,paths,error:paths.length ? 'name collision' : 'unmapped variable'}
    const {chain,error} = trace(paths[0])
    return {name,paths,chain:chain?.map(link => link.path) ?? [],...(error && {error})}
  }
  // App-kit classes identify an implementation family. Older kit snapshots
  // can differ from the current catalog, even when the variant name survives.
  function kitHints(classes) {
    const hints = []
    for (const name of classes) {
      for (const component of kit.get(name) ?? []) {
        const variants = Object.keys(groups.get(component).statePaints)
          .filter(key => classes.has(name+'--'+key))
        hints.push({component,name,variants})
      }
    }
    return hints
  }
  return (place,property,element) => {
    const value = Object.hasOwn(place,'value') ? place.value : place.raw
    const text = typeof value === 'string' ? value.trim() : ''
    const path = alias(text)
    const names = path ? [path] : [...new Set([...text.matchAll(/\bvar\(\s*(--[\w-]+)\s*(?=[,)])/g)].map(m=>m[1]))]
    const references = names.map(reference)
    const whole = path || /^var\(\s*--[\w-]+\s*\)$/.test(text)
    const direct = whole && references[0]?.paths.length === 1 ? references[0].paths[0] : null
    const selector = place.selectors?.length === 1 ? place.selectors[0] : ''
    const root = /^(\.(?:caelos-|nc-)[\w-]+)(?:\[data-variant="([\w-]+)"\]\[data-state="([\w-]+)"\])?(?: \[data-part="([\w-]+)"\])?$/.exec(selector)
    const part = root && (!place.part || place.part === selector) ? root[4] ?? 'root' : place.part
    const state = root?.[3] ?? rawSelector(place)?.state
    const scoped = root ? byClass.get(root[1]) : byPart.get(part)
    const candidates = new Set(scoped?.filter(role =>
      (!root || !role.variant || role.variant === root[2]) && (!role.state || role.state === state)))
    const hints = kitHints(new Set(element?.classes?.split(/\s+/)))
    for (const hint of hints) {
      for (const role of byPart.get('root') ?? []) {
        if (role.component === hint.component && (!role.variant || hint.variants.includes(role.variant)) &&
            (!role.state || role.state === state)) candidates.add(role)
      }
    }
    for (const ref of references) {
      for (const role of byToken.get(ref.name) ?? []) candidates.add(role)
      if (ref.paths.length === 1) for (const role of byToken.get(ref.paths[0]) ?? []) candidates.add(role)
    }
    const matches = []
    for (const role of candidates) {
      if (role.property !== property && !(property === 'background' && role.property === 'background-color')) continue
      const meta = groups.get(role.component)
      const result = trace(role.token)
      const missing = []
      const type = entries.get(role.token)?.type
      if (!plausibleType(role.property,type)) missing.push('compatible type')
      if (result.chain?.some(link => {
        const meta = entries.get(link.path).meta
        return meta.status !== 'canon' || meta.lifecycle !== 'promoted'
      })) missing.push('approved dependencies')
      if (!root || !scoped?.includes(role)) missing.push('component')
      if (root && root[4] && root[4] !== part) missing.push('selector part')
      if (part !== role.part) missing.push('part')
      if (role.state && state !== role.state) missing.push('state')
      if (role.variant && root?.[2] !== role.variant) missing.push('variant')
      if (place.condition?.length) missing.push('condition')
      if (meta.platform !== platform && meta.platform !== 'shared') missing.push('component platform')
      if (place.platform != null && ![platform,'shared'].includes(place.platform)) missing.push('source platform')
      if (meta.modes != null && (!Array.isArray(meta.modes) || !meta.modes.includes(mode))) missing.push('mode')
      if (meta.status !== 'canon' || meta.lifecycle !== 'promoted') missing.push('active recipe')
      if (role.press) {
        // Seeing the same ink doesn't prove the installed activation context.
        missing.push('press context')
        const spec = groups.get(role.component+'.press.'+role.press)
        if (![platform,'shared'].includes(spec.platform)) missing.push('press platform')
        if (!spec.modes?.includes(mode)) missing.push('press mode')
        if (spec.lifecycle !== 'promoted' || spec.status !== 'canon') missing.push('approved press')
      }
      if (role.layout) {
        missing.push('layout')
        if (![platform,'shared'].includes(meta[role.layout].platform)) missing.push('layout platform')
      }
      if (result.error) missing.push(result.error)
      else if (![0,'foundation'].includes(result.tier)) missing.push('foundation tier')
      const literal = scalar(result.value,type)
      if (literal === null) missing.push('supported value')
      const basis = direct === role.token ? 'reference' :
        direct && result.chain?.some(link => link.path === direct) ? 'dependency' :
        references.length ? 'other expression' :
        literal !== null && literal === scalar(value,type) ? 'equal literal' : 'context'
      if (basis !== 'reference' || place.dynamic) missing.push('exact role reference')
      const hosts = (parents.get(role.component) ?? []).filter(p =>
        (!role.variant || !p.variant || p.variant === role.variant) && (!role.layout || p.layout === role.layout) &&
        (role.state !== 'pressed' || p.press === role.press))
      matches.push({...role,basis,hosts,missing,chain:result.chain?.map(link=>link.path) ?? []})
    }
    const supported = matches.filter(r => !r.missing.length)
    const status = supported.length > 1 ? 'ambiguous' : supported.length ? 'candidate' :
      matches.length ? 'incomplete' : 'unmapped'
    return {status,direct,references,hints,roles:matches}
  }
}
