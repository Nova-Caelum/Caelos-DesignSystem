import {observeCascade} from '../atelier-engine/lib/openeasel-cascade.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {responsive,guard,cutoff,widths} from './fixtures/openeasel-responsive.mjs'
import {convert} from '../atelier-engine/lib/openeasel-convert.mjs'
import {generate} from '../atelier-engine/lib/openeasel-generate.mjs'
import {audit} from '../atelier-engine/lib/openeasel-audit.mjs'
import {lint,hash} from '../atelier-engine/lib/openeasel-lint.mjs'
import {verifyDelivery} from '../atelier-engine/lib/openeasel-package.mjs'
import {workflow} from '../atelier-engine/lib/openeasel-workflow.mjs'

const require=createRequire(import.meta.url)

function build(direction) {
  const {input}=responsive(direction)
  const conversion=convert(input)
  assert.equal(conversion.status,'clean',JSON.stringify(conversion.gaps))
  const request={...input,ir:conversion.ir}
  const output=generate(request)
  assert.equal(output.status,'clean')
  return {request,output}
}

test('a coordinated purpose and token swap cannot bypass independent catalog scope',()=>{
  for (const override of [{part:'.different'},{state:['hover']},{property:'border-color'},
    {variant:['.different']},{condition:[]}]) {
    const {request,output}=build()
    const {catalog}=request
    const copy=structuredClone(catalog.paint.desktop.alt)
    Object.assign(copy.$extensions['app.caelos'],override)
    catalog.paint.desktop.wrong=copy
    catalog.purposes.wrong='{paint.desktop.wrong}'
    request.policy.catalogPin=hash(catalog)
    const css=responsive().input.css
    const source={type:'source-css',artifact:css}
    assert.equal(lint({...request,...source}).status,'clean')
    request.bindings[1].purpose='/purposes/wrong'
    request.ir.styles[1].role=catalog.purposes.wrong
    request.ir.gate.bindings=hash(request.bindings)
    request.ir.gate.catalog=hash(catalog)
    const swap=text=>text.replace('--paint-desktop-alt','--paint-desktop-wrong')
    output.bindings[1].purpose='/purposes/wrong'
    for (const subject of [{...source,artifact:swap(css)},{type:'ir',artifact:request.ir},
        {type:'emitted-css',artifact:swap(output.files['components.css']),bindings:output.bindings}]) {
      const report=lint({...request,...subject})
      assert.equal(report.status,'failed')
      assert.deepEqual(report.findings.map(r=>r.rule),['owner-scope'])
    }
    assert.notEqual(generate(request).status,'clean')
    const bad=responsive().input
    assert.notEqual(convert({...bad,css:swap(css),bindings:request.bindings,catalog,policy:request.policy}).status,'clean')
  }
})

test('guard and emission order cannot be dropped, duplicated or changed',()=>{
  const {request,output}=build()
  const inspect=artifact=>audit({...request,artifact,type:'delivery'})
  assert.equal(inspect(output).status,'clean')
  const css=output.files['components.css']
  const [base,extra]=css.trim().split('\n')
  for(const changed of [css.replace(guard('min'),guard('max')),base+'\n'+extra.slice(guard('min').length+1,-1),
    extra+'\n'+base,css+extra,css.replace(guard('min'),'@supports (display: grid)'),css.slice(0,-2)]) {
    const artifact=structuredClone(output)
    artifact.files['components.css']=changed
    artifact.manifest.files['components.css']=hash(changed)
    assert.notEqual(inspect(artifact).status,'clean')
  }
  for(const condition of [null,[],['@media print'],[guard('max')],[guard('min'),guard('max')],guard('min')]) {
    const bad=structuredClone(request)
    bad.bindings[1].condition=condition
    bad.ir.gate.bindings=hash(bad.bindings)
    assert.notEqual(generate(bad).status,'clean')
    if (condition===null || typeof condition==='string' || condition.length>1 || condition[0]==='@media print') {
      bad.ir.styles[1].condition=condition
      assert.notEqual(lint({...bad,type:'ir',artifact:bad.ir}).status,'clean')
    }
  }
  const altered=responsive().input
  altered.bindings.reverse()
  assert.notEqual(convert(altered).status,'clean')
})

test('real browser on both sides and exactly at each inclusive width boundary',async()=>{
  for(const direction of ['min','max']) {
    const {output,request}=build(direction)
    const layer=verifyDelivery({output,request,name:'Choices'})
    const files={'tokens.css':layer,'source.css':output.files['components.css']}
    const samples=widths.map(width=>({id:'at'+width,width,height:width,
      root:{tag:'button',part:'title',attrs:{class:output.bindings[0].selector.slice(1)},text:'Sample'}}))
    const result=await observeCascade({platform:'desktop',files,order:Object.keys(files),samples})
    assert.deepEqual(result.gaps,[])
    for (const {id,width} of samples) {
      const winners=result.rows.filter(r=>r.sample===id&&r.file==='source.css'&&r.status==='winner')
      assert.equal(winners.length,1)
      const active=direction==='min'?width>=cutoff:width<=cutoff
      const tone=request.catalog.sys.desktop[active?'alt':'ink'].$value
      assert.equal(winners[0].resolved,tone)
      const rgb=tone.slice(1).match(/../g).map(hex=>parseInt(hex,16))
      assert.equal(winners[0].computed,'rgb('+rgb.join(', ')+')')
    }
  }
})

test('imported widths retain inactive, losing and winning observations through integration',async()=>{
  const base=join(dirname(dirname(require.resolve('typescript/package.json'))),'.cache')
  mkdirSync(base,{recursive:true})
  for(const full of ['both','small','large']) {
    const job=responsive()
    if (full!=='both') job.environment.samples=job.environment.samples.slice(full==='small'?0:2,full==='small'?1:3)
    const result=await workflow(mkdtempSync(join(base,'width-')),{job})
    if (full==='both') {
      assert.equal(result.phase,'review',JSON.stringify(result.reason))
      const {ownership}=result.handoff.canvas
      assert.equal(ownership.length,2)
      assert.equal(new Set(ownership.map(row=>row.occurrence)).size,2)
      for(const [i,row] of ownership.entries()) {
        assert.equal(row.source.length,1)
        assert.deepEqual(row.source[0].condition??[],row.condition??[])
        assert.deepEqual(row.samples.map(s=>s.status),i?['inactive','winner','winner']:['winner','loser','loser'])
        assert.ok(row.samples.every(s=>JSON.stringify(s.condition)===JSON.stringify(row.condition??[])))
        assert.equal(row.occurrence,result.analyze.report.integration.rows[i].occurrence)
      }
      const rows=result.measure.rows.filter(row=>row.file==='source.css')
      assert.deepEqual(rows.map(r=>r.status).sort(),['inactive','loser','loser','winner','winner','winner'])
    } else {
      assert.equal(result.phase,'held')
      if (full==='small') assert.ok(result.analyze.report.gaps.some(row=>row.reason==='No matched part across samples'))
      else assert.ok(result.measure.gaps.some(row=>row.reason==='no sampled winning width'))
    }
  }
})

test('package preflight protects the existing public exports and the new type names',()=>{
  const {output,request}=build()
  for (const name of ['Button','Props','Item'])
    assert.throws(()=>verifyDelivery({output,request,name}),/duplicate catalog export/)
})

test('the whole recipe policy also applies before direct generation',()=>{
  const {request}=build()
  const result=generate({...request,policy:{...request.policy,requiredParent:'Controls'}})
  assert.equal(result.status,'failed')
  assert.ok(result.audit.findings.some(row=>row.rule==='whole-recipe-required'))
})
