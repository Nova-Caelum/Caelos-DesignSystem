// Run against two isolated immutable checkouts after checking each revision.
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {loadRule,compare,regression,sha} from '../../atelier-engine/lib/openeasel-improve.mjs'
import {rehearsal} from '../../atelier-engine/lib/openeasel-review.mjs'
const [base,checksFile,root]=process.argv.slice(2)
const read=name=>readFileSync('tests/fixtures/openeasel-review/'+name+'.json')
const raw=read('cases')
const report=JSON.parse(read('report'))
const receipt=JSON.parse(read('receipt'))
const policy={baseline:report.baseline,candidate:report.candidate,commitment:sha(raw),
  author:'openeasel-builder',reviewer:'color_oracle',
  reviewerKey:'dbed7454af6eb58228cc9bd70029d688ba3e388b3b50e07856628d14d5f63dda',
  checks:sha(readFileSync(checksFile))}
const checks=JSON.parse(readFileSync(checksFile))
assert.ok(checks.length && checks.every(c=>c.conclusion==='SUCCESS'))
const file='atelier-engine/lib/openeasel-lint.mjs'
const before=await loadRule(pathToFileURL(resolve(base,file)),policy.baseline)
const after=await loadRule(pathToFileURL(resolve(file)),policy.candidate)
const verified=compare(before,after,raw,policy.commitment)
assert.equal(JSON.stringify(verified),JSON.stringify(report))
const folder=mkdtempSync(join(root,'review-'))
const rules=new Map([before,after].map(r=>[r.version,r]))
let tip
function apply(op,data={}){
  const outcome=rehearsal(folder,policy,rules,{op,tip,...data})
  tip=outcome.tip
  return outcome
}
apply('initialize')
apply('pin',{run:'original'})
const bad=compare(before,{version:sha('reject-all'),lint:()=>({status:'failed',findings:[{rule:'color-conflict'}]})},raw,policy.commitment)
assert.equal(bad.pass,false)
apply('failed',{report:bad,reason:'Rejects valid controls'})
apply('promote',{report,receipt,checks:policy.checks})
apply('pin',{run:'reviewed'})
const request=regression()[0].request
const results=()=>['original','reviewed','restored'].map(run=>apply('lint',{run,request}).result.status)
assert.equal(apply('lint',{run:'reviewed',request}).result.status,'failed')
apply('rollback',{regression:sha(JSON.stringify(bad)),reason:'Simulated quality drop using the recorded reject-all control'})
const {pins}=apply('pin',{run:'restored'})
assert.deepEqual(results(),['clean','failed','clean'])
console.log(JSON.stringify({folder,policy,pins,results:results(),tip},null,2))
