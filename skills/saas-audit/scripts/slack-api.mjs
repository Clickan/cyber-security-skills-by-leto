/** GET-only Slack audit entry point. Never expose credentials or child diagnostics. */
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const GUIDANCE = '値をチャットに貼らないでください。聞き取りに切り替えることもできます。'
export const MISSING_TOKEN = 'SLACK_USER_TOKENまたはSLACK_TOKENが未設定です。エージェントの起動前に設定してください。' + GUIDANCE
export const INVALID_TOKEN = 'SLACK_USER_TOKENまたはSLACK_TOKENの形式が違います。使えるのはユーザートークンだけです。' + GUIDANCE
const FAILURE = 'Slackの認証または設定を確認できませんでした。SLACK_USER_TOKENまたはSLACK_TOKENの' + GUIDANCE

const BOOL = /^(?:true|false)$/
const CURSOR = /^[A-Za-z0-9+/=_-]{1,1024}$/
const range = (max) => new RegExp(`^(?:[1-9][0-9]{0,${String(max).length - 1}})$`)
/** 読み取りのmethodと、それぞれに許す引数。値は形で検査し、上限も守る。 */
const METHODS = {
  'auth.test': {},
  'team.info': {},
  'team.preferences.list': {},
  'users.list': { include_names: [BOOL], limit: [range(200), 200], cursor: [CURSOR] },
  'conversations.list': { types: [/^(?:public_channel|private_channel|public_channel,private_channel|private_channel,public_channel)$/], limit: [range(200), 200], cursor: [CURSOR], exclude_archived: [BOOL] },
  'files.list': { count: [range(100), 100], page: [range(100), 100] },
  'usergroups.list': { include_count: [BOOL], include_disabled: [BOOL] },
}

export function validateArgs(args) {
  const [method, ...params] = args
  const spec = Object.hasOwn(METHODS, method) ? METHODS[method] : undefined
  if (!spec) throw new Error('invalid-input')
  const seen = new Set()
  for (const param of params) {
    const match = /^([a-z_]+)=(.*)$/.exec(param)
    if (!match || !Object.hasOwn(spec, match[1]) || seen.has(match[1])) throw new Error('invalid-input')
    const [re, max] = spec[match[1]]
    if (!re.test(match[2]) || (max !== undefined && Number(match[2]) > max)) throw new Error('invalid-input')
    seen.add(match[1])
  }
  return ['api', method, '--method', 'GET', ...params.filter(param => !param.startsWith('include_names='))]
}

// Preserve absent fields as absent; never infer false from a missing permission-gated value.
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value ?? {}, key)).map(key => [key, value[key]]))
function projectSlack(method, data, includeNames) {
  if (method === 'team.preferences.list') return data
  const output = pick(data, ['ok', 'error'])
  if (data.response_metadata) output.response_metadata = pick(data.response_metadata, ['next_cursor'])
  if (method === 'auth.test') Object.assign(output, pick(data, ['team', 'team_id', 'user_id', 'is_enterprise_install', 'url']), { has_bot_id: Object.hasOwn(data, 'bot_id') })
  if (method === 'team.info' && data.team) output.team = pick(data.team, ['id', 'name', 'domain', 'enterprise_id'])
  const lists = {
    'users.list': ['members', ['id', 'deleted', 'is_bot', 'is_app_user', 'is_owner', 'is_primary_owner', 'is_admin', 'is_restricted', 'is_ultra_restricted', 'is_invited_user', 'has_2fa', 'two_factor_type', ...(includeNames ? ['name'] : [])]],
    'conversations.list': ['channels', ['id', 'is_private', 'is_archived', 'is_ext_shared', 'is_pending_ext_shared', 'is_shared', 'is_org_shared', 'num_members']],
    'files.list': ['files', ['id', 'is_public', 'public_url_shared', 'is_external']],
    'usergroups.list': ['usergroups', ['id', 'is_external', 'date_delete', 'user_count']],
  }
  const list = lists[method]
  if (list && Array.isArray(data[list[0]])) output[list[0]] = data[list[0]].map(item => pick(item, list[1]))
  if (method === 'files.list' && data.paging) output.paging = pick(data.paging, ['count', 'total', 'page', 'pages'])
  return output
}

export function readToken(env = process.env) {
  const token = env.SLACK_USER_TOKEN || env.SLACK_TOKEN
  if (!token) throw new Error('missing-token')
  if (!/^xoxp-[A-Za-z0-9-]{20,250}$/.test(token)) throw new Error('invalid-token')
  return token
}

export function runSlack(args, { env = process.env, spawn = spawnSync } = {}) {
  const cliArgs = validateArgs(args)
  const token = readToken(env)
  // Do not inherit bot tokens, debug flags, proxy credentials, or other service secrets.
  const childEnv = {}
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SHELL']) if (env[key] !== undefined) childEnv[key] = env[key]
  const options = { env: childEnv, shell: false, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, cwd: '/tmp' }
  const version = spawn('slack', ['version'], options)
  const match = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)\b/.exec(version.stdout ?? '')
  if (version.error || version.status !== 0 || !match || !(Number(match[1]) > 4 || Number(match[1]) === 4 && Number(match[2]) >= 12)) throw new Error('cli-version')
  childEnv.SLACK_USER_TOKEN = token
  delete childEnv.SLACK_BOT_TOKEN
  const result = spawn('slack', cliArgs, options)
  if (result.error || result.status !== 0) throw new Error('cli-failed')
  // Parse first: never forward CLI prompts, debug output, or errors verbatim.
  const data = JSON.parse(result.stdout)
  const output = JSON.stringify(projectSlack(args[0], data, args.includes('include_names=true'))).split(token).join('[redacted]').replace(/xox[baprs]-[A-Za-z0-9-]+/g, '[redacted]')
  return output
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.stdout.write(`${runSlack(process.argv.slice(2))}\n`) }
  catch (error) {
    process.stderr.write(`${error?.message === 'missing-token' ? MISSING_TOKEN : error?.message === 'invalid-token' ? INVALID_TOKEN : FAILURE}\n`)
    process.exitCode = 1
  }
}
