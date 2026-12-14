import {readFileSync} from 'node:fs'
import {hash} from './openeasel-hash.mjs'
import {replayProject} from './openeasel-convert.mjs'
import {inspectScopedRoles,installedEdges} from './openeasel-match.mjs'
import {inspectControls} from './openeasel-controls.mjs'
import {projectElements} from './openeasel-elements.mjs'
import {capture} from './openeasel-improve.mjs'

// Project analysis for the Apply controller. The caller pins the complete
// source, build, render plan and observations separately from the palette.
// No guide-supplied owner, approval, or reduction to the first sample.
export function analyzeProject(folder, {project, catalog}, pins) {
  if (!project || !catalog || typeof catalog !== 'object' || Array.isArray(catalog) ||
      pins?.project !== hash(project) || pins.catalog !== hash(catalog))
    throw Error('stale project or catalog')
  const replay = replayProject(project)
  const {source, scopes} = project
  const elements = projectElements(replay,source)
  const batch = inspectScopedRoles({folder, scopes, source, catalog})
  const controls = inspectControls(replay,scopes,catalog,elements,batch.reports)
  const version = hash([batch.version,...['craft-anchors','kind-vocabulary','../../scripts/behaviour-check/count-handlers'].map(name=>
    hash(readFileSync(new URL('./'+name+'.mjs',import.meta.url),'utf8'))),...['elements','apply','controls','convert','workflow'].map(name=>
    hash(readFileSync(new URL('./openeasel-'+name+'.mjs',import.meta.url),'utf8')))])
  const inspect = installedEdges(catalog,replay.platform)
  const edges = new Map()
  function binding({name,file,value}) {
    const key = hash({name,file,value})
    if (!edges.has(key)) edges.set(key,inspect({name,file,value}))
    return key
  }
  const declarations = new Map()
  const pending = []
  const evidence = {project:pins.project, catalog:pins.catalog, batch:batch.pin}
  function gap(owner,cause,detail) {
    pending.push({version,owner,cause,kind:'deferral',evidence:{...evidence,...detail}})
  }
  for (const problem of replay.runtime.gaps) gap('extraction','unsupported',{problem})
  for (const [index, view] of replay.views.entries()) {
    const {sample, observation} = view
    const report = batch.reports[index]
    if (report.observation !== observation || report.catalogPin !== pins.catalog)
      throw Error('inconsistent project analysis')
    const rows = new Map(report.results.map(row=>[JSON.stringify([row.ordinal,row.occurrence]),row]))
    if (rows.size !== report.results.length) throw Error('repeated assignment')
    for (const problem of view.external) gap('extraction','missing-evidence',{sample,problem})
    for (const problem of view.gaps.slice(replay.closure.gaps.length))
      if (problem.reason !== 'browser rejected declaration') gap('extraction','missing-evidence',{sample,problem})
    for (const {occurrence,status,applications,selector,conflict} of view.declarations) {
      if (!declarations.has(occurrence)) declarations.set(occurrence,{occurrence,samples:[],uses:[]})
      const item = declarations.get(occurrence)
      item.samples.push({sample,status,...(selector && {selector,conflict})})
      if (conflict) gap('extraction','missing-evidence',{sample,occurrence,selector,conflict})
      for (const {ordinal,status:cascade} of applications) {
        const key = JSON.stringify([ordinal,occurrence])
        if (cascade==='rejected') {
          item.uses.push({sample,ordinal,cascade})
          continue
        }
        const result = rows.get(key)
        if (!result || result.sample!==sample) throw Error('missing assignment')
        rows.delete(key)
        // A local override is never permission to split its shared child.
        const {assignment,reason,catalog,recipeHint} = result
        const bindings = (assignment?.aliases ?? result.evidence?.aliases ?? []).map(binding)
        item.uses.push({sample,ordinal,cascade,assignment,reason,recipeHint,bindings,
          candidates:catalog.candidates,discovery:catalog.discovery})
      }
    }
    if (rows.size) throw Error('extra assignment')
  }
  const plan = []
  for (const {occurrence,samples,uses} of declarations.values()) {
    const rejected = uses.filter(u=>u.cascade==='rejected')
    const matched = uses.filter(u=>u.cascade!=='rejected')
    const reasons = new Set()
    if (samples.some(s=>s.conflict)) reasons.add('selector conflict')
    if (!uses.length) {
      reasons.add('unobserved')
      gap('extraction','missing-evidence',{occurrence,samples})
    }
    if (rejected.length) {
      reasons.add('browser rejection')
      gap('extraction','unsupported',{occurrence,rejected})
    }
    for (const use of matched) {
      if (!use.assignment) reasons.add(use.reason)
      if (use.candidates.length!==1) reasons.add('catalog-owner')
      if (use.recipeHint) reasons.add('whole component review')
    }
    const unresolved = [...new Set(matched.flatMap(u=>u.bindings))].filter(key=>{
      const {status,issues} = edges.get(key)
      return issues.length || !['same reference','terminal'].includes(status)
    })
    if (unresolved.length) {
      reasons.add('alias review')
      gap('catalog','alias',{occurrence,bindings:unresolved.map(key=>edges.get(key))})
    }
    const owners = [...new Set(matched.flatMap(u=>u.candidates))]
    if (owners.length>1) {
      reasons.add('conflicting owners')
      gap('matching','ambiguous',{occurrence,owners})
    }
    plan.push({occurrence,samples,uses,owners,reasons:[...reasons]})
  }
  for (const mount of controls) gap('catalog','control',{mount})
  const improvement = capture(folder,pending)
  return {version:1,status:'diagnostic',revision:replay.revision,platform:replay.platform,
    evidence,runtime:replay.runtime,bindings:Object.fromEntries(edges),plan,elements,controls,improvement}
}
