import {hash} from './openeasel-hash.mjs'

// Controller-side proposal only. The caller pins the Apply diagnostic and
// the independent decision separately. Neither is part of the producer input.
export function reviewProjectSlot({project,catalog,report,decision},pins) {
  function requireEvidence(ok,reason) {
    if (!ok) throw Error('slot review: '+reason)
  }
  const {owner,part,platform,mode,component,design,support,records}=decision
  requireEvidence(report.status==='diagnostic' && report.version===1 &&
    pins.report===hash(report) && pins.decision===hash(decision) &&
    report.evidence.project===hash(project) && report.evidence.catalog===hash(catalog) &&
    report.revision===project.revision && platform===project.platform && report.platform===platform,
    'stale evidence')
  requireEvidence(Array.isArray(records) && records.length &&
    records.every(pin=>typeof pin==='string' && /^[0-9a-f]{64}$/.test(pin)) &&
    [part,component,mode,platform].every(x=>typeof x==='string' && x.trim()),'missing decision')
  let node=catalog
  for (const key of owner.split('.')) {
    requireEvidence(key && node && Object.hasOwn(node,key),'missing owner')
    node=node[key]
  }
  const entry=node?.$extensions?.['app.caelos']
  requireEvidence(entry?.inventoryName && entry.modes?.includes(mode),'missing catalog entry or mode')
  const elements=report.elements.filter(e=>e.part===part)
  requireEvidence(elements.length===1,'ambiguous source')
  const [element]=elements
  for (const attr of element.attributes) {
    for (const site of [attr,...attr.actions])
      requireEvidence(site.occurrence && site.occurrence===site.winner,'ambiguous source binding')
  }
  requireEvidence(Array.isArray(design) && design.length && Array.isArray(support),'missing design')
  const expected=new Set([...design,...support])
  requireEvidence(expected.size===design.length+support.length,'duplicate occurrence')
  const samples=new Set()
  const views=project.scopes.map(({frame,observation})=>{
    const {sample}=frame
    requireEvidence(sample && !samples.has(sample),'duplicate sample')
    samples.add(sample)
    const matches=frame.elements.flatMap((el,i)=>el.part===part?[i]:[])
    const [ordinal]=matches
    const mount=frame.elements[ordinal]
    requireEvidence(matches.length===1 && mount.visible && mount.tag===element.tag,'ambiguous mount')
    const declarations=new Map(frame.declarations.map(d=>[d.occurrence,d]))
    const seen=new Set()
    const rows=[]
    for (const {occurrence,uses,reasons} of report.plan) {
      for (const use of uses) {
        if (use.sample!==sample || use.ordinal!==ordinal) continue
        const {assignment:a,bindings,cascade}=use
        const d=declarations.get(occurrence)
        requireEvidence(expected.has(occurrence) && !seen.has(occurrence) && d &&
          !reasons.includes('selector conflict') && cascade==='wins' && a?.target===part &&
          a.platform===platform && a.mode===mode && a.component===component &&
          a.owner===d.file && a.property===d.property,'unverified application')
        seen.add(occurrence)
        requireEvidence(a.aliases.length===bindings.length && a.aliases.every(({name,file,value},i)=>{
          const key=bindings[i], edge=report.bindings[key]
          return key===hash({name,file,value}) && edge?.name===name && edge.file===file && edge.value===value
        }),'unverified aliases')
        rows.push({occurrence,scope:design.includes(occurrence)?'design':'observed-only',
          property:d.property,value:d.value,condition:a.condition,bindings,reasons})
      }
    }
    requireEvidence(seen.size===expected.size,'missing application')
    return {sample,observation,ordinal,rows}
  })
  requireEvidence(views.length && views.length===project.samples.length &&
    views.every((v,i)=>v.sample===project.samples[i].sample && v.observation===project.samples[i].observation),
    'incomplete samples')
  const edges=Object.fromEntries(views.flatMap(v=>v.rows.flatMap(r=>r.bindings.map(k=>[k,report.bindings[k]]))))
  const proposal={status:'review-only',owner,part,component,platform,mode,records,entry,element,views,edges,
    evidence:{...report.evidence,revision:report.revision,closure:hash(project.closure),
      report:pins.report,decision:pins.decision}}
  return {proposal,pin:hash(proposal)}
}
