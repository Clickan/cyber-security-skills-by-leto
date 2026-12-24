/** Fixed GET-only Cloudflare configuration reader. Credentials never leave this process. */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'

const ID = /^[0-9a-f]{32}$/
const MAX_BYTES = 1024 * 1024
const array = (value) => Array.isArray(value) ? value : []
const text = (value) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 253) : undefined
const bool = (value) => typeof value === 'boolean' ? value : undefined
const number = (value) => Number.isFinite(value) ? value : undefined

export function readToken({ env = process.env, run = execFileSync, exists = existsSync } = {}) {
  const value = env.CLOUDFLARE_API_TOKEN
  if (value !== undefined) {
    const token = typeof value === 'string' ? value.trim() : ''
    if (!/^[A-Za-z0-9_-]{10,4096}$/.test(token)) throw new Error('credential-unavailable')
    return { token, auth: 'env-token' }
  }
  const bin = ['/opt/homebrew/bin/wrangler', '/usr/local/bin/wrangler', '/usr/bin/wrangler'].find(exists)
  if (!bin) throw new Error('credential-unavailable')
  const childEnv = {}
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SHELL']) if (env[key] !== undefined) childEnv[key] = env[key]
  childEnv.PATH = `${dirname(bin)}:${childEnv.PATH ?? '/usr/bin:/bin'}`
  // Run in /tmp so Wrangler ignores project configuration and .env in the working directory.
  const auth = JSON.parse(run(bin, ['auth', 'token', '--json'], { encoding: 'utf8', env: childEnv, timeout: 15_000, maxBuffer: 16 * 1024, stdio: ['ignore', 'pipe', 'ignore'], cwd: '/tmp' }))
  if (!['oauth', 'api_token'].includes(auth.type) || typeof auth.token !== 'string' || !/^[A-Za-z0-9._~-]{10,16384}$/.test(auth.token)) throw new Error('credential-unavailable')
  return { token: auth.token, auth: 'wrangler-oauth' }
}

function createReader({ token, auth }, fetchFn) {
  if (!['env-token', 'wrangler-oauth'].includes(auth)) throw new Error('invalid-auth-source')
  const deadline = AbortSignal.timeout(120_000)
  const get = async (path) => {
    try {
      const response = await fetchFn(`https://api.cloudflare.com/client/v4${path}`, {
        method: 'GET', headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
      })
      if (!response.ok) { await response.body?.cancel(); return { unconfirmed: `http-${response.status}` } }
      let size = 0
      const chunks = []
      for await (const chunk of response.body) {
        size += chunk.length
        if (size > MAX_BYTES) throw new Error('size')
        chunks.push(Buffer.from(chunk))
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      return data.success === true ? data : { unconfirmed: 'api-error' }
    } catch { return { unconfirmed: 'unavailable' } }
  }
  const listing = async (path, perPage, maxPages) => {
    const items = []
    let total
    for (let page = 1; page <= maxPages; page++) {
      const data = await get(`${path}${path.includes('?') ? '&' : '?'}page=${page}&per_page=${perPage}`)
      if (data.unconfirmed) return { items, unconfirmed: data.unconfirmed, truncated: true }
      if (!Array.isArray(data.result)) return { items, unconfirmed: 'invalid-response', truncated: true }
      items.push(...data.result.slice(0, perPage))
      const pages = data.result_info?.total_pages
      total = Number.isInteger(data.result_info?.total_count) ? data.result_info.total_count : undefined
      if ((Number.isInteger(pages) && page >= pages) || (Number.isInteger(total) && items.length >= total) || data.result.length < perPage) return { items, total, truncated: false }
    }
    return { items, total, truncated: true }
  }
  return { get, listing }
}

export async function listAccounts(credentials, { fetchFn = fetch } = {}) {
  const { listing } = createReader(credentials, fetchFn)
  const { total, truncated, unconfirmed, items } = await listing('/accounts', 20, 1)
  const accounts = items
    .filter((item) => typeof item?.id === 'string' && ID.test(item.id))
    .map(({ id, name }) => ({ id, name: text(name) }))
  return { auth: credentials.auth, accounts: { total, truncated, unconfirmed, items: accounts } }
}

export async function readConfig(account, credentials, { fetchFn = fetch, userTokens = false } = {}) {
  if (!ID.test(account)) throw new Error('invalid-target')
  const { auth } = credentials
  const { get, listing } = createReader(credentials, fetchFn)
  const accountData = await get(`/accounts/${account}`)
  const output = { auth, account, settings: accountData.unconfirmed ? { unconfirmed: accountData.unconfirmed } : typeof accountData.result?.settings?.enforce_twofactor === 'boolean' ? { enforce_twofactor: accountData.result.settings.enforce_twofactor } : { unconfirmed: 'invalid-response' } }
  const members = await listing(`/accounts/${account}/members`, 20, 1)
  output.members = { ...members, items: members.items.map((m) => ({ status: text(m.status), roles: array(m.roles).map((role) => text(role.name)) })) }
  const zones = await listing(`/zones?account.id=${account}`, 20, 1)
  output.zones = { total: zones.total, truncated: zones.truncated, unconfirmed: zones.unconfirmed, items: [] }
  let remainingDns = 20
  for (const zone of zones.items) {
    if (!ID.test(zone.id) || zone.account?.id !== account) { output.zones.unconfirmed = 'scope-mismatch'; continue }
    const record = { name: text(zone.name), settings: {} }
    for (const setting of ['ssl', 'always_use_https', 'security_header']) {
      const data = await get(`/zones/${zone.id}/settings/${setting}`)
      const value = data.result?.value
      const hsts = value?.strict_transport_security
      record.settings[setting] = data.unconfirmed ? { unconfirmed: data.unconfirmed } : setting === 'security_header'
        ? { enabled: bool(hsts?.enabled), max_age: number(hsts?.max_age), include_subdomains: bool(hsts?.include_subdomains), preload: bool(hsts?.preload) }
        : text(value)
    }
    const waf = await get(`/zones/${zone.id}/rulesets/phases/http_request_firewall_managed/entrypoint`)
    record.waf = waf.unconfirmed || !Array.isArray(waf.result?.rules) ? { unconfirmed: waf.unconfirmed ?? 'invalid-response' } : { rules: array(waf.result?.rules).slice(0, 100).map((rule) => ({ enabled: bool(rule.enabled), action: text(rule.action) })), truncated: array(waf.result?.rules).length > 100 }
    const dns = remainingDns > 0 ? await listing(`/zones/${zone.id}/dns_records`, remainingDns, 1) : { items: [], truncated: true }
    remainingDns -= dns.items.length
    record.dns = { ...dns, items: dns.items.map((d) => ({ name: text(d.name), type: text(d.type), proxiable: bool(d.proxiable), proxied: bool(d.proxied) })) }
    output.zones.items.push(record)
  }
  if (userTokens) {
    const tokens = await listing('/user/tokens', 20, 1)
    output.tokens = { ...tokens, items: tokens.items.map((t) => ({ status: text(t.status), expires_on: text(t.expires_on), ...(Array.isArray(t.policies) ? {} : { unconfirmed: 'policy-unavailable' }), policies: array(t.policies).map((policy) => ({ effect: text(policy.effect), permissions: array(policy.permission_groups).map((p) => text(p.name)), resources: Object.keys(policy.resources ?? {}).slice(0, 100).map(text) })) })) }
  } else output.tokens = { unconfirmed: 'user-wide-authorization-required' }
  return output
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [account, ...args] = process.argv.slice(2)
    const list = account === '--list-accounts' && args.length === 0
    const userTokens = args.includes('--user-tokens')
    if (!list && (args.some((arg) => arg !== '--user-tokens') || args.length > 1 || !ID.test(account ?? ''))) throw new Error('invalid-input')
    const result = list ? await listAccounts(readToken()) : await readConfig(account, readToken(), { userTokens })
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } catch {
    process.stderr.write('Cloudflareの認証または設定を確認できませんでした。\n')
    process.exitCode = 1
  }
}
