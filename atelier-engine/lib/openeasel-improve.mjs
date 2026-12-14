import {createHash} from 'node:crypto'
import {readFileSync, lstatSync, mkdirSync, existsSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {hash as fingerprint} from './openeasel-hash.mjs'
import {digest} from './guide-store.mjs'

const incidents = ['failure', 'ambiguous', 'expensive-success', 'excess-retries',
  'correction', 'false-match', 'deferral', 'regression']
const owners = ['extraction', 'matching', 'catalog', 'behavior', 'generator', 'tool',
  'guide-instructions', 'provider', 'verifier']
const labels = ['srgb-disagreement', 'identity', 'unsupported', 'missing-evidence',
  'budget', 'interruption', 'other', 'binding', 'alias', 'cascade', 'purpose',
  'control', 'state', 'ambiguous', 'catalog-owner', 'incorrect-assignment']
export const sha = data => createHash('sha256').update(data).digest('hex')
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

// Keep raw evidence local to one job. Only finite labels and aggregate counts leave this store.
export function capture(folder, events) {
  if (!Array.isArray(events)) throw Error('expected observations')
  for (const {kind, owner, cause, version, evidence} of events) {
    if (!incidents.includes(kind) || !owners.includes(owner) || !labels.includes(cause) ||
      !hash(version) || evidence == null) throw Error('invalid observation')
  }
  const dir = join(folder, 'improvement')
  if (!existsSync(dir)) mkdirSync(dir, {mode:0o700})
  const file = join(dir, 'private.sqlite')
  if (!lstatSync(dir).isDirectory() || (existsSync(file) && !lstatSync(file).isFile())) throw Error('unsafe evidence path')
  const db = new DatabaseSync(file, {allowExtension:false})
  try {
    db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS observations(id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT UNIQUE, body TEXT);
      CREATE TRIGGER IF NOT EXISTS immutable BEFORE UPDATE ON observations BEGIN SELECT raise(ABORT,'immutable'); END;
      CREATE TRIGGER IF NOT EXISTS keep BEFORE DELETE ON observations BEGIN SELECT raise(ABORT,'immutable'); END;`)
    const add = db.prepare('INSERT INTO observations(hash,body) VALUES(?,?) ON CONFLICT(hash) DO NOTHING')
    for (const event of events) add.run(digest(event), JSON.stringify(event))
    const groups = new Map()
    const rows = db.prepare('SELECT * FROM observations ORDER BY id').all()
    for (const row of rows) {
      if (sha(row.body) !== row.hash) throw Error('changed evidence')
      const {owner, cause, version, kind} = JSON.parse(row.body)
      const key = digest([owner,cause,version])
      const group = groups.get(key) ?? {owner,cause,version,observations:{}}
      group.observations[kind] = (group.observations[kind] ?? 0) + 1
      groups.set(key, group)
    }
    db.exec('COMMIT')
    return [...groups.values()].map(propose)
  } finally {db.close()}
}

// Never copy an incoming payload into a proposed test. Generate a fresh synthetic pair.
export function regression() {
  const fixture = new URL('../../tests/fixtures/openeasel-review/synthetic.json', import.meta.url)
  const cases = JSON.parse(readFileSync(fixture,'utf8'))
  return cases
}

function propose(group) {
  const base = {...group, rollback:group.version, state:'needs-evidence'}
  if (group.owner !== 'verifier' || group.cause !== 'srgb-disagreement') return base
  const proposal = {...base, state:'proposed', users:'Consumers of direct and aliased sRGB object tokens',
    gain:'Reject contradictory representations while retaining valid spellings.',
    change:'Compare the expanded hexadecimal RGBA bytes to nearest sRGB bytes with default opaque alpha.',
    tests:regression()}
  return {...proposal, proposal:digest(proposal)}
}

export function planted() {
  const request = regression()[1].request
  return ['wrong-role','literal','alias-cycle'].map((id,i)=>{
    const copy = structuredClone(request)
    if (!i) {
      copy.catalog.other = structuredClone(copy.catalog.accent)
      copy.artifact.styles[0].role = '{other}'
    } else if (i===1) copy.artifact.styles[0].role = copy.catalog.accent.$value.hex
    else copy.catalog.accent.$value = '{accent}'
    return {id,request:copy,expected:'blocked'}
  })
}

export async function loadRule(url, pin) {
  const version = sha(readFileSync(url))
  if (pin !== version) throw Error('rule revision mismatch')
  const module = new URL(url)
  module.searchParams.set('pin',pin)
  const {lint} = await import(module)
  if (sha(readFileSync(url)) !== pin) throw Error('rule changed while loading')
  return {version,lint}
}

export function compare(before, after, raw, commitment) {
  if (sha(raw)!==commitment || before.version===after.version) throw Error('invalid comparison')
  const held = JSON.parse(raw)
  if (!['blocked','clean'].every(x => held.some(c=>c.expected===x))) throw Error('missing controls')
  const cases = [...regression(), ...planted(), ...held]
  if (new Set(cases.map(c=>c.id)).size !== cases.length) throw Error('duplicate id')
  const rows = cases.map(({id,request,expected},index)=>{
    if (!['blocked','clean'].includes(expected)) throw Error('invalid oracle')
    function evaluate(rule) {
      const result = rule.lint(structuredClone(request))
      const correct = expected==='clean' ? result.status==='clean' :
        ['failed','incomplete'].includes(result.status) && result.findings.length>0
      return {correct,result}
    }
    return {id,input:digest(request),expected,held:index>=5,old:evaluate(before),candidate:evaluate(after)}
  })
  const pass = !rows[0].old.correct && rows[0].candidate.result.findings.some(f=>f.rule==='color-conflict') &&
    rows.every(r=>r.candidate.correct) && rows.slice(1,5).every(r=>r.old.correct &&
      (r.expected==='clean' || [r.old,r.candidate].every(t=>t.result.findings.some(f=>f.rule===r.id))))
  return {scope:'isolated-lint',baseline:before.version,candidate:after.version,commitment,pass,rows}
}

// One regression case per source declaration. Keep every application (including
// losing longhands) private, never feed a correction back into the matcher.
const routes = new Map(Object.entries({
  binding:'extraction',alias:'extraction',cascade:'extraction',purpose:'matching',
  ambiguous:'matching',control:'behavior',state:'behavior','catalog-owner':'catalog',
  'incorrect-assignment':'matching'
}))

function cases(batch) {
  const {reports,version,pin} = batch
  if (!hash(version) || !reports.length || pin!==fingerprint({version,reports}))
    throw Error('stale predictions')
  const seen = new Set(), grouped = new Map()
  for (const report of reports) {
    for (const row of report.results) {
      const key = JSON.stringify([row.occurrence,row.sample,row.ordinal])
      if (!row.occurrence || seen.has(key)) throw Error('invalid or duplicate application')
      seen.add(key)
      if (!grouped.has(row.occurrence)) grouped.set(row.occurrence,[])
      grouped.get(row.occurrence).push(row)
    }
  }
  return grouped
}

function record(folder,batch,grouped,failures,commitment,fields) {
  const events = []
  for (const [occurrence,causes] of failures) {
    const rows = grouped.get(occurrence)
    for (const [cause,kind] of causes) {
      const evidence = {occurrence,rows,predictions:batch.pin,
        ...(commitment && {commitment,fields:[...fields.get(occurrence)].sort()}),regression:fingerprint([occurrence,
        rows.map(r=>[r.sample,r.ordinal])])}
      events.push({version:batch.version,owner:routes.get(cause),cause,kind,evidence})
    }
  }
  return capture(folder,events)
}

export function captureDeclarations(folder,batch) {
  const grouped = cases(batch), failures = new Map()
  for (const [id,rows] of grouped) {
    const causes = new Map()
    for (const {assignment,reason,catalog} of rows) {
      if (!assignment) causes.set(reason,reason==='ambiguous'?'ambiguous':'failure')
      if (catalog.candidates.length!==1) {
        const ambiguous = catalog.candidates.length>1 || catalog.discovery.status==='ambiguous'
        if (ambiguous || !causes.has('catalog-owner'))
          causes.set('catalog-owner',ambiguous?'ambiguous':'deferral')
      }
    }
    failures.set(id,causes)
  }
  return record(folder,batch,grouped,failures)
}

// Verifier side only. The caller supplies a separately committed reference.
// No partial credit, extra keys, dropped samples or swapped observation sets.
export function evaluateDeclarations(folder,batch,reference,commitment) {
  if (!hash(commitment) || sha(reference)!==commitment) throw Error('changed reference')
  const grouped = cases(batch), failures = new Map(), scores = []
  const remaining = new Set(grouped.keys()), fields = new Map()
  for (const {id,apps} of JSON.parse(reference)) {
    if (!remaining.delete(id) || apps.length!==grouped.get(id).length) throw Error('changed declarations')
    const rows = new Map(grouped.get(id).map(row=>[JSON.stringify([row.sample,row.ordinal]),row]))
    const wrong = new Set()
    let missing = false
    for (const {sample,ordinal,...expected} of apps) {
      const key = JSON.stringify([sample,ordinal]), row = rows.get(key)
      if (!rows.delete(key)) throw Error('changed applications')
      if (!row.assignment) missing = true
      else for (const name of new Set([...Object.keys(expected),...Object.keys(row.assignment)])) {
        if (!Object.hasOwn(expected,name) || !Object.hasOwn(row.assignment,name) ||
            fingerprint([row.assignment[name]])!==fingerprint([expected[name]])) wrong.add(name)
      }
    }
    if (wrong.size) {
      fields.set(id,wrong)
      const causes = new Map()
      for (const name of wrong) {
        const reason = new Map([['aliases','alias'],['cascade','cascade'],['action','control'],
          ['current','state'],['states','state'],['condition','state'],['component','binding']]).get(name)
        causes.set(reason??'incorrect-assignment','false-match')
      }
      failures.set(id,causes)
    }
    scores.push({id,result:wrong.size?'incorrect':missing?'abstained':'correct'})
  }
  if (remaining.size || !scores.length) throw Error('incomplete reference')
  record(folder,batch,grouped,failures,commitment,fields)
  return {commitment,pin:batch.pin,version:batch.version,
    inputs:fingerprint(batch.reports.map(r=>[r.observation,r.catalogPin])),scores}
}

export function improvedDeclarations(before,after) {
  if (!hash(before.commitment) || before.commitment!==after.commitment || before.version===after.version ||
      before.inputs!==after.inputs || before.scores.length!==after.scores.length) return false
  let gain = false
  for (const [i,{id,result}] of before.scores.entries()) {
    const next = after.scores[i]
    if (id!==next.id || (result!==next.result && next.result!=='correct')) return false
    if (result!=='correct' && next.result==='correct') gain = true
  }
  return gain
}
