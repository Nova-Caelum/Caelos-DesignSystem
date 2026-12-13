// Local comparison rehearsal. This registry never changes the installed rules or the catalog.
import {createPublicKey, verify} from 'node:crypto'
import {readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync} from 'node:fs'
import {join} from 'node:path'
import {digest} from './guide-store.mjs'
import {sha} from './openeasel-improve.mjs'

function requireThat(ok, why) { if (!ok) throw Error(why) }
const fingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const policyName = 'isolated-lint'
export function checkReview(report, receipt, policy) {
  const {review,signature,publicKey} = receipt
  const der = Buffer.from(publicKey, 'base64')
  requireThat(sha(der) === policy.reviewerKey && policy.author && policy.reviewer &&
    policy.author !== policy.reviewer, 'independent reviewer required')
  const expected = {scope:policyName, reviewer:policy.reviewer, author:policy.author,
    reportHash:digest(report), decision:'accept'}
  requireThat(digest(review) === digest(expected) &&
    verify(null,Buffer.from(JSON.stringify(review)),
      createPublicKey({key:der,format:'der',type:'spki'}),Buffer.from(signature,'base64')), 'invalid review')
  const {scope,baseline,candidate,commitment,pass,rows} = report
  requireThat(scope === policyName && pass === true && baseline === policy.baseline &&
    commitment === policy.commitment && candidate === policy.candidate && baseline !== candidate &&
    [baseline,commitment,candidate].every(fingerprint) && rows.length >= 7 &&
    rows.every(r=>r.candidate.correct === true) && rows[0].old.correct === false &&
    ['clean','blocked'].every(x=>rows.some(r=>r.held && r.expected===x)), 'insufficient evidence')
  return expected.reportHash
}

// Caller supplies a trusted policy separately from the submitted report. History is append-only.
// Concurrent writers must retry on EEXIST. An incomplete write holds the registry for reconciliation.
export function rehearsal(folder, policy, rules, action) {
  const path = join(folder,'lint-review')
  if (action.op === 'initialize') {
    requireThat(fingerprint(policy.baseline) && rules.get(policy.baseline)?.version === policy.baseline,
      'missing baseline')
    mkdirSync(path,{mode:0o700})
  }
  requireThat(lstatSync(path).isDirectory(), 'invalid registry')
  const names = readdirSync(path)
  const pins = new Map()
  let tip = digest(policy), active = policy.baseline, stage = 'new', evidence
  function apply(event) {
    switch(event.op) {
      case 'initialize':
        requireThat(stage==='new','duplicate baseline')
        stage='baseline'
        break
      case 'failed':
        requireThat(stage!=='new' && event.report?.pass===false && event.reason?.trim(), 'failure needs evidence')
        break
      case 'promote':
        requireThat(stage==='baseline' && event.checks === policy.checks && fingerprint(policy.checks),
          'checks or release state')
        evidence = checkReview(event.report,event.receipt,policy)
        active = policy.candidate
        stage = 'promoted'
        break
      case 'rollback':
        requireThat(stage==='promoted' && event.reason?.trim() && fingerprint(event.regression),
          'rollback requires regression')
        active = policy.baseline
        stage = 'rolled-back'
        break
      case 'pin':
        requireThat(typeof event.run==='string' && event.run.trim() && !pins.has(event.run) &&
          stage!=='new', 'invalid or existing run')
        pins.set(event.run,{version:active,stage,review:stage==='promoted' ? evidence : null})
        break
      default: throw Error('unknown operation')
    }
  }
  for(let i=0;i<names.length;i++) {
    const file = join(path,i+'.json')
    requireThat(lstatSync(file).isFile(),'invalid history')
    const {previous,event,hash} = JSON.parse(readFileSync(file,'utf8'))
    requireThat(previous===tip && hash===digest([tip,event]),'changed history')
    apply(event)
    tip = hash
  }
  if (action.op==='lint') {
    const pin = pins.get(action.run)
    const rule = rules.get(pin?.version)
    requireThat(pin && rule?.version===pin.version, 'missing run or rule')
    return {...pin,run:action.run,tip,result:rule.lint(action.request)}
  }
  if (action.op!=='status') {
    const event = JSON.parse(JSON.stringify(action))
    if (event.op!=='initialize') requireThat(event.tip===tip,'stale update')
    apply(event)
    const hash = digest([tip,event])
    writeFileSync(join(path,names.length+'.json'),JSON.stringify({previous:tip,event,hash}),{flag:'wx',mode:0o600})
    tip=hash
  }
  requireThat(stage!=='new','missing baseline')
  return {scope:policyName,stage,active,tip,pins:Object.fromEntries(pins)}
}
