import {projectedSites} from './openeasel-inventory.mjs'
import {createRequire} from 'node:module'
import {extract,runtimeFiles} from './openeasel-closure.mjs'
import {hash} from './openeasel-hash.mjs'

const ts = createRequire(import.meta.url)('typescript')

// Join each verified module export to the JSX attribute that consumed it,
// including references lifted through const bindings in child modules.
// Exclude overwritten props, opaque spreads and type-only import paths.
export function useSites(input,runtime) {
  const {inventory} = extract(input)
  const live = runtimeFiles({entries:[input.entry],inventory}), refs = new Map(), sites = []
  const projected = runtime && !inventory.gaps.some(g=>g.reason==='unresolved import') ?
    projectedSites(input,runtime.files) : new Map()
  for (const item of inventory.occurrences) {
    if (!item.moduleRef?.target || !item.via.length ||
        (item.id!==item.winner && !(item.winner===null && projected.has(item.via[0])))) continue
    const id = item.via[0]
    if (!refs.has(id)) refs.set(id,[])
    refs.get(id).push(item)
  }
  function visit(node,component,action=null) {
    if (ts.isFunctionDeclaration(node)) component = node.name?.text
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.openingElement??node
      const attrs = new Map(tag.attributes.properties.filter(ts.isJsxAttribute).map(a=>[a.name.text,a.initializer]))
      const click = attrs.get('onClick')?.expression
      if (tag.tagName.getText()==='button') {
        const handler = click && ts.isArrowFunction(click) && ts.isCallExpression(click.body)
          ? click.body.expression : click
        action = {name:handler && ts.isIdentifier(handler) ? handler.text : null,label:attrs.has('aria-label')}
      }
      const file = node.getSourceFile().fileName
      for (const attr of tag.attributes.properties) {
        if (!component || !ts.isJsxAttribute(attr) || attr.name.text!=='className') continue
        for (const {moduleRef:ref,start} of refs.get(file+':'+attr.getStart()+':'+attr.end)??[]) {
          sites.push({file:ref.target,key:ref.key,component,action,source:file,
            projection:projected.get(file+':'+attr.getStart()+':'+attr.end),
            tag:tag.tagName.getText(),offset:start,part:attrs.get('data-part')?.text})
        }
      }
    }
    ts.forEachChild(node,child=>visit(child,component,action))
  }
  for (const file of live) if (/\.[jt]sx?$/.test(file)) {
    visit(ts.createSourceFile(file,input.files[file],ts.ScriptTarget.Latest,true))
  }
  return sites
}

const roles = new Map()
for (const [role,properties] of Object.entries({
  placement:'position inset',stacking:'z-index',flow:'display flex-direction',
  alignment:'align-items justify-content place-items',allocation:'flex flex-grow flex-shrink flex-basis',
  extent:'width height',minimum:'min-width min-height',separation:'gap margin margin-top',
  inset:'padding padding-top',clipping:'overflow',scrolling:'overflow-y overscroll-behavior',
  shape:'border-radius',surface:'background background-color',shadow:'box-shadow',
  divider:'border-bottom',foreground:'color',family:'font-family','text-size':'font-size',
  leading:'line-height',tracking:'letter-spacing',weight:'font-weight',truncation:'text-overflow -webkit-line-clamp line-clamp',
  orientation:'-webkit-box-orient',wrapping:'white-space overflow-wrap','text-alignment':'text-align',gesture:'touch-action',selection:'user-select',
  motion:'animation transition',stroke:'stroke-width'
})) for (const key of properties.split(' ')) roles.set(key,role)

function targetOf(element,{anchors,context,structure}) {
  if (element.part) return element.part
  if (element.role) return element.role
  if (!context) {
    if (structure?.namedHeading) return 'title'
    if (structure?.titleContainer) return 'text-group'
    if (structure?.buttonContainer) return 'action-group'
    if (structure?.decorativeIcon) return anchors[1]?.part
    return
  }
  if (context.direct) return 'button'
  if (element.tag==='svg') return anchors[1].part || (context.leading ? 'leading-icon' : null)
  if (context.title && element.tag==='strong') return 'title'
  if (context.title && element.tag==='span') return 'secondary'
  if (context.containsTitle) return 'text-group'
}

// A unique module-local definition can have a typed consumer in another
// view. This is a source use only. It says nothing about that view mounting.
function sourceUses(p,declarations) {
  if (!p.property.startsWith('--'))
    return []
  return declarations.filter(d=>d.file===p.file && !d.dynamic &&
    [...d.value.matchAll(/\bvar\(\s*(--[\w-]+)\s*\)/g)].some(m=>m[1]===p.property))
}

function purpose(p,uses) {
  if (p.property==='outline' && p.value==='none' && p.state.length===1 &&
      p.state[0]===':focus-visible') return 'focus-outline-suppression'
  if (!p.property.startsWith('--')) return roles.get(p.property)
  if (!uses?.size) return
  if ([...uses].every(k=>k==='width'||k==='height')) return 'extent-token'
  if ([...uses].every(k=>k==='box-shadow')) return 'shadow-token'
  if ([...uses].every(k=>/^border(?:-(?:top|right|bottom|left))?$/.test(k))) return 'divider-token'
  if ([...uses].every(k=>['animation','transition'].includes(k))) {
    if (/duration/.test(p.value)) return 'duration-token'
    if (/easing/.test(p.value)) return 'easing-token'
  }
}

// This describes the installed author, including overrides of a kit control.
// Keep catalog eligibility on a separate channel, even for identical values.
export function attributeScope(scope,source,diagnostic) {
  if (hash(source)!==scope.frame.pins.source) throw Error('stale scope evidence')
  return attributePrepared(scope,useSites(source,scope.frame.runtime),diagnostic)
}

// Source-free half. The caller verifies the custody pin over sites and scopes.
export function attributePrepared(scope,sites,diagnostic) {
  const {frame,facts,scopePin} = scope
  if (scope.observation!==hash({frame,facts,scopePin}) ||
      facts.length!==frame.rows.length ||
      diagnostic.sample!==frame.sample || diagnostic.platform!==frame.platform)
    throw Error('stale scope evidence')
  const index = new Map(frame.declarations.map(p=>[p.occurrence,p]))
  const dependencies = new Map()
  for (const [i,fact] of facts.entries()) {
    const p = index.get(frame.rows[i].occurrence)
    for (const {name} of fact?.aliases??[]) {
      if (!dependencies.has(name)) dependencies.set(name,new Set())
      dependencies.get(name).add(p.property)
    }
  }
  const results = frame.rows.map(({ordinal,occurrence},i)=>{
    const fact = facts[i], p = index.get(occurrence), el = frame.elements[ordinal]
    const catalog = diagnostic.results[i]
    const row = {sample:frame.sample,ordinal,occurrence,catalog}
    const gap = reason=>({...row,reason,assignment:null,evidence:fact})
    if (!fact?.visible || !el.visible || !fact.slots.length || fact.slots.some(s=>!s.file))
      return gap('cascade')
    if (!fact.aliases) return gap('alias')
    const {context,anchors,slots,aliases} = fact
    const matches = sites.filter(s=>s.file===p.file && fact.bindings.some(({key,depth})=>
      key===s.key && (!s.part || anchors[depth].part===s.part) &&
      (anchors[depth].tag===s.tag || /^[A-Z]/.test(s.tag))) &&
      (context ? s.action?.label===context.label : !s.action))
    if (!matches.length || (p.property.startsWith('--') &&
        frame.declarations.filter(d=>d.property===p.property).length!==1)) return gap('binding')
    if (new Set(matches.map(s=>JSON.stringify([s.source,s.component,s.action?.name]))).size!==1)
      return gap('ambiguous')
    const {component,action} = matches[0]
    const target = targetOf(el,fact)
    const consumers = sourceUses(p,frame.declarations)
    const uses = new Set(dependencies.get(p.property))
    for (const consumer of consumers) uses.add(consumer.property)
    const role = purpose(p,uses)
    if (!target || !role) return gap('purpose')
    const kits = context?.classes.filter(k=>k.startsWith('kit-button--'))??[]
    const recipes = context && diagnostic.results.find(r=>r.ordinal===context.button)?.discovery.hints
    if (context && (recipes?.length!==1 || recipes[0].variants.length!==1 ||
        kits[0]!==recipes[0].name+'--'+recipes[0].variants[0] || !action?.name
        || !context.classes.includes('kit-button') || kits.length!==1 ||
        context.disabled)) return gap('control')
    const states = fact.states
    if (states) {
      // Only accept direct state selectors of one verified module class.
      // Descendants, negation and mixed selectors require branch evidence.
      const arms = p.selectors.join(',').split(',').map(arm=>
        /^\.([\w-]+)(:hover|:active|:focus|:focus-visible)$/.exec(arm.trim()))
      if (!Array.isArray(states) || !states.length || arms.length!==p.state.length ||
          arms.some((a,i)=>!a || a[1]!==arms[0][1] || a[2]!==p.state[i]) ||
          !fact.bindings.some(b=>!b.depth && b.key===arms[0][1]) ||
          states.some(s=>!p.state.includes(s)) || new Set(states).size!==states.length)
        return gap('state')
    }
    const current = p.state.includes('[aria-current="true"]')
    if ((current && (!context?.current || p.condition.length)) || p.condition.length>1 ||
        !states && p.state.some(s=>s!=='[aria-current="true"]' && s!==':not')) return gap('state')
    const wins = slots.filter(s=>s.wins).length
    const cascade = wins===slots.length ? 'wins' : wins ? 'partial' : 'shadowed'
    const assignment = {component,owner:p.file,platform:frame.platform,mode:frame.renderer.dark?'dark':'light',
      target,role,property:p.property,action:action?.name??null,current:context?.current??false,
      kit:kits[0]??null,condition:current?'current':p.condition[0]?.replace(/^@media\s+/,'')??'default',
      ...(states && {states}),cascade,aliases:aliases.map(({name,file,value})=>({name,file,value}))}
    return {...row,assignment,consumers:consumers.map(d=>d.occurrence),recipeHint:recipes?.[0]??null,
      sites:matches.map(s=>s.offset),siteFile:matches[0].source,slots,aliases,
      ...(matches[0].projection && {projection:matches[0].projection})}
  })
  return {status:'diagnostic',observation:scope.observation,revision:frame.revision,scopePin,catalogPin:diagnostic.catalogPin,results}
}
