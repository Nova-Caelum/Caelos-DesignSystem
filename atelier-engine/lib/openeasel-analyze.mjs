import {isDeepStrictEqual as same} from 'node:util'
import {extract} from './openeasel-closure.mjs'
import {readRegion} from './openeasel-region.mjs'
import {checkModule,replayModule} from './openeasel-convert.mjs'
import {observeCascade} from './openeasel-cascade.mjs'
import {sampleTree} from './openeasel-samples.mjs'
import {match} from './openeasel-match.mjs'
import {integrate} from './openeasel-integrate.mjs'
import {rewrite} from './openeasel-delta.mjs'
import {hash,media} from './openeasel-lint.mjs'

// The script host cannot accept stylesheets. Its single missing import must
// correspond exactly to the literal edge resolved by the two-file closure.
export function reconcileSource({entry,files},stylesheet,region,closure) {
  const source=files[entry]
  const conversion=readRegion(source,region)
  if (!checkModule({source,entry,stylesheet,region},conversion)) throw Error('unsupported module boundary')
  const facts=closure.inventory
  if (!replayModule({entry,files},stylesheet,closure).ok) throw Error('source closure mismatch')
  const expected=facts.occurrences.filter(p=>p.role!=='class').map(p=>[p.start,p.end])
  const actual=conversion.evidence.filter(e=>!['repeat','element','text'].includes(e.kind)).map(e=>[e.start,e.end])
  if (!same(expected,actual)) throw Error('structural evidence mismatch')
  const context=[],places=[],ids=new Set()
  for (const row of closure.places) {
    const {file,start,end,raw,occurrence,kind}=row
    if (ids.has(occurrence) || files[file].slice(start,end)!==raw) throw Error('duplicate or altered source span')
    ids.add(occurrence)
    if (kind==='css') {
      if (file!==stylesheet || files[file].slice(row.valueStart,row.valueEnd)!==row.value || row.dynamic)
        throw Error('unsupported stylesheet occurrence '+occurrence)
      places.push(row)
    } else {
      if (file!==entry || !['class','className','action','prop'].includes(kind))
        throw Error('unclassified input '+occurrence)
      const responsibility=kind==='action'||row.classification==='binding'?'host':'structure'
      if (kind==='className' && !/^className=["'][a-zA-Z][\w-]*["']$/.test(raw)) throw Error('unsupported class '+occurrence)
      context.push({...row,responsibility})
    }
  }
  if (facts.occurrences.some(item=>!ids.has(item.id))) throw Error('missing structural evidence')
  return {context,places,conversion}
}

// Never execute submitted script or accept a caller-supplied DOM as a proxy
// for its contents. A supported region supplies the observed nodes itself.
export async function analyze(request) {
  const out={version:1,status:'incomplete',requestPin:hash(request),gaps:[]}
  try {
    request=structuredClone(request)
    const {source,region,platform,environment,revision,catalog,catalogPin,additions=[]}=request
    const {entry,files}=source
    const {samples,browser,fonts,order}=environment
    const [stylesheet]=order
    if (!revision?.trim() || catalogPin!==hash(catalog) || !Array.isArray(order) || order.length!==1 ||
        !stylesheet.endsWith('.css') || !same(Object.keys(files).sort(),[entry,stylesheet].sort()) ||
        !browser || fonts!=='browser-default' || !Array.isArray(samples) || !samples.length)
      throw Error('pin source revision, catalog, stylesheet order, browser, fonts and samples')
    const {policy={}}=request
    if (!policy || typeof policy!=='object' || Array.isArray(policy) ||
        (Object.hasOwn(policy,'catalogPin') && policy.catalogPin!==catalogPin))
      throw Error('invalid policy or inconsistent catalog pin')
    const closure=out.closure=extract({entry,files})
    if (closure.gaps.length) {out.gaps=closure.gaps;return out}
    const {places,context,conversion}=reconcileSource({entry,files},stylesheet,region,closure)
    if (conversion.recipe.platform!==platform || (region.platform && region.platform!==platform))
      throw Error('platform mismatch')
    out.context=context
    out.structure=conversion.evidence
    out.recipe=conversion.recipe
    const observations=out.observations=await observeCascade({platform,files:{[stylesheet]:files[stylesheet]},order,
      samples:samples.map(({host,...view})=>{
        if (Object.hasOwn(view,'root')) throw Error('unexpected sample tree')
        return {...view,root:sampleTree({source:files[entry]},{...conversion,ir:conversion},host)}
      })})
    out.gaps.push(...observations.gaps)
    if (observations.browser!==browser) out.gaps.push({reason:'browser revision mismatch'})
    const byId=new Map(places.map(p=>[p.occurrence,p]))
    for (const row of observations.rows) {
      const p=byId.get(row.occurrence)
      if (!p || p.raw!==row.raw || p.property!==row.property || (row.part!==null &&
          !observations.rows.some(w=>w.sample===row.sample && w.part===row.part && w.property===row.property &&
            w.status==='winner' && w.occurrence===row.winner && w.winner===w.occurrence)))
        out.gaps.push({reason:'unreconciled observation',occurrence:row.occurrence})
    }
    for (const {id} of samples) for (const {occurrence} of places)
      if (!observations.rows.some(r=>r.sample===id && r.occurrence===occurrence))
        out.gaps.push({reason:'missing observation',occurrence,sample:id})
    if (out.gaps.length) return out
    const draft={version:1,places,gaps:[]}
    out.match=match({platform,draft,catalog})
    out.integration=integrate({platform,draft,catalog,catalogPin,additions,match:out.match})
    if (out.integration.status==='review') {
      out.draftCss=rewrite(files[stylesheet],out.integration.rows)
      out.preparation=prepare(request,out)
    }
    out.status=out.integration.status
    out.gaps=out.integration.gaps
  } catch (error) {out.gaps.push({reason:error.message})}
  return out
}

// This produces a candidate for Convert only. Generation still requires
// independent lint, remeasurement and a one-to-one source delta check.
function prepare(request,report) {
  const {source,environment,platform,revision,region,catalog,catalogPin,policy={}}=request
  const {entry,files}=source
  const [stylesheet]=environment.order
  const gaps=[], bindings=[]
  if (report.integration.additions.length)
    return {gaps:report.integration.additions.map(({occurrence})=>({occurrence,reason:'requires externally reviewed snapshot'}))}

  const purposes=new Map()
  function visit(node,path) {
    if (typeof node==='string') {
      if (!purposes.has(node)) purposes.set(node,[])
      purposes.get(node).push(path)
    } else if (node && typeof node==='object' && !Array.isArray(node)) {
      for (const [key,value] of Object.entries(node))
        visit(value,path+'/'+key.replaceAll('~','~0').replaceAll('/','~1'))
    }
  }
  visit(catalog.purposes,'/purposes')
  for (const [i,row] of report.integration.rows.entries()) {
    const {occurrence,owner,selectors,property,condition}=row
    const choices=purposes.get('{'+owner+'}') ?? []
    const observations=report.observations.rows.filter(r=>r.occurrence===occurrence)
    const part=observations.find(r=>r.status==='winner' && r.visible)?.part
    const [selector]=selectors
    const expected=environment.samples.map(s=>s.id)
    if (row.status!=='review' || selectors.length!==1 || !/^\.[a-zA-Z][\w-]*$/.test(selector) ||
        row.state.length || media(row)===null || !part || observations.length!==expected.length ||
        new Set(expected).size!==expected.length || expected.some(id=>!observations.some(r=>r.sample===id)) ||
        observations.some(r=>r.status!=='inactive' && (r.part!==part || !r.visible))) {
      gaps.push({occurrence,reason:'need one visible part, a winning sample and distinct observations'})
    } else if (choices.length!==1 || !/^\/purposes(?:\/[\w-]+)+$/.test(choices[0])) {
      gaps.push({occurrence,reason:'need one independent catalog purpose',owner,choices})
    } else {
      bindings.push({part,state:'default',pointer:'/styles/'+i+'/role',selector,property,
        purpose:choices[0],...(media(row) && {condition})})
    }
  }
  if (gaps.length) return {gaps}
  return {gaps,input:{source:files[entry],entry,stylesheet,css:report.draftCss,platform,
    bindings,revision,region,catalog,policy:{...policy,catalogPin}}}
}
