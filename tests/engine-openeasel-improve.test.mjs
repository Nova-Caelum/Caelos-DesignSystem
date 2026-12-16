import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdirSync,mkdtempSync,appendFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {createRequire} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {lint} from '../atelier-engine/lib/openeasel-lint.mjs'
import {capture,regression,planted,sha,compare} from '../atelier-engine/lib/openeasel-improve.mjs'
import {checkReview,rehearsal} from '../atelier-engine/lib/openeasel-review.mjs'

const read = name=>readFileSync(new URL('./fixtures/openeasel-review/'+name+'.json',import.meta.url))
const report = JSON.parse(read('report'))
const raw = read('cases')
const receipt = JSON.parse(read('receipt'))
const policy = {baseline:report.baseline,candidate:report.candidate,commitment:sha(raw),author:'openeasel-builder',
  reviewer:'color_oracle',reviewerKey:'dbed7454af6eb58228cc9bd70029d688ba3e388b3b50e07856628d14d5f63dda',
  checks:sha('unit-test-only')}
// A staged snapshot uses NODE_PATH. Creating a partial node_modules in
// the snapshot shadows the dependencies that the other fixtures use.
const modules = dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json')))
const root = join(modules,'.cache','isolated-review')
function fresh(){
  mkdirSync(root,{recursive:true})
  return mkdtempSync(join(root,'run-'))
}

test('capture is private, idempotent, append-only and offers a fresh synthetic regression',()=>{
  const folder = fresh()
  const incident = {owner:'verifier',kind:'false-match',cause:'srgb-disagreement',version:policy.baseline,
    evidence:{user:'private-name',record:'not shared'}}
  const [proposal] = capture(folder,[incident,incident,{...incident,kind:'correction'}])
  assert.deepEqual(proposal.observations,{'false-match':1,correction:1})
  assert.deepEqual(capture(folder,[]),[proposal])
  assert.doesNotMatch(JSON.stringify(proposal),/private-name|not shared/)
  assert.equal(proposal.rollback,policy.baseline)
  assert.deepEqual(proposal.tests.map(c=>lint(c.request).status),['failed','clean'])
  assert.throws(()=>capture(folder,[{...incident,cause:'private-name'}]),/invalid/)
  const db = new DatabaseSync(join(folder,'improvement','private.sqlite'))
  try {
    assert.throws(()=>db.exec("UPDATE observations SET body='changed'"),/immutable/)
    assert.throws(()=>db.exec("DELETE FROM observations"),/immutable/)
  } finally {db.close()}
})

test('repeat the released examples and audit independent signed results',()=>{
  assert.equal(checkReview(report,receipt,policy),sha(read('report')))
  assert.equal(report.rows.filter(r=>r.old.correct).length,14)
  assert.equal(report.rows.filter(r=>r.held).length,20)
  const cases = [...regression(),...planted(),...JSON.parse(raw)]
  assert.equal(cases.length,report.rows.length)
  // CLS-177: a path segment names a product area, not a platform. The signed examples
  // gave {ink.shared.title} no platform declaration, so lint now refuses that value as
  // unknown-platform and nothing else; once the value declares shared, each released
  // verdict holds again. The signed inputs stay byte-identical.
  const declared = request=>{
    const copy = structuredClone(request)
    copy.catalog.ink.shared.title.$extensions['app.caelos'].platform = 'shared'
    return copy
  }
  let undeclared = 0
  cases.forEach(({id,request,expected},i)=>{
    assert.equal(id,report.rows[i].id)
    assert.equal(sha(JSON.stringify(request)),report.rows[i].input)
    let result = lint(request)
    if (expected==='clean' && result.status!=='clean') {
      assert.deepEqual(result.unresolved.map(f=>[f.rule,f.subject]),[['unknown-platform','{ink.shared.title}']],id)
      assert.equal(result.findings.length,1,id)
      undeclared += 1
      result = lint(declared(request))
    }
    assert.equal(result.status==='clean',expected==='clean',id)
    if (!report.rows[i].old.correct) assert.ok(result.findings.some(f=>f.rule==='color-conflict'))
  })
  assert.equal(undeclared,10)
  const mutant = {version:sha('reject all'),lint:()=>({status:'failed',findings:[{rule:'color-conflict'}]})}
  const paired = compare({version:policy.candidate,lint},mutant,raw,policy.commitment)
  assert.equal(paired.pass,false)
  assert.ok(paired.rows.some(r=>!r.candidate.correct))
  assert.throws(()=>compare(mutant,mutant,raw,policy.commitment))
  assert.throws(()=>compare(mutant,{version:policy.candidate,lint},raw,sha('changed')))
})

test('review binds exact evidence, actor, scope, checks and candidate, including on restart',()=>{
  const folder=fresh()
  const rules = new Map([policy.baseline,policy.candidate].map(version=>[version,{version}]))
  const apply=action=>rehearsal(folder,policy,rules,action)
  const {tip}=apply({op:'initialize'})
  const promote={op:'promote',report,receipt,checks:policy.checks,tip}
  assert.throws(()=>checkReview(report,receipt,{...policy,author:policy.reviewer}),/independent/)
  assert.throws(()=>checkReview(report,receipt,{...policy,reviewerKey:sha('self')}),/independent/)
  assert.throws(()=>checkReview(report,receipt,{...policy,candidate:sha('unreviewed')}),/insufficient/)
  assert.throws(()=>apply({...promote,report:{...report,scope:'global'}}),/invalid review/)
  assert.throws(()=>apply({...promote,checks:null}),/checks/)
  assert.throws(()=>apply({...promote,receipt:{...receipt,signature:''}}),/invalid review/)
  const next=apply(promote)
  assert.throws(()=>apply(promote),/stale/)
  assert.throws(()=>apply({op:'rollback',tip:next.tip}),/regression/)
  const rollback=apply({op:'rollback',tip:next.tip,regression:sha('fault'),reason:'test regression'})
  assert.equal(rollback.active,policy.baseline)
  assert.throws(()=>apply({...promote,tip:rollback.tip}),/release state/)
  appendFileSync(join(folder,'lint-review','1.json'),'!')
  assert.throws(()=>apply({op:'status'}))
})
