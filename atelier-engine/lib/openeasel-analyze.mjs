import {isDeepStrictEqual as same} from 'node:util'
import {extract} from './openeasel-closure.mjs'
import {readRegion} from './openeasel-region.mjs'
import {checkModule,replayModule} from './openeasel-convert.mjs'
import {observeCascade} from './openeasel-cascade.mjs'
import {sampleTree} from './openeasel-samples.mjs'
import {match} from './openeasel-match.mjs'
import {integrate} from './openeasel-integrate.mjs'
import {rewrite} from './openeasel-delta.mjs'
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
    if (out.integration.status==='review') out.draftCss=rewrite(files[stylesheet],out.integration.rows)
    out.status=out.integration.status
    out.gaps=out.integration.gaps
  } catch (error) {out.gaps.push({reason:error.message})}
  return out
}
