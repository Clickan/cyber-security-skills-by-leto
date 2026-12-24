// Read persistence metadata and executable signatures; never emit raw command
// output, plist arguments, cron commands, process argv or environment values.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'

const emit = (kind, id, detail) => process.stdout.write(`${kind}\t${id}\t${detail}\n`)
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u
const validPath = value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024 && !controls.test(value)
const label = value => typeof value === 'string' && !controls.test(value) && /^[0-9A-Za-z._-]{1,128}$/u.test(value) ? value : 'unknown'
const teamId = value => value === undefined || value === 'not set' ? '-' : !controls.test(value) && /^[0-9A-Z]{10}$/u.test(value) ? value : 'unknown'
const home = process.env.HOME || os.homedir()
const realHome = await fs.realpath(home).catch(() => home)
const within = (value, root) => value === root || value.startsWith(root + '/')
const devToolDirs = ['.local', '.cargo', '.rustup', '.bun', '.nvm', '.volta', '.deno', '.pyenv', '.rbenv', '.asdf', '.npm', '.pnpm', '.vscode', '.cursor', '.orbstack', '.docker', '.claude', '.codex', '.gem', '.go', '.sdkman']
function publicPath(value) {
  if (!validPath(value)) return 'unknown'
  for (const root of [home, realHome]) if (root !== '/' && within(value, root)) return '~' + value.slice(root.length)
  return value.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/u, '/Users/<user>')
}
function location(value) {
  if (!validPath(value) || !path.isAbsolute(value)) return 'other'
  if (['/opt/homebrew', '/usr/local'].some(root => within(value, root))) return 'homebrew'
  if (['/System', '/usr', '/bin', '/sbin', '/Library/Apple'].some(root => within(value, root))) return 'system'
  if (realHome !== home && within(value, realHome)) value = home + value.slice(realHome.length)
  if (within(value, path.join(home, 'Downloads')) || /^\/(?:Users|home)\/[^/]+\/Downloads(?:\/|$)/u.test(value)) return 'downloads'
  if (value.split('/').includes('node_modules') || devToolDirs.some(dir => within(value, path.join(home, dir)))) return 'dev-tools'
  if (within(value, '/Applications') || within(value, path.join(home, 'Applications'))) return 'applications'
  if (within(value, path.join(home, 'Library'))) return 'user-library'
  if (['/tmp', '/private/tmp', '/var/tmp', '/private/var/folders'].some(root => within(value, root))) return 'temp'
  if (value.split('/').some(part => part.startsWith('.') && part !== '.' && part !== '..')) return 'hidden'
  return 'other'
}
function interpreter(value) {
  if (!validPath(value)) return ''
  const name = path.basename(value).replace(/^(python[23])(?:\.\d+)+$/u, '$1')
  return ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'python', 'python2', 'python3', 'perl', 'ruby', 'osascript', 'node', 'curl', 'wget', 'php'].includes(name) ? name : ''
}
const binaries = { plutil: '/usr/bin/plutil', codesign: '/usr/bin/codesign', crontab: '/usr/bin/crontab', systemextensionsctl: '/usr/bin/systemextensionsctl', kmutil: '/usr/bin/kmutil', ps: '/bin/ps' }
const budget = 120000
const deadline = Date.now() + budget
const checkTime = () => { if (Date.now() >= deadline) throw new Error('timeout') }
async function command(name, argv) {
  checkTime()
  const binary = binaries[name]
  const result = await new Promise(resolve => {
    execFile(binary, argv, {
      env: { HOME: home, LANG: process.env.LANG || 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: Math.min(10000, Math.max(1, deadline - Date.now())), killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
    }, (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr, code: error?.code }))
  })
  checkTime()
  return result
}
const signatures = new Map()
let truncated = false
async function executable(input) {
  checkTime()
  if (!validPath(input) || !path.isAbsolute(input)) return { path: 'unknown', signer: 'unknown', team: '-', location: 'other' }
  let resolved
  try { resolved = await fs.realpath(input) }
  catch (error) {
    return { path: publicPath(input), signer: ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unknown', team: '-', location: location(input) }
  }
  // realpath で得た値も外部由来。検査に通らない path はコマンドへ渡さない。
  if (!validPath(resolved)) return { path: 'unknown', signer: 'unknown', team: '-', location: 'other' }
  let signature = signatures.get(resolved)
  if (!signature) {
    signature = { signer: 'unknown', team: '-' }
    if (signatures.size >= 300) truncated = true
    else {
      const verify = await command('codesign', ['--verify', '--strict', '--', resolved])
      const display = await command('codesign', ['-dv', '--verbose=2', '--', resolved])
      const text = display.stderr
      const team = /^TeamIdentifier=(.*)$/mu.exec(text)?.[1]
      // Executable=等の属性行やpath中の語を診断と取り違えない。
      const unsignedDiagnostic = output => output.split('\n').some(line => {
        const diagnostic = line.startsWith(resolved + ': ') ? line.slice(resolved.length + 2) : line
        return /^(?:code object is )?not signed at all$/u.test(diagnostic.trim())
      })
      const unsigned = !verify.ok && typeof verify.code === 'number' && (unsignedDiagnostic(text) || unsignedDiagnostic(verify.stderr))
      const signed = /^(?:Authority=|Signature=|TeamIdentifier=)/mu.test(text)
      signature.team = teamId(team)
      if (unsigned) signature.signer = 'unsigned'
      else if (signed && typeof verify.code === 'number' && !verify.ok) signature.signer = 'invalid'
      else if (verify.ok && display.ok) {
        if (/^Signature=adhoc$/mu.test(text)) signature.signer = 'adhoc'
        else if (/^Authority=Apple Mac OS Application Signing$/mu.test(text)) signature.signer = 'app-store'
        else if (/^Authority=Developer ID Application(?::|$)/mu.test(text)) signature.signer = 'developer-id'
        else if (/^Authority=.*(?:Software Signing|Apple Code Signing Certification Authority)/mu.test(text)) signature.signer = 'apple'
      }
      signatures.set(resolved, signature)
    }
  }
  return { path: publicPath(resolved), ...signature, location: location(resolved), interpreter: interpreter(resolved) }
}
const counts = { items: 0, processes: 0, processes_unresolved: 0, signer_unsigned: 0, signer_adhoc: 0, signer_invalid: 0, signer_missing: 0, location_temp: 0, location_downloads: 0, location_hidden: 0, location_dev_tools: 0 }
function count(info) {
  for (const key of [`signer_${info.signer}`, `location_${info.location.replace(/-/gu, '_')}`]) if (key in counts) counts[key]++
}
const details = info => `path=${info.path} signer=${info.signer} team=${info.team} location=${info.location}`
async function item(source, id, input, extra = {}) {
  checkTime()
  if (counts.items >= 500) { truncated = true; return }
  const info = await executable(input)
  const name = info.interpreter || interpreter(input)
  emit('item', `${source}/${label(id)}`, `source=${source} ${details(info)}${name ? ` interpreter=${name}` : ''} runatload=${extra.RunAtLoad === true ? 'yes' : 'no'} keepalive=${extra.KeepAlive === true || (extra.KeepAlive !== null && typeof extra.KeepAlive === 'object') ? 'yes' : 'no'}`)
  counts.items++
  count(info)
}
async function launchDirectory(dir, source) {
  let entries
  try { entries = await fs.readdir(dir) }
  catch (error) { return error.code === 'ENOENT' }
  let success = entries.length === 0
  for (const entry of entries.sort()) {
    checkTime()
    if (!entry.endsWith('.plist')) continue
    if (counts.items >= 500) { truncated = true; break }
    const file = path.join(dir, entry)
    if (!validPath(file)) { await item(source, 'unknown', undefined); continue }
    const result = await command('plutil', ['-convert', 'json', '-o', '-', '--', file])
    if (!result.ok) continue
    try {
      const value = JSON.parse(result.stdout)
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      success = true
      await item(source, value.Label, typeof value.Program === 'string' ? value.Program : value.ProgramArguments?.[0], value)
    } catch (error) { if (error.message === 'timeout') throw error }
  }
  // plist が無いディレクトリも正常な列挙として数える。
  return success || !entries.some(entry => entry.endsWith('.plist'))
}
// cron の先頭の実行ファイルだけを読む。引用符内の空白は path の一部。
function cronExecutable(line) {
  const schedule = /^\s*(?:@\w+\s+|(?:\S+\s+){5})(.*)$/u.exec(line)?.[1]
  if (schedule === undefined) return undefined
  let word = ''
  let quote = ''
  for (let i = 0; i < schedule.length; i++) {
    const ch = schedule[i]
    if (!quote && /[\s;|&<>]/u.test(ch)) break
    if ((ch === "'" && quote !== '"') || (ch === '"' && quote !== "'")) {
      quote = quote === ch ? '' : ch
      continue
    }
    if (ch === '\\' && quote !== "'") {
      if (i + 1 === schedule.length) return undefined
      const next = schedule[i + 1]
      // double quote内ではshellと同じく限定された文字だけをescapeする。
      if (!quote || /[$`"\\\n]/u.test(next)) { word += next; i++; continue }
    }
    word += ch
  }
  return quote ? undefined : word || undefined
}
async function run() {
  if (process.argv.length !== 3 || process.argv[2] !== 'run') { emit('error', '-', 'reason=usage'); process.exitCode = 2; return }
  const platform = process.platform
  emit('platform', '-', `os=${platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : 'other'}`)
  if (platform !== 'darwin') { emit('status', '-', 'result=error reason=unsupported-platform'); return }
  let successes = 0
  try {
    for (const [dir, source] of [[path.join(home, 'Library/LaunchAgents'), 'user-agent'], [path.join('/', 'Library/LaunchAgents'), 'agent'], [path.join('/', 'Library/LaunchDaemons'), 'daemon']]) {
      if (await launchDirectory(dir, source)) successes++
    }
    const cron = await command('crontab', ['-l'])
    if (cron.ok) {
      successes++
      const lines = cron.stdout.split('\n')
      for (let i = 0; i < lines.length; i++) {
        checkTime()
        if (/^\s*(?:#|$|[A-Za-z_][A-Za-z0-9_]*\s*=)/u.test(lines[i])) continue
        if (counts.items >= 500) { truncated = true; break }
        await item('cron', `line${i + 1}`, cronExecutable(lines[i]))
      }
    }
    const sysext = await command('systemextensionsctl', ['list'])
    if (sysext.ok) {
      successes++
      for (const line of sysext.stdout.split('\n')) {
        checkTime()
        if (/^\s*(?:\d+ extension\(s\)|---|enabled)/u.test(line)) continue
        // 空の enabled / active 列も保ち、版の括弧より前の bundleID だけ読む。
        const columns = line.split('\t')
        if (columns.length < 4 || !columns.slice(0, 2).every(value => /^\s*\*?\s*$/u.test(value))) continue
        const match = /^\s*(\S+)\s+\(/u.exec(columns[3])
        if (!match) continue
        if (counts.items >= 500) { truncated = true; break }
        emit('item', `sysext/${label(match[1])}`, `source=sysext path=- signer=- team=${teamId(columns[2].trim())} location=other runatload=no keepalive=no`)
        counts.items++
      }
    }
    const kext = await command('kmutil', ['showloaded', '--list-only'])
    if (kext.ok) {
      successes++
      for (const line of kext.stdout.split('\n')) {
        checkTime()
        // kmutil の表は Index Refs Address Size Wired Name (Version) の順。
        const match = /^\s*\d+\s+\d+\s+\S+\s+\S+\s+\S+\s+(\S+)\s+\(/u.exec(line)
        if (!match || match[1].startsWith('com.apple.')) continue
        if (counts.items >= 500) { truncated = true; break }
        await item('kext', match[1], undefined)
      }
    }
    const ps = await command('ps', ['-axo', 'pid=,uid=,comm='])
    if (ps.ok) {
      successes++
      for (const line of ps.stdout.split('\n')) {
        checkTime()
        const match = /^\s*(\d{1,10})\s+(\d{1,10})[ \t]+(.*)$/u.exec(line)
        if (!match) continue
        const input = match[3].replace(/^-/u, '')
        if (!path.isAbsolute(input)) { counts.processes_unresolved++; continue }
        if (location(input) === 'system') continue
        const info = await executable(input)
        if (info.location === 'system') continue
        const uid = Number(match[2])
        emit('process', match[1], `${details(info)} uid=${uid === 0 ? 'root' : uid === process.getuid?.() ? 'self' : 'other'}`)
        counts.processes++
        count(info)
      }
    }
    checkTime()
    emit('summary', '-', `${Object.entries(counts).map(([key, value]) => `${key}=${value}`).join(' ')} truncated=${truncated ? 'yes' : 'no'}`)
    emit('status', '-', successes ? 'result=ok' : 'result=error reason=command-failed')
  } catch (error) {
    emit('status', '-', `result=error reason=${error.message === 'timeout' ? 'timeout' : 'command-failed'}`)
  }
}
await run()
