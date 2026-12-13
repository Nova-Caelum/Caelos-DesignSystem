import {createHash} from 'node:crypto'
import {readFileSync, lstatSync, mkdirSync, existsSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {digest} from './guide-store.mjs'

const incidents = ['failure', 'ambiguous', 'expensive-success', 'excess-retries',
  'correction', 'false-match', 'deferral', 'regression']
const owners = ['extraction', 'matching', 'catalog', 'behavior', 'generator', 'tool',
  'guide-instructions', 'provider', 'verifier']
const labels = ['srgb-disagreement', 'identity', 'unsupported', 'missing-evidence',
  'budget', 'interruption', 'other']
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
  return ['#0000ff','#ff0000'].map((hex,index) => ({
    id: index ? 'valid' : 'reproducer', expected: index ? 'clean' : 'blocked',
    request:{type:'ir',artifact:{styles:[{node:'note',role:'{accent}'}]},platform:'desktop',
      bindings:[{pointer:'/styles/0/role',purpose:'/purposes/note',part:'note',state:'normal',property:'color'}],
      catalog:{purposes:{note:'{accent}'},accent:{$type:'color',$value:{colorSpace:'srgb',hex,components:[1,0,0]},
        $extensions:{'app.caelos':{status:'canon',platform:'shared'}}}}}
  }))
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
    } else if (i===1) copy.artifact.styles[0].role = '#ff0000'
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
