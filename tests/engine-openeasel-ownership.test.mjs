import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {match,inspectMountedRoles} from '../atelier-engine/lib/openeasel-match.mjs'

const ext = info => ({$extensions:{'app.caelos':info}})
const meta = node => node.$extensions['app.caelos']
const active = {status:'canon',lifecycle:'promoted',platform:'desktop'}
const color = ($value,info={}) => ({$type:'color',$value,...ext({...active,...info})})
const run = (catalog,...places) => match({catalog,platform:'desktop',draft:{places}})
const selector = '.caelos-controls-desktop-action[data-variant="quiet"][data-state="pressed"]'
const place = {selectors:[selector],part:selector,state:['[data-state="pressed"]'],property:'color',
  value:'var(--sys-ack)',occurrence:'press'}

function fixture() {
  return {
    base:{ink:color('#012345',{tier:0})},
    sys:{ack:color('{base.ink}'),done:color('{base.ink}')},
    controls:{
      ...ext({sharedConstruction:{paints:{held:{foreground:'{sys.ack}'},finished:{foreground:'{sys.done}'}}}}),
      desktop:{action:ext({...active,kind:'action',statePaints:{quiet:{pressed:'held',success:'finished'}}})}
    },
    panels:{question:ext({...active,contents:{choices:{variant:'quiet',item:{owner:'controls.desktop.action'}}}})}
  }
}

test('a two-way join is diagnostic and a parent edge is independently removable',()=>{
  const catalog = fixture()
  const row = () => run(catalog,place).rows[0]
  const r = row()
  assert.equal(r.discovery.status,'candidate')
  assert.deepEqual(r.proposals,[])
  assert.equal(r.status,'unmatched')
  const [role] = r.discovery.roles
  assert.deepEqual(role.chain,['sys.ack','base.ink'])
  assert.equal(role.slot,'statePaints.quiet.pressed.foreground')
  assert.deepEqual(role.hosts.map(h=>h.host),['panels.question'])
  delete meta(catalog.panels.question).contents.choices.item.owner
  assert.deepEqual(row().discovery.roles[0].hosts,[])
  const observation = {kind:'matched-rules',platform:'desktop',declarations:[place],
    elements:[{part:'root'},{part:'icon'}],rows:[0,1].map(ordinal=>({ordinal,occurrence:'press'}))}
  const mounted = inspectMountedRoles(observation,catalog)
  assert.deepEqual(mounted.results.map(r=>r.discovery.status),['candidate','incomplete'])
  assert.ok(mounted.results.every(r=>!r.candidates.length))
})

test('reverse edges reveal reuse while the forward lookup catches an identical-color substitution',()=>{
  const catalog = fixture()
  const discover = p => run(catalog,{...place,...p}).rows[0].discovery
  const wrong = discover({value:'var(--sys-done)'})
  assert.equal(wrong.status,'incomplete')
  assert.ok(wrong.roles.some(r=>r.token==='sys.ack' && r.missing.includes('exact role reference')))
  assert.ok(wrong.roles.some(r=>r.token==='sys.done' && r.missing.includes('state')))
  const lower = discover({value:'{base.ink}',selectors:[],part:'other'})
  assert.deepEqual(lower.roles.map(r=>r.basis),['dependency','dependency'])
  for (const value of ['#012345','var(--sys-ack, red)','color-mix(in srgb, var(--sys-ack), white)']) {
    const result = discover({value})
    assert.equal(result.status,'incomplete')
    assert.equal(result.direct,null)
  }
  for (const p of [{condition:['wide']},{dynamic:true},{platform:'mobile'},{property:'fill'},
    {selectors:[selector.replace('quiet','loud')]},{selectors:[]}]) {
    assert.notEqual(discover(p).status,'candidate')
  }
})

test('incompatible, broken, unscoped, retired and ambiguous dependencies fail closed',()=>{
  for (const mutate of [
    c=>{delete meta(c.controls.desktop.action).platform},
    c=>{meta(c.base.ink).platform='mobile'},
    c=>{c.sys.ack.$value='{missing}'},
    c=>{c.sys.ack.$value='{sys.ack}'},
    c=>{meta(c.base.ink).status='retired'},
    c=>{c.base.ink.$type='dimension'},
    c=>{c['sys-ack']=color('#012345')},
    c=>{meta(c.controls.desktop.action).modes=['light']}
  ]){
    const catalog = fixture()
    mutate(catalog)
    assert.notEqual(run(catalog,place).rows[0].discovery.status,'candidate')
  }
  const catalog = fixture()
  meta(catalog.controls).sharedConstruction.paints.held.ink='{sys.ack}'
  assert.equal(run(catalog,place).rows[0].discovery.status,'ambiguous')
})

test('exact named leaves still require independent role, platform, property and state',()=>{
  const catalog = fixture()
  Object.assign(meta(catalog.sys.ack),{part:'badge',property:'color',state:[]})
  const probe = (input={})=>run(catalog,{part:'badge',state:[],property:'color',value:'var(--sys-ack)',...input}).rows[0]
  assert.deepEqual(probe().proposals.map(p=>p.path),['sys.ack'])
  for (const p of [{value:'var(--sys-done)'},{part:'other'},{state:['hover']},{property:'fill'},{dynamic:true}])
    assert.deepEqual(probe(p).proposals,[])
  catalog['sys-ack']=color('#012345')
  assert.deepEqual(probe().proposals,[])
  assert.equal(probe().discovery.references[0].error,'name collision')
})

test('public catalog links keep Button state, delegated layout, Alert type and Composer slots separate',()=>{
  const catalog = Object.assign({},...['00-foundations','00-semantic.dark','01-primitives','02-controls',
    '03-overlays','05-product-units'].map(file=>JSON.parse(readFileSync(
      new URL('../token_catalog/'+file+'.tokens.json',import.meta.url),'utf8'))))
  const [press,padding,size,shell] = run(catalog,
    {property:'color',value:'var(--sys-color-ready)'},
    {property:'padding-block',value:'var(--base-space-px-8)'},
    {part:'text',property:'font-size',value:'var(--base-type-size-px-13)'},
    {part:'shell',property:'padding-top',value:'var(--base-space-px-18)'}
  ).rows.map(row=>row.discovery)
  const [deny,arrows,glow] = run(catalog,
    {property:'color',value:'var(--nc-danger-control-ink)'},
    {property:'color',value:'var(--nc-ready)'},
    {property:'opacity',value:'var(--sys-press-glow-opacity)'}
  ).rows.map(row=>row.discovery)
  const danger = deny.roles.find(r=>r.press==='dangerText')
  const pager = arrows.roles.find(r=>r.press==='pager')
  assert.deepEqual(danger.hosts.map(h=>h.slot),['contents.permission.actions.deny'])
  assert.deepEqual(pager.hosts.map(h=>h.slot).sort(),['contents.question.pager.next','contents.question.pager.previous'])
  assert.deepEqual(pager.chain,['sys.color.ready','base.color.ready'])
  assert.ok(danger.missing.includes('press context'))
  assert.ok(pager.missing.includes('approved press'))
  assert.deepEqual(glow.roles.filter(r=>r.press).map(r=>r.press).sort(),['dangerText','pager'])
  const tonal = press.roles.find(r=>r.variant==='tonal' && r.state==='pressed')
  assert.equal(tonal.paint,'glass-pressed')
  assert.deepEqual(tonal.chain,['sys.color.ready','base.color.ready'])
  assert.ok(tonal.hosts.some(h=>h.host==='overlays.shared.alert' && h.slot==='contents.question.choices.answer'))
  assert.ok(tonal.missing.includes('component'))
  assert.ok(padding.roles.some(r=>r.layout==='answerLayout' && r.component==='controls.shared.button'))
  assert.ok(size.roles.some(r=>r.slot==='contents.question.text.size' && r.basis==='dependency'))
  assert.ok(shell.roles.some(r=>r.slot==='slotRoles.shell.paddingTop' && r.basis==='dependency'))
})
test('legacy kit classes can suggest a family and variant but cannot certify an owner',()=>{
  const catalog = fixture()
  const observation = {kind:'matched-rules',platform:'desktop',declarations:[{...place,selectors:['.row'],part:'.row',state:[]}],
    elements:[{classes:'row kit-action kit-action--quiet'},{classes:'kit-action--quiet'}],
    rows:[0,1].map(ordinal=>({ordinal,occurrence:'press'}))}
  const [kit,other] = inspectMountedRoles(observation,catalog).results
  assert.deepEqual(kit.discovery.hints,[{name:'kit-action',component:'controls.desktop.action',variants:['quiet']}])
  assert.deepEqual(other.discovery.hints,[])
  assert.equal(kit.discovery.status,'incomplete')
  assert.deepEqual(kit.candidates,[])
})

test('an explicit recipe slot can be discovered from its selector even when the token is wrong',()=>{
  const catalog = fixture()
  meta(catalog.panels.question).contents.title={ink:'sys.ack'}
  const selectors=['.caelos-panels-question [data-part="title"]']
  const [correct,wrong] = run(catalog,...['ack','done'].map(key=>({
    selectors,property:'color',value:'var(--sys-'+key+')'
  }))).rows
  assert.equal(correct.discovery.status,'candidate')
  assert.ok(wrong.discovery.roles.some(r=>r.slot==='contents.title.ink' && r.token==='sys.ack'))
  assert.equal(wrong.discovery.status,'incomplete')
})
