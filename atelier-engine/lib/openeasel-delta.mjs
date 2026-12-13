import {isDeepStrictEqual as same} from 'node:util'
import {hash,media,tokenName,trace} from './openeasel-lint.mjs'

// Only a caller-supplied snapshot can contain reviewed roles. Reconstruct the
// baseline by subtracting the exact allowed delta. Never activate an addition.
function compareCatalog(baseline,snapshot,additions,bindings) {
  const copy=structuredClone(snapshot)
  for (const {path,token} of additions) {
    const keys=path.split('.'), key=keys.pop()
    const group=keys.reduce((node,k)=>node?.[k],copy)
    const actual=group?.[key]
    const info=actual?.$extensions?.['app.caelos']
    if (info?.status!=='canon') throw Error('missing externally reviewed role '+path)
    info.status='draft'
    if (!same(actual,token)) throw Error('changed proposal '+path)
    delete group[key]
    for (const {purpose,owner} of bindings) {
      if (owner!==path || !/^\/purposes\/[\w-]+$/.test(purpose)) continue
      const name=purpose.slice('/purposes/'.length)
      if (!Object.hasOwn(baseline.purposes??{},name) && copy.purposes?.[name]==='{'+path+'}')
        delete copy.purposes[name]
    }
  }
  if (!same(copy,baseline)) throw Error('unrelated catalog change')
}

export function bindAnalysis({input,analysis,environment,additions},report,measurement) {
  const {source,stylesheet,entry,region,revision,catalog,platform,bindings,css}=input
  const before=analysis.source.files
  if (report.requestPin!==hash(analysis) || report.status!=='review' || report.gaps.length ||
      report.integration.status!=='review' || report.integration.gaps.length ||
      report.integration.catalogPin!==analysis.catalogPin || analysis.catalogPin!==hash(analysis.catalog) ||
      report.observations.browser!==environment.browser || report.observations.gaps.length ||
      !same(report.observations.renderer,measurement.renderer) ||
      (environment.renderer!==undefined && !same(environment.renderer,measurement.renderer)) ||
      measurement.browser!==environment.browser || measurement.status!=='clean' || measurement.gaps.length ||
      !same(analysis.additions===undefined ? [] : analysis.additions,additions) ||
      (analysis.policy!==undefined && !same({...analysis.policy,catalogPin:input.policy.catalogPin},input.policy)) ||
      analysis.revision!==revision || analysis.platform!==platform ||
      !same(analysis.environment,environment) || !same(analysis.region,region) ||
      analysis.source.entry!==entry || analysis.environment.order[0]!==stylesheet ||
      before[entry]!==source || input.policy.catalogPin!==hash(catalog))
    throw Error('unverified additions or changed analysis inputs')
  const {rows,additions:proposals}=report.integration
  if (rows.length!==bindings.length || proposals.length!==additions.length) throw Error('unaccounted declarations')
  const mapped=[],seen=new Set()
  for (const row of rows) {
    const matches=bindings.filter(b=>row.selectors.length===1 && row.selectors[0]===b.selector &&
      row.property===b.property && row.state.length<=1 && b.state===(row.state[0] ?? 'default') && media(row)===media(b) && media(b)!==null)
    const [binding]=matches
    if (matches.length!==1 || seen.has(binding)) throw Error('missing distinct binding '+row.occurrence)
    seen.add(binding)
    const {value}=trace(catalog,'{'+row.owner+'}')
    const terminal=typeof value==='object' ? value.value+value.unit : String(value)
    const variable='var('+tokenName(row.owner.split('.'))+')'
    for (const {id} of environment.samples) {
      const original=report.observations.rows.filter(r=>r.sample===id && r.occurrence===row.occurrence)
      const after=measurement.rows.filter(r=>r.sample===id && r.property===binding.property &&
        same(r.selectors,row.selectors) && media(r)===media(binding) && r.file==='source.css')
      const [a]=original,[b]=after
      if (original.length!==1 || after.length!==1 || !b.occurrence || b.value.replace(/\s/g,'')!==variable ||
          !same(a.selectors,b.selectors) || a.property!==b.property || media(a)!==media(b) ||
          a.status!==b.status || a.part!==b.part || a.visible!==b.visible || a.computed!==b.computed ||
          !same(a.box,b.box) || (a.status==='inactive' ? a.winner!==null || a.part!==null :
            !a.visible || a.part!==binding.part || (a.status==='winner' ?
              a.winner!==a.occurrence || b.winner!==b.occurrence || b.resolved!==terminal :
              a.status!=='loser' || !rows.some(w=>w.occurrence===a.winner && measurement.rows.some(r=>
                r.sample===id && r.occurrence===b.winner && r.status==='winner' &&
                r.property===w.property && same(r.selectors,w.selectors) && media(r)===media(w))))))
        throw Error('source and candidate diverge '+row.occurrence)
    }
    mapped.push({...binding,owner:row.owner,occurrence:row.occurrence})
  }
  if (css!==rewrite(before[stylesheet],rows)) throw Error('unauthorized stylesheet change')
  compareCatalog(analysis.catalog,catalog,proposals,mapped)
  return {report,bindings:mapped,baseline:analysis.catalogPin,snapshot:hash(catalog),requests:hash(additions)}
}

export function rewrite(text,rows) {
  for (const row of [...rows].sort((a,b)=>b.valueStart-a.valueStart)) {
    if (!row.owner || text.slice(row.valueStart,row.valueEnd)!==row.value) throw Error('no exact role substitution')
    text=text.slice(0,row.valueStart)+'var('+tokenName(row.owner.split('.'))+')'+text.slice(row.valueEnd)
  }
  return text
}
