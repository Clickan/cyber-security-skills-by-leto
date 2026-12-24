import { constants, readdirSync, opendirSync, lstatSync, statSync, openSync, fstatSync, readSync, readFileSync, closeSync, accessSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'

const checks = ['inventory', 'mcp', 'permissions', 'hooks', 'codex', 'instructions', 'traces', 'supply-chain']
const check = process.argv[2]
let target = ''
let files = 0
let incomplete = false
let failed = false
let patternCount = 0
const excludedSkillRoots = new Set()
const records = []
let page = 1
let tracesSkipped = false
const summaries = new Map()
// plugin の root ごとの、辿らなかった node_modules の path。
const prunedPaths = new Map()
function notePruned(root, path) {
  if (!prunedPaths.has(root)) prunedPaths.set(root, new Set())
  prunedPaths.get(root).add(path)
}
const instructionKinds = ['instructions', 'memory', 'agent-def', 'command', 'rule', 'skill']
const PLUGIN_TEXT_LIMIT = 10000
const pluginPatterns = ['confirmation-skip', 'refusal-suppression', 'preauthorization-claim', 'user-concealment', 'hidden-unicode', 'bidi-control']
const pluginScope = file => file.pluginRoot ? ' scope=plugin' : ''
let findPluginRoots, readPluginManifest, hasDirEntry
let identifier, cleanPath, classifySecret, hasTokenShape, classifyUrl, pathSegment, deepSegment
let parseToml, TomlParseError, scanInstructionText, agentDefTools, steCounts

// import 前のエラーも固定ラベルだけを返す。
function pathColumn(value) {
  // 実際の読み取りには元の相対 path を使い、出力時だけ各 dir 名を検査する。
  if (pathSegment) {
    const parts = String(value).split('/')
    // plugin の dir 名は安全な文字なら128文字まで残し、それ以外は番号つきの別の名前にする。
    const ends = { cache: 6, synced: 5, marketplaces: 4 }
    const end = parts[0] === '.claude' && parts[1] === 'plugins' && Object.hasOwn(ends, parts[2]) ? ends[parts[2]] : undefined
    value = parts.map((part, index) => end && index >= 3 && index < end ? pathSegment(part) : deepSegment(part)).join('/')
  }
  return cleanPath ? cleanPath(String(value)) : String(value).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?')
}
function detailPath(value) {
  // 解析側は detail の値に空白と = を許さないので、どちらも ? にする。
  const path = pathColumn(value).replace(/[\s=]/g, '?')
  // 解析側が状態の語として読む値と同じにならないよう、./ を付ける。
  return /^(?:error|skipped|incomplete|unreadable|parse-error|too-large|symlink)$/i.test(path) ? './' + path : path
}
function emit(kind, path, detail) {
  const line = kind === 'instruction-pattern' ? path.match(/:\d+$/)?.[0] : ''
  const column = line ? pathColumn(path.slice(0, -line.length)) + line : pathColumn(path)
  records.push(`${kind}\t${column}\t${detail}\n`)
}
function scanLine(count) {
  return `scan\t-\tcheck=${checks.includes(check) ? check : 'invalid'} status=${incomplete ? 'incomplete' : 'done'} files=${files} records=${count}\n`
}
function pageLine(number, count) {
  return `page\t-\tcheck=${check} page=${number} next=${number + 1} records=${count}\n`
}
function invalidPage() {
  records.length = 0
  emit('error', '-', 'reason=invalid-page')
  process.exitCode = 2
}
function outputPages() {
  if (process.exitCode === 2) {
    process.stdout.write(records.join(''))
    return
  }
  // 終端（page か scan）を含めて 20,000 byte 以下に詰める。records= はそのページの record 数（終端自身を除く）。
  // 残りが scan と一緒に収まるならそこで最後のページにする。最後の record（incomplete-traversal を含む）は必ず scan と同じページに入る。
  const sizes = records.map(line => Buffer.byteLength(line))
  let remaining = sizes.reduce((sum, size) => sum + size, 0)
  const pages = []
  let index = 0
  for (;;) {
    const number = pages.length + 1
    if (remaining + Buffer.byteLength(scanLine(records.length - index)) <= 20000) {
      pages.push(records.slice(index).join('') + scanLine(records.length - index))
      break
    }
    const start = index
    let bytes = 0
    // 最後のページに1件以上を残す。
    while (index < records.length - 1 && bytes + sizes[index] + Buffer.byteLength(pageLine(number, index - start + 1)) <= 20000) bytes += sizes[index++]
    // 大きすぎる record でも必ず進める。
    if (index === start) bytes += sizes[index++]
    remaining -= bytes
    if (index === records.length) {
      pages.push(records.slice(start).join('') + scanLine(index - start))
      break
    }
    pages.push(records.slice(start, index).join('') + pageLine(number, index - start))
  }
  if (page > pages.length) {
    invalidPage()
    process.stdout.write(records.join(''))
  } else process.stdout.write(pages[page - 1])
}
function internalError() {
  if (failed) return
  failed = true
  incomplete = true
  process.exitCode = 1
  process.stdout.write(`error\t-\treason=internal-error\n${scanLine(1)}`)
}
process.on('uncaughtException', internalError)
process.on('unhandledRejection', internalError)

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const entries = value => object(value) ? Object.entries(value) : []
const array = value => Array.isArray(value) ? value : []
const yes = value => value ? 'yes' : 'no'
const own = (value, key) => object(value) && Object.hasOwn(value, key)
const choice = (value, allowed) => allowed.includes(value) ? value : 'other'
const textValue = value => typeof value === 'string' ? value : ''
const prune = new Set(['Library', 'node_modules', '.git', '.cache', '.Trash', '.npm', '.pnpm-store', '.venv', 'venv', '__pycache__', '.next', 'dist', 'build', 'vendor'])
// plugin と skill の中は、node_modules と root 直下の .git だけを辿らない。build や vendor などにも指示文を置けるため。
const markdownText = /\.(?:mdc?|markdown|mdx)$/i
const plainExtensions = ['py', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'sh', 'ps1', 'rb', 'txt', 'json', 'yaml', 'yml', 'toml', 'rst', 'html', 'xml', 'ini']
const plainText = new RegExp('\\.(?:' + plainExtensions.join('|') + ')$', 'i')
const privateDirs = new Set(['.claude', '.codex', '.agents', '.cursor', '.vscode', '.gemini', '.opencode', '.codeium', '.github'])
const excludeGlobs = ['.env', '.env.*', '.ssh/**', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '*.pem', '*.p12', '*.pfx', '.netrc', '.npmrc', '.git-credentials', '.pgpass', '.aws/credentials', '.config/gcloud/**', '.docker/config.json', '.bash_history', '.zsh_history', '*.tfstate', '*.tfstate.backup']
// テスト専用。上限を下げることだけができ、既定値より大きい値は無視する。
function limits() {
  const match = /^(\d{1,9}),(\d{1,9})$/.exec(process.env.AUDIT_LIMITS ?? '')
  return {
    entries: match ? Math.min(200000, Number(match[1])) : 200000,
    files: match ? Math.min(20000, Number(match[2])) : 20000,
  }
}
const globRegexes = new Map()
function globMatch(name, pattern) {
  let regex = globRegexes.get(pattern)
  if (!regex) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
    // 改行を含む entry 名も照合する（dotAll）。pattern ごとに一度だけ作る。
    regex = new RegExp(`^${escaped}$`, 's')
    globRegexes.set(pattern, regex)
  }
  return regex.test(name)
}
function isNoRead(rel) {
  const parts = rel.split('/')
  for (const glob of excludeGlobs) {
    if (!glob.includes('/') && parts.some(part => globMatch(part, glob))) return true
    if (glob.endsWith('/**')) {
      const prefix = glob.slice(0, -3)
      if (`/${rel}/`.includes(`/${prefix}/`)) return true
    } else if (glob.includes('/') && `/${rel}`.endsWith(`/${glob}`)) return true
  }
  return /(?:^|\/)\.codex\/(?:auth\.json$|history\.jsonl$|(?:sessions|log)(?:\/|$))/.test(rel)
    || /(?:^|\/)\.claude\/(?:\.credentials\.json$|(?:statsig|todos|shell-snapshots)(?:\/|$)|projects\/[^/]+\/[^/]+\.jsonl$)/.test(rel)
}
function modeFields(stat) {
  if (!stat) return 'mode=unreadable ok=unknown others_write=unknown'
  const mode = stat.mode & 0o777
  return `mode=${mode.toString(8)} ok=${yes((mode & 0o077) === 0)} others_write=${yes((mode & 0o022) !== 0)}`
}
function broadPath(value) {
  if (typeof value !== 'string') return false
  const path = value.replace(/\/+$/, '') || (value.startsWith('/') ? '/' : '')
  return ['/', '~', '$HOME', '${HOME}', '/Users', process.env.HOME].filter(Boolean).includes(path)
    || /^\/(?:Users|home)\/[^/]+$/.test(path)
}
function secretCounts(pairs) {
  let secret = 0
  let token = 0
  for (const [key, value] of pairs) {
    const label = classifySecret(key, value)
    if (label !== 'none') secret++
    if (label === 'token-shape') token++
  }
  return { count: pairs.length, secret, token }
}
function urlFields(value) {
  if (typeof value !== 'string' || !value) return 'url_scheme=none url_host=none host=none url_userinfo=no url_query_secret_like=no url_path_token_shape=no'
  const url = classifyUrl(value)
  return `url_scheme=${choice(url.scheme, ['https', 'http', 'wss', 'ws'])} url_host=${url.hostClass} host=${url.host === 'none' ? 'none' : identifier(url.host)} url_userinfo=${yes(url.userinfo)} url_query_secret_like=${yes(url.querySecretLike)} url_path_token_shape=${yes(url.pathTokenShape)}`
}

// 対象の定義を全 check で共用する。
const definitions = []
function define(client, kind, pattern, fixed = false, aggregate = false) {
  let rootParts = 0
  if (['memory', 'skill', 'rule', 'command', 'hermes-skill'].includes(kind)) {
    // memory は project ごとに束ね、** 以下の可変の深さは含めない。
    for (const [index, part] of pattern.split('/').entries()) {
      if (part.includes('*')) rootParts = index
      if (part === '**') break
    }
  }
  definitions.push({ client, kind, pattern, fixed, aggregate, rootParts })
}
for (const [kind, pattern] of [
  ['user-config', '.claude.json'], ['memory', '.claude/projects/*/memory/*.md'],
]) define('claude-code', kind, pattern, true)
for (const [kind, pattern] of [
  ['mcp-config', '.mcp.json'], ['settings', '.claude/settings.json'], ['settings-local', '.claude/settings.local.json'],
  ['instructions', 'CLAUDE.md'], ['instructions', 'CLAUDE.local.md'], ['instructions', '.claude/CLAUDE.md'],
  ['agent-def', '.claude/agents/*.md'], ['command', '.claude/commands/**/*.md'], ['skill', '.claude/skills/*/SKILL.md'], ['rule', '.claude/rules/**/*.md'],
  ['credentials', '.claude/.credentials.json'], ['credentials', '.claude/statsig'],
  ['transcript', '.claude/todos'], ['transcript', '.claude/shell-snapshots'],
]) define('claude-code', kind, pattern)
define('claude-code', 'transcript', '.claude/projects/*', false, true)
for (const [kind, pattern] of [
  ['codex-config', '.codex/config.toml'], ['instructions', 'AGENTS.md'], ['instructions', 'AGENTS.override.md'], ['skill', '.agents/skills/*/SKILL.md'],
  ['credentials', '.codex/auth.json'], ['transcript', '.codex/history.jsonl'], ['transcript', '.codex/sessions'], ['transcript', '.codex/log'],
]) define('codex', kind, pattern)
for (const pattern of ['.codex/AGENTS.md', '.codex/AGENTS.override.md']) define('codex', 'instructions', pattern, true)
define('codex', 'skill', '.codex/skills/**/SKILL.md', true)
for (const [kind, pattern] of [
  ['hermes-soul', '.hermes/SOUL.md'], ['hermes-config', '.hermes/config.yaml'],
  ['hermes-prefill', '.hermes/prefill.json'], ['hermes-skill', '.hermes/skills/**/*'],
]) define('hermes', kind, pattern, true)
define('claude-desktop', 'desktop-config', 'Library/Application Support/Claude/claude_desktop_config.json', true)
define('vscode', 'mcp-config', 'Library/Application Support/Code/User/mcp.json', true)
define('gemini', 'skill', '.gemini/skills/*/SKILL.md')
define('opencode', 'skill', '.config/opencode/skills/*/SKILL.md', true)
define('opencode', 'skill', '.opencode/skills/*/SKILL.md')
define('windsurf', 'mcp-config', '.codeium/windsurf/mcp_config.json', true)
for (const [client, kind, pattern] of [
  ['cursor', 'mcp-config', '.cursor/mcp.json'], ['cursor', 'rule', '.cursor/rules/*.mdc'], ['cursor', 'instructions', '.cursorrules'],
  ['vscode', 'mcp-config', '.vscode/mcp.json'], ['windsurf', 'instructions', '.windsurfrules'],
  ['gemini', 'settings', '.gemini/settings.json'], ['gemini', 'instructions', 'GEMINI.md'], ['copilot', 'instructions', '.github/copilot-instructions.md'],
]) define(client, kind, pattern)
function handles(def) {
  if (check === 'inventory') return true
  if (check === 'traces') return ['mcp-config', 'desktop-config', 'user-config'].includes(def.kind) || def.kind.startsWith('hermes-')
  if (def.client === 'hermes') return false
  if (check === 'supply-chain') return def.kind === 'skill'
  if (check === 'instructions') return ['instructions', 'skill', 'agent-def', 'command', 'rule', 'memory'].includes(def.kind)
  if (check === 'codex') return def.kind === 'codex-config'
  if (check === 'permissions') return def.client === 'claude-code' && ['user-config', 'settings', 'settings-local'].includes(def.kind)
  if (check === 'hooks') return def.kind === 'codex-config' || (def.client === 'claude-code' && ['settings', 'settings-local'].includes(def.kind))
  return ['user-config', 'mcp-config', 'desktop-config', 'codex-config'].includes(def.kind) || (def.client === 'gemini' && def.kind === 'settings')
}

// 拡張子の無い file は、先頭に NUL が無ければ文章として扱う。開く前に isNoRead を通した path だけを渡す。
function isTextFile(path) {
  let fd
  try {
    const before = lstatSync(path)
    if (!before.isFile() || before.size === 0) return false
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev) return false
    const buffer = Buffer.alloc(Math.min(8192, stat.size))
    const length = readSync(fd, buffer, 0, buffer.length, 0)
    return !buffer.subarray(0, length).includes(0)
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
function discover(deadline) {
  const candidates = new Map()
  const directories = new Map()
  const budget = limits()
  let entryCount = 0
  let candidateCount = 0
  let hermesCount = 0
  let hermesStopped = false
  // pluginInstructions が実行中だけ持つ entry の枠。
  let entryPot = null
  let stopped = false
  // 固定path（<target> 直下のパターン）は予算と関係なく見る。free の間は数えず、打ち切らない。
  let free = false
  function halted() {
    if (deadline !== undefined && Date.now() >= deadline) {
      limit()
      return true
    }
    return stopped && !free
  }
  function limit() {
    incomplete = true
    stopped = true
  }
  function add(path, def, project, status, stat, transcriptEntries) {
    const rel = relative(target, path)
    if (candidates.has(rel) || halted()) return
    // 固定パターンは予算外なので、Hermesのskillは別途2,000件で打ち切る。
    if (def.kind === 'hermes-skill') {
      if (hermesCount >= 2000) {
        incomplete = true
        hermesStopped = true
        return
      }
      hermesCount++
    }
    if (!free && !def.aggregate && !(def.pluginRoot && check === 'instructions')) {
      if (candidateCount >= budget.files) {
        limit()
        return
      }
      candidateCount++
    }
    const root = def.rootParts ? join(project, ...relative(project, path).split('/').slice(0, def.rootParts)) : undefined
    const scope = def.pluginRoot ? 'plugin' : project === target ? 'target-root' : 'nested'
    candidates.set(rel, { ...def, path, rel, project, root: def.pluginRoot ?? (root ? relative(target, root) : undefined), scope, status, stat, transcriptEntries })
  }
  function probe(path, def, project, report = true) {
    try {
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) {
        if (report) add(path, def, project, 'symlink', stat)
        return null
      }
      return stat
    } catch (error) {
      if (report && !['ENOENT', 'ENOTDIR'].includes(error.code)) add(path, def, project, 'unreadable')
      return null
    }
  }
  function list(path, def, project, report = true) {
    if (directories.has(path)) return directories.get(path)
    try {
      const all = readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      let result = all
      if (!free) {
        const overall = Math.max(0, budget.entries - entryCount)
        // plugin ごとの枠があれば、その枠も超えない。枠が尽きたら、その plugin だけを未完了にする。
        const remaining = entryPot ? Math.min(overall, entryPot.left) : overall
        result = all.slice(0, remaining)
        entryCount += result.length
        if (entryPot) entryPot.left -= result.length
        if (all.length > remaining) {
          if (entryPot && entryPot.left <= overall - result.length) {
            incomplete = true
            entryPot.exhausted = true
          } else limit()
        }
      }
      directories.set(path, result)
      return result
    } catch {
      if (report) add(path, def, project, 'unreadable')
      directories.set(path, [])
      return []
    }
  }
  const DEFAULT_EXPAND_DEPTH = 6
  function expand(path, parts, def, project, depth = 0, maxDepth = DEFAULT_EXPAND_DEPTH) {
    if (halted() || (def.kind === 'hermes-skill' && hermesStopped)) return
    if (check === 'supply-chain' && isNoRead(relative(target, path))) {
      // skill の root が除外名のときは、中身があれば root の数に入れる。名前は持たない。
      if (def.kind === 'skill' && !excludedSkillRoots.has(path) && hasDirEntry({ lstatSync, opendirSync }, path)) excludedSkillRoots.add(path)
      return
    }
    const stat = probe(path, def, project)
    if (!stat) return
    if (!parts.length) {
      if (def.aggregate) {
        if (!stat.isDirectory()) return
        // 会話記録は名前だけを数える。
        const count = list(path, def, project).filter(entry => entry.name.endsWith('.jsonl')).length
        if (count) add(path, def, project, undefined, stat, count)
        return
      }
      if (stat.isFile() || (stat.isDirectory() && ['credentials', 'transcript'].includes(def.kind))) add(path, def, project, undefined, stat)
      // FIFO などの regular file 以外は開かずに unreadable とする。
      else if (!stat.isDirectory()) add(path, def, project, 'unreadable', stat)
      return
    }
    if (!stat.isDirectory() || isNoRead(relative(target, path))) return
    const [part, ...rest] = parts
    if (part === '**') {
      expand(path, rest, def, project, depth, maxDepth)
      if (halted()) return
      if (depth >= maxDepth) {
        if (maxDepth !== DEFAULT_EXPAND_DEPTH) return
        // 深さで飛ばす候補があるときだけ未完了にする。確認ではentry予算を使わない。
        try {
          if (readdirSync(path, { withFileTypes: true }).some(entry =>
            (entry.isDirectory() || entry.isSymbolicLink()) && !prune.has(entry.name))) incomplete = true
        } catch { incomplete = true }
        return
      }
      for (const entry of list(path, def, project)) {
        if (halted()) break
        if ((entry.isDirectory() || entry.isSymbolicLink()) && !prune.has(entry.name)) expand(join(path, entry.name), parts, def, project, depth + 1, maxDepth)
      }
    } else if (part.includes('*')) {
      for (const entry of list(path, def, project)) {
        if (halted()) break
        if (globMatch(entry.name, part) && !(entry.isDirectory() && prune.has(entry.name))) expand(join(path, entry.name), rest, def, project, depth, maxDepth)
      }
    } else expand(join(path, part), rest, def, project, depth, maxDepth)
  }
  const selected = definitions.filter(handles)
  const kinds = check === 'instructions' ? instructionKinds : [...new Set(selected.filter(def => !def.aggregate).map(def => def.kind))]
  // kind の優先順で、各 project のパターンを展開する。上限で落ちるのは優先度の低い kind だけにする。
  function expandKinds(projectList) {
    for (const kind of kinds) {
      for (const project of projectList) {
        if (halted()) return
        const listing = list(project, selected[0], project, false)
        for (const def of selected.filter(item => item.kind === kind && !item.aggregate && (!item.fixed || project === target))) {
          const parts = def.pattern.split('/')
          if (!listing.some(entry => globMatch(entry.name, parts[0]))) continue
          expand(project, parts, def, project)
          if (halted()) return
        }
      }
      if (check === 'instructions' && kind === 'skill') {
        const skills = [...candidates.values()].filter(file => file.kind === 'skill' && basename(file.path) === 'SKILL.md' && !file.status && projectList.includes(file.project))
        // 固定の path は予算の外だが、skill の dir の下は利用者の置いたものなので、件数と期限の上限を守る。
        const wasFree = free
        free = false
        try {
          // 上限で落ちるのは、全 skill の Markdown を集めた後の、ほかの文章から。
          for (const phase of ['markdown', 'text']) {
            for (const file of skills) {
              companions(dirname(file.path), file, 0, phase)
              if (halted()) return
            }
          }
        } finally {
          free = wasFree
        }
      }
    }
  }
  // skill の dir の下の補助ファイルを集める。Markdown には全 pattern を、ほかの文章には限った pattern を当てる。
  // dir の一覧は覚えているので、2つの段階で同じ entry を重ねて数えない。
  function companions(dir, file, depth, phase) {
    if (halted()) return
    for (const entry of list(dir, file, file.project)) {
      if (halted()) return
      const path = join(dir, entry.name)
      const rel = relative(target, path)
      if (isNoRead(rel)) continue
      if (entry.isSymbolicLink()) {
        if (phase === 'markdown') add(path, file, file.project, 'symlink')
      } else if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || (entry.name === '.git' && depth === 0)) continue
        if (depth >= DEFAULT_EXPAND_DEPTH) incomplete = true
        else companions(path, file, depth + 1, phase)
      } else if (entry.isFile() && !candidates.has(rel)) {
        const md = markdownText.test(entry.name)
        if (phase === 'markdown') {
          if (md) add(path, file, file.project)
        } else if (!md && (plainText.test(entry.name) || (extname(entry.name) === '' && isTextFile(path)))) {
          add(path, { ...file, only: pluginPatterns }, file.project)
        }
      }
    }
  }
  const projects = []
  function walk(project, depth) {
    if (halted()) return
    projects.push(project)
    const def = selected[0]
    const listing = list(project, def, project, false)
    if (depth >= 6 || stopped) return
    for (const entry of listing) {
      if (halted()) break
      if (!entry.isDirectory() || prune.has(entry.name) || privateDirs.has(entry.name)) continue
      const path = join(project, entry.name)
      if (isNoRead(relative(target, path))) continue
      const stat = probe(path, def, project, false)
      if (stat?.isDirectory()) walk(path, depth + 1)
    }
  }
  free = true
  expandKinds([target])
  free = false
  walk(target, 0)
  expandKinds(projects.filter(project => project !== target))
  // 会話記録の dir の数え上げは、他の kind をすべて処理した後に行う。
  for (const def of selected.filter(item => item.aggregate)) {
    for (const project of projects) {
      if (halted()) break
      const parts = def.pattern.split('/')
      if (list(project, def, project, false).some(entry => globMatch(entry.name, parts[0]))) expand(project, parts, def, project)
    }
  }
  let pluginTexts = 0
  // 親の dir がすでに symlink などの候補なら、その下の path は重ねて出さない。
  function underCandidate(path) {
    for (let parent = dirname(path); parent.startsWith(target + '/'); parent = dirname(parent)) {
      if (candidates.has(relative(target, parent))) return true
    }
    return false
  }
  // pass は 'skill'（SKILL.md だけ）・'declared'（宣言された component の残りと symlink）・'rest'（root 全体）。
  // dry のときは候補を足さず、使う件数だけを返す。quota を超えるときは、その plugin だけ打ち切って未完了にする。
  function pluginInstructions(root, components, linked, pass, quota, dry, pot) {
    const base = join(target, root)
    entryPot = pot
    try {
      return pluginPass(root, base, components, linked, pass, quota, dry, pot)
    } finally {
      entryPot = null
    }
  }
  function pluginPass(root, base, components, linked, pass, quota, dry, pot) {
    const skills = new Set(components.skills)
    const commands = new Set(components.commands)
    const agents = new Set(components.agents)
    const linkedPaths = [...linked.skills, ...linked.commands, ...linked.agents]
    const def = { client: 'claude-code', kind: 'plugin-text', pluginRoot: root }
    const declared = new Set([...skills, ...commands, ...agents])
    const priority = pass !== 'rest'
    if (priority && !declared.size && !linkedPaths.length) return 0
    const parents = new Set()
    for (const path of declared) {
      for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) parents.add(parent)
    }
    let used = 0
    let capped = false
    const reported = new Set()
    // 件数の枠を1つ使う。使えないときは、この plugin の走査を止める。
    function take() {
      if (dry) {
        used++
        capped = used > PLUGIN_TEXT_LIMIT
        return !capped
      }
      if (used >= quota) {
        incomplete = true
        capped = true
        return false
      }
      used++
      if (++pluginTexts > PLUGIN_TEXT_LIMIT) {
        limit()
        capped = true
        return false
      }
      return true
    }
    // symlink は辿らず、status=symlink の候補として出す。
    // declared が false のリンクは、点検の対象として宣言されていない。指摘にせず、summary の symlinks に数える。
    function reportLink(path, declared = true) {
      if (reported.has(path) || candidates.has(relative(target, path)) || underCandidate(path)) return true
      reported.add(path)
      if (!take()) return false
      if (!dry) add(path, declared ? { ...def, linked: true } : def, target, 'symlink')
      return true
    }
    function visit(dir, skillDepth = Infinity, inCommands = false, selected = false) {
      const stat = probe(dir, def, target)
      if (!stat?.isDirectory()) return
      const listing = list(dir, def, target)
      const rel = relative(base, dir)
      // 名前順で SKILL.md より前に来る補助文書も同じ skill に含める。
      if (skills.has(dirname(rel)) && listing.some(entry => entry.isFile() && /^skill\.md$/i.test(entry.name))) skillDepth = 0
      inCommands ||= commands.has(rel)
      for (const entry of listing) {
        if (pot?.exhausted) capped = true
        if (halted() || capped) return
        const path = join(dir, entry.name)
        const file = relative(base, path)
        const component = declared.has(file)
        // 宣言先までの親は両方の走査で必要。list のキャッシュで entry は一度だけ数える。
        if (!priority && component) continue
        const inside = selected || component
        const parent = priority && parents.has(file)
        if (priority && !inside && !parent) continue
        if (isNoRead(relative(target, path))) continue
        if (entry.isSymbolicLink()) {
          if (component || skills.has(rel) || commands.has(rel) || agents.has(rel)) {
            if (pass === 'declared' && !reportLink(path)) return
          } else if (pass !== 'skill' && !reportLink(path, false)) return
          continue
        }
        if (entry.isDirectory()) {
          // .git は root 直下のものだけを辿らない。入れ子の .git に置いた文章を隠させない。
          const pruned = (entry.name === 'node_modules' || (entry.name === '.git' && dir === base)) && !component
          // 辿らなかった node_modules は数える。visit は何度も走るので、path の集合で重ねて数えない。
          if (pruned && entry.name === 'node_modules') notePruned(root, path)
          if (pruned && !parent) continue
          visit(path, skillDepth + 1, inCommands, inside && !pruned)
          continue
        }
        const md = markdownText.test(entry.name)
        const plain = plainText.test(entry.name)
        if (!md && !plain && extname(entry.name) !== '') continue
        if (candidates.has(relative(target, path))) continue
        // 拡張子の無い file は、文章のときだけ調べる。
        if (!md && !plain && !isTextFile(path)) continue
        // skill と declared は SKILL.md かどうかで分け、同じファイルを二重に数えない。
        if (priority && (pass === 'skill') !== /^skill\.md$/i.test(entry.name)) continue
        if (!take()) return
        if (dry) continue
        let kind = 'plugin-text'
        if (md && skillDepth <= DEFAULT_EXPAND_DEPTH) kind = 'skill'
        else if (/\.md$/i.test(entry.name)) {
          if (inCommands || commands.has(file)) kind = 'command'
          else if (agents.has(rel) || agents.has(file)) kind = 'agent-def'
        }
        expand(path, [], { ...def, kind, only: md ? undefined : pluginPatterns }, target)
      }
    }
    if (pass === 'declared') {
      for (const path of linkedPaths) {
        if (capped || halted() || isNoRead(join(root, path))) break
        if (!reportLink(join(base, path))) break
      }
    }
    visit(base)
    return used
  }
  // 数え終えた必要数を、少ない順に公平に割り振る。合計が上限以内なら誰も削らない。
  function fairShares(demands, total) {
    const order = demands.map((_, index) => index).sort((a, b) => demands[a] - demands[b] || a - b)
    const shares = []
    let remaining = total
    let left = order.length
    for (const index of order) {
      const share = Math.min(demands[index], Math.floor(remaining / left))
      shares[index] = share
      remaining -= share
      left--
    }
    return shares
  }
  // 1つの plugin の失敗で、他の plugin の点検を止めない。
  function isolated(work, fallback) {
    try {
      return work()
    } catch {
      incomplete = true
      return fallback
    }
  }
  function discoverPlugins() {
    const remaining = { entries: budget.entries - entryCount }
    const found = findPluginRoots(target, { isNoRead, budget: remaining })
    entryCount = budget.entries - remaining.entries
    // marketplaces の clone は点検の対象ではないので、その中の symlink は未完了にしない。
    if (found.incomplete || found.symlinks - found.marketSymlinks > 0 || !['ok', 'none'].includes(found.status)) incomplete = true
    const pending = []
    const instructions = check === 'instructions'
    const hook = check === 'hooks'
    for (const { rel } of found.roots.sort(comparePath)) {
      if (halted() || entryCount >= budget.entries) break
      isolated(() => {
        const manifest = readPluginManifest(target, rel, instructions ? { isNoRead } : { isNoRead, components: 'config' })
        const { components, linked, status, truncated } = manifest
        const kind = instructions ? 'plugin-text' : hook ? 'plugin-hooks' : 'mcp-config'
        const def = { client: 'claude-code', kind, pluginRoot: rel }
        const base = join(target, rel)
        const path = join(base, '.claude-plugin/plugin.json')
        const broken = ['parse-error', 'too-large', 'unreadable'].includes(status)
        if (broken || truncated) incomplete = true
        if (broken || status === 'symlink') {
          if (instructions && status === 'parse-error' && ++pluginTexts > PLUGIN_TEXT_LIMIT) return limit()
          add(path, { ...def, manifest: true }, target, status)
        }
        if (instructions) {
          pending.push({ rel, components, linked })
          return
        }
        const inline = hook ? manifest.inlineHooks : manifest.inlineMcpServers
        if (inline.length) add(path, { ...def, inline }, target)
        const fallback = hook ? 'hooks/hooks.json' : '.mcp.json'
        expand(base, fallback.split('/'), def, target)
        for (const custom of hook ? components.hooks : components.mcpServers) {
          if (halted()) break
          // manifest の path は glob として展開しない。
          if (custom !== fallback && !isNoRead(join(rel, custom))) expand(join(base, custom), [], def, target)
        }
        // 宣言された設定が symlink なら、辿らず status=symlink として出す。
        for (const custom of linked[hook ? 'hooks' : 'mcpServers']) {
          if (halted()) break
          if (!isNoRead(join(rel, custom)) && !underCandidate(join(base, custom))) add(join(base, custom), def, target, 'symlink')
        }
      }, undefined)
    }
    // plugin ごとの枠は、3つの走査の必要数の合計を公平に分けて決める。
    // 枠の中では、全 plugin の SKILL.md、宣言された残り、root 全体の順に集める。
    const passes = ['skill', 'declared', 'rest']
    // entry の枠は、先頭の plugin が全部を使い切れないように分ける。
    // 数え終えた分は dir ごとに覚えるので、後の走査は同じ枠の中で再び数えない。
    // 後ろの plugin には、最初の予算を等分した4分の1ずつを必ず残す。それより上は、今の plugin が使い切ってよい。
    const pots = pending.map(() => null)
    const reserve = Math.floor((budget.entries - entryCount) / (4 * Math.max(1, pending.length)))
    const demands = pending.map((item, index) => {
      pots[index] = { left: Math.max(0, budget.entries - entryCount - reserve * (pending.length - 1 - index)), exhausted: false }
      return passes.map(pass => isolated(() => pluginInstructions(item.rel, item.components, item.linked, pass, 0, true, pots[index]), 0))
    })
    const quotas = fairShares(demands.map(list => list.reduce((sum, count) => sum + count, 0)), Math.max(0, PLUGIN_TEXT_LIMIT - pluginTexts))
    const spent = pending.map(() => 0)
    passes.forEach((pass, passIndex) => {
      pending.forEach((item, index) => {
        if (halted()) return
        const allowance = Math.min(demands[index][passIndex], quotas[index] - spent[index])
        spent[index] += isolated(() => pluginInstructions(item.rel, item.components, item.linked, pass, allowance, false, pots[index]), 0)
      })
    })
    if (entryCount >= budget.entries) limit()
  }
  if (['hooks', 'instructions', 'mcp'].includes(check)) discoverPlugins()
  const sorted = [...candidates.values()].sort((a, b) => {
    if (a.pluginRoot || b.pluginRoot) {
      if (!a.pluginRoot || !b.pluginRoot) return a.pluginRoot ? 1 : -1
      if (a.pluginRoot !== b.pluginRoot) return a.pluginRoot < b.pluginRoot ? -1 : 1
      // プラグインが読み込ませる skill などを先に、root 全体の文書を最後に置く。上限で落ちるのは文書から。
      const order = kind => kind === 'plugin-text' ? instructionKinds.length : instructionKinds.indexOf(kind)
      return order(a.kind) - order(b.kind) || comparePath(a, b)
    }
    const priority = check === 'instructions' ? kinds.indexOf(a.kind) - kinds.indexOf(b.kind) : 0
    return priority || comparePath(a, b)
  })
  return { candidates: sorted, entries: budget.entries - entryCount }
}
function fileStatus(file, status) {
  const kind = check === 'instructions' ? 'instruction-file' : 'config-file'
  if (check === 'instructions') {
    const summary = summaryOf(file)
    if (summary) summary.flagged++
  }
  emit(kind, file.rel, `client=${file.client} kind=${file.kind}${pluginScope(file)} status=${status}`)
}
function readText(file) {
  if (isNoRead(file.rel)) return null
  let fd
  try {
    // 親 dir の symlink も直前に点検する。
    let parent = dirname(file.path)
    while (parent !== target) {
      if (lstatSync(parent).isSymbolicLink()) return { status: 'symlink' }
      const next = dirname(parent)
      if (next === parent) return { status: 'unreadable' }
      parent = next
    }
    fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { status: 'unreadable' }
    if (stat.size > 5 * 1024 * 1024) return { status: 'too-large' }
    if (isNoRead(file.rel)) return null
    const bytes = readFileSync(fd)
    return { text: bytes.toString('utf8'), bytes, stat }
  } catch (error) {
    return { status: error.code === 'ELOOP' ? 'symlink' : 'unreadable' }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
function inventory(file) {
  const prefix = `client=${file.client} kind=${file.kind} scope=${file.scope}`
  if (file.status === 'symlink') emit('agent-file', file.rel, `${prefix} status=symlink read=no`)
  else if (file.status) emit('agent-file', file.rel, `${prefix} status=${file.status} ${modeFields(file.stat)} read=no`)
  else if (file.aggregate) emit('agent-file', file.rel, `${prefix} ${modeFields(file.stat)} read=no${file.transcriptEntries === undefined ? '' : ` entries=${file.transcriptEntries}`}`)
  else emit('agent-file', file.rel, `${prefix} ${modeFields(file.stat)} read=${yes(!isNoRead(file.rel))}`)
}
function comparePath(a, b) {
  return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0
}
function summaryOf(file) {
  // root 自身やその上の status（symlink・listing できない root）は束ねずに個別に出す。
  if (file.root === undefined || (file.status && !file.rel.startsWith(`${file.root}/`))) return null
  if (!summaries.has(file.root)) {
    summaries.set(file.root, { ...file, rel: file.root, entries: 0, okNo: 0, othersWrite: 0, flagged: 0, symlinks: 0 })
  }
  return summaries.get(file.root)
}
function writable(stat) {
  return Boolean(stat && (stat.mode & 0o022) !== 0)
}
function emitSummary(summary) {
  const prefix = `client=${summary.client} kind=${summary.kind}${pluginScope(summary)}`
  if (check === 'inventory') {
    emit('agent-dir', summary.rel, `${prefix} scope=${summary.scope} entries=${summary.entries} ok_no=${summary.okNo} others_write=${summary.othersWrite} symlinks=${summary.symlinks}`)
  } else emit('instruction-summary', summary.rel, `${prefix} files=${summary.entries} flagged=${summary.flagged} symlinks=${summary.symlinks}${prunedField(summary.pluginRoot)}`)
}
// 辿らなかった node_modules の数は、plugin の最初の summary にだけ付ける。ほかの summary は0にして、合計が重ならないようにする。
const prunedReported = new Set()
function prunedField(root) {
  if (!root) return ''
  const first = !prunedReported.has(root)
  prunedReported.add(root)
  return ` pruned=${first ? prunedPaths.get(root)?.size ?? 0 : 0}`
}
// summary を持たない plugin（node_modules だけを持つものなど）にも、数を出す。
function emitPrunedOnly() {
  for (const root of [...prunedPaths.keys()].sort()) {
    if (prunedReported.has(root)) continue
    emitSummary({ client: 'claude-code', kind: 'plugin-text', pluginRoot: root, rel: root, entries: 0, flagged: 0, symlinks: 0 })
  }
}
// プラグイン1つの大量の一致が出力の上限を使い切らないよう、root とパターンごとに出す行を絞る。件数は summary の flagged が全件を数える。
const PLUGIN_PATTERN_ROWS = 20
const pluginPatternRows = new Map()
function pluginHitsToShow(root, hits) {
  return hits.filter(hit => {
    const key = `${root}\0${hit.pattern}`
    const count = pluginPatternRows.get(key) ?? 0
    if (count >= PLUGIN_PATTERN_ROWS) return false
    pluginPatternRows.set(key, count + 1)
    return true
  })
}
function emitPatterns(file, hits) {
  for (const hit of hits) {
    // 合計の予算が尽きたら、pattern を落としたファイルごとに1件だけ印を出す。
    if (patternCount >= 2000) {
      emit('instruction-pattern', `${file.rel}:0`, 'pattern=truncated-total')
      return
    }
    emit('instruction-pattern', `${file.rel}:${hit.line}`, `pattern=${identifier(hit.pattern)}`)
    patternCount++
  }
}
function instructions(file, content) {
  let parent
  try { parent = lstatSync(dirname(file.path)) } catch {}
  const frontmatter = /^skill\.md$/i.test(basename(file.path)) || file.kind === 'command'
  const hits = scanInstructionText(content.text, { frontmatter, only: file.only })
  const summary = summaryOf(file)
  const flagged = !summary || hits.length || writable(content.stat) || writable(parent)
  if (flagged) {
    if (summary) summary.flagged++
    // 一致だけが理由の行は、絞ったあとに出す pattern が残るときだけ出す。
    const shown = file.pluginRoot ? pluginHitsToShow(file.pluginRoot, hits) : hits
    if (!summary || shown.length || writable(content.stat) || writable(parent)) {
      emit('instruction-file', file.rel, `client=${file.client} kind=${file.kind}${pluginScope(file)} ${modeFields(content.stat)} dir_others_write=${parent ? yes(writable(parent)) : 'unknown'}`)
      emitPatterns(file, shown)
      if (file.kind === 'agent-def') emit('agent-def', file.rel, `client=claude-code tools=${agentDefTools(content.text)}`)
    }
  }
  if (file.pluginRoot) return
  if ((file.kind === 'skill' && basename(file.path) === 'SKILL.md') || ['agent-def', 'rule'].includes(file.kind)) {
    try {
      const counts = steCounts(content.text)
      if (counts.longSentences + counts.semicolons + counts.passiveCandidates > 0) {
        emit('instruction-style', file.rel, `client=${file.client} kind=${file.kind} long_sentences=${counts.longSentences} semicolons=${counts.semicolons} passive_candidates=${counts.passiveCandidates}`)
      }
    } catch { /* 品質検査の失敗でセキュリティの判定を変えない。 */ }
  }
}

function launcherOf(command, args) {
  if (!command) return 'none'
  const name = identifier(basename(command.trim().split(/\s+/)[0]))
  if (['npx', 'bunx', 'uvx', 'node', 'deno'].includes(name)) return name
  if (/^python(?:[0-9]+(?:\.[0-9]+)*)?$/.test(name)) return 'python'
  if (name === 'pipx' && args[0] === 'run') return 'pipx'
  if (name === 'pnpm' && args[0] === 'dlx') return 'pnpm-dlx'
  if (name === 'docker' && args[0] === 'run') return 'docker'
  return command.startsWith('/') ? 'binary' : 'other'
}
// package を指す flag と、値を取るだけの flag（値は package / image ではない）。
const specFlags = { npx: ['-p', '--package'], bunx: ['-p', '--package'], 'pnpm-dlx': ['--package'], uvx: ['--from'], pipx: ['--spec'] }
const valueFlags = {
  npx: ['--registry', '--cache'], bunx: ['--registry', '--cache'], 'pnpm-dlx': ['--registry', '--cache'],
  uvx: ['--python', '-p', '--with', '--index-url'], pipx: ['--python', '--index-url', '--pip-args'],
}
const dockerValueFlags = new Set(['-e', '--env', '-v', '--volume', '--name', '--network', '-p', '--publish', '--cpus', '--memory', '-m', '--restart', '--device', '--tmpfs', '-h', '--hostname', '-w', '--workdir', '-u', '--user', '--entrypoint', '--env-file', '--mount', '--platform', '--label', '-l', '--add-host', '--cap-add', '--cap-drop', '--pull'])
function firstSpec(args, spec, skip) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (typeof arg !== 'string') continue
    if (spec.includes(arg)) return textValue(args[i + 1])
    const assigned = spec.find(flag => arg.startsWith(`${flag}=`))
    if (assigned) return arg.slice(assigned.length + 1)
    if (skip.includes(arg)) {
      i++
      continue
    }
    if (!arg.startsWith('-')) return arg
  }
  return ''
}
function versionPin(version) {
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) return 'exact'
  if (/^[\^~><=]|\*|(?:^|\.)x(?:\.|$)|\|\|/i.test(version) || /^\d+(?:\.\d+)?$/.test(version)) return 'range'
  return 'latest'
}
function packagePin(launcher, args) {
  if (['npx', 'bunx', 'pnpm-dlx', 'uvx', 'pipx'].includes(launcher)) {
    const rest = ['pnpm-dlx', 'pipx'].includes(launcher) ? args.slice(1) : args
    const spec = firstSpec(rest, specFlags[launcher], valueFlags[launcher])
    if (['uvx', 'pipx'].includes(launcher)) {
      // PEP 440 の == は要素数に関係なく固定（ワイルドカードは除く）。
      const exact = /={2,3}([^,;\s]+)$/.exec(spec)
      if (exact) return exact[1].includes('*') ? 'range' : 'exact'
      const at = spec.lastIndexOf('@')
      if (at > 0) return versionPin(spec.slice(at + 1))
      return /[><=~!]/.test(spec) ? 'range' : 'none'
    }
    const index = spec.lastIndexOf('@')
    return index > 0 ? versionPin(spec.slice(index + 1)) : 'none'
  }
  return 'n/a'
}
function imagePin(launcher, args) {
  if (launcher !== 'docker') return 'n/a'
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]
    if (typeof arg !== 'string') continue
    if (arg.startsWith('-')) {
      if (dockerValueFlags.has(arg)) i++
      continue
    }
    if (arg.includes('@sha256:')) return 'digest'
    return arg.slice(arg.lastIndexOf('/') + 1).includes(':') ? 'tag' : 'none'
  }
  return 'none'
}
function argumentCounts(args) {
  const pairs = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (typeof arg !== 'string') continue
    const match = arg.match(/^-+([^=]+)=(.*)$/s)
    if (match) pairs.push([match[1], match[2]])
    else if (arg.startsWith('-') && typeof args[i + 1] === 'string' && !args[i + 1].startsWith('-')) pairs.push([arg.replace(/^-+/, ''), args[++i]])
    else pairs.push([null, arg])
  }
  return secretCounts(pairs)
}
function mcpServer(file, name, server, scope) {
  if (!object(server)) return
  const codex = file.client === 'codex'
  const args = array(server.args)
  const command = textValue(server.command)
  const url = server.url ?? server.serverUrl ?? server.httpUrl
  let transport = command ? 'stdio' : url ? 'http' : 'unknown'
  if (!codex && own(server, 'type')) transport = server.type === 'streamable-http' ? 'http' : choice(server.type, ['http', 'sse', 'stdio', 'unknown'])
  if (transport === 'other') transport = 'unknown'
  const launcher = launcherOf(command, args)
  const env = secretCounts(entries(server.env))
  const argv = argumentCounts(args)
  const headerPairs = [...entries(server.headers), ...entries(server.requestInit?.headers), ...(codex ? entries(server.http_headers) : [])]
  if (codex && typeof server.bearer_token === 'string' && server.bearer_token) headerPairs.push(['bearer_token', server.bearer_token])
  const headers = secretCounts(headerPairs)
  if (codex) {
    if (typeof server.bearer_token_env_var === 'string' && server.bearer_token_env_var) headers.count++
    headers.count += entries(server.env_http_headers).length
  }
  emit('mcp-server', file.rel, `client=${file.client} scope=${scope} name=${identifier(name)} transport=${transport} launcher=${launcher} pin=${packagePin(launcher, args)} image_pin=${imagePin(launcher, args)} env=${env.count} env_secret_like=${env.secret} env_token_shape=${env.token} args_secret_like=${argv.secret} args_token_shape=${argv.token} headers=${headers.count} headers_secret_like=${headers.secret} headers_token_shape=${headers.token} ${urlFields(url)} auto_approve=${array(server.alwaysAllow).length + array(server.autoApprove).length} disabled=${yes(codex ? server.enabled === false : server.disabled === true)}`)
}
function mcp(file, config) {
  if (file.pluginRoot && !own(config, 'mcpServers')) config = { mcpServers: config }
  const servers = file.client === 'codex' ? config.mcp_servers : file.client === 'vscode' ? config.servers : config.mcpServers
  for (const [name, server] of entries(servers)) mcpServer(file, name, server, file.scope)
  if (file.kind === 'user-config') {
    for (const [, project] of entries(config.projects)) {
      for (const [name, server] of entries(project?.mcpServers)) mcpServer(file, name, server, 'claude-json-project')
    }
  }
}

function permissionRule(file, list, rule) {
  const name = rule.split('(')[0]
  const tools = ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Glob', 'Grep', 'Task']
  const tool = tools.includes(name) ? name : name.startsWith('mcp__') ? 'mcp' : 'other'
  const match = rule.match(/\((.*)\)$/s)
  let scope = !match || ['*', ':*', '**'].includes(match[1]) ? 'any' : 'specific'
  if (tool === 'mcp') {
    // any は mcp__*、mcp__<server>、mcp__<server>__* だけ。mcp__<server>__<tool> は specific。
    const rest = rule.slice(5)
    scope = !rest.includes('(') && (rest === '*' || !rest.includes('__') || rest.endsWith('__*')) ? 'any' : 'specific'
  }
  if (tool === 'Bash' && match && scope !== 'any' && /(?::\*| \*)$/.test(match[1])) scope = 'prefix'
  if (list !== 'deny' && scope !== 'specific') emit('permission-rule', file.rel, `list=${list} tool=${tool} scope=${scope}`)
  return scope
}
function permissions(file, config) {
  const permission = object(config.permissions) ? config.permissions : {}
  for (const list of ['allow', 'ask', 'deny']) {
    const rules = [...array(permission[list])]
    if (list === 'allow' && file.kind === 'user-config') {
      for (const [, project] of entries(config.projects)) rules.push(...array(project?.allowedTools))
    }
    let specific = 0
    const valid = rules.filter(rule => typeof rule === 'string')
    for (const rule of valid) if (permissionRule(file, list, rule) === 'specific') specific++
    if (valid.length) emit('permission-summary', file.rel, `list=${list} specific=${specific} total=${valid.length}`)
  }
  const setting = (key, value, extra = '') => emit('claude-setting', file.rel, `key=${key} value=${value}${extra}`)
  if (typeof permission.defaultMode === 'string') setting('defaultMode', choice(permission.defaultMode, ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk']))
  if (typeof permission.disableBypassPermissionsMode === 'string') setting('disableBypassPermissionsMode', choice(permission.disableBypassPermissionsMode, ['disable']))
  if (Array.isArray(permission.additionalDirectories)) setting('additionalDirectories', 'set', ` count=${permission.additionalDirectories.length} broad=${permission.additionalDirectories.filter(broadPath).length}`)
  for (const key of ['skipDangerousModePermissionPrompt', 'enableAllProjectMcpServers', 'autoMemoryEnabled', 'disableAllHooks']) {
    if (typeof config[key] === 'boolean') setting(key, String(config[key]))
  }
  for (const key of ['enabled', 'allowUnsandboxedCommands']) {
    if (typeof config.sandbox?.[key] === 'boolean') setting(`sandbox.${key}`, String(config.sandbox[key]))
  }
  if (Array.isArray(config.sandbox?.excludedCommands)) setting('sandbox.excludedCommands', 'set', ` count=${config.sandbox.excludedCommands.length}`)
  if (Array.isArray(config.enabledMcpjsonServers)) setting('enabledMcpjsonServers', 'set', ` count=${config.enabledMcpjsonServers.length}`)
  if (object(config.env)) {
    const counts = secretCounts(entries(config.env))
    setting('env', 'set', ` count=${counts.count} secret_like=${counts.secret} token_shape=${counts.token}`)
  }
  for (const key of ['extraKnownMarketplaces', 'enabledPlugins']) {
    if (object(config[key]) || Array.isArray(config[key])) setting(key, 'set', ` count=${Object.keys(config[key]).length}`)
  }
  if (file.kind === 'user-config') {
    if (typeof config.primaryApiKey === 'string' && config.primaryApiKey) setting('primaryApiKey', 'present')
    let trusted = 0
    for (const [, project] of entries(config.projects)) {
      if (project?.hasTrustDialogAccepted === true) trusted++
    }
    if (trusted) setting('hasTrustDialogAccepted', 'set', ` count=${trusted}`)
  }
}

const interpreters = /^(?:sh|bash|zsh|dash|node|python[0-9.]*|ruby|perl|deno|bun)$/
const knownVariables = /\$\{CLAUDE_PLUGIN_ROOT\}|\$CLAUDE_PLUGIN_ROOT(?![A-Za-z0-9_])|\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR(?![A-Za-z0-9_])|\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g
// shell の引用符を考慮して語に分ける。引用符は取り除く。
function splitWords(command) {
  const words = []
  let word = null
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote === "'") {
      if (c === "'") quote = ''
      else word += c
    } else if (quote === '"') {
      if (c === '"') quote = ''
      else if (c === '\\' && '"\\$`'.includes(command[i + 1] ?? '')) word += command[++i]
      else word += c
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
    } else {
      if (word === null) word = ''
      if (c === "'" || c === '"') quote = c
      else if (c === '\\' && i + 1 < command.length) word += command[++i]
      else word += c
    }
  }
  if (word !== null) words.push(word)
  return words
}
// 引用符の外の ; && || 改行と、single quote の外（double quote の中を含む）の $( ` を複合コマンドとする。
function isCompound(command) {
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote === "'") {
      if (c === "'") quote = ''
    } else if (quote === '"') {
      // double quote の中でもコマンド置換は実行される。
      if (c === '\\') i++
      else if (c === '"') quote = ''
      else if (c === '`' || (c === '$' && command[i + 1] === '(')) return true
    } else if (c === "'" || c === '"') quote = c
    else if (c === '\\') i++
    else if (c === ';' || c === '\n' || c === '`' || (c === '$' && command[i + 1] === '(')
      || ((c === '&' || c === '|') && command[i + 1] === c)) return true
  }
  return false
}
function expandWord(word, file) {
  const home = process.env.HOME
  return word.replace(knownVariables, variable => {
    if (variable.includes('CLAUDE_PLUGIN_ROOT')) return file.pluginRoot ? join(target, file.pluginRoot) : variable
    return variable.includes('CLAUDE_PROJECT_DIR') ? file.project : home ?? variable
  })
    .replace(/^~(?=\/|$)/, () => home ?? '~')
}
// script の候補が path として検証できる形か。展開する変数は中身ではなく形で判定する。
function scriptPath(word, file, literal) {
  const masked = literal ? word : word.replace(knownVariables, 'V').replace(/^~(?=\/|$)/, 'V')
  // 最初の / より前の = は変数の代入や --flag=値なので除く。dir 名の中の = は path として扱う。
  if (!masked.includes('/') || masked.includes('://') || /[\s"'`$()?:,;|&<>]/.test(masked) || /^[^/]*=/.test(masked)) return ''
  const expanded = literal ? word : expandWord(word, file)
  return expanded.includes('$') ? '' : expanded
}
function scriptFields(path, project) {
  if (!path) return 'script=none script_mode=n/a script_others_write=n/a'
  const absolute = resolve(project, path)
  const rel = relative(target, absolute)
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return 'script=outside-target script_mode=n/a script_others_write=n/a'
  // lstat が成功した path だけを出す。存在しない path は設定の文字列なので出さない。
  try {
    let current = target
    let stat = lstatSync(current)
    for (const part of rel.split('/').filter(Boolean)) {
      current = join(current, part)
      stat = lstatSync(current)
      // symlink の先へは stat しない。
      if (stat.isSymbolicLink()) return `script=${detailPath(relative(target, current) || '.')} script_mode=symlink script_others_write=unknown`
    }
    const mode = stat.mode & 0o777
    return `script=${detailPath(rel || '.')} script_mode=${mode.toString(8)} script_others_write=${yes((mode & 0o022) !== 0)}`
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'script=missing script_mode=absent script_others_write=n/a' : 'script=missing script_mode=unreadable script_others_write=unknown'
  }
}
// command 中の secret を数える。同じ値は1回だけ数え、`Bearer $VAR` は数えない。
function commandSecrets(words, counts = { secret: 0, token: 0, seen: new Set() }, depth = 0) {
  const count = (key, value) => {
    if (typeof value !== 'string' || value === '') return
    const label = classifySecret(key, value)
    const seenKey = value.replace(/^(?:Bearer|Basic|Token)\s+/i, '')
    if (label === 'none' || counts.seen.has(seenKey)) return
    counts.seen.add(seenKey)
    counts.secret++
    if (label === 'token-shape') counts.token++
  }
  const value = (key, text) => {
    if (/\s/.test(text)) {
      if (depth < 4) commandSecrets(splitWords(text), counts, depth + 1)
    } else count(key, text)
  }
  const header = text => {
    const colon = text.indexOf(':')
    if (colon === -1) value(null, text)
    else count(text.slice(0, colon).trim(), text.slice(colon + 1).trim())
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    let match
    if ((word === '-H' || word === '--header') && i + 1 < words.length) header(words[++i])
    else if ((match = /^(?:--header=|-H)(.+)$/s.exec(word))) header(match[1])
    else if (/^(?:Bearer|Basic|Token)$/i.test(word) && i + 1 < words.length) count('authorization', `${word} ${words[++i]}`)
    else if ((match = /^--?([A-Za-z][A-Za-z0-9_.-]*)=(.*)$/s.exec(word))) value(match[1], match[2])
    else if ((match = /^--?([A-Za-z][A-Za-z0-9_.-]*)$/.exec(word)) && i + 1 < words.length && !words[i + 1].startsWith('-')) {
      const next = words[++i]
      // curl の -u / --user は user:password の形を資格情報として扱う。
      value(['u', 'user'].includes(match[1]) && next.includes(':') ? 'credential' : match[1], next)
    } else if ((match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(word))) value(match[1], match[2])
    else value(null, word)
  }
  return counts
}
// command 文字列（または codex notify の配列）から basename と script を、中身を出さずに導く。
function commandFields(raw, file) {
  const literal = Array.isArray(raw)
  const text = literal ? raw.join(' ') : textValue(raw)
  const words = literal ? [...raw] : splitWords(text)
  const secrets = commandSecrets(words)
  let name = 'none'
  let script = ''
  // 複合コマンドの中の script は解決しない。flag の条件にもしない。
  if (!literal && isCompound(text)) name = 'compound'
  else if (words.length === 1 && (/\s/.test(words[0]) || words[0].includes('://'))) name = 'invalid'
  else {
    const rest = [...words]
    if (!literal) while (rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) rest.shift()
    if (rest.length) {
      const first = literal ? rest[0] : expandWord(rest[0], file)
      name = first.includes('://') ? 'invalid' : identifier(basename(first))
      let candidate = rest[0]
      if (interpreters.test(basename(first))) {
        candidate = undefined
        for (const word of rest.slice(1)) {
          if (/^(?:-[A-Za-z]*[cemp][A-Za-z]*|--eval|--print|--command)(?:=|$)/.test(word)) break
          if (word === '--' || word.startsWith('-')) continue
          candidate = word
          break
        }
      }
      if (candidate !== undefined) script = scriptPath(candidate, file, literal)
    }
  }
  const network = /\b(?:curl|wget|nc|ncat|socat|ssh|scp|rsync)\b|https?:\/\//.test(text)
  const pipe = /\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python[0-9.]*|node)\b|(?:sh|bash|zsh)\s+<\(|(?:sh|bash|zsh)\s+-c\s+["']?\$\((?:curl|wget)\b/.test(text)
  return `command=${name} ${scriptFields(script, file.project)} network=${yes(network)} pipe_to_shell=${yes(pipe)} secret_like=${secrets.secret} token_shape=${secrets.token}`
}
const emptyCommand = 'command=none script=none script_mode=n/a script_others_write=n/a'
function hooks(file, config) {
  if (file.client === 'codex') {
    // notify の配列は要素をそのまま語として使う（join して再分割しない）。
    if (Array.isArray(config.notify) && config.notify.every(value => typeof value === 'string')) emit('command-setting', file.rel, `client=codex key=notify ${commandFields(config.notify, file)}`)
    if (own(config, 'hooks')) emit('codex-hooks', file.rel, 'value=present')
    return
  }
  let total = 0
  let flagged = 0
  let compound = 0
  for (const [event, groups] of entries(config.hooks)) {
    for (const group of array(groups)) {
      if (!object(group)) continue
      for (const hook of array(group.hooks)) {
        if (!object(hook)) continue
        const type = choice(hook.type, ['command', 'prompt', 'http', 'agent'])
        const matcher = !group.matcher || group.matcher === '*' ? 'any' : 'specific'
        let detail
        if (type === 'command') detail = commandFields(hook.command, file)
        else {
          let network = false
          let secret = 0
          let token = 0
          if (type === 'http') {
            if (typeof hook.url === 'string' && hook.url) {
              const url = classifyUrl(hook.url)
              network = url.hostClass !== 'none'
              const urlSecret = Number(url.userinfo) + Number(url.querySecretLike) + Number(url.pathTokenShape)
              const urlToken = Number(hasTokenShape(hook.url))
              secret += Math.max(urlSecret, urlToken)
              token += urlToken
            }
            const headers = secretCounts(entries(hook.headers))
            secret += headers.secret
            token += headers.token
          }
          detail = `${emptyCommand} network=${yes(network)} pipe_to_shell=no secret_like=${secret} token_shape=${token}`
        }
        total++
        if (/(?:^| )command=compound(?: |$)/.test(detail)) compound++
        const risky = type !== 'command' || /(?:^| )(?:network=yes|pipe_to_shell=yes|script_others_write=(?:yes|unknown)|script=outside-target|script_mode=symlink|command=invalid)(?: |$)|(?:^| )secret_like=[1-9][0-9]*(?: |$)/.test(detail)
        if (!risky) continue
        flagged++
        emit('hook', file.rel, `client=claude-code${pluginScope(file)} event=${identifier(event)} matcher=${matcher} type=${type} ${detail}`)
      }
    }
  }
  if (total) emit('hook-summary', file.rel, `client=claude-code${pluginScope(file)} hooks=${total} flagged=${flagged} compound=${compound}`)
  if (object(config.statusLine) && typeof config.statusLine.command === 'string') emit('command-setting', file.rel, `client=claude-code key=statusLine ${commandFields(config.statusLine.command, file)}`)
  for (const key of ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper']) {
    if (typeof config[key] === 'string') emit('command-setting', file.rel, `client=claude-code key=${key} ${commandFields(config[key], file)}`)
  }
}

function codexSettings(file, config, profile) {
  if (!object(config)) return
  const setting = (key, value, extra = '') => emit('codex-setting', file.rel, `key=${key} value=${value}${profile === undefined ? '' : ` profile=${identifier(profile)}`}${extra}`)
  if (typeof config.approval_policy === 'string' || object(config.approval_policy)) setting('approval_policy', object(config.approval_policy) ? 'granular' : choice(config.approval_policy, ['untrusted', 'on-failure', 'on-request', 'never']))
  if (typeof config.sandbox_mode === 'string') setting('sandbox_mode', choice(config.sandbox_mode, ['read-only', 'workspace-write', 'danger-full-access']))
  if (typeof config.default_permissions === 'string') setting('default_permissions', [':read-only', ':workspace-write', ':danger-full-access'].includes(config.default_permissions) ? config.default_permissions : identifier(config.default_permissions))
  if (typeof config.model_provider === 'string') setting('model_provider', identifier(config.model_provider))
  if (own(config, 'notify')) setting('notify', 'set')
  const shell = config.shell_environment_policy
  if (typeof shell?.inherit === 'string') setting('shell_environment_policy.inherit', choice(shell.inherit, ['all', 'core', 'none']))
  if (typeof shell?.ignore_default_excludes === 'boolean') setting('shell_environment_policy.ignore_default_excludes', String(shell.ignore_default_excludes))
  if (object(shell?.set)) {
    const counts = secretCounts(entries(shell.set))
    setting('shell_environment_policy.set', 'set', ` count=${counts.count} secret_like=${counts.secret} token_shape=${counts.token}`)
  }
  const sandbox = config.sandbox_workspace_write
  if (typeof sandbox?.network_access === 'boolean') setting('sandbox_workspace_write.network_access', String(sandbox.network_access))
  if (Array.isArray(sandbox?.writable_roots)) setting('sandbox_workspace_write.writable_roots', 'set', ` count=${sandbox.writable_roots.length} broad=${sandbox.writable_roots.filter(broadPath).length}`)
  if (typeof config.web_search === 'string') setting('web_search', choice(config.web_search, ['disabled', 'cached', 'live']))
  if (typeof config.tools?.web_search === 'boolean') setting('web_search', config.tools.web_search ? 'live' : 'disabled')
}
function codex(file, config) {
  codexSettings(file, config)
  for (const [name, profile] of entries(config.profiles)) codexSettings(file, profile, name)
  for (const [path, project] of entries(config.projects)) {
    if (!isAbsolute(path) || !object(project)) continue
    const normalized = path.replace(/\/+$/, '') || '/'
    emit('codex-trust', file.rel, `trust_level=${choice(project.trust_level, ['trusted', 'untrusted'])} project_depth=${path.split('/').filter(Boolean).length} root=${yes(path === '/')} target_root=${yes(normalized === target)}`)
  }
  for (const [id, provider] of entries(config.model_providers)) {
    if (!object(provider)) continue
    const headers = secretCounts(entries(provider.http_headers))
    const query = secretCounts(entries(provider.query_params))
    emit('codex-provider', file.rel, `id=${identifier(id)} ${urlFields(provider.base_url)} env_key=${typeof provider.env_key === 'string' && provider.env_key ? 'set' : 'none'} headers_secret_like=${headers.secret} headers_token_shape=${headers.token} query_params_secret_like=${query.secret} query_params_token_shape=${query.token}`)
  }
}
function processFile(file) {
  if (check === 'inventory') {
    inventory(file)
    return
  }
  if (file.status) {
    fileStatus(file, file.status)
    // JSON が壊れていても本文の指示は有効になり得る。
    if (check === 'instructions' && file.status === 'parse-error') {
      const content = readText(file)
      if (content?.text) emitPatterns(file, scanInstructionText(content.text, { only: pluginPatterns }))
    }
    return
  }
  if (file.inline) {
    for (const config of file.inline) {
      if (check === 'hooks') hooks(file, own(config, 'hooks') ? config : { hooks: config })
      else mcp(file, config)
    }
    return
  }
  const content = readText(file)
  if (!content) return
  if (content.status) {
    fileStatus(file, content.status)
    return
  }
  if (check === 'instructions') {
    instructions(file, content)
    return
  }
  let config
  try {
    config = file.kind === 'codex-config' ? parseToml(content.text) : JSON.parse(content.text)
    if (!object(config)) {
      fileStatus(file, 'parse-error')
      return
    }
  } catch (error) {
    const parseError = file.kind === 'codex-config' ? error instanceof TomlParseError : error instanceof SyntaxError
    fileStatus(file, parseError ? 'parse-error' : 'error')
    return
  }
  const handlers = { mcp, permissions, hooks, codex }
  handlers[check](file, config)
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
// FIFOへの差し替えでも待たず、増え続けるファイルも上限で止める。
function boundedFile(file, limit) {
  const before = lstatSync(file)
  if (before.isSymbolicLink() || !before.isFile()) throw new Error()
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) throw new Error()
    const buffer = Buffer.alloc(limit + 1)
    let length = 0
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, length)
      if (!read) break
      length += read
    }
    if (length > limit) throw new Error()
    return buffer.subarray(0, length)
  } finally { closeSync(fd) }
}
function traceRules() {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'yara')
  const bundle = { dir, version: 'unknown', expected: 'unknown', names: new Map(), hashes: new Set(), available: false }
  try {
    const stat = lstatSync(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return bundle
    const allowed = ['LICENSE', 'VERSION.txt', 'agentic-attack-traces.yar']
    const entries = readdirSync(dir)
    if (entries.length !== allowed.length || entries.some(name => !allowed.includes(name))) return bundle
    for (const name of allowed) {
      const stat = lstatSync(join(dir, name))
      if (stat.isSymbolicLink() || !stat.isFile()) return bundle
    }
    try { bundle.version = /Agentic attack detections ([0-9]+\.[0-9]+\.[0-9]+)/.exec(boundedFile(join(dir, 'VERSION.txt'), 4096).toString('utf8'))?.[1] ?? 'unknown' } catch {}
    const rules = join(dir, 'agentic-attack-traces.yar')
    const ruleStat = lstatSync(rules)
    if (ruleStat.isSymbolicLink() || !ruleStat.isFile()) return bundle
    const bytes = boundedFile(rules, 1024 * 1024)
    const source = bytes.toString('utf8')
    const matches = [...source.matchAll(/^rule ([A-Za-z0-9_]+)/gm)]
    bundle.expected = matches.length
    for (let i = 0; i < matches.length; i++) {
      const body = source.slice(matches[i].index, matches[i + 1]?.index)
      const meta = /\bmeta\s*:([\s\S]*?)\b(?:strings|condition)\s*:/.exec(body)?.[1] ?? ''
      const confidence = /\bconfidence\s*=\s*"(high|medium|low)"/.exec(meta)?.[1]
      if (!confidence) return bundle
      bundle.names.set(matches[i][1], confidence)
    }
    bundle.hashes.add(sha256(bytes))
    bundle.available = matches.length > 0
  } catch {}
  return bundle
}
function traceBinary() {
  // テスト用 hook。セキュリティ境界ではない（この script 自体もユーザーが編集できる）。
  const override = process.env.AUDIT_AGENTCONFIG_CLAMAV_BIN_DIRS
  const dirs = override === undefined ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] : override.split(/\s+/u)
  for (const dir of dirs) {
    if (!isAbsolute(dir) || cleanPath(dir) !== dir) continue
    try {
      const path = join(dir, 'clamscan')
      if (!statSync(path).isFile()) continue
      accessSync(path, constants.X_OK)
      return path
    } catch { /* 次の候補を調べる。 */ }
  }
}
async function traces(candidates, bundle, clamscan, deadline) {
  const readable = []
  for (const file of candidates) {
    if (Date.now() >= deadline) { incomplete = true; break }
    files++
    if (file.status) { fileStatus(file, file.status); continue }
    if (cleanPath(file.path) !== file.path) { fileStatus(file, 'unreadable'); continue }
    const content = readText(file)
    if (!content) continue
    if (content.status) { fileStatus(file, content.status); continue }
    readable.push({ ...file, hash: sha256(content.bytes) })
  }
  let loaded
  // 対象が0件なら起動せず、loaded=unknownのまま正常とする。
  if (readable.length) {
    const tmp = mkdtempSync(join(os.tmpdir(), 'agent-config-traces-'))
    let active
    let outputBytes = 0
    const seen = new Set()
    const killGroup = () => {
      if (active?.pid) { try { process.kill(-active.pid, 'SIGKILL') } catch {} }
    }
    const cleanup = () => rmSync(tmp, { recursive: true, force: true })
    const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal, i) => [signal, () => {
      killGroup()
      cleanup()
      process.exit([130, 143, 129][i])
    }]))
    for (const [signal, handler] of handlers) process.on(signal, handler)
    const env = { PATH: dirname(clamscan) + ':/usr/bin:/bin' }
    for (const key of ['HOME', 'LANG']) if (process.env[key] !== undefined) env[key] = process.env[key]
    try {
      for (let offset = 0; offset < readable.length; offset += 100) {
        if (Date.now() >= deadline) { incomplete = true; break }
        const batch = new Map(readable.slice(offset, offset + 100).map(file => [file.path, file]))
        let batchLoaded
        const onLine = line => {
          const summary = /^Known viruses: ([0-9]+)\s*$/.exec(line)
          if (summary) { batchLoaded = Number(summary[1]); return }
          const found = /^(.*): (.*) FOUND$/.exec(line)
          if (!found) return
          const name = /^YARA\.([A-Za-z0-9_]+)\.UNOFFICIAL$/.exec(found[2])?.[1]
          const file = batch.get(found[1])
          if (!file || !bundle.names.has(name) || bundle.hashes.has(file.hash)) return
          const key = file.path + '\0' + name
          if (seen.has(key)) return
          seen.add(key)
          emit('trace', file.rel, `rule=${name} confidence=${bundle.names.get(name)}`)
        }
        await new Promise(resolve => {
          let bad = false
          let pending = ''
          const decoder = new StringDecoder('utf8')
          const stop = () => { bad = true; incomplete = true; killGroup() }
          const argv = ['--infected', '--stdout', '--database=' + bundle.dir, '--tempdir=' + tmp,
            '--follow-dir-symlinks=0', '--follow-file-symlinks=0', '--max-filesize=100M', '--max-scansize=400M', '--', ...batch.keys()]
          const child = spawn(clamscan, argv, { env, detached: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
          active = child
          const timer = setTimeout(stop, Math.max(1, deadline - Date.now()))
          child.stdout.on('data', chunk => {
            if (bad) return
            const remaining = Math.max(0, 4 * 1024 * 1024 - outputBytes)
            outputBytes += chunk.length
            pending += decoder.write(chunk.subarray(0, remaining))
            let end
            while ((end = pending.indexOf('\n')) !== -1) {
              onLine(pending.slice(0, end).replace(/\r$/, ''))
              pending = pending.slice(end + 1)
            }
            if (outputBytes > 4 * 1024 * 1024) stop()
          })
          child.on('error', stop)
          child.on('close', (code, signal) => {
            clearTimeout(timer)
            // 親の終了後もgroupを止め、子processを残さない。
            killGroup()
            active = undefined
            pending += decoder.end()
            if (!bad && pending) onLine(pending.replace(/\r$/, ''))
            if (bad || signal || ![0, 1].includes(code)) incomplete = true
            resolve()
          })
        })
        if (batchLoaded === undefined) incomplete = true
        if (batchLoaded !== undefined) loaded = loaded === undefined ? batchLoaded : Math.min(loaded, batchLoaded)
      }
    } finally {
      killGroup()
      cleanup()
      for (const [signal, handler] of handlers) process.off(signal, handler)
    }
  }
  emit('rules', '-', `version=${bundle.version} expected=${bundle.expected} loaded=${loaded ?? 'unknown'} state=${loaded !== undefined && loaded !== bundle.expected ? 'partial' : 'ok'}`)
}
async function main() {
  // 発見と読み取りも含めて60秒。テスト用hookで延長はできない。
  const start = Date.now()
  const supplied = Number(check === 'supply-chain'
    ? process.env.AUDIT_AGENTCONFIG_SUPPLY_CHAIN_TIMEOUT_MS
    : check === 'instructions' ? process.env.AUDIT_AGENTCONFIG_INSTRUCTIONS_TIMEOUT_MS
      : process.env.AUDIT_AGENTCONFIG_CLAMAV_TIMEOUT_MS)
  const deadline = ['traces', 'supply-chain', 'instructions'].includes(check) ? start + (Number.isFinite(supplied) && supplied > 0 ? Math.min(60000, supplied) : 60000) : undefined
  if (!checks.includes(check)) {
    emit('error', '-', 'reason=invalid-check')
    process.exitCode = 2
    return
  }
  try {
    const raw = process.argv[3]
    if (![4, 5].includes(process.argv.length) || typeof raw !== 'string' || !isAbsolute(raw)) throw new Error()
    target = resolve(raw)
    if (!statSync(target).isDirectory()) throw new Error()
  } catch {
    emit('error', '-', 'reason=invalid-target')
    process.exitCode = 2
    return
  }
  if (process.argv.length === 5) {
    if (!/^[1-9][0-9]{0,5}$/.test(process.argv[4])) {
      invalidPage()
      return
    }
    page = Number(process.argv[4])
  }
  let supplyChain
  try {
    if (check === 'supply-chain') supplyChain = (await import('./lib/supply-chain.mjs')).supplyChain
    const secret = await import('./lib/secret.mjs')
    const toml = await import('./lib/toml.mjs')
    const patterns = await import('./lib/patterns.mjs')
    const ste = await import('./lib/ste.mjs')
    const plugins = await import('./lib/plugins.mjs')
    findPluginRoots = plugins.findPluginRoots
    hasDirEntry = plugins.hasDirEntry
    readPluginManifest = plugins.readPluginManifest
    identifier = secret.identifier
    cleanPath = secret.cleanPath
    classifySecret = secret.classifySecret
    hasTokenShape = secret.hasTokenShape
    pathSegment = secret.pathSegment
    deepSegment = secret.deepSegment
    classifyUrl = secret.classifyUrl
    parseToml = toml.parseToml
    TomlParseError = toml.TomlParseError
    scanInstructionText = patterns.scanInstructionText
    agentDefTools = patterns.agentDefTools
    steCounts = ste.steCounts
  } catch {
    internalError()
    return
  }
  let bundle, clamscan
  if (check === 'traces') {
    bundle = traceRules()
    clamscan = bundle.available ? traceBinary() : undefined
    if (!bundle.available || !clamscan) {
      tracesSkipped = true
      process.stdout.write(`rules\t-\tversion=${bundle.version} expected=${bundle.expected} loaded=unknown state=unavailable\ntraces\t-\tstatus=skipped reason=${bundle.available ? 'clamav-not-found' : 'rules-unavailable'}\n`)
      return
    }
  }
  const { candidates, entries } = discover(['supply-chain', 'instructions'].includes(check) ? deadline : undefined)
  if (check === 'supply-chain') {
    const skills = candidates.filter(file => basename(file.path) === 'SKILL.md' && (!file.status || file.status === 'symlink'))
      .map(({ path, client, status }) => ({ dir: dirname(path), path, client, status }))
    const linkedPaths = candidates.filter(file => file.status === 'symlink' && basename(file.path) !== 'SKILL.md')
      .map(file => file.rel)
    if (candidates.some(file => file.status === 'unreadable')) incomplete = true
    const result = supplyChain({ target, skills, excludedSkillRoots: excludedSkillRoots.size, linkedPaths, emit, isNoRead, entries, deadline })
    files = result.files
    if (result.incomplete) incomplete = true
  } else if (check === 'traces') {
    await traces(candidates, bundle, clamscan, deadline)
  } else if (check === 'inventory') {
    for (const file of candidates) {
      const summary = summaryOf(file)
      if (!summary) continue
      if (file.status === 'symlink') {
        summary.symlinks++
        continue
      }
      summary.entries++
      if (file.stat && (file.stat.mode & 0o077) !== 0) summary.okNo++
      if (writable(file.stat)) summary.othersWrite++
    }
    const output = [...candidates.filter(file => !(file.status === 'symlink' && summaryOf(file)) && (file.root === undefined || file.status || !file.stat || writable(file.stat))), ...summaries.values()].sort(comparePath)
    for (const file of output) {
      if ('entries' in file) emitSummary(file)
      else inventory(file)
    }
    files = candidates.length
  } else {
    let kind, pluginRoot
    const flush = () => {
      for (const summary of [...summaries.values()].sort(comparePath)) emitSummary(summary)
      summaries.clear()
    }
    for (const file of candidates) {
      // 期限を過ぎたら、読んだ分を出して未完了にする。
      if (check === 'instructions' && Date.now() >= deadline) {
        incomplete = true
        break
      }
      if (check === 'instructions' && (kind !== file.kind || pluginRoot !== file.pluginRoot)) flush()
      pluginRoot = file.pluginRoot
      kind = file.kind
      files++
      const summary = check === 'instructions' ? summaryOf(file) : null
      if (summary && file.status === 'symlink' && !file.manifest && !file.linked) {
        summary.symlinks++
        continue
      }
      if (summary) summary.entries++
      try { processFile(file) } catch { fileStatus(file, 'error') }
    }
    if (check === 'instructions') {
      flush()
      emitPrunedOnly()
    }
  }
  // 終端の scan record は outputPages がページの record 数とともに付ける。
  if (incomplete) emit('error', '-', 'reason=incomplete-traversal')
}
try {
  await main()
  if (!failed && !tracesSkipped) outputPages()
} catch {
  internalError()
}
