import fs, { constants } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { classifyUrl, hasLooseTokenShape, identifier, pathSegment } from './secret.mjs'

export const PLUGIN_LIMITS = Object.freeze({ roots: 200, entries: 20000 })
const base = '.claude/plugins'
const maxBytes = 5 * 1024 * 1024
const MAX_DECLARED_PATHS = 100
const MAX_MARKETPLACES = 1000
const MAX_INSTALLED_ENTRIES = 5000
const MAX_MARKETPLACE_PLUGINS = 5000
// 取得元の判定に使う URL と repo 名の長さ。出す値は host と短い識別子だけなので、これを超える分は見ない。
const MAX_SOURCE_TEXT = 2048
const controls = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = value => Array.isArray(value) ? value : [value]
const label = value => value == null ? 'none' : identifier(value)
const commit = value => typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value)

function context(target, options) {
  if (typeof options?.isNoRead !== 'function') throw new TypeError('isNoRead is required')
  return { target, io: options.io ?? fs, isNoRead: options.isNoRead }
}

// 除外名の dir に中身があるかを、1件だけ読んで調べる。中のファイルは開かず、名前も使わない。
// dir でないものと消えたものは数えない。開けない dir は、空だと言えないので中身があるものとして数える。
export function hasDirEntry(io, abs) {
  let handle
  try {
    if (!io.lstatSync(abs).isDirectory()) return false
  } catch {
    return false
  }
  try {
    handle = io.opendirSync(abs)
    return handle.readSync() !== null
  } catch {
    return true
  } finally {
    try { handle?.closeSync() } catch { /* 閉じられなくても数は変わらない。 */ }
  }
}

function failure(error) {
  if (['ENOENT', 'ENOTDIR'].includes(error.code)) return 'none'
  return error.code === 'ELOOP' ? 'symlink' : 'unreadable'
}

// O_NOFOLLOW が守るのは末端だけなので、親も target から順に調べる。
function probe({ target, io, isNoRead }, rel) {
  const parts = rel.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part.includes('\\'))) return { status: 'unreadable' }
  if (isNoRead(rel)) return { status: 'excluded' }
  try {
    let stat = io.lstatSync(target)
    let current = ''
    for (const part of parts) {
      if (stat.isSymbolicLink()) return { status: 'symlink' }
      if (!stat.isDirectory()) return { status: 'none' }
      current = current ? current + '/' + part : part
      if (current !== rel && isNoRead(current)) return { status: 'excluded' }
      stat = io.lstatSync(join(target, current))
    }
    return stat.isSymbolicLink() ? { status: 'symlink' } : { status: 'ok', stat }
  } catch (error) {
    return { status: failure(error) }
  }
}

function readJson(ctx, rel) {
  const { io, target } = ctx
  const { status, stat } = probe(ctx, rel)
  if (status !== 'ok') return { status }
  if (!stat.isFile()) return { status: 'unreadable' }
  try {
    const fd = io.openSync(join(target, rel), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = io.fstatSync(fd)
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return { status: 'unreadable' }
      if (opened.size > maxBytes) return { status: 'too-large' }
      if (ctx.isNoRead(rel)) return { status: 'excluded' }
      const chunks = []
      let total = 0
      let chunk = Buffer.allocUnsafe(64 * 1024)
      let offset = 0
      while (true) {
        const length = Math.min(chunk.length - offset, maxBytes + 1 - total)
        const count = io.readSync(fd, chunk, offset, length, null)
        if (count === 0) break
        total += count
        if (total > maxBytes) return { status: 'too-large' }
        offset += count
        if (offset === chunk.length) {
          chunks.push(chunk)
          chunk = Buffer.allocUnsafe(chunk.length)
          offset = 0
        }
      }
      chunks.push(chunk.subarray(0, offset))
      const data = JSON.parse(Buffer.concat(chunks, total).toString('utf8'))
      return object(data) ? { status: 'ok', data } : { status: 'parse-error' }
    } finally {
      io.closeSync(fd)
    }
  } catch (error) {
    return { status: error instanceof SyntaxError ? 'parse-error' : failure(error) }
  }
}

function limit(value, max) {
  return Number.isInteger(value) && value >= 0 ? Math.min(value, max) : max
}

const depths = new Map([['cache', 3], ['synced', 2], ['marketplaces', 1]])

function addRoot(found, rel, branch, parts) {
  // 出力用の番号を、走査の名前順で先に割り当てる。どの check でも同じ dir は同じ番号になる。
  for (const part of parts) pathSegment(part)
  const [marketplace, plugin, version] = parts.map(identifier)
  if (branch === 'marketplaces') found.marketplaces.push({ rel, name: marketplace })
  else {
    // raw は取得元の照合にだけ使い、出力へは渡さない。
    found.roots.push({ rel, state: branch === 'cache' ? 'installed' : 'synced', marketplace, plugin, version: version ?? 'none', raw: { marketplace: parts[0], plugin: parts[1] } })
  }
}

export function findPluginRoots(target, options) {
  const ctx = context(target, options)
  const rootLimit = limit(options.limits?.roots, PLUGIN_LIMITS.roots)
  const entries = limit(options.limits?.entries, PLUGIN_LIMITS.entries)
  const budget = options.budget ?? { entries }
  let remaining = Math.min(entries, budget.entries)
  /** @type {{rel: string, state: 'installed' | 'synced', marketplace: string, plugin: string, version: string, raw: {marketplace: string, plugin: string}}[]} */
  const roots = []
  /** @type {{rel: string, name: string}[]} */
  const marketplaces = []
  // marketplaces の下の symlink は中身を点検しないので、別に数える。
  // excludedRoots は、除外名のため辿らなかった中身のある dir の数。名前は持たない。
  const found = { status: 'ok', roots, marketplaces, symlinks: 0, marketSymlinks: 0, excludedRoots: 0, incomplete: false }

  function skipped(rel, status, branch) {
    if (rel === base) found.status = status === 'excluded' ? 'none' : status
    else if (status === 'excluded' && hasDirEntry(ctx.io, join(target, rel))) found.excludedRoots++
    if (status === 'symlink') {
      found.symlinks++
      if (branch === 'marketplaces') found.marketSymlinks++
    }
    if (status === 'unreadable') found.incomplete = true
  }
  function exhausted() {
    if (remaining > 0 && roots.length < rootLimit) return false
    found.incomplete = true
    return true
  }
  function visit(rel, branch, parts) {
    const { status, stat } = probe(ctx, rel)
    if (status !== 'ok') return skipped(rel, status, branch)
    if (!stat.isDirectory()) return skipped(rel, 'none', branch)
    // clone やプラグイン本体の中身は探索の予算に含めない。
    if (parts.length === depths.get(branch)) return addRoot(found, rel, branch, parts)
    const names = []
    try {
      const dir = ctx.io.opendirSync(join(target, rel))
      try {
        while (true) {
          const entry = dir.readSync()
          if (!entry) break
          if (names.length >= remaining) {
            found.incomplete = true
            break
          }
          names.push(entry.name)
        }
      } finally {
        dir.closeSync()
      }
    } catch (error) {
      return skipped(rel, failure(error), branch)
    }
    for (const name of names.sort()) {
      if (exhausted()) return
      remaining--
      budget.entries--
      if (name === '.trash' || (!branch && !depths.has(name))) continue
      visit(rel + '/' + name, branch ?? name, branch ? [...parts, name] : [])
    }
  }
  visit(base, undefined, [])
  return found
}

function repoName(value) {
  if (value == null) return 'none'
  const raw = typeof value === 'string' ? value.slice(0, MAX_SOURCE_TEXT) : value
  if (typeof raw !== 'string' || hasLooseTokenShape(raw)) return 'invalid'
  const parts = raw.replace(/\.git$/, '').split('/')
  return parts.length === 2 && parts.every(part => identifier(part) === part) ? parts.join('/') : 'invalid'
}

function repository(value) {
  if (value == null) return { host: 'none', repo: 'none' }
  // 長い URL は先頭だけで判定する。host が先頭に収まらないものは invalid になる。
  const raw = typeof value === 'string' ? value.slice(0, MAX_SOURCE_TEXT) : value
  if (typeof raw !== 'string' || /\s/.test(raw) || controls.test(raw)) return { host: 'invalid', repo: 'none' }
  // query と fragment は host に関係せず、長い入れ子で判定を重くできるので、先に切り落とす。
  const cut = raw.search(/[?#]/)
  // URL の path は監査対象の自由な文字列なので、host だけを出す。scp 形式も URL に直してから検査する。
  const url = (cut < 0 ? raw : raw.slice(0, cut)).replace(/^[^/@:?#]+@([^/:?#]+):(?!\/\/)/, 'ssh://$1/')
  return { host: classifyUrl(url).host, repo: 'none' }
}

const defaults = { skills: 'skills', commands: 'commands', agents: 'agents', hooks: 'hooks/hooks.json', mcpServers: '.mcp.json' }

function customPath(value) {
  if (typeof value !== 'string' || !value.startsWith('./') || controls.test(value) || value.includes('\\')) return null
  const parts = value.slice(2).split('/')
  if (!parts[0] || parts.includes('..')) return null
  return parts.filter(part => part && part !== '.').join('/')
}

function componentPaths(ctx, root, key, value, result) {
  const paths = new Set()
  const declared = new Set()
  const replace = ['commands', 'agents'].includes(key) && (typeof value === 'string' || Array.isArray(value))
  const defaultStatus = replace ? undefined : probe(ctx, root + '/' + defaults[key]).status
  if (defaultStatus === 'ok') paths.add(defaults[key])
  // symlink は辿らず、点検側が status=symlink として出せるよう別に返す。
  if (defaultStatus === 'symlink') result.linked[key].push(defaults[key])
  const inline = key === 'hooks' ? result.inlineHooks : key === 'mcpServers' ? result.inlineMcpServers : null
  for (const item of new Set(list(value))) {
    if (item === undefined) continue
    if (inline && object(item)) {
      inline.push(item)
      continue
    }
    const path = customPath(item)
    if (!path) {
      result.dropped++
      continue
    }
    if (declared.has(path)) continue
    declared.add(path)
    if (declared.size > MAX_DECLARED_PATHS) {
      result.dropped++
      result.truncated = true
      continue
    }
    const status = !replace && path === defaults[key] ? defaultStatus : probe(ctx, root + '/' + path).status
    if (status === 'symlink') result.linked[key].push(path)
    if (status === 'ok') paths.add(path)
  }
  return [...paths]
}

export function readPluginManifest(target, rootRel, options) {
  const ctx = context(target, options)
  const { status, data = {} } = readJson(ctx, rootRel + '/.claude-plugin/plugin.json')
  /** @type {{components: Record<keyof typeof defaults, string[]>, inlineHooks: object[], inlineMcpServers: object[], dropped: number, truncated: boolean, linked: Record<keyof typeof defaults, string[]>}} */
  const paths = {
    components: { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] },
    inlineHooks: [], inlineMcpServers: [], dropped: 0, truncated: false,
    linked: { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] },
  }
  const keys = options.components === 'config' ? ['hooks', 'mcpServers'] : Object.keys(defaults)
  for (const key of keys) paths.components[key] = componentPaths(ctx, rootRel, key, data[key], paths)
  return {
    status, name: label(data.name), version: label(data.version),
    // 宣言の原文は SPDX 判定にだけ渡す。
    license: typeof data.license === 'string' ? data.license : null,
    repository: repository(object(data.repository) ? data.repository.url : data.repository),
    ...paths,
  }
}

const absent = { source: 'none', repo: 'none', host: 'none', pin: 'none' }
const directory = { ...absent, source: 'directory', pin: 'n/a' }
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function classifySource(value) {
  if (typeof value === 'string' && /^\.\.?\//.test(value)) return directory
  if (!object(value)) return absent
  const { source, repo, url, sha, ref, version, sha256 } = value
  if (source === 'directory' && typeof value.path === 'string') return directory
  if (source === 'npm' && typeof value.package === 'string') {
    return { ...absent, source, pin: typeof version === 'string' && exactVersion.test(version) ? 'ref' : 'none' }
  }
  const pin = commit(sha) ? 'commit' : typeof ref === 'string' && ref ? 'ref' : 'none'
  if (source === 'github' && typeof repo === 'string') return { source, repo: repoName(repo), host: 'github.com', pin }
  if (typeof url !== 'string' || !url) return absent
  if (source === 'archive' || (source === undefined && Object.hasOwn(value, 'sha256'))) {
    const pinned = typeof sha256 === 'string' && /^[0-9a-f]{64}$/i.test(sha256)
    return { ...absent, source: 'archive', host: repository(url).host, pin: pinned ? 'commit' : 'none' }
  }
  if (source === 'git-subdir' && typeof value.path !== 'string') return absent
  if (!['git', 'git-subdir', 'url'].includes(source)) return absent
  return { source: source === 'git-subdir' ? 'git' : source, ...repository(url), pin }
}

// installPath は照合にだけ使い、ファイルの探索には使わない。
function installRel(target, path) {
  if (typeof path !== 'string' || !isAbsolute(path) || controls.test(path) || path.split(sep).includes('..')) return null
  const rel = relative(target, path).split(sep).join('/')
  return !rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel) ? null : rel
}

function installedEntries(target, plugins) {
  const installed = []
  if (!object(plugins)) return { installed, incomplete: false }
  for (const [key, entries] of Object.entries(plugins)) {
    const at = key.lastIndexOf('@')
    if (at < 0) continue
    const plugin = identifier(key.slice(0, at))
    const marketplace = identifier(key.slice(at + 1))
    for (const entry of list(entries)) {
      if (!object(entry)) continue
      if (installed.length === MAX_INSTALLED_ENTRIES) return { installed, incomplete: true }
      installed.push({
        // 名前が検査で invalid になっても別のプラグインと混ざらないよう、照合は元の名前で行う。
        key: `${plugin}@${marketplace}`, plugin, marketplace, rawPlugin: key.slice(0, at), rawMarketplace: key.slice(at + 1),
        scope: ['user', 'project', 'local', 'managed'].includes(entry.scope) ? entry.scope : 'other',
        version: label(entry.version),
        resolved: commit(entry.gitCommitSha) ? entry.gitCommitSha.toLowerCase() : 'none',
        hasInstallPath: entry.installPath != null,
        installRel: installRel(target, entry.installPath),
      })
    }
  }
  return { installed, incomplete: false }
}

export function readPluginMetadata(target, found, options) {
  const ctx = context(target, options)
  const installed = readJson(ctx, base + '/installed_plugins.json')
  const known = readJson(ctx, base + '/known_marketplaces.json')
  /** @type {Array<typeof absent & {name: string, status: string, plugins: number}>} */
  const marketplaces = []
  /** @type {Array<typeof absent & {marketplace: string, plugin: string}>} */
  const sources = []
  const result = {
    installedStatus: installed.status, knownStatus: known.status,
    ...installedEntries(target, installed.data?.plugins),
    marketplaces, sources,
  }
  // 発見した plugin に当たる取得元だけを残す。多数の marketplace の一覧を丸ごと持たない。
  const wanted = new Set(found.roots?.map(root => sourceKey(root.raw.marketplace, root.raw.plugin)))
  const origins = new Map(Object.entries(known.data ?? {}))
  // 不正な名前を一律に invalid ディレクトリへ向けないよう、検査前の名前でまとめる。
  const names = new Set([...origins.keys(), ...found.marketplaces.map(item => item.rel.split('/').at(-1))])
  if (names.size > MAX_MARKETPLACES) result.incomplete = true
  for (const raw of [...names].sort().slice(0, MAX_MARKETPLACES)) {
    // 期限を過ぎたら残りを読まず、未完了にする。大きい一覧を多数置いて点検を止めさせない。
    if (options.deadline !== undefined && Date.now() >= options.deadline) {
      result.incomplete = true
      break
    }
    // 1つの marketplace の失敗で、他の marketplace の取得元を失わない。
    try {
      addMarketplace(ctx, result, origins, raw, wanted)
    } catch {
      result.incomplete = true
    }
  }
  return result
}

function addMarketplace(ctx, result, origins, raw, wanted) {
  const name = identifier(raw)
  // dirName は出力の path の列へ渡す。列に出すときに番号つきの名前へ直す。
  const dirName = raw.includes('/') ? raw.replaceAll('/', '\u2215') : raw
  pathSegment(dirName)
  const origin = classifySource(origins.get(raw)?.source)
  const market = raw !== '.' && raw !== '..' && !raw.includes('/') && !/[\x00-\x1f]/.test(raw)
    ? readJson(ctx, `${base}/marketplaces/${raw}/.claude-plugin/marketplace.json`)
    : { status: 'none' }
  const plugins = Array.isArray(market.data?.plugins) ? market.data.plugins : []
  result.marketplaces.push({ name, dirName, status: market.status, ...origin, plugins: plugins.length })
  if (plugins.length > MAX_MARKETPLACE_PLUGINS) result.incomplete = true
  for (const item of plugins.slice(0, MAX_MARKETPLACE_PLUGINS)) {
    const key = typeof item?.name === 'string' ? sourceKey(raw, item.name) : null
    // 同じ名前が続くときは、先のものだけを使う（照合は先に見つけたものを返す）。
    if (key === null || !wanted.delete(key)) continue
    const source = classifySource(item?.source)
    // clone 内の相対パスは marketplace と同じ取得元で固定される。
    const inherit = source.source === 'directory' && origin.source !== 'none'
    result.sources.push({
      marketplace: name, plugin: label(item.name), rawMarketplace: raw,
      rawPlugin: item.name, ...(inherit ? origin : source),
    })
  }
}

// marketplace と plugin の元の名前から、取得元の表を引く鍵を作る。
function sourceKey(marketplace, plugin) {
  return marketplace + '\0' + plugin
}

const sourceTables = new WeakMap()

/** 同じ plugin 名が複数あるときは先に見つけたものを使う。 */
function sourceOf(metadata, rawMarketplace, rawPlugin) {
  let table = sourceTables.get(metadata.sources)
  if (!table) {
    table = new Map()
    for (const entry of metadata.sources) {
      if (entry.rawPlugin === null) continue
      const key = sourceKey(entry.rawMarketplace, entry.rawPlugin)
      if (!table.has(key)) table.set(key, entry)
    }
    sourceTables.set(metadata.sources, table)
  }
  return table.get(sourceKey(rawMarketplace, rawPlugin))
}

function usable(value) {
  return value !== 'none' && value !== 'invalid' && identifier(value) === value
}

/** @param {{name?: string, version?: string}} [manifest] */
export function describePlugin(root, metadata, manifest) {
  const { plugin, marketplace, state } = root
  const rawPlugin = root.raw?.plugin ?? plugin
  const rawMarketplace = root.raw?.marketplace ?? marketplace
  const matches = metadata.installed.filter(entry => entry.rawPlugin === rawPlugin && entry.rawMarketplace === rawMarketplace)
  const installed = matches.find(entry => entry.installRel === root.rel)
    ?? matches.find(entry => !entry.hasInstallPath && usable(root.version) && entry.version === root.version)
  const { source, repo, host, pin } = sourceOf(metadata, rawMarketplace, rawPlugin) ?? absent
  return {
    name: usable(manifest?.name) ? manifest.name : plugin, marketplace, state,
    // 版の dir があって使えない名前のときは none ではなく invalid にする。
    version: [manifest?.version, installed?.version, root.version].find(usable) ?? (root.version === 'none' ? 'none' : 'invalid'),
    source, repo, host, pin, resolved: installed?.resolved ?? 'none', scope: installed?.scope ?? 'none',
  }
}
