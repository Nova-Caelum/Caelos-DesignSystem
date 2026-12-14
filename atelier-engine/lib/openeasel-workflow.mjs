import { existsSync, mkdirSync, readFileSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { digest, journal, reconcile } from './guide-store.mjs'
import { runtime as guideRuntime } from './guide.mjs'
import { convert } from './openeasel-convert.mjs'
import { generate } from './openeasel-generate.mjs'
import { hash, media, trace, tokenName } from './openeasel-lint.mjs'
import { outsideVault, verifyDelivery } from './openeasel-package.mjs'
import { verifySignoff } from './openeasel-signoff.mjs'
import { audit } from './openeasel-audit.mjs'
import { observe } from './openeasel-observe.mjs'
import { bindAnalysis } from './openeasel-delta.mjs'

// Immutable input, one writer, one checkpoint per successful operation. Store
// native guide history in its own directory. Nothing here publishes a package.
function runtime() {
  const dir = new URL('./',import.meta.url)
  const names = readdirSync(dir).filter(n=>/^(openeasel.*|guide-store)\.mjs$/.test(n)).sort()
  names.push('craft-anchors.mjs','kind-vocabulary.mjs','../../scripts/behaviour-check/count-handlers.mjs')
  return hash([process.version,guideRuntime('pi'),guideRuntime('pydantic'),
    hash(readFileSync(new URL('../../package-lock.json',dir),'utf8')),
    ...names.map(n=>[n,hash(readFileSync(new URL(n,dir),'utf8'))])])
}

import { sampleTree } from './openeasel-samples.mjs'
import { checkWinners } from './openeasel-winners.mjs'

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
  const result = await observeCascade({renderer:environment.renderer,platform:conversion.ir.recipe.platform,files,order:Object.keys(files),
    samples:samples.map(({host,...view})=>({...view,root:sampleTree(input,conversion,host)}))})
  return checkWinners(result,browser,samples,input.bindings,terminals)
}

function validDeferral(item) {
  const text = s => typeof s==='string' && s.trim().length>0
  return text(item?.scope) && text(item.reason) && Array.isArray(item.occurrences) &&
    Array.from(item.occurrences).every(id=>text(id) && id===id.trim()) &&
    new Set(item.occurrences).size===item.occurrences.length
}

// Source-only jobs carry one copy of the environment and catalog. Derive
// input from the sealed analysis checkpoint, including after interruption.
function normalize(job) {
  if (Object.hasOwn(job,'input') || !job.analysis) return job
  if (Object.keys(job).some(k=>!['run','name','analysis','deferrals'].includes(k)))
    throw Error('supply source-only controls inside analysis')
  const {analysis}=job
  return {...job,environment:analysis.environment,
    additions:analysis.additions===undefined ? [] : analysis.additions}
}

function identity(job) {
  const supplied=Object.hasOwn(job,'input')
  const pin=supplied ? job.input?.policy?.catalogPin : job.analysis?.catalogPin
  const platform=supplied ? job.input?.platform : job.analysis?.platform
  if (typeof job.run!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(job.run) ||
      !pin || !platform || !job.environment ||
      !Array.isArray(job.additions) || !Array.isArray(job.deferrals) ||
      !Array.from(job.deferrals).every(validDeferral)) {
    throw Error('missing job, platform, catalog pin, environment or review scope')
  }
  return hash({job,runtime:runtime()})
}

function steps(job,state,root,projectPins) {
  const {environment,run,name,additions,deferrals} = job
  const input=()=>job.input ?? state.analyze.report.preparation.input
  const request = ()=>{
    const {catalog,bindings,policy}=input()
    return {catalog,bindings,policy,ir:state.convert.ir}
  }
  return {
    ...((job.analysis || job.input.entry!==undefined || job.input.stylesheet!==undefined || additions.length) && {
      analyze:async()=>{
        if (!job.analysis) throw Error('unverified additions or missing imported source analysis')
        if (Object.hasOwn(job.analysis,'project')) {
          const {project,catalogPin,platform,environment} = job.analysis
          if (Object.hasOwn(job,'input') || job.additions.length ||
              Object.keys(job.analysis).some(k=>!['project','catalog','catalogPin','platform','environment'].includes(k)) ||
              projectPins?.catalog!==catalogPin || platform!==project.platform || hash(environment)!==hash(project.samples))
            throw Error('unexpected project inputs or missing controller pins')
          const {analyzeProject}=await import('./openeasel-apply.mjs')
          const report=analyzeProject(root,job.analysis,projectPins)
          // Observations alone cannot supply an approved portable recipe.
          const gaps = report.plan.filter(row=>row.reasons.length)
            .map(({occurrence,reasons})=>({occurrence,reasons}))
          gaps.push(...report.runtime.gaps,{reason:'complete reviewed project recipe required'})
          return {report,status:'incomplete',gaps}
        }
        const {analyze}=await import('./openeasel-analyze.mjs')
        const report=await analyze(job.analysis)
        if (report.status!=='review') return {report,status:'incomplete',gaps:report.gaps}
        if (!job.input && !report.preparation.input)
          return {report,status:'incomplete',gaps:report.preparation.gaps}
        return {report,status:'clean',gaps:[]}
      }
    }),
    convert:()=>convert(input()),
    lint:()=>audit({...request(),type:'recipe',artifact:state.convert.ir,platform:input().platform}),
    measure:()=>measure(input(),state.convert,environment),
    ...(job.analysis && {integrate:()=>({
      status:'clean',integration:bindAnalysis({...job,input:input()},state.analyze.report,state.measure)
    })}),
    generate:()=>generate(request()),
    audit:()=>audit({...request(),type:'delivery',artifact:state.generate,platform:input().platform}),
    handoff:()=>{
      const {catalog,bindings}=input()
      const integration=state.integrate?.integration
      const output = state.generate
      const tokens = verifyDelivery({output,request:request(),name})
      const {manifest,ir,evidence,facts,uses} = state.convert
      const ownership = bindings.map((row,i)=>({
        ...row,source:uses.filter(u=>u.selector===row.selector && u.property===row.property && media(u)===media(row)),
        ...(integration && {occurrence:integration.bindings.find(b=>b.pointer===row.pointer).occurrence}),
        role:ir.styles[i].role,resolution:trace(catalog,ir.styles[i].role),
        target:output.bindings[i],samples:state.measure.rows.filter(r=>r.file==='source.css' && r.property===row.property &&
          r.selectors.length===1 && r.selectors[0]===row.selector && media(r)===media(row) &&
          (r.part===row.part || (r.part===null && r.status==='inactive')))
      }))
      return {version:1,status:deferrals.length?'incomplete':'clean',run,
        ...(deferrals.length && {gaps:deferrals.map(({scope,reason,occurrences})=>({scope,reason,occurrences}))}),
        input:state.identity,environment,manifest,
        palette:{name,request:request(),output,additions,tokens,...(integration && {integration})},
        canvas:{evidence,facts,ownership,deferrals,comparison:state.measure,
          findings:[state.lint,state.audit],interactions:'installed verification required'},
        engine:{events:output.manifest.trace.filter(n=>n.action),checks:state.events.slice(),
          distribution:'draft',approval:'pending'}}
    }
  }
}

// Only requested checks count. Retry a tool gap within the same scope, but
// never erase a demonstrated mismatch by overwriting its latest result.
function checkReports({events,intent:{payload}}) {
  if (digest(events)!==payload.events) throw Error('changed guide checks')
  const latest={}
  for (const {kind,result} of events) {
    if (!payload.scope.operations.includes(kind)) continue
    const {digest:pin,...report}=result ?? {}
    if (!['clean','incomplete','failed'].includes(report.status) || pin!==digest([kind,report]))
      throw Error('invalid guide check: '+kind)
    if (report.status==='failed') throw Error('failed guide check: '+kind)
    latest[kind]=result
  }
  if (digest(latest)!==digest(payload.results ?? {})) throw Error('inconsistent guide checks')
  for (const [kind,report] of Object.entries(latest))
    if (report.status!=='clean') throw Error('incomplete guide check: '+kind)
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
    checkReports(record)
    const {scope,kind,owner} = record.intent.payload
    const affected = state.handoff.canvas.ownership.filter(row=>row.part===scope.part &&
      scope.impact.length===1 && scope.impact[0]===row.pointer)
    if (affected.length!==1 || !['mapping','role'].includes(kind) || affected[0].role!==owner)
      throw Error('new candidate required')
    if (verification?.guide!==record.receipt.digest) throw Error('unreviewed guide')
  } finally { log.close() }
}

export async function workflow(folder,{job,action='start',seq,until='handoff',receipt},trust={}) {
  job=normalize(structuredClone(job))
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
    const plan = steps(job,state,root,trust.project)
    if (!Object.hasOwn(plan,until) || Object.hasOwn(state,until)) throw Error('invalid or completed target')
    for (const [stage,run] of Object.entries(plan)) {
      if (Object.hasOwn(state,stage)) continue
      let output
      try {output = await run()}
      catch (error) {output = {status:'incomplete',gaps:[error.message]}}
      state[stage] = output
      state.events.push({stage,input:hash(state.events.at(-1) ?? pin),output:hash(output),status:output.status})
      if (output.status!=='clean') {
        const owner = {audit:'lint',measure:'convert'}[stage] ?? stage
        const input=job.input ?? state.analyze?.report?.preparation?.input
        observe(root,owner,stage==='analyze' ? job.analysis ?? input : input,output)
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
