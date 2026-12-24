// ClamAVは固定のargvで起動し、検査した値と固定の失敗ラベルだけを返す。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'

// Bashの10分より先にgroupを止め、一時dirを片付ける。版の確認も同じ予算に含める。
const MAX_MS = 9 * 60 * 1000
const deadline = Date.now() + MAX_MS
const LIMIT = 16 * 1024 * 1024
// 候補の挿入順を保ち、再走査の引数を100件ずつに抑える。
const PASS2_BATCH = 100
const controls = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u
const home = process.env.HOME && path.isAbsolute(process.env.HOME) ? path.resolve(process.env.HOME) : os.homedir()
const platform = process.platform
const row = (kind, id, detail) => process.stdout.write(`${kind}\t${id}\t${detail}\n`)
const fail = reason => { throw new Error(reason) }
function publicPath(value) {
  if (!path.isAbsolute(value) || controls.test(value) || value.includes('\ufffd') || Buffer.byteLength(value) > 1024) return 'unknown'
  if (value === home) return '~'
  if (home !== '/' && value.startsWith(home + '/')) return '~' + value.slice(home.length)
  return value.replace(/^\/(?:Users|home)\/[^/]+/u, '/Users/<user>')
}
let outputBytes = 0
let active
let temporary
let lockFile
let interrupted = false
function killGroup() {
  if (active?.pid) { try { process.kill(-active.pid, 'SIGKILL') } catch { /* 終了済み。 */ } }
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { interrupted = true; killGroup() })
function run(binary, argv, onLine = () => {}) {
  if (interrupted) fail('scan-failed')
  if (Date.now() >= deadline) fail('timeout')
  const env = { PATH: `${path.dirname(binary)}:/usr/bin:/bin` }
  for (const key of ['HOME', 'LANG']) if (process.env[key] !== undefined) env[key] = process.env[key]
  return new Promise(resolve => {
    let reason
    let pending = ''
    const decoder = new StringDecoder('utf8')
    const stop = label => { reason ??= label; killGroup() }
    const child = spawn(binary, argv, { env, detached: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    active = child
    const timer = setTimeout(() => stop('timeout'), Math.max(1, deadline - Date.now()))
    child.stdout.on('data', chunk => {
      if (reason) return
      outputBytes += chunk.length
      const allowed = outputBytes > LIMIT ? chunk.subarray(0, Math.max(0, chunk.length - (outputBytes - LIMIT))) : chunk
      pending += decoder.write(allowed)
      let end
      while ((end = pending.indexOf('\n')) !== -1) {
        onLine(pending.slice(0, end).replace(/\r$/u, ''))
        pending = pending.slice(end + 1)
      }
      if (outputBytes > LIMIT) stop('output-too-large')
    })
    child.on('error', () => { reason ??= 'spawn-failed' })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      // 親だけが終了しても、そのgroupに残った子を孤児にしない。
      killGroup()
      active = undefined
      pending += decoder.end()
      if (pending && !reason) onLine(pending.replace(/\r$/u, ''))
      resolve({ code, reason: reason ?? (signal || interrupted ? 'spawn-failed' : undefined) })
    })
  })
}
function binaries() {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
  for (const dir of dirs) {
    if (!path.isAbsolute(dir) || controls.test(dir)) continue
    try {
      const pair = ['clamscan', 'freshclam'].map(name => path.join(dir, name))
      for (const file of pair) {
        if (!fs.statSync(file).isFile()) throw new Error()
        fs.accessSync(file, fs.constants.X_OK)
      }
      return pair
    } catch { /* 次の固定候補を調べる。brewの実行ファイルsymlinkは許す。 */ }
  }
}
function touchDaily(file) {
  try {
    if (!fs.lstatSync(file).isFile()) return
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      if (!fs.fstatSync(fd).isFile()) return
      const now = new Date()
      fs.futimesSync(fd, now, now)
    } finally { fs.closeSync(fd) }
  } catch { /* 更新の成否はdatabase()で判定する。 */ }
}
const caches = path.join(home, 'Library/Caches')
const dedicated = path.join(caches, 'pc-watch-skill')
function makeDirectory(level) {
  try { fs.mkdirSync(level, { mode: 0o700 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
}
function database(dir, create = false) {
  const levels = platform === 'darwin' ? [caches, dedicated, dir] : [dir]
  for (const level of levels) {
    try {
      // 同時に作られた場合も、次の階層に進む前に所有者と種類を確かめる。
      if (create && platform === 'darwin') {
        if (level === caches) makeDirectory(path.dirname(caches))
        makeDirectory(level)
      }
      const stat = fs.lstatSync(level)
      if (!stat.isDirectory() || stat.isSymbolicLink() || (platform === 'darwin' && stat.uid !== process.getuid())) {
        return { state: 'missing', age: 'unknown', unsafe: true }
      }
    } catch (error) {
      if (!create && error.code === 'ENOENT') return { state: 'missing', age: 'unknown', absent: true }
      return { state: 'missing', age: 'unknown', unsafe: true }
    }
  }
  const mtimes = []
  for (const file of ['daily.cvd', 'daily.cld', 'main.cvd', 'main.cld']) {
    try { const s = fs.lstatSync(path.join(dir, file)); if (s.isFile() && !s.isSymbolicLink()) mtimes.push(s.mtimeMs) } catch { /* 定義が無い場合も報告する。 */ }
  }
  if (!mtimes.length) return { state: 'missing', age: 'unknown' }
  const age = Math.max(0, (Date.now() - Math.max(...mtimes)) / 3600000)
  return { state: age <= 24 ? 'fresh' : 'stale', age: age.toFixed(2) }
}
const dbRow = (dir, db, updated = 'no') => row('db', '-', `dir=${publicPath(dir)} state=${db.state} age_hours=${db.age} updated=${updated}`)
// 走査は定義を読むだけなので同時に動かせる。freshclamによる更新だけを定義dirの錠で1本にする。
const LOCK_NAME = 'pc-watch-freshclam.lock'
// 1回の更新は上の予算（9分）で終わる。落ちた実行の錠で次を詰まらせないため、これを超えたら奪う。
const LOCK_STALE_MS = 2 * MAX_MS
/** 'held'（取れた。終わりに消す） / 'busy'（別の実行が更新中） / 'none'（錠を作れない環境なので排他しない）。 */
function acquireUpdateLock(file) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { fs.writeFileSync(file, '', { mode: 0o600, flag: 'wx' }); return 'held' }
    catch (error) {
      // 定義dirに書けない環境では排他せず、今までどおり更新する。
      if (error.code !== 'EEXIST') return 'none'
      let stat
      try { stat = fs.lstatSync(file) } catch { continue }
      if (Date.now() - stat.mtimeMs < LOCK_STALE_MS) return 'busy'
      // 古い錠は奪う。renameは1つの実行だけが成功するので、二重には消さない。
      try { const stale = `${file}.${process.pid}.stale`; fs.renameSync(file, stale); fs.unlinkSync(stale) } catch { /* 別の実行が先に片付けた。 */ }
    }
  }
  return 'busy'
}
// 同梱物だけを許可リストとし、ルール自身の写しは検出から除く。
function boundedFile(file, limit) {
  if (!fs.lstatSync(file).isFile()) throw new Error()
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) throw new Error()
    const buffer = Buffer.alloc(limit + 1)
    let length = 0
    while (length < buffer.length) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length, length)
      if (!read) break
      length += read
    }
    if (length > limit) throw new Error()
    return buffer.subarray(0, length)
  } finally { fs.closeSync(fd) }
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
function bundledRules() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'yara')
  try {
    const stat = fs.lstatSync(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error()
    const allowed = ['LICENSE', 'VERSION.txt', 'agentic-attack-traces.yar']
    const entries = fs.readdirSync(dir)
    if (entries.length !== allowed.length || entries.some(name => !allowed.includes(name))) throw new Error()
    for (const name of allowed) {
      const stat = fs.lstatSync(path.join(dir, name))
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error()
    }
    let version = 'unknown'
    // 版は表示用なので、読めなくてもルールの照合は止めない。
    try { version = /Agentic attack detections ([0-9]+\.[0-9]+\.[0-9]+)/u.exec(boundedFile(path.join(dir, 'VERSION.txt'), 4096).toString('utf8'))?.[1] ?? 'unknown' } catch { /* unknownのまま。 */ }
    const text = boundedFile(path.join(dir, 'agentic-attack-traces.yar'), 1024 * 1024).toString('utf8')
    const names = new Map()
    const blocks = [...text.matchAll(/^rule ([A-Za-z0-9_]+)\b([\s\S]*?)(?=^rule |$(?![\s\S]))/gm)]
    for (const block of blocks) {
      const meta = /\bmeta:([\s\S]*?)\bstrings:/u.exec(block[2])?.[1] ?? ''
      const confidence = /\bconfidence\s*=\s*"(high|medium|low)"/u.exec(meta)?.[1]
      if (!confidence) throw new Error()
      names.set(block[1], confidence)
    }
    if (!names.size) throw new Error()
    const hashes = new Set([sha256(boundedFile(path.join(dir, 'agentic-attack-traces.yar'), 1024 * 1024))])
    return { dir, version, names, hashes, state: 'ok' }
  } catch { return { dir, version: 'unknown', names: new Map(), hashes: new Set(), state: 'unavailable' } }
}
async function crontabSnapshot() {
  if (interrupted || Date.now() >= deadline) { row('target', 'crontab', 'source=trace state=error'); return undefined }
  const binary = '/usr/bin/crontab'
  const env = { PATH: '/usr/bin:/bin', HOME: home }
  if (process.env.LANG !== undefined) env.LANG = process.env.LANG
  return new Promise(resolve => {
    const child = execFile(binary, ['-l'], { shell: false, detached: true, env, timeout: Math.max(1, Math.min(10000, deadline - Date.now())), killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'buffer' }, (error, stdout) => {
      killGroup()
      active = undefined
      if (error) {
        row('target', 'crontab', `source=trace state=${error.code === 1 && !error.killed && !error.signal ? 'missing' : 'error'}`)
        resolve(undefined)
        return
      }
      try {
        const file = path.join(temporary, 'crontab.txt')
        fs.writeFileSync(file, stdout, { mode: 0o600, flag: 'wx' })
        row('target', 'crontab', 'source=trace state=ok')
        resolve(file)
      } catch { row('target', 'crontab', 'source=trace state=error'); resolve(undefined) }
    })
    active = child
  })
}
function targets(extra, only) {
  const result = []
  let invalid = false
  const traceDirs = [path.join(home, 'Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons']
  const traceFiles = ['.bashrc', '.bash_profile', '.bash_login', '.profile', '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bash_history', '.zsh_history'].map(p => path.join(home, p))
  const defaults = only ? [] : [...[path.join(home, 'Downloads'), '/Applications', path.join(home, 'Applications')].map(p => [p, 'default']), ...[...traceDirs, ...traceFiles].map(p => [p, 'trace'])]
  for (const [input, source] of [...defaults, ...extra.map(p => [p, 'user'])]) {
    let state = 'missing'
    const valid = path.isAbsolute(input) && !controls.test(input)
    if (valid) {
      try {
        const stat = source === 'trace' ? fs.lstatSync(input) : fs.statSync(input)
        const accepted = source === 'trace'
          ? (traceDirs.includes(input) ? stat.isDirectory() : stat.isFile())
          : stat.isDirectory() || (source === 'user' && stat.isFile())
        state = source === 'trace' && stat.isSymbolicLink() ? 'symlink' : accepted ? 'ok' : 'not-directory'
      } catch { /* 存在しない既定範囲は除外する。 */ }
    }
    row('target', publicPath(input), `source=${source} state=${state}`)
    if (source === 'user' && (!valid || state !== 'ok')) invalid = true
    if (valid && state === 'ok') result.push(input)
  }
  return { paths: [...new Set(result)], invalid }
}
// stdoutは行形式なので、検出pathの実在と今回の範囲を別途確かめる。
function detectionRoots(targets) {
  return targets.map(input => {
    const root = fs.realpathSync(input)
    return { root, directory: fs.statSync(root).isDirectory() }
  })
}
function acceptedDetection(input, roots) {
  if (!path.isAbsolute(input) || publicPath(input) === 'unknown') return false
  try {
    if (!fs.lstatSync(input).isFile()) return false
    const resolved = fs.realpathSync(input)
    return roots.some(({ root, directory }) => {
      const relative = path.relative(root, resolved)
      return relative === '' || (directory && relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative))
    })
  } catch { return false }
}
function scanArgs(dir, tmp, target, rulesDir) {
  return ['--recursive', '--infected', '--stdout', `--database=${dir}`, ...rulesDir ? [`--database=${rulesDir}`] : [], `--tempdir=${tmp}`, '--follow-dir-symlinks=0', '--follow-file-symlinks=0', '--cross-fs=no', '--max-filesize=100M', '--max-scansize=400M', '--', ...target]
}
async function main() {
  const [mode, ...args] = process.argv.slice(2)
  const only = args[0] === '--only'
  if (only) args.shift()
  if (!['plan', 'update', 'scan'].includes(mode) || (mode === 'update' && (only || args.length)) ||
      (only && !args.length) || args.includes('--only') || args.length > 40 || args.length % 2 || args.some((value, i) => i % 2 === 0 && value !== '--target')) {
    row('error', '-', 'reason=usage'); process.exitCode = 2; return
  }
  const target = mode === 'update' ? undefined : targets(args.filter((_, i) => i % 2 === 1), only)
  if (target?.invalid) fail('invalid-target')
  const pair = binaries()
  if (!pair) { row('clamav', '-', 'status=not-found'); fail('clamav-missing') }
  const [clamscan, freshclam] = pair
  let version = 'unknown'
  let first = true
  const v = await run(clamscan, ['--version'], line => { if (first) { version = /^ClamAV ([0-9.]+)\//u.exec(line)?.[1] ?? 'unknown'; first = false } })
  row('clamav', publicPath(clamscan), `status=found version=${version}`)
  if (v.reason === 'timeout' || v.reason === 'output-too-large') fail(v.reason)
  const dir = platform === 'darwin' ? path.join(dedicated, 'clamav') : '/var/lib/clamav'
  let db = path.isAbsolute(dir) && !controls.test(dir) ? database(dir) : { state: 'missing', age: 'unknown', unsafe: true }
  if (db.unsafe && mode === 'update') { dbRow(dir, db); fail('db-unavailable') }
  if (mode === 'update') {
    if (db.state === 'fresh') { dbRow(dir, db, 'skipped'); return }
    if (platform !== 'darwin') { dbRow(dir, db); fail('db-update-failed') }
    try {
      db = database(dir, db.absent)
      if (db.unsafe || db.absent) fail('db-unavailable')
      const lock = acquireUpdateLock(path.join(dir, LOCK_NAME))
      // 別の実行が更新中なら、更新を飛ばして今の定義を使う。呼び出し側はこの行を見てscanを続ける。
      if (lock === 'busy') { dbRow(dir, db, 'deferred'); return }
      if (lock === 'held') lockFile = path.join(dir, LOCK_NAME)
      // 錠を取る直前に、別の実行が更新し終えていることがある。
      db = database(dir)
      if (db.unsafe || db.absent) fail('db-unavailable')
      if (db.state === 'fresh') { dbRow(dir, db, 'skipped'); return }
      temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-watch-clamav-'))
      const conf = path.join(temporary, 'freshclam.conf')
      // 通信先は固定。ユーザーの設定、NotifyClamd、PrivateMirrorは使わない。
      fs.writeFileSync(conf, `DatabaseDirectory "${dir.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"\nDatabaseMirror database.clamav.net\nDNSDatabaseInfo current.cvd.clamav.net\nConnectTimeout 30\nReceiveTimeout 600\n`, { mode: 0o600, flag: 'wx' })
      // freshclamは最新の定義を書き直さないため、最新と答えたファイルの確認時刻を記録する。
      const upToDate = new Set()
      const r = await run(freshclam, [`--config-file=${conf}`, `--datadir=${dir}`, '--stdout'], line => {
        const match = /^(daily\.c[vl]d) database is up-to-date \(version: /u.exec(line)
        if (match) upToDate.add(match[1])
      })
      if (r.reason || r.code !== 0) fail(['timeout', 'output-too-large'].includes(r.reason) ? r.reason : 'db-update-failed')
      for (const name of upToDate) touchDaily(path.join(dir, name))
      db = database(dir)
      if (db.unsafe) fail('db-unavailable')
      if (db.state !== 'fresh') fail('db-update-failed')
      dbRow(dir, db, 'yes')
    } catch (error) {
      dbRow(dir, db)
      fail(['db-unavailable', 'timeout', 'output-too-large'].includes(error.message) ? error.message : 'db-update-failed')
    }
    return
  }
  dbRow(dir, db)
  const rules = bundledRules()
  row('rules', '-', `version=${rules.version} rules=${rules.names.size} state=${rules.state}`)
  if (db.unsafe) fail('db-unavailable')
  if (mode === 'plan') {
    if (!only) row('target', 'crontab', 'source=trace state=planned')
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
    row('command', '-', [publicPath(clamscan), ...scanArgs(publicPath(dir), '<tmpdir>', target.paths.map(publicPath), rules.state === 'ok' ? publicPath(rules.dir) : undefined)].map(quote).join(' '))
    return
  }
  if (db.state === 'missing') fail('db-unavailable')
  if (!target.paths.length) fail('invalid-target')
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-watch-clamav-'))
  const cron = only ? undefined : await crontabSnapshot()
  if (cron) target.paths.push(cron)
  const cronPaths = cron ? [cron, fs.realpathSync(cron)] : []
  const roots = detectionRoots(target.paths)
  let rejected = 0
  let suppressed = 0
  let scanned = 'unknown'
  let infected = 'unknown'
  let summary = false
  const candidates = new Set()
  let r
  try {
    r = await run(clamscan, scanArgs(dir, temporary, target.paths, rules.state === 'ok' ? rules.dir : undefined), line => {
      const found = /^(.*): (.*) FOUND$/u.exec(line)
      if (found) {
        const yara = /^YARA\.([A-Za-z0-9_]+)\.UNOFFICIAL$/u.exec(found[2])
        if (!acceptedDetection(found[1], roots)) { rejected++; return }
        if (yara && rules.names.has(yara[1])) {
          candidates.add(found[1])
        } else row('detection', cronPaths.includes(found[1]) ? 'crontab' : publicPath(found[1]), `signature=${/^[0-9A-Za-z._:/-]{1,128}$/u.test(found[2]) ? found[2] : 'unknown'}`)
      }
      if (line.startsWith('----------- SCAN SUMMARY')) summary = true
      if (summary) {
        scanned = /^Scanned files:\s*([0-9]+)\s*$/u.exec(line)?.[1] ?? scanned
        infected = /^Infected files:\s*([0-9]+)\s*$/u.exec(line)?.[1] ?? infected
      }
    })
  } catch (error) { r = { reason: error.message } }
  let verificationFailed = false
  if (candidates.size && rules.state === 'ok') {
    // 改行を含む名前が作った偽の行を、候補だけの走査で確かめる。
    const confirmed = new Map()
    const failed = new Set()
    const ordered = [...candidates]
    for (let start = 0; start < ordered.length; start += PASS2_BATCH) {
      const batch = ordered.slice(start, start + PASS2_BATCH)
      const expected = new Map()
      for (const candidate of batch) for (const name of rules.names.keys()) expected.set(`${candidate}: YARA.${name}.UNOFFICIAL FOUND`, { candidate, name })
      const batchConfirmed = new Map()
      try {
        const verification = await run(clamscan, ['--infected', '--stdout', `--database=${rules.dir}`, `--tempdir=${temporary}`, '--follow-dir-symlinks=0', '--follow-file-symlinks=0', '--max-filesize=100M', '--max-scansize=400M', '--', ...batch], line => {
          const match = expected.get(line)
          if (match && !batchConfirmed.has(match.candidate)) batchConfirmed.set(match.candidate, match.name)
        })
        if (verification.reason || ![0, 1].includes(verification.code)) throw new Error()
        for (const [candidate, name] of batchConfirmed) confirmed.set(candidate, name)
      } catch {
        verificationFailed = true
        for (const candidate of batch) failed.add(candidate)
      }
    }
    for (const candidate of candidates) {
      if (failed.has(candidate) || !confirmed.has(candidate)) { rejected++; continue }
      try {
        const stat = fs.lstatSync(candidate)
        if (!stat.isFile() || stat.isSymbolicLink()) { rejected++; continue }
      } catch { rejected++; continue }
      const isCron = cronPaths.includes(candidate)
      if (!isCron) {
        try {
          if (rules.hashes.has(sha256(boundedFile(candidate, 2 * 1024 * 1024)))) { suppressed++; continue }
        } catch { /* 大きいファイルや読めないファイルは同梱物と比較しない。 */ }
      }
      row('trace', isCron ? 'crontab' : publicPath(candidate), `rule=${confirmed.get(candidate)}`)
    }
  }
  row('summary', '-', `scanned_files=${scanned} infected=${infected} truncated=${r.reason || verificationFailed ? 'yes' : 'no'} rejected=${rejected} suppressed=${suppressed}`)
  if (interrupted) fail('scan-failed')
  if (r.reason || ![0, 1].includes(r.code)) fail(['timeout', 'output-too-large'].includes(r.reason) ? r.reason : 'scan-failed')
}
try { await main(); if (!process.exitCode) row('status', '-', 'result=ok') }
catch (error) {
  const labels = ['clamav-missing', 'db-unavailable', 'db-update-failed', 'invalid-target', 'scan-failed', 'timeout', 'output-too-large']
  row('status', '-', `result=error reason=${labels.includes(error.message) ? error.message : 'scan-failed'}`)
  process.exitCode = 1
} finally {
  killGroup()
  if (temporary) { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* 生のエラーは出さない。 */ } }
  // 取った錠は、失敗でも中断でも必ず返す。取っていない実行は触らない。
  if (lockFile) { try { fs.unlinkSync(lockFile) } catch { /* 生のエラーは出さない。 */ } }
}
