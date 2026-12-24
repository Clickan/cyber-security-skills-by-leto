import { isIP } from 'node:net'
import { pathToFileURL, fileURLToPath } from 'node:url'
import path from 'node:path'
import { realpathSync, lstatSync } from 'node:fs'

const MAX_HELPER_STDOUT_BYTES = 256 * 1024
const HTTP_ERROR_LABELS = new Set(['dns-failed', 'connection-refused', 'timeout', 'tls-failed', 'http-failed', 'helper-unavailable'])
// 名前があるだけで遮断と数えるheader。cf-mitigatedは値がchallengeのときだけ数えるので、ここに入れない。
const WAF_BLOCK_HEADERS = ['cf-chl-bypass', 'x-amzn-waf-action', 'x-sucuri-block', 'x-datadome', 'x-datadome-cid', 'x-px-block']
// serverの値だけで遮断と数えるのはAkamaiだけにする。Cloudflareの背後のoriginが返す403を遮断と誤認しない。
const WAF_BLOCK_SERVERS = new Set(['akamaighost'])
// AWS WAFのChallengeとCAPTCHAは、statusが202と405になる。x-amzn-waf-actionとの組だけを遮断と数える。
const AWS_WAF_INTERSTITIALS = new Map([[202, 'challenge'], [405, 'captcha']])
// Google Cloud IAPが未ログインの利用者へ返す、ログイン用の応答の印。
const IAP_GENERATED_RESPONSE_HEADER = 'x-goog-iap-generated-response'
const IAP_LOGIN_HOST = 'accounts.google.com'
const IAP_LOGIN_STATUS = 302
const IAP_XSRF_COOKIE_PREFIX = 'GCP_IAP_XSRF_NONCE_'

const failure = error => ({ ok: false, error })
const sectionError = error => ({ status: 'error', error })
const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, '') : ''
const displayUrl = url => `${url.protocol}//${url.host}${url.pathname}`
const connectionHost = url => url.hostname.replace(/^\[|\]$/g, '')
const redirectCodes = new Set([301, 302, 303, 307, 308])

function limitText(context, value, max) {
  if (value.length <= max) return value
  context.truncated = true
  return value.slice(0, max)
}

function parseInput(rawUrl) {
  if (typeof rawUrl !== 'string') return null
  const value = rawUrl.trim()
  if (/[\s\x00-\x1f\x7f-\x9f\\@*]/.test(value)) return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null
    if (url.port && (!/^\d+$/.test(url.port) || +url.port < 1 || +url.port > 65535)) return null
    return url
  } catch { return null }
}

const DEADLINE_SLACK_MS = 20

function createContext(options) {
  const duration = (value, fallback) => Number.isFinite(value) && value >= 0 ? value : fallback
  const deadline = Date.now() + duration(options.deadlineMs, 30000)
  const perRequestMs = duration(options.perRequestMs, 10000)
  const maxRequests = Number.isInteger(options.maxRequests) && options.maxRequests >= 0 ? options.maxRequests : 10
  let requests = 0
  return {
    truncated: false,
    firstHttps: null,
    start() {
      const remaining = deadline - Date.now()
      // timerはDate.nowとは別の単調な時計で動くので、締切で切れた直後でも数ms残って見えることがある。
      // 締切の直前に始めた通信は意味のある結果を返せないので、始めずにlimit-reachedにする。
      if (requests >= maxRequests || remaining <= DEADLINE_SLACK_MS) return null
      requests++
      return { ms: Math.min(perRequestMs, remaining) }
    },
  }
}

function classifyError(error, fallback) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_FAIL', 'EAI_NODATA'].includes(code)) return 'dns-failed'
  if (['ECONNREFUSED', 'ECONNRESET', 'EPERM', 'EACCES', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE'].includes(code)) return 'connection-refused'
  if (code === 'ETIMEDOUT') return 'timeout'
  if (/^(ERR_SSL_|ERR_TLS_)/.test(code) || code === 'EPROTO' || /ssl/i.test(typeof error?.library === 'string' ? error.library : '')) return 'tls-failed'
  return fallback
}

function destroy(resource) {
  if (!resource) return
  // 破棄後の遅延エラーでもプロセスを落とさない。
  try { resource.on('error', () => {}); resource.destroy() } catch { /* 後始末の失敗を出力に混ぜない。 */ }
}

function operation(context, fallback, start) {
  const budget = context.start()
  if (!budget) return Promise.resolve(sectionError('limit-reached'))
  return new Promise(resolve => {
    let settled = false
    let timer
    const resources = []
    function finish(result) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const resource of resources) destroy(resource)
      resolve(result)
    }
    function track(resource) {
      resources.push(resource)
      resource.on('error', error => finish(sectionError(classifyError(error, fallback))))
      if (settled) destroy(resource)
      return resource
    }
    timer = setTimeout(() => finish(sectionError('timeout')), budget.ms)
    try { start(track, finish, budget) }
    catch (error) { finish(sectionError(classifyError(error, fallback))) }
  })
}

function verificationError(socket, hostnameMatch) {
  if (socket.authorized) return null
  const code = socket.authorizationError
  if (!code) return hostnameMatch ? null : 'hostname-mismatch'
  const labels = {
    CERT_HAS_EXPIRED: 'expired', CERT_NOT_YET_VALID: 'not-yet-valid',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'self-signed', SELF_SIGNED_CERT_IN_CHAIN: 'self-signed',
    UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'untrusted-issuer', UNABLE_TO_GET_ISSUER_CERT: 'untrusted-issuer',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'untrusted-issuer', CERT_UNTRUSTED: 'untrusted-issuer',
    ERR_TLS_CERT_ALTNAME_INVALID: 'hostname-mismatch', CERT_REVOKED: 'revoked',
  }
  return Object.hasOwn(labels, code) ? labels[code] : 'other'
}

function isoDate(value) {
  if (typeof value !== 'string') return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function issuerField(value) {
  if (Array.isArray(value)) value = value.find(item => typeof item === 'string')
  return typeof value === 'string' ? clean(value).slice(0, 256) : null
}

function classifyCertificate(socket, host, tls) {
  let x509
  let legacy
  // Node 22では、先にgetPeerX509Certificate()を呼ぶとgetPeerCertificate()が空のobjectを返すので、旧形式を先に取る。
  try { legacy = socket.getPeerCertificate() } catch { /* 発行者や名前の照合を未確認として扱う。 */ }
  try { x509 = socket.getPeerX509Certificate() } catch { /* 環境によって証明書を取得できないことがある。 */ }
  if (!x509) return null
  if (!legacy || Object.keys(legacy).length === 0) {
    try { legacy = x509.toLegacyObject() } catch { /* 発行者や名前の照合を未確認として扱う。 */ }
  }
  let hostnameMatch = false
  try { hostnameMatch = tls.checkServerIdentity(host, legacy) === undefined } catch { /* 照合不能も不一致として扱う。 */ }
  const verifyError = verificationError(socket, hostnameMatch)
  const key = x509.publicKey
  const rawType = key?.asymmetricKeyType
  const keyType = ['rsa', 'rsa-pss'].includes(rawType) ? 'RSA' : rawType === 'ec' ? 'EC' : rawType === 'ed25519' ? 'Ed25519' : 'other'
  const details = key?.asymmetricKeyDetails
  let keyBits = keyType === 'RSA' ? details?.modulusLength
    : keyType === 'EC' ? ({ prime256v1: 256, secp384r1: 384, secp521r1: 521 })[details?.namedCurve]
    : keyType === 'Ed25519' ? 256 : null
  if (!Number.isFinite(keyBits)) keyBits = Number.isFinite(legacy?.bits) ? legacy.bits : null
  const validFrom = isoDate(x509.validFrom)
  const validTo = isoDate(x509.validTo)
  return {
    verified: verifyError === null && hostnameMatch,
    verifyError, hostnameMatch,
    selfSigned: x509.issuer === x509.subject || verifyError === 'self-signed',
    validFrom, validTo,
    daysRemaining: validTo === null ? null : Math.floor((Date.parse(validTo) - Date.now()) / 86400000),
    keyType, keyBits,
    signatureAlgorithm: typeof x509.signatureAlgorithm === 'string' ? clean(x509.signatureAlgorithm).slice(0, 128) : null,
    issuer: { commonName: issuerField(legacy?.issuer?.CN), organization: issuerField(legacy?.issuer?.O) },
  }
}

async function connectTls(url, tls, context) {
  return operation(context, 'tls-failed', (track, finish) => {
    const host = connectionHost(url)
    const settings = { host, port: +(url.port || 443), rejectUnauthorized: false }
    if (!isIP(host)) settings.servername = host
    const socket = track(tls.connect(settings))
    socket.once('secureConnect', () => {
      try {
        finish({ status: 'ok', protocol: socket.getProtocol(), cipher: socket.getCipher()?.name ?? null, certificate: classifyCertificate(socket, host, tls) })
      } catch (error) { finish(sectionError(classifyError(error, 'tls-failed'))) }
    })
    socket.once('close', () => finish(sectionError('tls-failed')))
  })
}

function toResponse(result, context) {
  if (result?.truncated === true) context.truncated = true
  if (result?.status === 'error') return sectionError(HTTP_ERROR_LABELS.has(result.error) ? result.error : 'http-failed')
  if (result?.status !== 'ok' || !Number.isInteger(result.statusCode) || result.statusCode < 100 || result.statusCode > 999 ||
      !Array.isArray(result.headers) || !result.headers.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === 'string'))) {
    return sectionError('http-failed')
  }
  // 応答のヘッダ名でobjectのprototypeを書き換えられないようにする。
  const headers = Object.create(null)
  for (const [rawName, value] of result.headers) {
    const name = rawName.toLowerCase()
    if (name === 'set-cookie') (headers[name] ??= []).push(value)
    else headers[name] = Object.hasOwn(headers, name) ? headers[name] + ', ' + value : value
  }
  return { status: 'ok', statusCode: result.statusCode, headers }
}

async function getOnce(url, modules, context) {
  return operation(context, 'http-failed', (track, finish, budget) => {
    const controller = new AbortController()
    // operationの時間切れと後始末で、取得を担当する子プロセスも止める。
    track({ on() { return this }, destroy() { controller.abort() } })
    modules.fetchHeaders(url.href, { timeoutMs: budget.ms, signal: controller.signal })
      .then(result => finish(toResponse(result, context)), () => finish(sectionError('http-failed')))
  })
}

export function createHelperFetchHeaders({ spawn, env, scriptsDir, lstat = lstatSync }) {
  return (url, { timeoutMs, signal }) => new Promise(resolve => {
    let settled = false
    let child
    let size = 0
    let truncatedByCap = false
    const chunks = []
    const abort = () => {
      try { child?.kill('SIGKILL') } catch { /* 終了済みでも結果を変えない。 */ }
      finish(truncatedByCap ? { status: 'error', error: 'http-failed', truncated: true } : sectionError('http-failed'))
    }
    function finish(result) {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      resolve(result)
    }
    const python = env.AUDIT_WEB_TLS_PYTHON
    try {
      if (typeof python !== 'string' || !path.isAbsolute(python) || path.normalize(python) !== python ||
          !python.endsWith('/bin/python3') || !lstat(path.resolve(path.dirname(python), '..', 'pyvenv.cfg')).isFile()) {
        return finish(sectionError('helper-unavailable'))
      }
    } catch {
      return finish(sectionError('helper-unavailable'))
    }
    const timeoutSec = String(Math.min(30, Math.max(0.001, timeoutMs / 1000)))
    try {
      child = spawn(python, ['-I', path.resolve(scriptsDir, 'web-tls-get.py'), url, timeoutSec], {
        shell: false, env: { LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'ignore'], cwd: scriptsDir,
      })
      child.on('error', () => finish(sectionError('helper-unavailable')))
      child.stdout.on('data', chunk => {
        if (settled) return
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > MAX_HELPER_STDOUT_BYTES) {
          // 上限を超えた出力は、切れた結果として知らせる。
          truncatedByCap = true
          abort()
          return
        }
        chunks.push(buffer)
      })
      child.stdout.on('error', () => { abort() })
      child.on('close', code => {
        if (settled) return
        // Pythonは起きたが、scriptが結果を書かずに異常終了した。取得の失敗ではなく、ヘルパーを使えない状態として扱う。
        if (code !== 0 && chunks.length === 0) { finish(sectionError('helper-unavailable')); return }
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8').split('\n')[0])
          if (result?.ok === true) finish({ status: 'ok', statusCode: result.statusCode, headers: result.headers, truncated: result.truncated })
          else if (result?.ok === false) finish({ status: 'error', error: result.error, truncated: result.truncated })
          else finish(sectionError('http-failed'))
        } catch { finish(sectionError('http-failed')) }
      })
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    } catch { finish(sectionError('helper-unavailable')) }
  })
}

function isWafBlocked(statusCode, headers) {
  const lower = name => typeof headers[name] === 'string' ? headers[name].trim().toLowerCase() : null
  if (AWS_WAF_INTERSTITIALS.get(statusCode) === lower('x-amzn-waf-action')) return true
  if (statusCode !== 403 && statusCode !== 503) return false
  return lower('cf-mitigated') === 'challenge' || WAF_BLOCK_HEADERS.some(name => Object.hasOwn(headers, name)) ||
    (statusCode === 403 && WAF_BLOCK_SERVERS.has(lower('server')))
}

// IAPのログイン用の応答は、本体のサービスのヘッダとCookieではない。
// 印のヘッダも302のCookieも、対象のサイトが自分で付けられる。2xxは本体の応答なので、印があってもIAPと見なさない（指摘を隠せるため）。
// 重複したヘッダは', 'で連結されているので、','で分けてどれかがtrueなら一致とする。
// Locationだけで判定すると、自前のGoogleログインを使うサイトまでIAPと見なすので、必ずIAP固有のCookieと組で見る。
export function isIapResponse(statusCode, headers) {
  if (statusCode >= 200 && statusCode < 300) return false
  const generated = headers[IAP_GENERATED_RESPONSE_HEADER]
  if (typeof generated === 'string' && generated.split(',').some(part => part.trim().toLowerCase() === 'true')) return true
  if (statusCode !== IAP_LOGIN_STATUS || typeof headers.location !== 'string') return false
  let host
  try { host = new URL(headers.location).host } catch { return false }
  if (host !== IAP_LOGIN_HOST) return false
  // classifyCookiesは20件で切るので使わず、生の行の名前を見る。
  const lines = Array.isArray(headers['set-cookie']) ? headers['set-cookie'] : typeof headers['set-cookie'] === 'string' ? [headers['set-cookie']] : []
  return lines.some(line => line.split('=')[0].trim().startsWith(IAP_XSRF_COOKIE_PREFIX))
}

function headerValue(headers, name) {
  const value = headers[name]
  return Array.isArray(value) ? clean(value.join(', ')) : typeof value === 'string' ? clean(value) : null
}

function directives(value) {
  return (value ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

function classifyHeaders(headers) {
  const value = name => headerValue(headers, name)
  const simple = name => ({ present: value(name) !== null, value: value(name)?.slice(0, 512) ?? null })
  const hsts = value('strict-transport-security')
  const hstsParts = directives(hsts).map(part => {
    const equals = part.indexOf('=')
    return equals < 0 ? [part] : [part.slice(0, equals).trim(), part.slice(equals + 1).trim()]
  })
  const age = hstsParts.find(([name]) => name.toLowerCase() === 'max-age')?.[1]?.replace(/^"(.*)"$/, '$1')
  const maxAge = /^\d+$/.test(age ?? '') && Number.isFinite(+age) ? +age : null
  const cspName = value('content-security-policy') !== null ? 'content-security-policy' : 'content-security-policy-report-only'
  const csp = value(cspName)
  const cspParts = directives(csp).map(part => part.split(/\s+/))
  const version = name => ({ ...simple(name), versionExposed: /(?:^|[\/\s(])v?\d+(?:\.\d+)+/i.test(value(name) ?? '') })
  return {
    strictTransportSecurity: {
      ...simple('strict-transport-security'), maxAge,
      includeSubDomains: hstsParts.some(([name]) => name.toLowerCase() === 'includesubdomains'),
      preload: hstsParts.some(([name]) => name.toLowerCase() === 'preload'),
    },
    contentSecurityPolicy: {
      ...simple(cspName), reportOnly: csp !== null && cspName.endsWith('-report-only'),
      unsafeInline: /'unsafe-inline'/i.test(csp ?? ''), unsafeEval: /'unsafe-eval'/i.test(csp ?? ''),
      wildcard: cspParts.some(parts => parts.slice(1).includes('*')),
      frameAncestors: cspParts.some(parts => parts[0].toLowerCase() === 'frame-ancestors'),
    },
    xFrameOptions: simple('x-frame-options'),
    xContentTypeOptions: { ...simple('x-content-type-options'), nosniff: value('x-content-type-options')?.trim().toLowerCase() === 'nosniff' },
    referrerPolicy: simple('referrer-policy'), permissionsPolicy: simple('permissions-policy'),
    crossOriginOpenerPolicy: simple('cross-origin-opener-policy'), crossOriginResourcePolicy: simple('cross-origin-resource-policy'),
    server: version('server'), xPoweredBy: version('x-powered-by'),
    cors: {
      allowOrigin: value('access-control-allow-origin')?.slice(0, 512) ?? null,
      allowCredentials: value('access-control-allow-credentials')?.trim().toLowerCase() === 'true',
    },
  }
}

function classifyCookies(headers, context) {
  const lines = Array.isArray(headers['set-cookie']) ? headers['set-cookie'] : typeof headers['set-cookie'] === 'string' ? [headers['set-cookie']] : []
  if (lines.length > 20) context.truncated = true
  return lines.slice(0, 20).map(line => {
    const semicolon = line.indexOf(';')
    const equals = line.indexOf('=')
    const firstEnd = semicolon < 0 ? line.length : semicolon
    const nameEnd = equals < 0 || equals > firstEnd ? 0 : equals
    const name = clean(line.slice(0, nameEnd).trim()).slice(0, 128)
    // Cookieの値を切り出さず、属性の部分だけを解析する。
    const attributes = semicolon < 0 ? [] : line.slice(semicolon + 1).split(';').map(part => part.trim())
    const sameSiteAttribute = attributes.find(part => /^samesite\s*=/i.test(part))
    const sameSite = sameSiteAttribute?.slice(sameSiteAttribute.indexOf('=') + 1).trim().toLowerCase()
    return {
      name,
      secure: attributes.some(part => /^secure$/i.test(part)),
      httpOnly: attributes.some(part => /^httponly$/i.test(part)),
      sameSite: ({ strict: 'Strict', lax: 'Lax', none: 'None' })[sameSite] ?? null,
    }
  })
}

function locationUrl(headers, current) {
  const location = headers.location
  if (typeof location !== 'string') return null
  try {
    const url = new URL(location, current)
    return ['http:', 'https:'].includes(url.protocol) ? url : null
  } catch { return null }
}

async function followHttp(input, modules, context) {
  let current = input
  const redirects = []
  while (true) {
    const response = await getOnce(current, modules, context)
    if (response.status === 'error') return response
    const target = redirectCodes.has(response.statusCode) ? locationUrl(response.headers, current) : null
    let crossHostRedirect = null
    if (target) {
      // 転送先のuser:pass@は引き継がない。PythonのhelperはURLの@を拒否するので、残すとhttpの区間が丸ごと失われる。
      target.username = ''
      target.password = ''
      if (target.hostname !== input.hostname) crossHostRedirect = limitText(context, target.hostname, 253)
      else {
        if (target.protocol === 'https:' && !context.firstHttps) context.firstHttps = target
        if (redirects.length < 5) {
          redirects.push({ statusCode: response.statusCode, location: limitText(context, displayUrl(target), 512) })
          current = target
          continue
        }
        context.truncated = true
      }
    }
    return {
      status: 'ok', finalUrl: limitText(context, displayUrl(current), 512), statusCode: response.statusCode, redirects, crossHostRedirect,
      blocked: isWafBlocked(response.statusCode, response.headers),
      iap: isIapResponse(response.statusCode, response.headers),
      headers: classifyHeaders(response.headers), cookies: classifyCookies(response.headers, context),
    }
  }
}

async function checkRedirect(input, modules, context) {
  if (input.protocol === 'http:' && !input.port && input.pathname === '/' && !input.search) return { status: 'skipped', reason: 'same-as-input' }
  const url = new URL(`http://${input.hostname}/`)
  const response = await getOnce(url, modules, context)
  if (response.status === 'error') return response
  const target = locationUrl(response.headers, url)
  const location = target
    ? target.hostname !== input.hostname ? `${target.protocol}//${target.host}` : displayUrl(target)
    : null
  return {
    status: 'ok',
    checkedUrl: limitText(context, displayUrl(url), 512),
    statusCode: response.statusCode,
    blocked: isWafBlocked(response.statusCode, response.headers),
    iap: isIapResponse(response.statusCode, response.headers),
    location: location === null ? null : limitText(context, location, 512),
    redirectsToHttps: target?.protocol === 'https:',
    sameHost: target?.hostname === input.hostname,
  }
}

// 未接続の区画を除き、すべての接続が対象に届かなかった場合は確認を止める。
const UNREACHABLE_LABELS = new Set(['dns-failed', 'connection-refused', 'timeout'])

function networkUnavailable(sections) {
  const attempted = sections.filter(section => section.status !== 'skipped' && section.error !== 'helper-unavailable')
  return attempted.length > 0 && attempted.every(section => section.status === 'error' && UNREACHABLE_LABELS.has(section.error))
}

export async function auditWebTls(rawUrl, modules, options = {}) {
  if (rawUrl === undefined) return failure('missing-arg')
  const input = parseInput(rawUrl)
  if (!input) return failure('invalid-url')
  try {
    const context = createContext(options)
    let tls
    let http
    if (input.protocol === 'https:') {
      tls = await connectTls(input, modules.tls, context)
      http = await followHttp(input, modules, context)
    } else {
      http = await followHttp(input, modules, context)
      tls = context.firstHttps ? await connectTls(context.firstHttps, modules.tls, context) : { status: 'skipped', reason: 'http-url' }
    }
    const redirect = await checkRedirect(input, modules, context)
    if (networkUnavailable([tls, http, redirect])) return failure('network-unavailable')
    return {
      ok: true, url: displayUrl(input), host: input.hostname,
      port: +(input.port || (input.protocol === 'https:' ? 443 : 80)),
      tls, http, redirect, truncated: context.truncated,
    }
  } catch { return failure('unsupported') }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let result
  try {
    const args = process.argv.slice(2)
    if (args.length !== 1) result = failure('missing-arg')
    else {
      const tls = await import('node:tls')
      const child_process = await import('node:child_process')
      const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
      const fetchHeaders = createHelperFetchHeaders({ spawn: child_process.spawn, env: process.env, scriptsDir })
      result = await auditWebTls(args[0], { tls, fetchHeaders })
    }
  } catch { result = failure('unsupported') }
  let output
  try { output = JSON.stringify(result) } catch { output = '{"ok":false,"error":"unsupported"}' }
  process.stdout.write(output + '\n', () => process.exit(0))
}
