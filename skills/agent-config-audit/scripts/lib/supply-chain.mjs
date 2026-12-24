import * as fs from 'node:fs'
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { classifyFile, createHashBudget, HASH_FILE_LIMIT, HASH_TOTAL_BUDGET, hashBounded, isServerScript, readHead, SERVER_SCRIPT_BYTES } from './bundled.mjs'
import { licenseOfRoot, policyOf, spdxAlternatives, spdxFromField } from './license.mjs'
import { describePlugin, findPluginRoots, hasDirEntry, readPluginManifest, readPluginMetadata } from './plugins.mjs'
import { identifier } from './secret.mjs'

// plugins.mjs が検査済みの値にも同じ規則を当てる。
const label = value => identifier(value)

// record の上限。Webシェル・実行形式とアーカイブ・入れ子の設定が超えたら未完了にする。script だけは超えても完了のまま、件数だけを残す。
export const SUPPLY_CHAIN_LIMITS = Object.freeze({
  webshells: 1000, binaries: 1000, nested: 500, scripts: 500,
  hashTotal: HASH_TOTAL_BUDGET, hashFile: HASH_FILE_LIMIT, timeoutMs: 60000,
})

export function supplyChainLimits(limits = {}) {
  const result = { ...SUPPLY_CHAIN_LIMITS }
  for (const key of Object.keys(result)) {
    const value = limits[key]
    if (Number.isInteger(value) && value >= 0) result[key] = Math.min(value, result[key])
  }
  return result
}

function readFieldText(target, rel, isNoRead, limit, prefix = false) {
  if (isNoRead(rel)) return
  const path = join(target, rel)
  let fd
  try {
    const before = lstatSync(path)
    if (!before.isFile()) return
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) return null
    if (!prefix && stat.size > limit) return null
    const buffer = Buffer.alloc(Math.min(stat.size, limit))
    let length = 0
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length)
      if (!n) return null
      length += n
    }
    return { text: buffer.toString('utf8', 0, length), cut: stat.size > limit }
  } catch (error) {
    return error.code === 'ENOENT' && fd === undefined ? undefined : null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function frontmatter(text, cut) {
  const lines = text.split(/\r?\n/)
  if (lines[0] !== '---') return { fields: {}, incomplete: false }
  let end = lines.indexOf('---', 1)
  const unclosed = end < 0
  // 読み取りが途中で切れたときは、最後の行も途中までなので使わない。
  if (unclosed) end = cut ? lines.length - 1 : 0
  const fields = {}
  for (const line of lines.slice(1, end)) {
    // key の判定は接頭辞の比較だけにし、行の長さに対して二次時間になる正規表現を使わない。
    const key = line.startsWith('version:') ? 'version' : line.startsWith('license:') ? 'license' : null
    if (key) fields[key] = line.slice(key.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
  }
  return { fields, incomplete: unclosed && cut }
}

const failed = status => ['parse-error', 'too-large', 'unreadable'].includes(status)
// 取得元の一覧は symlink の先を読まないので、symlink も読めなかったものとして扱う。
const failedOrLinked = status => failed(status) || status === 'symlink'
const baseId = id => id.replace(/-(?:only|or-later)$/, '')

function componentFields(target, root, metadata, isNoRead, entries) {
  let incomplete = false
  let components
  const { rel, type } = root
  let detail, field, declaredText
  if (type === 'skill') {
    const read = root.status === undefined ? readFieldText(target, join(rel, 'SKILL.md'), isNoRead, 65536, true) : undefined
    if (read === null) incomplete = true
    const parsed = frontmatter(read?.text ?? '', read?.cut ?? false)
    if (parsed.incomplete) incomplete = true
    const data = parsed.fields
    const version = data.version === undefined ? 'none' : identifier(data.version)
    detail = `type=skill client=${root.client} name=${identifier(basename(root.dir))} state=n/a version=${version} source=none repo=none host=none pin=n/a resolved=none`
    field = spdxFromField(data.license)
    declaredText = data.license
  } else {
    const manifest = readPluginManifest(target, rel, { isNoRead, components: 'config' })
    components = manifest.components
    if (failed(manifest.status) || manifest.truncated) incomplete = true
    const info = describePlugin(root, metadata, manifest)
    const source = ['github', 'git', 'npm', 'directory', 'url', 'none'].includes(info.source) ? info.source : 'url'
    const host = info.host === 'none' ? 'none' : identifier(info.host)
    detail = `type=plugin client=claude-code name=${label(info.name)} state=${info.state} version=${label(info.version)} source=${source} repo=${info.repo} host=${host} pin=${info.pin} resolved=${info.resolved}`
    field = spdxFromField(manifest.license)
    declaredText = manifest.license
    // 使わない package.json の書式は、点検の完了に影響させない。
    const read = field === 'none' ? readFieldText(target, join(rel, 'package.json'), isNoRead, 1024 * 1024) : undefined
    if (read === null) incomplete = true
    else if (read !== undefined) {
      try {
        const license = JSON.parse(read.text)?.license
        declaredText = typeof license === 'string' ? license : license?.type
        field = spdxFromField(declaredText)
      } catch {
        incomplete = true
      }
    }
  }
  const file = licenseOfRoot(join(target, rel), { rel, isNoRead, entries })
  const declared = policyOf(field)
  const body = policyOf(file.spdx)
  // MIT OR Apache-2.0 のように選べる式は、どちらの本文でも衝突にしない。
  const choices = new Set([field, ...spdxAlternatives(declaredText)].map(baseId))
  const conflict = declared !== 'unknown' && body !== 'unknown' && !choices.has(baseId(file.spdx))
  let license = field
  if ((declared === 'unknown' && file.file === 'yes') || (declared !== 'forbidden' && body === 'forbidden')) {
    license = file.spdx
  }
  const policy = conflict && policyOf(license) !== 'forbidden' ? 'unknown' : policyOf(license)
  return {
    detail: `${detail} license=${license} license_file=${file.file} policy=${policy}`,
    conflict, components, incomplete: incomplete || file.incomplete,
  }
}

function nestedKind(path, type, components) {
  if (type === 'plugin' && ['hooks/hooks.json', '.claude-plugin/plugin.json', '.mcp.json'].includes(path)) return
  const name = basename(path)
  if (name === 'hooks.json' && !components?.hooks.includes(path)) return 'hooks'
  if (name === '.mcp.json' && !components?.mcpServers.includes(path)) return 'mcp-config'
  if (['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].includes(name)) return 'instructions'
  if (('/' + path).endsWith('/.claude/settings.json')) return 'settings'
  if (('/' + path).endsWith('/.claude/settings.local.json')) return 'settings-local'
  if (('/' + path).endsWith('/.claude-plugin/plugin.json')) return 'plugin-manifest'
}

function safeRoot(target, rel, isNoRead) {
  if (!lstatSync(target).isDirectory()) return false
  let current = ''
  for (const part of rel.split('/')) {
    if (!part || part === '..' || part === '.') return false
    current = join(current, part)
    if (isNoRead(current)) return null
    if (!lstatSync(join(target, current)).isDirectory()) return false
  }
  return true
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0

export function supplyChain({ target, skills, excludedSkillRoots = 0, linkedPaths = /** @type {string[]} */ ([]), emit, isNoRead, entries, deadline, limits = {} }) {
  const caps = supplyChainLimits(limits)
  const budget = { entries }
  // 出力の順は Webシェル、component、入れ子の設定、実行形式とアーカイブ、marketplace、script、summary。
  const rows = { web: [], component: [], nested: [], binary: [], script: [] }
  const scanned = new Set()
  let symlinks = 0
  const hashes = createHashBudget(caps.hashTotal)
  let files = 0, bundled = 0, nested = 0, plugins = 0, skillCount = 0, scriptsOmitted = 0
  let excluded = 0, excludedExec = 0, excludedDirs = 0
  let incomplete = false
  function stopped() {
    if (Date.now() < deadline) return false
    incomplete = true
    return true
  }
  // 上限に届いた record は出さず、未完了にする。
  function keep(list, record, cap) {
    if (list.length >= cap) {
      incomplete = true
      return false
    }
    list.push(record)
    return true
  }

  function scan(root, quota) {
    const startLinks = symlinks
    const startFiles = files, startBundled = bundled, startExcluded = excluded, startExcludedExec = excludedExec, startExcludedDirs = excludedDirs
    const fields = componentFields(target, root, metadata, isNoRead, quota)
    if (fields.incomplete) incomplete = true
    // この root が使える entry の数。尽きたら、この root だけを未完了にして打ち切る。
    let used = 0
    function list(dir) {
      const listing = []
      try {
        const handle = opendirSync(join(target, dir))
        try {
          while (!stopped()) {
            const entry = handle.readSync()
            if (!entry) break
            if (used >= quota) {
              incomplete = true
              break
            }
            used++
            listing.push(entry)
          }
        } finally {
          handle.closeSync()
        }
        listing.sort((a, b) => compare(a.name, b.name))
      } catch {
        incomplete = true
        return null
      }
      return listing
    }
    function examine(rel, name, hook) {
      const abs = join(target, rel)
      const result = readHead(abs, { rel, isNoRead })
      if (result.status === 'excluded') return
      if (result.status === 'symlink') {
        symlinks++
        return
      }
      let stat = result
      if (result.status !== 'ok') {
        incomplete = true
        try {
          stat = lstatSync(abs)
          if (!stat.isFile()) return
        } catch {
          incomplete = true
          return
        }
      }
      files++
      // 大きすぎるサーバー側の script は、先頭しか調べられない。
      if (result.status === 'ok' && isServerScript(name) && stat.size > SERVER_SCRIPT_BYTES) incomplete = true
      let item = classifyFile(name, stat.mode, result.head ?? Buffer.alloc(0), stat.size)
      // git が起動する hook は、実行権限があれば script として数える。
      if (!item && hook && (stat.mode & 0o111)) item = { kind: 'script', format: 'ext' }
      if (item) {
        bundled++
        const group = item.kind === 'webshell' ? 'web' : item.kind === 'script' ? 'script' : 'binary'
        const cap = group === 'web' ? caps.webshells : group === 'script' ? caps.scripts : caps.binaries
        if (rows[group].length >= cap) {
          // script の超過は件数だけを残し、未完了にしない。
          if (group === 'script') scriptsOmitted++
          else incomplete = true
        } else {
          const sha = result.status === 'ok'
            ? hashBounded(abs, { rel, isNoRead, budget: hashes, fileLimit: caps.hashFile, deadline }) : 'unreadable'
          if (sha === 'too-large' || sha === 'budget' || sha === 'unreadable') incomplete = true
          const mode = (stat.mode & 0o7777).toString(8)
          rows[group].push(['bundled-file', rel, `kind=${item.kind} format=${item.format} mode=${mode} size=${stat.size} sha256=${sha}`])
        }
      }
      const kind = hook ? undefined : nestedKind(rel.slice(root.rel.length + 1), root.type, fields.components)
      if (kind) {
        nested++
        keep(rows.nested, ['nested-config', rel, `kind=${kind} owner=${root.type}`], caps.nested)
      }
    }
    // 除外した file と dir を数える。名前や hash は出さない。
    function countExcluded(rel) {
      excluded++
      try {
        const stat = lstatSync(join(target, rel))
        if (stat.isFile() && (stat.mode & 0o111)) excludedExec++
        if (stat.isDirectory() && hasDirEntry(fs, join(target, rel))) excludedDirs++
      } catch {
        // 消えたものは数えない。
      }
    }
    // root 直下の .git は、git が起動する hooks だけを調べる。ほかは辿らない。
    function gitHooks(gitRel) {
      try {
        for (const part of [gitRel, gitRel + '/hooks']) {
          const stat = lstatSync(join(target, part))
          if (stat.isSymbolicLink()) {
            symlinks++
            return
          }
          if (!stat.isDirectory()) return
        }
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) incomplete = true
        return
      }
      const dir = gitRel + '/hooks'
      const listing = list(dir)
      for (const entry of listing ?? []) {
        if (stopped()) return
        const rel = dir + '/' + entry.name
        if (entry.isSymbolicLink()) {
          symlinks++
        } else if (isNoRead(rel)) {
          countExcluded(rel)
        } else if (entry.isFile() && !entry.name.endsWith('.sample')) {
          examine(rel, entry.name, true)
        }
      }
    }
    function visit(dir, depth) {
      if (stopped()) return
      if (depth > 64) {
        incomplete = true
        return
      }
      const listing = list(dir)
      if (!listing) return
      for (const entry of listing) {
        if (stopped()) return
        const rel = join(dir, entry.name)
        if (entry.isSymbolicLink()) {
          symlinks++
          continue
        }
        if (isNoRead(rel)) {
          countExcluded(rel)
          continue
        }
        if (entry.isDirectory()) {
          if (depth === 0 && entry.name === '.git') {
            gitHooks(rel)
          } else if (!roots.has(rel)) {
            // 列挙から再帰までの間に link へ差し替えられたら辿らない。
            try {
              if (lstatSync(join(target, rel)).isSymbolicLink()) {
                symlinks++
                continue
              }
            } catch {
              incomplete = true
              continue
            }
            visit(rel, depth + 1)
          }
          continue
        }
        if (!entry.isFile()) continue
        examine(rel, entry.name, false)
      }
    }
    try {
      visit(root.rel, 0)
    } finally {
      budget.entries -= used
    }
    scanned.add(root.rel)
    rows.component.push(['component', root.rel, `${fields.detail} files=${files - startFiles} bundled=${bundled - startBundled} license_conflict=${fields.conflict ? 'yes' : 'no'} symlinks=${symlinks - startLinks} excluded=${excluded - startExcluded} excluded_exec=${excludedExec - startExcludedExec} excluded_dirs=${excludedDirs - startExcludedDirs}`])
  }

  const skip = rel => Date.now() >= deadline || isNoRead(rel)
  const found = stopped() ? { roots: [], marketplaces: [], symlinks: 0, status: 'none' } : findPluginRoots(target, { isNoRead: skip, budget })
  let metadata = { marketplaces: [], installed: [], sources: [] }
  if (!stopped()) {
    try {
      metadata = readPluginMetadata(target, found, { isNoRead: skip, deadline })
    } catch {
      incomplete = true
    }
  }
  symlinks += found.symlinks
  // root 自身が除外名のものは component を作れないので、summary の件数にだけ入れる。
  const excludedRoots = found.excludedRoots + excludedSkillRoots
  if (found.incomplete || found.symlinks || !['ok', 'none'].includes(found.status)) incomplete = true
  if (metadata.incomplete || failedOrLinked(metadata.installedStatus) || failedOrLinked(metadata.knownStatus)
    || metadata.marketplaces.some(market => failed(market.status))) incomplete = true
  // プラグイン内の skill はプラグインの同梱物として一度だけ数える。
  const roots = new Map()
  for (const skill of skills) {
    const rel = relative(target, skill.dir)
    if (stopped()) break
    if (!found.roots.some(root => rel === root.rel || rel.startsWith(root.rel + '/'))) {
      roots.set(rel, { ...skill, rel, type: 'skill' })
    }
  }
  for (const root of found.roots) roots.set(root.rel, { ...root, type: 'plugin' })
  const sorted = [...roots.values()].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'skill' ? -1 : 1
    return compare(a.rel, b.rel)
  })
  const reserve = Math.floor(budget.entries / (4 * Math.max(1, sorted.length)))
  for (const [index, root] of sorted.entries()) {
    if (stopped()) break
    try {
      const safe = safeRoot(target, root.rel, isNoRead)
      if (safe === false) incomplete = true
      if (!safe) continue
    } catch {
      incomplete = true
      continue
    }
    if (budget.entries <= 0) {
      incomplete = true
      break
    }
    // 後ろの root には、最初の予算を等分した4分の1ずつを必ず残す。それより上は、今の root が使い切ってよい。
    const quota = Math.max(1, budget.entries - reserve * (sorted.length - 1 - index))
    // 1つの root の失敗は未完了にとどめ、他の root の結果を残す。
    try {
      scan(root, quota)
      if (root.type === 'plugin') plugins++
      else skillCount++
    } catch {
      incomplete = true
    }
  }
  for (const path of linkedPaths) {
    let parent = dirname(path)
    while (parent !== '.' && parent !== '/' && !scanned.has(parent)) parent = dirname(parent)
    if (!scanned.has(parent)) symlinks++
  }
  for (const group of ['web', 'component', 'nested', 'binary']) {
    for (const record of rows[group]) emit(...record)
  }
  for (const { name, dirName, plugins, pin } of metadata.marketplaces.sort((a, b) => compare(a.dirName, b.dirName))) {
    if (stopped()) break
    // path の列は emit が dir 名を安全な名前へ直す。name の値は識別子の規則を通した値。
    emit('marketplace', '.claude/plugins/marketplaces/' + dirName, `name=${label(name)} plugins=${plugins} pin=${pin}`)
  }
  for (const record of rows.script) emit(...record)
  stopped()
  emit('supply-chain-summary', '-', `plugins=${plugins} skills=${skillCount} bundled=${bundled} nested=${nested} symlinks=${symlinks} scripts_omitted=${scriptsOmitted} excluded_roots=${excludedRoots}`)
  return { files, incomplete }
}
