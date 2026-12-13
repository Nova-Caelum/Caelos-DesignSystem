import {isDeepStrictEqual as same} from 'node:util'
import {hash,tokenName,trace} from './openeasel-lint.mjs'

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
      measurement.browser!==environment.browser || measurement.status!=='clean' || measurement.gaps.length ||
      !same(analysis.additions,additions) || analysis.revision!==revision || analysis.platform!==platform ||
      !same(analysis.environment,environment) || !same(analysis.region,region) ||
      analysis.source.entry!==entry || analysis.environment.order[0]!==stylesheet ||
      before[entry]!==source || input.policy.catalogPin!==hash(catalog))
    throw Error('unverified additions or changed analysis inputs')
  const {rows,additions:proposals}=report.integration
  if (rows.length!==bindings.length || proposals.length!==additions.length) throw Error('unaccounted declarations')
  const mapped=[],seen=new Set()
  for (const row of rows) {
    const matches=bindings.filter(b=>row.selectors.length===1 && row.selectors[0]===b.selector &&
      row.property===b.property && b.state==='default' && !row.state.length && !row.condition.length)
    const [binding]=matches
    if (matches.length!==1 || seen.has(binding)) throw Error('missing distinct binding '+row.occurrence)
    seen.add(binding)
    const {value}=trace(catalog,'{'+row.owner+'}')
    const terminal=typeof value==='object' ? value.value+value.unit : String(value)
    const variable='var('+tokenName(row.owner.split('.'))+')'
    for (const {id} of environment.samples) {
      const winners=report.observations.rows.filter(r=>r.sample===id && r.occurrence===row.occurrence &&
        r.part===binding.part && r.status==='winner' && r.winner===row.occurrence && r.visible)
      const after=measurement.rows.filter(r=>r.sample===id && r.part===binding.part && r.property===binding.property &&
        r.status==='winner' && r.visible && r.file==='source.css')
      if (winners.length!==1 || after.length!==1 || !after[0].occurrence || after[0].winner!==after[0].occurrence ||
          !same(after[0].selectors,row.selectors) || after[0].resolved!==terminal ||
          after[0].value.replace(/\s/g,'')!==variable || after[0].computed!==winners[0].computed ||
          !same(after[0].box,winners[0].box)) throw Error('source and candidate diverge '+row.occurrence)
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
