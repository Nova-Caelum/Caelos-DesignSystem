import { existsSync, mkdirSync, readFileSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { journal, reconcile } from './guide-store.mjs'
import { runtime as guideRuntime } from './guide.mjs'
import { convert } from './openeasel-convert.mjs'
import { generate } from './openeasel-generate.mjs'
import { hash, trace, tokenName } from './openeasel-lint.mjs'
import { outsideVault, verifyDelivery } from './openeasel-package.mjs'
import { verifySignoff } from './openeasel-signoff.mjs'
import { audit } from './openeasel-audit.mjs'
import { observe } from './openeasel-observe.mjs'

// Immutable input, one writer, one checkpoint per successful operation. Store
// native guide history in its own directory. Nothing here publishes a package.
function runtime() {
  const dir = new URL('./',import.meta.url)
  const names = readdirSync(dir).filter(n=>/^(openeasel.*|guide-store)\.mjs$/.test(n)).sort()
  return hash([process.version,guideRuntime('pi'),guideRuntime('pydantic'),
    hash(readFileSync(new URL('../../package-lock.json',dir),'utf8')),
    ...names.map(n=>[n,hash(readFileSync(new URL(n,dir),'utf8'))])])
}

function sampleTree(input, conversion, host) {
  if (![host.id,host.label].every(s=>typeof s==='string' && s.trim()) ||
      typeof host.disabled !== 'boolean') throw Error('invalid observation inputs')
  const classes = new Map()
  for (const row of conversion.evidence.filter(r=>r.kind==='unchecked class')) {
    classes.set(row.node, input.source.slice(row.start,row.end).slice(11,-1))
  }
  function visit({tag,id,bindings,text,children}) {
    const attrs = {}
    if (classes.has(id)) attrs.class = classes.get(id)
    if (bindings.includes('disabled') && host.disabled) attrs.disabled = ''
    if (bindings.includes('current') && host.current) attrs['aria-current'] = 'page'
    if (bindings.includes('name')) attrs['aria-label'] = host.name
    if (bindings.includes('title') && host.hint) attrs.title = host.hint
    return {tag,part:id,attrs,text:text ? host.label : '',children:children.map(visit)}
  }
  return visit(conversion.ir.recipe.root)
}

async function measure(input, conversion, environment) {
  const {observeCascade} = await import('./openeasel-cascade.mjs')
  const {samples,browser,fonts} = environment
  if (!browser || fonts!=='browser-default' || !Array.isArray(samples) || !samples.length) throw Error('pin browser, browser-default fonts and samples')
  const terminals = []
  const declarations = input.bindings.map(({selector},i)=>{
    const role = conversion.ir.styles[i].role
    const {value} = trace(input.catalog,role)
    const token = tokenName(role.slice(1,-1).split('.'))
    const css = typeof value==='object' ? value.value+value.unit : String(value)
    if (!/^(?:#[0-9a-f]{3,8}|-?\d+(?:\.\d+)?(?:px|rem)?)$/i.test(css)) throw Error('unsupported terminal')
    terminals.push({token,css})
    return selector+'{'+token+':'+css+'}'
  })
  const files = {'tokens.css':[...new Set(declarations)].join('\n'),'source.css':input.css}
  const result = await observeCascade({platform:conversion.ir.recipe.platform,files,order:Object.keys(files),
    samples:samples.map(({host,...view})=>({...view,root:sampleTree(input,conversion,host)}))})
  if (result.browser!==browser) result.gaps.push({reason:'browser revision mismatch'})
  for (const {id} of samples) {
    const seen = new Set()
    for (const [i,{part,property,selector,state}] of input.bindings.entries()) {
      const {token,css}=terminals[i]
      const matches = result.rows.filter(r=>r.sample===id && r.part===part && r.property===property &&
        r.file==='source.css' && r.status==='winner' && r.winner===r.occurrence && r.visible &&
        state==='default' && !r.state.length && !r.condition.length && r.selectors.length===1 &&
        r.selectors[0]===selector && r.value.replace(/\s/g,'')==='var('+token+')' && r.resolved===css)
      if (matches.length!==1 || seen.has(matches[0].occurrence))
        result.gaps.push({part,property,id,reason:'missing distinct visible declaration or terminal mismatch'})
      else seen.add(matches[0].occurrence)
    }
  }
  return {...result,status:result.gaps.length?'incomplete':'clean'}
}

function identity(job) {
  if (typeof job.run!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(job.run) ||
      !job.input?.policy?.catalogPin || !job.input.platform || !job.environment ||
      !Array.isArray(job.additions) || !Array.isArray(job.deferrals) ||
      job.deferrals.some(d=>!d.scope || !d.reason || !Array.isArray(d.occurrences) ||
        !d.occurrences.length || !d.occurrences.every(id=>typeof id==='string' && id.trim()))) {
    throw Error('missing job, platform, catalog pin, environment or review scope')
  }
  return hash({job,runtime:runtime()})
}

function steps(job,state) {
  const {input,environment,run,name,additions,deferrals} = job
  const {catalog,bindings,policy,platform} = input
  const request = ()=>({catalog,bindings,policy,ir:state.convert.ir})
  return {
    convert:()=>convert(input),
    lint:()=>audit({...request(),type:'recipe',artifact:state.convert.ir,platform}),
    measure:()=>measure(input,state.convert,environment),
    generate:()=>generate(request()),
    audit:()=>audit({...request(),type:'delivery',artifact:state.generate,platform}),
    handoff:()=>{
      if (additions.length) throw Error('unverified additions require separate integration and review')
      const output = state.generate
      const tokens = verifyDelivery({output,request:request(),name})
      const {manifest,ir,evidence,facts,uses} = state.convert
      const ownership = bindings.map((row,i)=>({
        ...row,source:uses.filter(u=>u.selector===row.selector && u.property===row.property),
        role:ir.styles[i].role,resolution:trace(catalog,ir.styles[i].role),
        target:output.bindings[i],samples:state.measure.rows.filter(r=>r.part===row.part && r.property===row.property)
      }))
      return {version:1,status:deferrals.length?'incomplete':'clean',run,
        input:state.identity,environment,manifest,
        palette:{name,request:request(),output,additions,tokens},
        canvas:{evidence,facts,ownership,deferrals,comparison:state.measure,
          findings:[state.lint,state.audit],interactions:'installed verification required'},
        engine:{events:output.manifest.trace.filter(n=>n.action),checks:state.events.slice(),
          distribution:'draft',approval:'pending'}}
    }
  }
}

function checkGuidance(root,state,verification) {
  const dir = join(root,'guide')
  if (!state.guided && !existsSync(dir)) {
    if (verification && Object.hasOwn(verification,'guide')) throw Error('unexpected guide')
    return
  }
  if (!state.guided || !lstatSync(dir).isDirectory()) throw Error('unbound guide')
  const log = journal(dir,false)
  try {
    log.lock()
    const record = log.read()
    if (record.run!==state.run || record.phase!=='complete' || !record.receipt ||
        record.runtime!==guideRuntime(record.adapter) || record.intent?.id!==record.receipt.id ||
        record.identity!==state.guided || record.receipt.digest!==record.intent?.digest ||
        !reconcile(dir,record.identity,record.intent,()=>true)?.reused) throw Error('unresolved guide')
    const {scope,kind,owner} = record.intent.payload
    const affected = state.handoff.canvas.ownership.filter(row=>row.part===scope.part)
    if (!affected.length || !['mapping','role'].includes(kind) || affected.some(row=>row.role!==owner))
      throw Error('new candidate required')
    if (verification?.guide!==record.receipt.digest) throw Error('unreviewed guide')
  } finally { log.close() }
}

export async function workflow(folder,{job,action='start',seq,until='handoff',receipt},trust={}) {
  const root = outsideVault(folder)
  const dir = join(root,'workflow')
  const fresh = action==='start'
  if (!['start','resume','status','cancel','signoff'].includes(action)) throw Error('unexpected action')
  const pin = identity(job)
  if (fresh) {
    if (existsSync(dir)) throw Error('existing job, resume explicitly')
    mkdirSync(dir,{mode:0o700})
  }
  if (!lstatSync(dir).isDirectory()) throw Error('unsafe job')
  const db = journal(dir,fresh)
  try {
    db.lock()
    let state
    if (fresh) {
      state = {seq:0,run:job.run,identity:pin,events:[],phase:'running'}
      db.save('start',state)
      db.lock()
    }
    state = db.read()
    if (state.identity!==pin) throw Error('stale inputs or tools')
    if (!fresh && action!=='status' && seq!==state.seq) throw Error('stale checkpoint')
    const result = ()=>({...state,restored:!fresh})
    if (action==='status' && trust.investigation) {
      if (!['held','review'].includes(state.phase)) throw Error('closed investigation')
      const turn = await trust.investigation(result())
      if (turn.start) {
        if (state.guided) throw Error('guide already bound')
        state.guided = turn.identity
        db.save('investigation',state)
      }
      return turn.result
    }
    if (action==='status') return result()
    if (action==='signoff') {
      if (state.phase!=='review') throw Error('no candidate awaiting review')
      checkGuidance(root,state,trust.verification)
      state.scope = verifySignoff(state.handoff,trust.verification,receipt,trust.publicKey)
      state.receipt = receipt
      state.phase = 'signed'
      db.save('signoff',state)
      return result()
    }
    if (action==='cancel' && ['running','review','held'].includes(state.phase)) {
      state.phase = 'cancelled'
      db.save('cancel',state)
      return result()
    }
    if (state.phase!=='running') throw Error('job already '+state.phase)
    const plan = steps(job,state)
    if (!Object.hasOwn(plan,until) || Object.hasOwn(state,until)) throw Error('invalid or completed target')
    for (const [stage,run] of Object.entries(plan)) {
      if (Object.hasOwn(state,stage)) continue
      let output
      try {output = await run()}
      catch (error) {output = {status:'incomplete',gaps:[error.message]}}
      state[stage] = output
      state.events.push({stage,input:hash(state.events.at(-1) ?? pin),output:hash(output),status:output.status})
      if (output.status!=='clean') {
        const owner = {audit:'lint',measure:'convert',handoff:'generate'}[stage] ?? stage
        observe(root,owner,job.input,output)
        state.phase = 'held'
        state.reason = {stage,status:output.status,gaps:output.gaps ?? output.findings ?? []}
      } else if (stage==='handoff') state.phase = 'review'
      db.save(stage,state)
      if (stage===until || state.phase!=='running') return result()
      db.lock()
      const saved = db.read()
      if (saved.seq!==state.seq || hash(saved)!==hash(state)) throw Error('checkpoint conflict')
    }
    throw Error('invalid cursor')
  } finally {db.close()}
}
