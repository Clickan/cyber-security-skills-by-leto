import { createPublicKey, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const KNOWN_SELECTORS = Object.freeze(['google', 'selector1', 'selector2', 's1', 's2', 'k1', 'k2', 'k3', 'default', 'dkim', 'mail'])
const strictLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const looseLabel = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?$/
function hostname(raw, loose = false) {
  if (typeof raw !== 'string') return null
  const name = raw.toLowerCase().replace(/\.$/, '')
  const labels = name.split('.')
  if (name.length > 253 || labels.length < 2 || !labels.every(label => (loose ? looseLabel : strictLabel).test(label))) return null
  if (!loose && (isIP(name) || /^\d+$/.test(labels.at(-1)))) return null
  return name
}
const absent = result => result.state === 'nxdomain' || result.state === 'nodata'
const failed = result => !absent(result) && result.state !== 'ok'
const records = result => result.value.filter(rr => Array.isArray(rr) && rr.every(chunk => typeof chunk === 'string')).map(rr => rr.join(''))
const spfRecords = result => records(result).filter(rr => /^v=spf1(?:\s|$)/i.test(rr))
const version = (record, value) => new RegExp(`^\\s*v\\s*=\\s*${value}\\s*(?:;|$)`, 'i').test(record)
function tags(record) {
  const result = new Map()
  for (const part of record.split(';')) {
    const match = /^\s*([a-z][a-z0-9]*)\s*=\s*(.*?)\s*$/i.exec(part)
    if (match && !result.has(match[1].toLowerCase())) result.set(match[1].toLowerCase(), match[2])
  }
  return result
}
function hasDuplicateTag(record) {
  const seen = new Set()
  for (const part of record.split(';')) {
    const match = /^\s*([a-z][a-z0-9]*)\s*=\s*(.*?)\s*$/i.exec(part)
    if (!match) continue
    const name = match[1].toLowerCase()
    if (seen.has(name)) return true
    seen.add(name)
  }
  return false
}
const under = (name, suffix) => name === suffix || name.endsWith(`.${suffix}`)
const errorResult = error => ({ ok: false, error })
const dnsLabels = { ENOTFOUND: 'nxdomain', ENONAME: 'nxdomain', ENODATA: 'nodata', ETIMEOUT: 'timeout', ETIMEDOUT: 'timeout', ESERVFAIL: 'servfail', EREFUSED: 'refused' }

export async function auditEmailAuth(rawDomain, selectors, resolver, options = {}) {
  if (rawDomain === undefined || !Array.isArray(selectors) || selectors.length > 10) return errorResult('missing-arg')
  const domain = hostname(rawDomain)
  if (!domain) return errorResult('invalid-domain')
  const user = []
  for (const raw of selectors) {
    if (typeof raw !== 'string') return errorResult('invalid-selector')
    const selector = raw.toLowerCase()
    const labels = selector.split('.')
    if (labels.length > 3 || !labels.every(label => strictLabel.test(label)) || `${selector}._domainkey.${domain}`.length > 253) return errorResult('invalid-selector')
    if (!user.includes(selector)) user.push(selector)
  }
  const deadline = Date.now() + (options.deadlineMs ?? 60000)
  const maxQueries = Number.isInteger(options.maxQueries) && options.maxQueries > 0 ? options.maxQueries : 150
  let queries = 0
  let truncated = false
  async function query(method, name) {
    if (!hostname(name, true)) { truncated = true; return { state: 'truncated', value: [] } }
    if (Date.now() >= deadline) return { state: 'timeout', value: [] }
    if (queries >= maxQueries) { truncated = true; return { state: 'truncated', value: [] } }
    queries++
    let timer
    try {
      const value = await Promise.race([
        Promise.resolve().then(() => resolver[method](name)),
        new Promise((_, reject) => { timer = setTimeout(() => reject({ code: 'ETIMEOUT' }), Math.max(0, deadline - Date.now())) }),
      ])
      return { state: 'ok', value: Array.isArray(value) ? value : [] }
    } catch (error) {
      // Resolver messages can contain untrusted answers and secrets.
      return { state: Object.hasOwn(dnsLabels, error?.code) ? dnsLabels[error.code] : 'network', value: [] }
    } finally {
      clearTimeout(timer)
    }
  }
  const apexTxt = await query('resolveTxt', domain)
  const apexMx = await query('resolveMx', domain)
  const initialDmarc = await query('resolveTxt', `_dmarc.${domain}`)
  if ([apexTxt, apexMx, initialDmarc].every(result => ['timeout', 'servfail', 'refused', 'network'].includes(result.state))) return errorResult('dns-unavailable')

  const spf = {
    status: 'none', dnsError: null, all: 'none', allSource: 'none', redirect: false, ptr: false, macros: false,
    lookups: 0, lookupLimitExceeded: false, voidLookups: 0, voidLimitExceeded: false, includeErrors: 0,
    syntaxErrors: 0, loop: false, truncated: false, permerror: false,
    mechanisms: { ip4: 0, ip6: 0, include: 0, a: 0, mx: 0, exists: 0, ptr: 0 }, includeDomains: [],
  }
  let spfQueries = 0
  async function spfQuery(method, name) {
    if (spfQueries >= 40) { spf.truncated = true; return { state: 'truncated', value: [] } }
    spfQueries++
    const result = await query(method, name)
    if (failed(result)) spf.truncated = true
    return result
  }
  async function evaluate(record, current, ancestors, depth) {
    const path = new Set([...ancestors, current])
    const terms = record.trim().split(/\s+/).slice(1)
    let all = 'none'
    let redirect = null
    const modifiers = new Set()
    for (const term of terms) {
      const modifier = /^([a-z][a-z0-9_.-]*)=(.*)$/i.exec(term)
      if (modifier) {
        const name = modifier[1].toLowerCase()
        if (['redirect', 'exp'].includes(name)) {
          if (modifiers.has(name)) spf.syntaxErrors++
          else { modifiers.add(name); if (name === 'redirect') redirect = modifier[2] }
        }
        continue
      }
      const match = /^([+~?-]?)([a-z0-9]+)(.*)$/i.exec(term)
      if (!match) { spf.syntaxErrors++; continue }
      const [, qualifier, rawKind, rest] = match
      const kind = rawKind.toLowerCase()
      if (kind === 'all' && !rest) { if (all === 'none') all = `${qualifier || '+'}all`; continue }
      if (!Object.hasOwn(spf.mechanisms, kind)) { spf.syntaxErrors++; continue }
      // Mechanisms after the first all are syntax-checked but never evaluated.
      const evaluated = all === 'none'
      if (evaluated && depth === 0) spf.mechanisms[kind]++
      if (kind === 'ip4' || kind === 'ip6') {
        const value = rest.slice(1)
        const slash = value.lastIndexOf('/')
        const address = slash < 0 ? value : value.slice(0, slash)
        const cidr = slash < 0 ? null : value.slice(slash + 1)
        const family = kind === 'ip4' ? 4 : 6
        if (!rest.startsWith(':') || isIP(address) !== family || (cidr !== null && (!/^(?:0|[1-9]\d{0,2})$/.test(cidr) || +cidr > (family === 4 ? 32 : 128)))) spf.syntaxErrors++
        continue
      }
      if (evaluated && kind === 'ptr') spf.ptr = true
      if (evaluated) spf.lookups++
      let target = current
      let spec = rest
      if (['a', 'mx'].includes(kind)) {
        const cidr = /^(?::([^/]+))?(?:\/(\d{1,3}))?(?:\/\/(\d{1,3}))?$/.exec(rest)
        if (!cidr || (cidr[2] !== undefined && +cidr[2] > 32) || (cidr[3] !== undefined && +cidr[3] > 128)) { spf.syntaxErrors++; continue }
        spec = cidr[1] ?? current
      } else if (kind === 'ptr' && !rest) spec = current
      else if (rest.startsWith(':')) spec = rest.slice(1)
      else { spf.syntaxErrors++; continue }
      if (spec.includes('%')) { if (evaluated) spf.macros = true; continue }
      target = hostname(spec, true)
      if (!target) { spf.syntaxErrors++; continue }
      if (!evaluated) continue
      if (depth === 0 && kind === 'include' && spf.includeDomains.length < 20 && !spf.includeDomains.includes(target)) spf.includeDomains.push(target)
      if (kind === 'ptr') continue
      if (kind === 'include') await follow(target)
      else if (kind === 'a') {
        const a = await spfQuery('resolve4', target)
        const aaaa = await spfQuery('resolve6', target)
        if (absent(a) && absent(aaaa)) spf.voidLookups++
      } else {
        const answer = await spfQuery(kind === 'mx' ? 'resolveMx' : 'resolve4', target)
        if (absent(answer)) spf.voidLookups++
      }
    }
    async function follow(target) {
      if (path.has(target)) { spf.loop = true; return 'none' }
      if (depth >= 10 || spfQueries >= 40) { spf.truncated = true; return 'none' }
      const answer = await spfQuery('resolveTxt', target)
      if (failed(answer)) return 'none'
      if (absent(answer)) spf.voidLookups++
      const found = spfRecords(answer)
      if (found.length !== 1) { spf.includeErrors++; return 'none' }
      return evaluate(found[0], target, path, depth + 1)
    }
    if (all === 'none' && redirect !== null) {
      spf.lookups++
      if (depth === 0) { spf.redirect = true; spf.allSource = 'redirect' }
      if (redirect.includes('%')) spf.macros = true
      else {
        const target = hostname(redirect, true)
        if (!target) spf.syntaxErrors++
        else all = await follow(target)
      }
    } else if (depth === 0 && all !== 'none') spf.allSource = 'record'
    return all
  }
  if (failed(apexTxt)) { spf.status = apexTxt.state === 'truncated' ? 'truncated' : 'error'; spf.dnsError = apexTxt.state === 'truncated' ? null : apexTxt.state }
  else {
    const found = spfRecords(apexTxt)
    spf.status = found.length === 0 ? 'none' : found.length === 1 ? 'one' : 'multiple'
    if (found.length === 1) spf.all = await evaluate(found[0], domain, new Set(), 0)
  }
  spf.lookupLimitExceeded = spf.lookups > 10
  spf.voidLimitExceeded = spf.voidLookups > 2
  spf.permerror = spf.status === 'multiple' || spf.lookupLimitExceeded || spf.voidLimitExceeded || spf.includeErrors > 0 || spf.syntaxErrors > 0 || spf.loop

  const dmarc = { status: 'none', dnsError: null, foundAt: null, inherited: false, queries: 1, incomplete: false, failedLevels: 0,
    tags: { p: null, sp: null, np: null, pct: null, t: null, adkim: null, aspf: null, fo: null, psd: null },
    invalidP: false, rua: [], ruf: [], uriInvalid: 0 }
  let dmarcRecord
  let remaining = domain.split('.')
  let dmarcAnswer = initialDmarc
  while (true) {
    if (failed(dmarcAnswer) && dmarc.queries === 1) {
      dmarc.status = dmarcAnswer.state === 'truncated' ? 'truncated' : 'error'
      dmarc.dnsError = dmarcAnswer.state === 'truncated' ? null : dmarcAnswer.state
      break
    }
    if (failed(dmarcAnswer)) { dmarc.failedLevels++; dmarc.incomplete = true }
    const found = records(dmarcAnswer).filter(rr => version(rr, 'DMARC1'))
    if (found.length === 1) {
      dmarc.status = 'one'; dmarc.foundAt = remaining.join('.'); dmarc.inherited = dmarc.foundAt !== domain; dmarcRecord = found[0]; break
    }
    if (found.length > 1 && dmarc.queries === 1) { dmarc.status = 'multiple'; break }
    if (remaining.length <= 1 || dmarc.queries >= 8) break
    remaining = remaining.slice(remaining.length >= 8 ? remaining.length - 7 : 1)
    dmarc.queries++
    dmarcAnswer = await query('resolveTxt', `_dmarc.${remaining.join('.')}`)
  }
  const authorization = new Map()
  function mailDomain(uri) {
    const address = uri.slice(7).split(/[!?]/)[0]
    const at = address.lastIndexOf('@')
    return at < 0 ? null : hostname(address.slice(at + 1), true)
  }
  if (dmarcRecord !== undefined) {
    const parsed = tags(dmarcRecord)
    const allowed = { p: ['none', 'quarantine', 'reject'], sp: ['none', 'quarantine', 'reject'], np: ['none', 'quarantine', 'reject'], t: ['y', 'n'], adkim: ['r', 's'], aspf: ['r', 's'], psd: ['y', 'n', 'u'] }
    for (const [key, values] of Object.entries(allowed)) {
      const value = parsed.get(key)?.toLowerCase()
      if (values.includes(value)) dmarc.tags[key] = value
    }
    const pct = parsed.get('pct')
    if (/^\d+$/.test(pct ?? '') && +pct <= 100) dmarc.tags.pct = +pct
    const fo = parsed.get('fo')?.toLowerCase()
    if (/^[01ds](?::[01ds])*$/.test(fo ?? '')) dmarc.tags.fo = fo
    dmarc.invalidP = dmarc.tags.p === null
    for (const key of ['rua', 'ruf']) {
      if (!parsed.has(key)) continue
      for (const uri of parsed.get(key).split(',').slice(0, 5).map(value => value.trim())) {
        if (!/^mailto:/i.test(uri)) { dmarc[key].push({ scheme: 'other', domain: null, external: null, authorization: null }); continue }
        const destination = mailDomain(uri)
        if (!destination) { dmarc.uriInvalid++; continue }
        const external = !under(destination, dmarc.foundAt)
        let auth = null
        if (external) {
          if (!authorization.has(destination)) {
            const answer = await query('resolveTxt', `${dmarc.foundAt}._report._dmarc.${destination}`)
            authorization.set(destination, failed(answer) ? 'unknown' : records(answer).some(rr => version(rr, 'DMARC1')) ? 'present' : 'absent')
          }
          auth = authorization.get(destination)
        }
        dmarc[key].push({ scheme: 'mailto', domain: destination, external, authorization: auth })
      }
    }
  }

  const dkim = { selectors: [], found: 0, checked: 0, wildcard: null }
  // A wildcard _domainkey record answers every selector, so candidate hits would not prove per-service DKIM.
  const probe = await query('resolveTxt', `x${randomBytes(8).toString('hex')}._domainkey.${domain}`)
  dkim.wildcard = failed(probe) ? null : records(probe).some(rr => tags(rr).has('p'))
  const providers = [['dkim.mail.microsoft', 'microsoft-365'], ['onmicrosoft.com', 'microsoft-365'], ['sendgrid.net', 'sendgrid'], ['mcsv.net', 'mailchimp'], ['dkim.amazonses.com', 'amazon-ses'], ['google.com', 'google'], ['googlehosted.com', 'google']]
  for (const selector of [...user, ...KNOWN_SELECTORS.filter(value => !user.includes(value))]) {
    const entry = { selector, source: user.includes(selector) ? 'user' : 'candidate', status: 'none', dnsError: null, delegated: false, provider: null, keyType: null, bits: null, testing: false }
    dkim.selectors.push(entry); dkim.checked++
    let target = `${selector}._domainkey.${domain}`
    const cname = await query('resolveCname', target)
    if (failed(cname)) { entry.status = cname.state === 'truncated' ? 'truncated' : 'error'; entry.dnsError = cname.state === 'truncated' ? null : cname.state; continue }
    if (cname.value.length) {
      target = hostname(cname.value[0], true)
      if (!target) { entry.status = 'invalid'; continue }
      entry.delegated = true
      entry.provider = providers.find(([suffix]) => under(target, suffix))?.[1] ?? 'other'
    }
    const answer = await query('resolveTxt', target)
    if (failed(answer)) { entry.status = answer.state === 'truncated' ? 'truncated' : 'error'; entry.dnsError = answer.state === 'truncated' ? null : answer.state; continue }
    const found = records(answer).filter(rr => tags(rr).has('p'))
    if (!found.length) continue
    if (found.length > 1) { entry.status = 'multiple'; continue }
    if (hasDuplicateTag(found[0])) { entry.status = 'invalid'; continue }
    const parsed = tags(found[0])
    entry.testing = (parsed.get('t') ?? '').toLowerCase().split(':').includes('y')
    if (parsed.has('v') && !version(found[0], 'DKIM1')) { entry.status = 'invalid'; continue }
    if (parsed.get('p') === '') { entry.status = 'revoked'; continue }
    const kind = (parsed.get('k') ?? 'rsa').toLowerCase()
    entry.keyType = ['rsa', 'ed25519'].includes(kind) ? kind : 'unknown'
    entry.status = 'invalid'
    if (entry.keyType === 'unknown') continue
    const encoded = parsed.get('p').replace(/\s/g, '')
    // Buffer's base64 decoder silently drops invalid characters.
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1 || (encoded.includes('=') && encoded.length % 4 !== 0)) continue
    const key = Buffer.from(encoded, 'base64')
    if (kind === 'ed25519') { if (key.length === 32) entry.status = 'found' }
    else {
      for (const type of ['spki', 'pkcs1']) {
        try {
          const publicKey = createPublicKey({ key, format: 'der', type })
          if (publicKey.asymmetricKeyType === 'rsa' && Number.isInteger(publicKey.asymmetricKeyDetails?.modulusLength)) {
            entry.bits = publicKey.asymmetricKeyDetails.modulusLength; entry.status = 'found'; break
          }
        } catch { /* Try the other supported RSA encoding. */ }
      }
    }
    if (entry.status === 'found') dkim.found++
  }

  const mx = { status: 'none', dnsError: null, count: 0, nullMx: false, nullMxWithOthers: false, providers: [] }
  if (failed(apexMx)) { mx.status = apexMx.state === 'truncated' ? 'truncated' : 'error'; mx.dnsError = apexMx.state === 'truncated' ? null : apexMx.state }
  else {
    mx.count = apexMx.value.length
    mx.nullMx = apexMx.value.some(rr => rr.priority === 0 && ['', '.'].includes(rr.exchange))
    mx.nullMxWithOthers = mx.nullMx && apexMx.value.some(rr => !(rr.priority === 0 && ['', '.'].includes(rr.exchange)))
    mx.status = mx.count ? mx.nullMx && !mx.nullMxWithOthers ? 'null' : 'present' : 'none'
    for (const rr of apexMx.value) {
      const name = hostname(rr.exchange, true)
      const provider = name && (['google.com', 'googlemail.com'].some(suffix => under(name, suffix)) ? 'google-workspace' : under(name, 'outlook.com') ? 'microsoft-365' : null)
      if (provider && !mx.providers.includes(provider)) mx.providers.push(provider)
    }
  }
  async function txtSection(name, value) {
    const answer = await query('resolveTxt', name)
    const found = records(answer).filter(rr => version(rr, value))
    return { status: failed(answer) ? answer.state === 'truncated' ? 'truncated' : 'error' : found.length === 0 ? 'none' : found.length === 1 ? 'one' : 'multiple', dnsError: failed(answer) && answer.state !== 'truncated' ? answer.state : null, found }
  }
  const sts = await txtSection(`_mta-sts.${domain}`, 'STSv1')
  const mtaSts = { status: sts.status, dnsError: sts.dnsError, id: null }
  if (sts.status === 'one') {
    const id = tags(sts.found[0]).get('id')
    if (/^[A-Za-z0-9]{1,32}$/.test(id ?? '')) mtaSts.id = id
    else mtaSts.status = 'invalid'
  }
  const rpt = await txtSection(`_smtp._tls.${domain}`, 'TLSRPTv1')
  const tlsRpt = { status: rpt.status, dnsError: rpt.dnsError, rua: [], uriInvalid: 0 }
  if (rpt.status === 'one') {
    const rua = tags(rpt.found[0]).get('rua')
    if (rua === undefined) tlsRpt.status = 'invalid'
    else for (const uri of rua.split(',').slice(0, 5).map(value => value.trim())) {
      let destination = null
      let scheme = null
      if (/^mailto:/i.test(uri)) { destination = mailDomain(uri); scheme = 'mailto' }
      else if (/^https:/i.test(uri)) {
        try { destination = hostname(new URL(uri).hostname, true); scheme = 'https' } catch { /* Malformed destinations are counted without echoing them. */ }
      }
      if (destination) tlsRpt.rua.push({ scheme, domain: destination })
      else tlsRpt.uriInvalid++
    }
  }
  const apex = [apexTxt, apexMx].every(result => result.state === 'nxdomain') ? 'nxdomain' : [apexTxt, apexMx].some(result => ['ok', 'nodata'].includes(result.state)) ? 'exists' : 'unknown'
  return { ok: true, domain, apex, spf, dmarc, dkim, mx, mtaSts, tlsRpt, queries, truncated }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let result
  try {
    const args = process.argv.slice(2)
    const selectors = []
    let valid = args.length > 0 && !args[0].startsWith('-')
    for (let i = 1; i < args.length; i += 2) {
      if (args[i] !== '--selector' || args[i + 1] === undefined || args[i + 1].startsWith('--')) { valid = false; break }
      selectors.push(args[i + 1])
    }
    if (selectors.length > 10) valid = false
    result = valid ? await auditEmailAuth(args[0], selectors, new (await import('node:dns')).promises.Resolver({ timeout: 5000, tries: 1 })) : errorResult('missing-arg')
  } catch { result = errorResult('unsupported') }
  let output
  try { output = JSON.stringify(result) } catch { output = '{"ok":false,"error":"unsupported"}' }
  process.stdout.write(output + '\n')
  process.exitCode = 0
}
