import {verify} from 'node:crypto'
import {hash} from './openeasel-lint.mjs'

// Engine custody only. The job, the guide and the request cannot supply the
// trusted public key. No signing key or publication path lives here.
export function approvalScope(candidate, verification) {
  const {additions,integration,request}=candidate.palette
  if (candidate.status !== 'clean' || candidate.canvas.deferrals.length ||
      !Array.isArray(additions) || (additions.length && !integration) ||
      (integration && (integration.requests!==hash(additions) || integration.report.status!=='review' ||
        integration.snapshot!==hash(request.catalog) || integration.baseline!==integration.report.integration.catalogPin ||
        integration.report.integration.additions.length!==additions.length)) ||
      candidate.palette.output.distribution !== 'draft') throw Error('unresolved candidate')
  const required = ['installed','visual','behavior','accessibility','compatibility']
  required.push('catalog')
  if (verification?.candidate !== hash(candidate) ||
      verification.catalog?.scope!==(integration ? hash(integration) : hash(request.catalog)) ||
      !required.every(k=>verification[k]?.status==='passed' &&
        typeof verification[k].evidence==='string' &&
        /^[a-f0-9]{64}$/.test(verification[k].evidence))) throw Error('missing verification')
  return {
    version:1, purpose:'OpenEasel final job review', run:candidate.run,
    candidate:hash(candidate), verification:hash(verification),
    output:hash(candidate.palette.output), additions:hash(candidate.palette.additions)
  }
}

export function verifySignoff(candidate, verification, receipt, trustedKey) {
  const scope = approvalScope(candidate,verification)
  return verifyReviewScope(scope, receipt, trustedKey)
}

export function verifyReviewScope(scope, receipt, trustedKey) {
  if (trustedKey?.type !== 'public' || trustedKey.asymmetricKeyType !== 'ed25519' ||
      receipt?.scope !== hash(scope) || typeof receipt.signature !== 'string' ||
      !verify(null,Buffer.from(receipt.scope),trustedKey,Buffer.from(receipt.signature,'base64'))) {
    throw Error('invalid or stale signoff')
  }
  return scope
}
