// Run Trivy with fixed arguments; emit a whitelisted JSON summary, an SBOM path,
// or one fixed failure label. Never print raw scanner diagnostics.
// An empty PATH hides git from Terraform module lookups. Temporary TMPDIR and
// cwd isolate local configuration. Dead proxies block sbom/iac downloads.
// An empty DOCKER_CONFIG keeps registry credentials and helpers out of scans.
// Pass only the listed variables and never inherit TRIVY_* settings.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'

const SYSTEM_DIRS = new Set(['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])
const COMMON = Object.freeze(['--config', '', '--ignorefile', '', '--quiet', '--skip-version-check', '--disable-telemetry', '--skip-check-update'])
const DOWNLOAD = Object.freeze(['fs', '--download-db-only', '--db-repository', 'mirror.gcr.io/aquasec/trivy-db:2', '--scanners', 'vuln', ...COMMON])
const DEPS = Object.freeze(['fs', '--scanners', 'vuln,license', '--format', 'json', '--offline-scan', '--skip-db-update', ...COMMON])
const SBOM = Object.freeze(['fs', '--format', 'cyclonedx', '--offline-scan', ...COMMON])
const IAC = Object.freeze(['config', '--format', 'json', ...COMMON])
const LIMIT = 16 * 1024 * 1024
// The agent's Bash tool stops at 10 minutes; stopping first (9 minutes) avoids
// an orphaned Trivy process and a leftover temporary directory.
const MAX_MS = 9 * 60 * 1000
const SEVERITIES = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'])
// Scans only read the DB (--skip-db-update --offline-scan), so they may run in
// parallel; only the download step writes it. A lock file in the dedicated cache
// directory keeps that step to one run at a time without serializing the scans.
const DB_LOCK_NAME = 'db-update.lock'
// One download fits the budget above; a lock older than this is left over from a
// killed run and may be taken.
const DB_LOCK_STALE_MS = 2 * MAX_MS
const LABELS = Object.freeze({
  usage: '使い方: trivy-scan.mjs <deps|sbom|iac> <監査対象の絶対path>',
  'invalid-target': '監査対象は、symlinkでない実在のディレクトリを絶対pathで指定してください。',
  'trivy-missing': 'PATHにTrivyが見つかりません（監査対象の中にあるものは使いません）。macOSでは brew install trivy で入れてください。',
  'db-unavailable': '脆弱性DBを取得できませんでした。通信できないか、agentのsandboxが通信かcacheへの書き込みを止めている可能性があります。',
  'trivy-failed': 'Trivyの実行に失敗しました。',
  timeout: 'Trivyの実行が上限（9分）を超えたため中断しました。',
  'output-too-large': 'Trivyの出力が上限（16MiB）を超えたため中断しました。',
  'sbom-write-failed': 'SBOMの保存先を安全に確かめられなかったため、保存しませんでした。',
})
const fail = label => { throw new Error(label) }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const controls = /[\u0000-\u001f\u007f-\u009f]/u
const trimSlash = value => value.replace(/\/+$/u, '') || '/'
function directory(dir) {
  const stat = fs.lstatSync(dir)
  return !stat.isSymbolicLink() && stat.isDirectory()
}
function targetPath(input) {
  try {
    if (!path.isAbsolute(input) || controls.test(input)) fail('invalid-target')
    const target = trimSlash(input)
    if (!directory(target)) fail('invalid-target')
    return target
  } catch { fail('invalid-target') }
}
function cacheDirectory() {
  const home = process.env.HOME
  if (!home || !path.isAbsolute(home) || controls.test(home)) fail('db-unavailable')
  const base = process.platform === 'darwin' ? path.join(home, 'Library', 'Caches') : path.join(home, '.cache')
  return path.join(base, 'cyber-security-skills', 'trivy')
}
// 'held' (ours, release it), 'busy' (another run is downloading the DB) or
// 'none' (no usable lock location, so download without a lock).
function acquireDbLock(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!directory(dir)) return 'none'
  } catch { return 'none' }
  const file = path.join(dir, DB_LOCK_NAME)
  for (let attempt = 0; attempt < 2; attempt++) {
    try { fs.writeFileSync(file, '', { mode: 0o600, flag: 'wx' }); return 'held' }
    catch (error) {
      if (error.code !== 'EEXIST') return 'none'
      let stat
      try { stat = fs.lstatSync(file) } catch { continue }
      if (Date.now() - stat.mtimeMs < DB_LOCK_STALE_MS) return 'busy'
      // rename succeeds in one run only, so a stale lock is removed just once.
      try { const stale = `${file}.${process.pid}.stale`; fs.renameSync(file, stale); fs.unlinkSync(stale) } catch { /* Another run cleaned it up. */ }
    }
  }
  return 'busy'
}
// Skipping the download is only safe with a database already in place.
function databaseReady(dir) {
  try {
    return ['trivy.db', 'metadata.json'].every(name => {
      const stat = fs.lstatSync(path.join(dir, 'db', name))
      return stat.isFile() && !stat.isSymbolicLink()
    })
  } catch { return false }
}
function trivyPath(target) {
  let base
  try { base = fs.realpathSync.native(target) } catch { fail('invalid-target') }
  const prefix = base.endsWith(path.sep) ? base : base + path.sep
  const inside = file => file === base || file.startsWith(prefix)
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    try {
      const parent = fs.realpathSync.native(dir)
      const candidate = fs.realpathSync.native(path.join(parent, 'trivy'))
      if (!SYSTEM_DIRS.has(dir) && (inside(parent) || inside(candidate))) continue
      if (!fs.statSync(candidate).isFile()) continue
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch { /* Try the next PATH entry. */ }
  }
  fail('trivy-missing')
}
// Returns whether dir exists as a real directory afterwards; a symlink or
// non-directory fails. Without create a missing dir is left missing.
function childDirectory(dir, create) {
  try { fs.lstatSync(dir) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    if (!create) return false
    fs.mkdirSync(dir, { mode: 0o700 })
  }
  if (!directory(dir)) fail('sbom-write-failed')
  return true
}
function sbomDirectory(create) {
  try {
    const cwd = process.cwd()
    if (!path.isAbsolute(cwd) || controls.test(cwd) || !directory(cwd)) fail('sbom-write-failed')
    const parent = path.join(cwd, 'security-deliverables')
    const dir = path.join(parent, 'sboms')
    if (childDirectory(parent, create)) childDirectory(dir, create)
    return dir
  } catch { fail('sbom-write-failed') }
}
function saveSbom(target, bytes) {
  const dir = sbomDirectory(true)
  const name = path.basename(target).replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 64) || 'target'
  const stamp = new Date().toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}/u, '')
  const destination = path.join(dir, `sbom-${name}-${stamp}.cdx.json`)
  const tmp = path.join(dir, `.sbom-${randomBytes(16).toString('hex')}.tmp`)
  let created = false
  try {
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
    created = true
    try { fs.writeFileSync(fd, bytes) }
    finally { fs.closeSync(fd) }
    fs.linkSync(tmp, destination)
    fs.unlinkSync(tmp)
    created = false
    return destination
  } catch { fail('sbom-write-failed') }
  finally {
    // A failed cleanup must not replace the original failure label.
    if (created) {
      try { fs.unlinkSync(tmp) } catch { /* Keep the original label. */ }
    }
  }
}
function publicString(target) {
  const roots = [...new Set([target, fs.realpathSync(target)])].sort((a, b) => b.length - a.length)
  return (value, max = 300) => {
    if (typeof value !== 'string') return ''
    let text = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, ' ')
    if (target !== '/') {
      for (const root of roots) {
        if (text === root) { text = '.'; break }
        const prefix = root + '/'
        const parts = text.split(prefix)
        let out = parts[0]
        let consumed = parts[0].length
        for (const part of parts.slice(1)) {
          const previous = text[consumed - 1]
          out += (previous !== undefined && /[A-Za-z0-9:/]/u.test(previous) ? prefix : '') + part
          consumed += prefix.length + part.length
        }
        text = out
      }
    }
    return text.replace(/(?<![A-Za-z0-9:/])\/(?!\/)[^\s"<>]*/g, '<path>').slice(0, max)
  }
}
function summarize(value, mode, target) {
  if (value.Results != null && !Array.isArray(value.Results)) fail('trivy-failed')
  const clean = publicString(target)
  const severity = value => {
    const upper = typeof value === 'string' ? value.toUpperCase() : ''
    return SEVERITIES.includes(upper) ? upper : 'UNKNOWN'
  }
  const rows = mode === 'deps' ? { vulnerabilities: [], licenses: [] } : { misconfigurations: [] }
  for (const result of value.Results ?? []) {
    if (!object(result)) continue
    if (mode === 'deps') {
      for (const v of Array.isArray(result.Vulnerabilities) ? result.Vulnerabilities : []) {
        if (!object(v)) continue
        rows.vulnerabilities.push({ severity: severity(v.Severity), id: clean(v.VulnerabilityID), package: clean(v.PkgName), installed: clean(v.InstalledVersion), fixed: clean(v.FixedVersion), target: clean(result.Target), title: clean(v.Title, 200) })
      }
      for (const v of Array.isArray(result.Licenses) ? result.Licenses : []) {
        if (!object(v)) continue
        rows.licenses.push({ severity: severity(v.Severity), category: clean(v.Category), package: clean(v.PkgName), license: clean(v.Name), file: clean(v.FilePath) })
      }
    } else {
      for (const v of Array.isArray(result.Misconfigurations) ? result.Misconfigurations : []) {
        if (!object(v) || v.Status !== 'FAIL') continue
        const url = clean(v.PrimaryURL)
        rows.misconfigurations.push({ severity: severity(v.Severity), id: clean(v.ID), title: clean(v.Title, 200), resolution: clean(v.Resolution, 500), url: url.startsWith('https://') ? url : '', target: clean(result.Target), startLine: Number.isInteger(v.CauseMetadata?.StartLine) ? v.CauseMetadata.StartLine : null, endLine: Number.isInteger(v.CauseMetadata?.EndLine) ? v.CauseMetadata.EndLine : null })
      }
    }
  }
  const counts = {}
  for (const [kind, entries] of Object.entries(rows)) {
    counts[kind] = { total: entries.length, shown: Math.min(entries.length, 200), CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 }
    for (const entry of entries) counts[kind][entry.severity]++
    entries.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
    rows[kind] = entries.slice(0, 200)
  }
  return { ok: true, mode, counts, ...rows }
}

let root
let active
let dbLock
let interrupted = false
function releaseDbLock() {
  if (!dbLock) return
  const file = dbLock
  dbLock = undefined
  try { fs.unlinkSync(file) } catch { /* A failed cleanup must not replace the original label. */ }
}
function killChild(child) {
  if (!child) return
  try { process.kill(-child.pid, 'SIGKILL') }
  catch { child.kill('SIGKILL') }
}
function onSignal() {
  interrupted = true
  killChild(active)
}
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
for (const signal of signals) process.on(signal, onSignal)

async function main() {
  const started = Date.now()
  const args = process.argv.slice(2)
  const [mode, input] = args
  if (args.length !== 2 || !['deps', 'sbom', 'iac'].includes(mode)) fail('usage')
  const target = targetPath(input)
  if (mode === 'sbom') sbomDirectory(false)
  const binary = trivyPath(target)
  const deadline = started + MAX_MS
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-security-skills-trivy-'))
  const emptyPath = path.join(root, 'path')
  const work = path.join(root, 'work')
  fs.mkdirSync(emptyPath, { mode: 0o700 })
  fs.mkdirSync(work, { mode: 0o700 })
  const env = { PATH: emptyPath, TMPDIR: work, DOCKER_CONFIG: work }
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME
  if (process.env.LANG !== undefined) env.LANG = process.env.LANG
  const cache = mode === 'deps' ? cacheDirectory() : path.join(root, 'cache')
  if (mode !== 'deps') {
    // DB-free scans need no access to the user's cache in a sandbox.
    fs.mkdirSync(cache, { mode: 0o700 })
    env.HTTPS_PROXY = 'http://127.0.0.1:9'
    env.HTTP_PROXY = 'http://127.0.0.1:9'
  }
  async function run(argv, download = false) {
    const failure = download ? 'db-unavailable' : 'trivy-failed'
    if (interrupted) fail(failure)
    if (Date.now() >= deadline) fail('timeout')
    return new Promise((resolve, reject) => {
      let reason
      let size = 0
      const chunks = []
      const child = spawn(binary, argv, { cwd: work, env, stdio: ['ignore', 'pipe', 'ignore'], detached: true })
      active = child
      const stop = label => {
        if (!reason) reason = label
        killChild(child)
      }
      // Report a timeout separately even during the download.
      const timer = setTimeout(() => stop('timeout'), Math.max(0, deadline - Date.now()))
      child.on('error', () => { reason ??= failure })
      child.stdout.on('data', chunk => {
        size += chunk.length
        if (size > LIMIT) stop('output-too-large')
        else if (!reason) chunks.push(chunk)
      })
      // Only close confirms that the process and its stdout have finished.
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        active = undefined
        if (reason || interrupted || code !== 0 || signal) reject(new Error(reason || failure))
        else resolve(Buffer.concat(chunks))
      })
    })
  }
  let deferred = false
  if (mode === 'deps') {
    const lock = acquireDbLock(cache)
    if (lock === 'busy') {
      // Another run is downloading the DB; scan with the database as it is.
      if (!databaseReady(cache)) fail('db-unavailable')
      deferred = true
    } else {
      if (lock === 'held') dbLock = path.join(cache, DB_LOCK_NAME)
      try { await run([...DOWNLOAD, '--cache-dir', cache], true) } finally { releaseDbLock() }
    }
  }
  const scan = mode === 'deps' ? DEPS : mode === 'sbom' ? SBOM : IAC
  const bytes = await run([...scan, '--cache-dir', cache, target])
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!object(value)) fail('trivy-failed')
  if (mode === 'sbom') {
    if (value.bomFormat !== 'CycloneDX') fail('trivy-failed')
    return saveSbom(target, bytes)
  }
  const summary = summarize(value, mode, target)
  if (deferred) summary.dbUpdateDeferred = true
  const output = JSON.stringify(summary)
  if (Buffer.byteLength(output) + 1 > LIMIT) fail('output-too-large')
  return output
}
try {
  let output
  try { output = await main() }
  finally {
    killChild(active)
    // A lock we took must come back even when the run failed or was interrupted.
    releaseDbLock()
    try { if (root) fs.rmSync(root, { recursive: true, force: true }) }
    finally { for (const signal of signals) process.removeListener(signal, onSignal) }
  }
  process.stdout.write(output + '\n')
} catch (error) {
  const label = Object.hasOwn(LABELS, error?.message) ? error.message : 'trivy-failed'
  process.stdout.write(`${label} ${LABELS[label]}\n`)
  process.exitCode = 1
}
