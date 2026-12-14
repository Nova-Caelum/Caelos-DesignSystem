import test from 'node:test'
import assert from 'node:assert/strict'
import {hash} from '../atelier-engine/lib/openeasel-hash.mjs'
import {reviewProjectSlot} from '../atelier-engine/lib/openeasel-slot-review.mjs'

function fixture() {
  const entry={inventoryName:'Example',status:'open',modes:['dark'],recipeInStaging:false}
  const catalog={example:{panel:{$extensions:{'app.caelos':entry}}}}
  const metadata={revision:'test',platform:'mobile'}
  const assignment={component:'Panel',target:'title',mode:'dark',platform:'mobile',owner:'panel.css',condition:'default'}
  const alias={name:'--ink',value:'var(--foreground)',file:'theme.css'}
  const edge=hash(alias)
  const action={prop:'onPointerDown',winner:'site',occurrence:'site'}
  const element={part:'title',tag:'div',attributes:[{prop:'{...}',winner:'spread',occurrence:'spread',actions:[action]}]}
  const declarations=[{file:'panel.css',occurrence:'a',property:'color',value:'var(--ink)'},
    {file:'panel.css',occurrence:'b',property:'display',value:'flex'}]
  const samples=['one','two'].map(sample=>({sample,observation:hash(sample)}))
  const scopes=samples.map(({sample,observation},i)=>({observation,
    frame:{sample,declarations,elements:[...Array.from({length:i},()=>({})),{tag:'div',part:'title',visible:true}]}}))
  const project={...metadata,closure:{},scopes,samples}
  const plan=declarations.map(({property,occurrence},index)=>({occurrence,reasons:['catalog-owner'],
    uses:samples.map(({sample},ordinal)=>({sample,ordinal,cascade:'wins',bindings:index?[]:[edge],
      assignment:{...assignment,property,aliases:index?[]:[alias]}}))}))
  const report={...metadata,status:'diagnostic',version:1,bindings:{[edge]:{...alias,status:'external definition'}},
    elements:[element],plan,evidence:{project:hash(project),catalog:hash(catalog)}}
  const decision={platform:'mobile',owner:'example.panel',part:'title',component:'Panel',mode:'dark',
    records:[hash('ruling')],design:['a'],support:['b']}
  return {project,catalog,report,decision}
}
const pins=({report,decision})=>({report:hash(report),decision:hash(decision)})

test('slot review preserves observed support, unresolved alias evidence and spread actions without a grant',()=>{
  const job=fixture(), frozen=pins(job)
  const {proposal,pin}=reviewProjectSlot(job,frozen)
  assert.equal(pin,hash(proposal))
  assert.equal(proposal.status,'review-only')
  assert.equal(proposal.entry.recipeInStaging,false)
  assert.deepEqual(proposal.edges,job.report.bindings)
  assert.deepEqual(proposal.element,job.report.elements[0])
  assert.deepEqual(proposal.views.map(v=>v.ordinal),[0,1])
  for (const view of proposal.views) {
    assert.deepEqual(view.rows.map(r=>r.scope),['design','observed-only'])
    assert.deepEqual(view.rows[0].reasons,['catalog-owner'])
  }
  assert.deepEqual(pins(job),frozen)
  for (const key of Object.keys(job))
    assert.throws(()=>reviewProjectSlot({...job,[key]:{...job[key],changed:true}},frozen),/stale evidence/)
})

test('slot review refuses incomplete or ambiguous scopes even when independently pinned',()=>{
  for (const change of [
    j=>j.decision.records=[], j=>j.decision.owner='example.constructor',
    j=>j.decision.mode='light', j=>j.decision.component='Other', j=>j.decision.platform='other',
    j=>j.decision.support=[], j=>j.decision.support.push('a'), j=>j.decision.design.push('unseen'),
    j=>j.report.elements.push(j.report.elements[0]), j=>j.project.scopes.pop(),
    j=>j.project.scopes[1].frame.elements.push({part:'title'}),
    j=>j.report.elements[0].attributes[0].actions[0].winner='other',
    j=>j.report.plan[0].uses.pop(), j=>j.report.plan[0].uses[0].cascade='loses',
    j=>j.report.plan[0].reasons.push('selector conflict'), j=>j.report.bindings={},
    j=>j.report.plan[0].uses[1].assignment.aliases=[]
  ]) {
    const job=fixture()
    change(job)
    job.report.evidence.project=hash(job.project)
    assert.throws(()=>reviewProjectSlot(job,pins(job)),/slot review/,String(change))
  }
})
