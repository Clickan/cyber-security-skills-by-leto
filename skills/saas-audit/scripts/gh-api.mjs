/** GET-only GitHub audit entry point. Never expose credentials or child diagnostics. */
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const GUIDANCE = '値をチャットに貼らないでください。ghのログイン（--login）で読める範囲だけで続けることも、聞き取りに切り替えることもできます。'
export const MISSING_TOKEN = 'GH_TOKENまたはGITHUB_TOKENが未設定です。エージェントの起動前に設定してください。' + GUIDANCE
export const INVALID_TOKEN = 'GH_TOKENまたはGITHUB_TOKENの形式が違います。使えるのはfine-grained PATだけです。' + GUIDANCE
const FAILURE = 'GitHubの認証または設定を確認できませんでした。GH_TOKENまたはGITHUB_TOKENの' + GUIDANCE

/** Accept exactly one endpoint, with fixed query order and bounded pagination. */
export function validateArgs(args) {
  const login = args[0] === '--login'
  if (args.length !== (login ? 2 : 1)) throw new Error('invalid-input')
  const path = args[login ? 1 : 0]
  const org = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})'
  const page = '(?:[1-9][0-9]?|100)'
  const endpoint = new RegExp(`^orgs/${org}(?:/(?:members\\?filter=2fa_(?:disabled|insecure)&per_page=100&page=${page}|outside_collaborators\\?filter=2fa_disabled&per_page=100&page=${page}|installations\\?per_page=100&page=${page}))?$`)
  const loginEndpoint = new RegExp(`^(?:user/orgs\\?per_page=100|orgs/${org}(?:/(?:members\\?(?:role=admin&)?per_page=100&page=${page}|outside_collaborators\\?per_page=100&page=${page}|installations\\?per_page=100&page=${page}))?)$`)
  if (!(login ? loginEndpoint : endpoint).test(path)) throw new Error('invalid-input')
  return ['api', path]
}

const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value ?? {}, key)).map(key => [key, value[key]]))
function projectGithub(endpoint, data) {
  if (endpoint === 'user/orgs?per_page=100') return data.map(org => pick(org, ['login']))
  if (endpoint.includes('/members?') || endpoint.includes('/outside_collaborators?')) return data.map(member => pick(member, ['login', 'id', 'site_admin']))
  if (endpoint.includes('/installations?')) return {
    ...pick(data, ['total_count']),
    ...(Array.isArray(data.installations) ? { installations: data.installations.map(app => ({
      ...pick(app, ['app_slug', 'id', 'repository_selection']),
      ...(app.permissions ? { permissions: Object.fromEntries(Object.entries(app.permissions).filter(([scope, value]) => /^[a-z_]+$/.test(scope) && ['read', 'write'].includes(value))) } : {}),
    })) } : {}),
  }
  const output = pick(data, [
    'two_factor_requirement_enabled', 'default_repository_permission', 'web_commit_signoff_required',
    'members_can_create_repositories', 'members_can_create_public_repositories', 'members_can_create_private_repositories',
    'members_can_create_internal_repositories', 'members_can_fork_private_repositories',
    'advanced_security_enabled_for_new_repositories', 'dependabot_alerts_enabled_for_new_repositories',
    'secret_scanning_enabled_for_new_repositories', 'secret_scanning_push_protection_enabled_for_new_repositories',
  ])
  if (data.plan) output.plan = pick(data.plan, ['name'])
  return output
}

export function readToken(env = process.env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN
  if (!token) throw new Error('missing-token')
  if (!/^github_pat_[A-Za-z0-9_]{20,255}$/.test(token)) throw new Error('invalid-token')
  return token
}

export function runGithub(args, { env = process.env, spawn = spawnSync } = {}) {
  const cliArgs = validateArgs(args)
  const token = args[0] === '--login' ? undefined : readToken(env)
  // Do not inherit bot tokens, debug flags, proxy credentials, or other service secrets.
  const childEnv = {}
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SHELL']) if (env[key] !== undefined) childEnv[key] = env[key]
  const options = { env: childEnv, shell: false, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, cwd: '/tmp' }
  if (token !== undefined) childEnv.GH_TOKEN = token
  let data
  try {
    const result = spawn('gh', cliArgs, options)
    if (result.error || result.status !== 0) throw new Error()
    // Parse first: never forward CLI prompts, debug output, or errors verbatim.
    data = JSON.parse(result.stdout)
  } catch { throw new Error('cli-failed') }
  const output = JSON.stringify(projectGithub(cliArgs[1], data))
  return (token === undefined ? output : output.split(token).join('[redacted]')).replace(/(?:github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9_]+)/g, '[redacted]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.stdout.write(`${runGithub(process.argv.slice(2))}\n`) }
  catch (error) {
    process.stderr.write(`${error?.message === 'missing-token' ? MISSING_TOKEN : error?.message === 'invalid-token' ? INVALID_TOKEN : FAILURE}\n`)
    process.exitCode = 1
  }
}
