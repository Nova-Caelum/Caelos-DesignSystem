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
  const facts = await page.evaluate(trace, {root:frame.root,sheet:frame.sheet,
    styles,modules,places,rows:frame.rows,css:request.css})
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
function trace({root,sheet,styles,modules,places,rows,css}) {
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
  function visit(list,file,media=[]) {
    for (const rule of list) {
      if (rule instanceof CSSMediaRule) visit(rule.cssRules,file,[...media,rule.conditionText])
      else if (rule instanceof CSSSupportsRule && file) visit(rule.cssRules,file,media)
      else if (rule instanceof CSSStyleRule) {
        if (rule.cssRules.length || rule.style.getPropertyValue('all')) throw Error('unsupported nested or reset rule')
        rules.push({rule,file,media})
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
      media.join()===p.condition.map(c=>c.replace(/^@media\s+/,'')).join() &&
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
    for (const [i,{rule}] of rules.entries()) {
      for (const key of [...rule.style]) {
        if (!markers.has(key)) {
          const name = prefix+markers.size
          CSS.registerProperty({name,inherits:false,syntax:'*'})
          markers.set(key,name)
        }
        record(rule,markers.get(key),'r'+i,rule.style.getPropertyPriority(key))
      }
    }
    const definition = (n,key)=>{
      const name = markers.get(key)
      if (!name) return
      const value = getComputedStyle(n).getPropertyValue(name).trim()
      return value && rules[Number(value.slice(1))]
    }
    function follow(n,value,path=[]) {
      const result = []
      const refs = [...value.matchAll(/\bvar\(\s*(--[\w-]+)\s*\)/g)]
      if (refs.length!==(value.match(/\bvar\(/gi)??[]).length || path.length>32) return null
      for (const [,name] of refs) {
        let at=n
        while (at && !definition(at,name)) at=at.parentElement
        if (!at || path.includes(name)) return null
        const {file,source,rule} = definition(at,name)
        const raw = rule.style.getPropertyValue(name).trim()
        const computed = getComputedStyle(n).getPropertyValue(name).trim()
        if (!computed || !(file||source) || /^(initial|inherit|unset|revert(-layer)?)$/i.test(raw)) return null
        const children = follow(at,raw,[...path,name])
        if (!children) return null
        result.push({name,file:file||source,selector:rule.selectorText,value:raw,computed},...children)
      }
      return result
    }
    return rows.map(({ordinal,occurrence})=>{
      const n = nodes[ordinal], binding = bindings.get(occurrence)
      if (!binding || !binding.keys.length || !n.matches(binding.binding.rule.selectorText)) return null
      const {p,keys} = binding
      const slots = keys.map(key=>{
        const top = definition(n,key)
        const contributor = byRule.get(top)?.get(key)
        const wins = top===binding.binding && contributor?.occurrence===p.occurrence
        return {key,wins,winner:top?.rule.selectorText,file:top?.file??top?.source,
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
      return {bindings:sites,slots,aliases:follow(n,p.value),context,anchors,
        visible:!!n.getClientRects().length && n.checkVisibility({opacityProperty:true,visibilityProperty:true})}
    })
  } finally {
    for (const [rule,key] of added) rule.style.removeProperty(key)
  }
}
