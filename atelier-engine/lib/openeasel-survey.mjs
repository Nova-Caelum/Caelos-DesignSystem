import {rawSelector} from './openeasel-states.mjs'
import {coverage,validSurvey} from './openeasel-receipt.mjs'
import {isDeepStrictEqual as same} from 'node:util'
import {extract} from './openeasel-closure.mjs'
import {readRegion} from './openeasel-region.mjs'
import {checkModule,replayModule} from './openeasel-convert.mjs'
import {observeCascade} from './openeasel-cascade.mjs'
import {sampleTree} from './openeasel-samples.mjs'
import {hash} from './openeasel-lint.mjs'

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

// Accept only the manifest's source and observation controls. A trusted
// custodian still has to filter the actual source and isolate the process.
function fields(value, allowed) {
  if (!value || typeof value!=='object' || Array.isArray(value) ||
      Object.keys(value).some(k=>!allowed.includes(k))) throw Error('unexpected survey input')
}

export async function survey(request) {
  const out={version:1,status:'incomplete',requestPin:hash(request),gaps:[]}
  try {
    request=structuredClone(request)
    fields(request,['source','region','platform','environment','revision'])
    const {source,region,platform,environment,revision}=request
    fields(source,['entry','files'])
    fields(region,['id','offset','collection','platform'])
    fields(environment,['order','samples','browser','fonts','renderer'])
    const {entry,files}=source
    const {samples,browser,fonts,order}=environment
    const [stylesheet]=order
    if (!revision?.trim() || !Array.isArray(order) || order.length!==1 ||
        !stylesheet.endsWith('.css') || !same(Object.keys(files).sort(),[entry,stylesheet].sort()) ||
        !browser || fonts!=='browser-default' || !Array.isArray(samples) || !samples.length)
      throw Error('pin source revision, stylesheet order, browser, fonts and samples')
    for (const sample of samples) {
      fields(sample,['id','width','height','host','action'])
      fields(sample.host,['id','label','disabled','name','hint','current'])
      if (sample.action!==undefined) fields(sample.action,['type','part'])
    }
    const closure=out.closure=extract({entry,files})
    if (closure.gaps.length) {out.gaps=closure.gaps;return out}
    const {places,context,conversion}=reconcileSource({entry,files},stylesheet,region,closure)
    if (conversion.recipe.platform!==platform || (region.platform && region.platform!==platform))
      throw Error('platform mismatch')
    out.context=context
    out.structure=conversion.evidence
    out.recipe=conversion.recipe
    const observations=out.observations=await observeCascade({platform,renderer:environment.renderer,files:{[stylesheet]:files[stylesheet]},order,
      samples:samples.map(({host,...view})=>{
        return {...view,root:sampleTree({source:files[entry]},{...conversion,ir:conversion},host)}
      })})
    out.gaps.push(...observations.gaps)
    if (out.gaps.length) return out
    if (observations.browser!==browser) out.gaps.push({reason:'browser revision mismatch'})
    const byId=new Map(places.map(p=>[p.occurrence,{...p,frames:[]}]))
    for (const row of observations.rows) {
      const p=byId.get(row.occurrence)
      if (!p || p.raw!==row.raw || p.property!==row.property) throw Error('unreconciled observation')
      const {sample,part,status,winner,visible,computed,box}=row
      p.frames.push({sample,part,status,winner,visible,computed,...(box && {box})})
    }
    const measured=Array.from(byId.values())
    for (const p of measured) {
      const selector=rawSelector(p)
      if (selector?.raw) {
        p.sourceState=p.state
        p.state=[selector.state]
        p.part=selector.base
      }
      p.coverage=coverage(p.frames)
      if (p.coverage==='unresolved') out.gaps.push({occurrence:p.occurrence,reason:'winning visibility unresolved'})
    }
    if (out.gaps.length) return out
    const {renderer}=observations
    const draft={version:1,kind:'survey',platform,revision,requestPin:out.requestPin,
      files:closure.inventory.files,entry,order,browser,renderer,fonts,samples:observations.samples,
      context,structure:out.structure,recipe:out.recipe,places:measured,gaps:[]}
    if (!validSurvey(draft,platform)) throw Error('invalid survey receipt')
    out.draft=draft
    out.draftPin=hash(draft)
    out.status='draft'
  } catch (error) {out.gaps.push({reason:error.message})}
  return out
}

// Read-only companion for an externally isolated browser. Never an admission path.
export {observeMounted} from './openeasel-mounted.mjs'
