import {hash} from './openeasel-hash.mjs'
import {observeMounted} from './openeasel-mounted.mjs'

// Trusted, isolated fixture only. Bind the module exports and ordered installed
// sheets to this build. Never feed the result into a Survey receipt.
export async function observeScope(page, request, {styles, modules, platform, revision}) {
  if (request.platform !== platform || request.revision !== revision || !revision ||
      !['mobile','desktop'].includes(platform)) throw Error('scope revision or platform mismatch')
  const frame = await observeMounted(page,request)
  const used = new Set(frame.rows.map(r=>r.occurrence))
  const places = frame.declarations.filter(p=>used.has(p.occurrence))
  const {facts,controls,presence} = await page.evaluate(trace, {root:frame.root,sheet:frame.sheet,
    styles,modules,places,declarations:frame.declarations,rows:frame.rows,css:request.css})
  frame.controls = controls
  frame.presence = presence
  const incomplete = new Set([...frame.external,...frame.gaps.filter(g=>g.ordinal!=null &&
    g.reason!=='browser rejected declaration')].map(g=>g.ordinal))
  for (const [i,row] of frame.rows.entries()) if (!facts[i]) incomplete.add(row.ordinal)
  for (const [i,row] of frame.rows.entries()) if (incomplete.has(row.ordinal)) facts[i]=null
  const scopePin = hash({styles,modules,platform,revision})
  return {frame,facts,scopePin,observation:hash({frame,facts,scopePin})}
}

// Mirror author priority, specificity, inheritance and source order beside
// each declaration. Non-inheriting witnesses distinguish the definition site
// from the use site. Follow nested var() there, not on the consuming node.
function trace({root,sheet,styles,modules,places,declarations,rows,css}) {
  const base = document.querySelector(root)
  const nodes = [base,...base.querySelectorAll('*')]
  const sheets = [...document.styleSheets]
  const bound = document.querySelector(sheet)
  if (sheets.length!==2 || sheets.some(s=>s.disabled || s.media.length) || document.adoptedStyleSheets.length ||
      sheets[1].ownerNode!==bound || bound.textContent!==css ||
      sheets[0].ownerNode.textContent!==styles.map(s=>s.text).join('') ||
      document.querySelector('[style]') || document.querySelector('link[rel=stylesheet]'))
    throw Error('expected exact isolated author sheets')
  const rules = []
  const registrations = new Set()
  function visit(list,file,media=[],parent) {
    for (const rule of list) {
      if (rule instanceof CSSMediaRule) visit(rule.cssRules,file,[...media,rule.conditionText],parent)
      else if (file && (rule instanceof CSSSupportsRule || rule instanceof CSSLayerBlockRule))
        visit(rule.cssRules,file,media,parent)
      else if (file && rule instanceof CSSLayerStatementRule) continue
      else if (file && rule instanceof CSSPropertyRule) registrations.add(rule.name)
      else if (rule instanceof CSSStyleRule || (file && parent && rule instanceof CSSNestedDeclarations)) {
        if ((!file && rule.cssRules.length) || rule.style.getPropertyValue('all'))
          throw Error('unsupported nested or reset rule')
        // Leave the declarations inside their original rules. The browser
        // decides active conditions, layer precedence and important reversal.
        rules.push({rule,file,media,selector:rule.selectorText??parent?.selectorText})
        if (rule.cssRules?.length) visit(rule.cssRules,file,media,rule)
      } else if (!(rule instanceof CSSKeyframesRule || rule instanceof CSSFontFaceRule))
        throw Error('unsupported rule scope '+rule.constructor.name)
    }
  }
  let offset = 0
  for (const {text,file} of styles) {
    const parsed = new CSSStyleSheet()
    parsed.replaceSync(text)
    for (const rule of parsed.cssRules) {
      const live = sheets[0].cssRules[offset++]
      if (rule.cssText!==live?.cssText) throw Error('stale installed sheet')
      visit([live],file)
    }
  }
  if (sheets[0].cssRules.length!==offset) throw Error('incomplete installed sheet')
  visit(sheets[1].cssRules,null)
  const check = new CSSStyleSheet()
  check.replaceSync(css)
  if (check.cssRules.length!==sheets[1].cssRules.length ||
      [...check.cssRules].some((rule,i)=>rule.cssText!==sheets[1].cssRules[i].cssText))
    throw Error('changed local rules')
  const local = rules.filter(r=>r.file===null)
  const clean = s=>s.replace(/\s+/g,' ').replace(/\s*,\s*/g,',').trim()
  // Compare authored media to the browser serialization. Do not depend
  // on whitespace inserted by the bundler after a feature name.
  const mediaKey = list=>JSON.stringify(list.map(q=>matchMedia(q).media))
  // Record scope and conditions before adding cascade witnesses. DOM matches
  // are not proof of paint, nor can they replace a missing CDP application.
  const memo = new Map()
  function inspect(p) {
    if (p.condition.some(c=>/^@(?:-webkit-)?keyframes\b/i.test(c))) return {reason:'keyframes'}
    if (p.condition.some(c=>!/^@media\s+/i.test(c))) return {reason:'unknown'}
    let unsupported = false
    const selector = p.selectors.join(',').replace(/\.([\w-]+)/g,(_,key)=>{
      if (!Object.hasOwn(modules[p.file]??{},key)) unsupported = true
      return '.'+CSS.escape(modules[p.file]?.[key])
    })
    if (unsupported || /::|:(?:before|after|first-line|first-letter|visited)\b|\\/.test(selector))
      return {reason:'unknown'}
    const media = p.condition.map(c=>c.replace(/^@media\s+/i,''))
    const key = JSON.stringify([selector,media])
    if (!memo.has(key)) {
      const candidates = local.filter(r=>clean(r.selector)===clean(selector) &&
        mediaKey(r.media)===mediaKey(media))
      if (!candidates.length) return {reason:'unknown'}
      const text = candidates[0].selector
      if (media.some(query=>!matchMedia(query).matches)) memo.set(key,{reason:'inactive-media'})
      else {
        const targets = nodes.flatMap((node,i)=>node.matches(text)?[i]:[])
        const outside = [...document.querySelectorAll(text)].filter(n=>!base.contains(n)).length
        memo.set(key,{reason:targets.length?'in-root':outside?'outside-root':'absent',targets,outside})
      }
    }
    return memo.get(key)
  }
  const presence = declarations.map(p=>({occurrence:p.occurrence,...inspect(p)}))
  const bindings = new Map()
  for (const p of places) {
    const exported = modules[p.file]
    const selector = p.selectors.join(',').replace(/\.([\w-]+)/g,(_,key)=>{
      if (!Object.hasOwn(exported,key)) throw Error('missing module export')
      return '.'+CSS.escape(exported[key])
    })
    const probe = document.createElement('div').style
    probe.cssText = p.raw
    const keys = [...probe]
    if (!keys.length) continue
    // A shorthand can serialize to "" after a longhand overrides one side.
    // Bind only a unique rule containing every expanded property.
    const matches = local.filter(({rule,media})=>clean(rule.selectorText)===clean(selector) &&
      mediaKey(media)===mediaKey(p.condition.map(c=>c.replace(/^@media\s+/,''))) &&
      keys.every(key=>[...rule.style].includes(key)))
    if (matches.length!==1) continue
    const binding = matches[0]
    if (binding.source && binding.source!==p.file) throw Error('module collision')
    binding.source = p.file
    bindings.set(p.occurrence,{p,binding,keys,probe})
  }
  // CSSOM already collapsed competing declarations in a single rule. Replay
  // priority then emitted order for each slot, keeping all losing occurrences.
  const byRule = new Map(), positions = new Map()
  for (const {range,occurrence} of rows) {
    const prior = positions.get(occurrence)
    if (prior && (prior.startLine!==range.startLine || prior.startColumn!==range.startColumn))
      throw Error('ambiguous compiled occurrence')
    positions.set(occurrence,range)
  }
  for (const {binding,keys,p,probe} of bindings.values()) {
    if (!byRule.has(binding)) byRule.set(binding,new Map())
    const properties = byRule.get(binding)
    const at = positions.get(p.occurrence)
    for (const key of keys) {
      const prior = properties.get(key)
      const important = probe.getPropertyPriority(key)==='important'
      if (!prior || (important!==prior.important ? important :
          at.startLine>prior.at.startLine ||
          (at.startLine===prior.at.startLine && at.startColumn>prior.at.startColumn)))
        properties.set(key,{at,important,occurrence:p.occurrence})
    }
  }
  const prefix = '--oe-'+crypto.getRandomValues(new Uint32Array(3)).join('-')+'-'
  const markers = new Map(), added = []
  const record = (rule,name,value,priority)=>{
    rule.style.setProperty(name,value,priority)
    added.push([rule,name])
  }
  try {
    // Logical and physical declarations can compete for the same edge.
    // Track each writing context separately. Keep the original key so
    // the winning source span survives logical-to-physical projection.
    function axis(n) {
      const {writingMode,direction} = getComputedStyle(n)
      return writingMode+'/'+direction
    }
    function physical(key,axis) {
      const [writing,dir] = axis.split('/')
      if (!['horizontal-tb','vertical-rl','vertical-lr'].includes(writing))
        throw Error('unsupported writing mode')
      const horizontal = writing==='horizontal-tb'
      const [a,b] = horizontal ? ['left','right'] : ['top','bottom']
      const [c,d] = horizontal ? ['top','bottom'] :
        writing==='vertical-rl' ? ['right','left'] : ['left','right']
      const start = dir==='rtl' ? b : a, end = dir==='rtl' ? a : b
      const logical = /^(margin|padding|border|inset)-(inline|block)-(start|end)(.*)$/.exec(key)
      if (logical) {
        const [,group,dim,edge,suffix] = logical
        const side = dim==='inline' ? (edge==='start'?start:end) : (edge==='start'?c:d)
        return (group==='inset'?'':group+'-')+side+suffix
      }
      const corner = /^border-(start|end)-(start|end)-radius$/.exec(key)
      if (corner) {
        const block = corner[1]==='start'?c:d, inline = corner[2]==='start'?start:end
        return 'border-'+(horizontal ? block+'-'+inline : inline+'-'+block)+'-radius'
      }
      return key.replace(/^((?:min-|max-)?)(inline|block)-size$/,(_,prefix,dim)=>
        prefix+((dim==='inline')===horizontal?'width':'height'))
    }
    const axes = new Set(nodes.map(axis))
    const targets = []
    for (const [i,{rule}] of rules.entries()) {
      const writes = new Map()
      for (const key of [...rule.style]) {
        for (const context of key.startsWith('--') ? [''] : axes) {
          const id = context ? context+':'+physical(key,context) : key
          const priority = rule.style.getPropertyPriority(key)
          if (!priority && writes.get(id)?.priority) continue
          writes.set(id,{key,priority})
        }
      }
      for (const [id,{key,priority}] of writes) {
        if (!markers.has(id)) {
          const name = prefix+markers.size
          CSS.registerProperty({name,inherits:false,syntax:'*'})
          markers.set(id,name)
        }
        const token = targets.push({rule:rules[i],key})-1
        record(rule,markers.get(id),'r'+token,priority)
      }
    }
    const winner = (n,key)=>{
      const context = axis(n)
      const name = markers.get(key.startsWith('--') ? key : context+':'+physical(key,context))
      if (!name) return
      const value = getComputedStyle(n).getPropertyValue(name).trim()
      return value ? targets[Number(value.slice(1))] : undefined
    }
    const definition = (n,key)=>winner(n,key)?.rule
    function follow(n,value,path=[]) {
      const result = []
      const refs = [...value.matchAll(/\bvar\(\s*(--[\w-]+)\s*\)/g)]
      if (refs.length!==(value.match(/\bvar\(/gi)??[]).length || path.length>32) return null
      for (const [,name] of refs) {
        if (registrations.has(name)) return null
        let at=n
        while (at && !definition(at,name)) at=at.parentElement
        if (!at || path.includes(name)) return null
        const {file,source,rule,selector} = definition(at,name)
        const raw = rule.style.getPropertyValue(name).trim()
        const computed = getComputedStyle(n).getPropertyValue(name).trim()
        if (!computed || !(file||source) || /^(initial|inherit|unset|revert(-layer)?)$/i.test(raw)) return null
        const children = follow(at,raw,[...path,name])
        if (!children) return null
        result.push({name,file:file||source,selector,value:raw,computed},...children)
      }
      return result
    }
    // Include installed controls even when the consumer has no local rule.
    // Standalone class rules are evidence of the kit implementation. Keep
    // sizes and modifiers intact, and record who actually won each CSS slot.
    const controls = [], rootMarkers = new Set()
    for (const [ordinal,n] of nodes.entries()) {
      const names = [...n.classList].filter(name=>name.startsWith('kit-'))
      if (!names.length) continue
      const selectors = new Set(names.map(name=>'.'+CSS.escape(name)))
      const roots = []
      for (const [index,r] of rules.entries()) {
        if (!r.file || !selectors.has(r.selector)) continue
        const marker = prefix+'root'+index
        if (!rootMarkers.has(marker)) {
          CSS.registerProperty({name:marker,inherits:false,syntax:'*'})
          record(r.rule,marker,'yes','')
          rootMarkers.add(marker)
        }
        const style = getComputedStyle(n)
        if (style.getPropertyValue(marker).trim()!=='yes') continue
        const slots = [...r.rule.style].filter(key=>!key.startsWith(prefix)).map(key=>{
          const at = winner(n,key), top = at?.rule
          const occurrence = byRule.get(top)?.get(at.key)?.occurrence
          return {key,wins:top===r && at.key===key,winningKey:at?.key??null,winner:top?.selector??null,file:top?.file??top?.source??null,
            occurrence:occurrence??null,computed:style.getPropertyValue(key).trim()}
        })
        roots.push({index,file:r.file,selector:r.selector,slots})
      }
      controls.push({ordinal,names,roots,state:n.getAttribute('data-state'),
        pseudo:['hover','active','focus-visible','disabled'].filter(s=>n.matches(':'+s))})
    }
    const facts = rows.map(({ordinal,occurrence})=>{
      const n = nodes[ordinal], binding = bindings.get(occurrence)
      if (!binding || !binding.keys.length || !n.matches(binding.binding.rule.selectorText)) return null
      const {p,keys} = binding
      const slots = keys.map(key=>{
        const at = winner(n,key), top = at?.rule
        const contributor = byRule.get(top)?.get(at.key)
        const wins = top===binding.binding && at.key===key && contributor?.occurrence===p.occurrence
        return {key,wins,winner:top?.selector,file:top?.file??top?.source,
          ...(contributor && {winnerOccurrence:contributor.occurrence})}
      })
      if (slots.some(s=>!s.file || (!s.winnerOccurrence && modules[s.file]))) return null
      const button = n.closest('button')
      const names = button ? [...button.classList].filter(c=>c.startsWith('kit-') &&
        rules.some(r=>r.file && r.rule.selectorText==='.'+CSS.escape(c) && button.matches(r.rule.selectorText))) : []
      const parent = n.parentElement
      const context = button && {
        classes:names, button:nodes.indexOf(button), current:button.getAttribute('aria-current')==='true',
        label:button.hasAttribute('aria-label'),disabled:button.matches(':disabled'),
        direct:n===button, leading:n===button.firstElementChild,
        containsTitle:n.querySelector(':scope > strong')!==null,
        title:parent.querySelector(':scope > strong')!==null
      }
      const anchors = []
      for (let at=n;at;at=at.parentElement) {
        anchors.push({tag:at.localName,part:at.dataset.part??null,classes:[...at.classList]})
        if (at===base) break
      }
      const sites = []
      for (const [depth,anchor] of anchors.entries()) {
        for (const [key,compiled] of Object.entries(modules[p.file])) {
          if (anchor.classes.includes(compiled) && p.selectors.some(selector=>
            [...selector.matchAll(/\.([\w-]+)/g)].some(m=>m[1]===key)))
            sites.push({key,depth})
        }
      }
      const dialog = n.closest('[role="dialog"],[role="alertdialog"]')
      const labels = dialog?.getAttribute('aria-labelledby')?.trim().split(/\s+/)
      const named = el=>!!el && /^h[1-6]$/.test(el.localName) && !!el.id &&
        labels?.length===1 && labels[0]===el.id &&
        document.querySelectorAll('#'+CSS.escape(el.id)).length===1
      const structure = {
        namedHeading:named(n),
        titleContainer:n.children.length===1 && named(n.firstElementChild),
        buttonContainer:n.localName==='div' && n.children.length>0 &&
          [...n.childNodes].every(child=>child.nodeType===Node.TEXT_NODE ?
            !child.textContent.trim() : child.localName==='button'),
        decorativeIcon:n.localName==='svg' && parent?.getAttribute('aria-hidden')==='true' &&
          parent.children.length===1
      }
      // Snapshot the same element while the input is held. A selector list
      // only tells us which states could match, not which ones did.
      const states = [...new Set(p.state)].filter(state=>
        [':hover',':active',':focus',':focus-visible'].includes(state) && n.matches(state))
      return {bindings:sites,slots,aliases:follow(n,p.value),context,anchors,structure,
        ...(states.length && {states}),
        visible:!!n.getClientRects().length && n.checkVisibility({opacityProperty:true,visibilityProperty:true})}
    })
    return {facts,controls,presence}
  } finally {
    for (const [rule,key] of added) rule.style.removeProperty(key)
  }
}
