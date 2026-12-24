/**
 * skill とプラグインの同梱物（実行形式・アーカイブ・スクリプト・Webシェル）を分類し、上限つきで sha256 を取る module。
 * 監査対象の本文や一致した文字列は返さず、種類と指紋だけを返す。
 */
import { createHash } from 'node:crypto'
import fs, { constants } from 'node:fs'
import { extname } from 'node:path'

export const HEAD_BYTES = 4096
export const SERVER_SCRIPT_BYTES = 5 * 1024 * 1024
export const HASH_FILE_LIMIT = 100 * 1024 * 1024
export const HASH_TOTAL_BUDGET = 1024 * 1024 * 1024

// 危険な語は断片から組み立てる。この file 自体が検出の対象にならないようにするため。
const ws = '\\s*'
const dot = ws + '\\.' + ws
const javaPrefix = '(?:java' + dot + 'lang' + dot + ')?'
const jspRuntime = new RegExp(['\\bRuntime', 'getRuntime' + ws + '\\('].join(dot))
const jspCall = new RegExp('\\.' + ws + 'exec' + ws + '\\(')
// Class.forName で Runtime を呼ぶ反射の形。
const jspReflect = new RegExp('["\']exec["\']')
const jspRuntimeName = new RegExp('java' + dot + 'lang' + dot + 'Runtime\\b|\\bgetRuntime\\b')
const jspBuilder = new RegExp('\\bnew\\s+' + javaPrefix + 'ProcessBuilder\\b')
const jspInput = new RegExp(['\\brequest', '(?:getParameter(?:Values|Map|Names)?|getHeaders?|getCookies|getQueryString|getInputStream|getReader)' + ws + '\\('].join(dot))
const phpFunctions = ['system', 'shell_exec', 'passthru', 'exec', 'popen', 'proc_open', 'eval', 'assert', 'pcntl_exec', 'call_user_func', 'call_user_func_array', 'create_function']
const phpAlternatives = phpFunctions.join('|')
const phpExec = new RegExp('(?:^|[^a-z0-9_$>:])(?:' + phpAlternatives + ')\\s*\\(', 'i')
const request = '\\$_' + '(?:GET|POST|REQUEST|COOKIE)'
// $_GET['f'](...) のように、入力の値を関数として呼ぶ形。
const phpDynamic = new RegExp(request + '\\s*\\[[^\\]\\n]{0,200}\\]\\s*\\(')
// include や require に入力を渡す形。
const phpInclude = new RegExp('\\b(?:include|require)(?:_once)?\\s*(?:\\(\\s*)?' + request + '\\b', 'i')
// 文字列で渡した関数名を呼ぶ形（array_map('system', ...) など）。
const phpCallback = new RegExp('\\b(?:array_map|array_walk|array_filter|usort|uasort|uksort|forward_static_call(?:_array)?|register_shutdown_function|ob_start)\\s*\\(\\s*[\'"]\\\\?(?:' + phpAlternatives + ')[\'"]', 'i')
const phpInput = new RegExp(request + '\\b|\\$_' + 'SERVER\\s*\\[\\s*[\'"](?:HTTP_|QUERY_STRING|REQUEST_URI|PATH_INFO)|php:\\/\\/input|\\b(?:getallheaders|apache_request_headers)\\s*\\(', 'i')
const aspDirect = new RegExp(['\\b(?:eval|execute|executeglobal)', '(?:\\s*\\(\\s*|\\s+)', 'Request\\b'].join(''), 'i')
const aspExec = new RegExp(['\\bWScript', 'Shell\\b|\\bProcess', 'Start\\s*\\(|\\bShell', 'Application\\b'].join('\\.'), 'i')
const aspInput = new RegExp('\\bRequest' + '(?:\\.(?:QueryString|Form|Item|Params|Cookies|Headers|ServerVariables|BinaryRead)\\b|\\s*[([])', 'i')
const cfExecute = ['cf', 'execute'].join('')
const cfRuntime = ['\\bRuntime(?:["\']\\s*\\))?', 'getRuntime\\s*\\('].join('\\s*\\.\\s*')
const cfExec = new RegExp(['<' + cfExecute + '\\b', '\\b' + cfExecute + '\\s*\\(', cfRuntime].join('|'), 'i')
const cfInput = /\b(?:url|form|cookie)\s*[.[]/i

// 拡張子ごとの言語。.inc は PHP と ASP のどちらでも使われるので、両方で調べる。
function scriptLanguages(ext) {
  // Windows は末尾の空白とドットを無視するので、同じ名前として扱う。
  const key = ext.toLowerCase().replace(/^\./, '').replace(/[ .]+$/, '')
  if (/^(?:php[3-8]?|phtml|phar|pht)$/.test(key)) return ['php']
  if (/^(?:aspx?|ashx|asmx|asa|cer)$/.test(key)) return ['asp']
  if (key === 'inc') return ['php', 'asp']
  if (['jsp', 'jspx', 'jspf'].includes(key)) return ['jsp']
  if (['cfm', 'cfc'].includes(key)) return ['cfm']
  return []
}

export function isServerScript(name) {
  return scriptLanguages(extname(name)).length > 0
}

export function headBytesFor(name) {
  return isServerScript(name) ? SERVER_SCRIPT_BYTES : HEAD_BYTES
}

function skipQuoted(text, i, quote) {
  while (i < text.length) {
    const ch = text[i++]
    if (ch === '\\') i++
    else if (ch === quote) break
  }
  return i
}

/** 終わりの引用符の次の位置を返す。入れ子の補間など、安く決められない形は -1 にする。 */
function stringEnd(text, start, php) {
  const quote = text[start]
  if (!php) return text.startsWith('"""', start) ? -1 : skipQuoted(text, start + 1, quote)
  if (quote === "'") return skipQuoted(text, start + 1, quote)
  let i = start + 1
  while (i < text.length) {
    if (text.startsWith('{$', i) || text.startsWith('${', i)) {
      // 補間の中の引用符は、外側の文字列を閉じない。
      i += 2
      while (text[i] !== '}') {
        const ch = text[i]
        if (ch === undefined || ch === '{' || ch === '`') return -1
        const from = i++
        if (ch === "'" || ch === '"') {
          i = skipQuoted(text, i, ch)
          if (ch === '"' && /\{\$|\$\{/.test(text.slice(from, i))) return -1
        }
      }
    } else if (text[i] === '\\') {
      i++
    } else if (text[i] === quote) {
      return i + 1
    }
    i++
  }
  return i
}

function scanScript(text, php) {
  const open = php ? /<\?(?!xml)(?:php|=)?/gi : /<%/g
  const close = php ? '?>' : '%>'
  const heredoc = /<<<[ \t]*(['"]?)([a-z_\x80-\uffff][\w\x80-\uffff]*)\1[ \t]*(?:\r\n?|\n)/iy
  const lineStart = /[ \t]*([\w\x80-\uffff]+)?/y
  const parts = []
  let kept = 0
  let tick = false
  let outside = true
  let fragment = false
  let i = 0
  while (i < text.length) {
    if (outside) {
      open.lastIndex = i
      const tag = open.exec(text)
      if (!tag) {
        // タグなしの PHP でも文字列内のバッククォートは除く。
        if (i || !php || !text.includes('`')) break
        fragment = true
      } else if (!php && text.startsWith('<%--', tag.index)) {
        const end = text.indexOf('--%>', tag.index + 4)
        if (end < 0) break
        parts.push(text.slice(kept, tag.index), ' ')
        i = end + 4
        kept = i
        continue
      } else {
        i = open.lastIndex
      }
      outside = false
      continue
    }
    const c = text[i]
    if (!fragment && text.startsWith(close, i)) {
      outside = true
      i += 2
    } else if (c === "'" || c === '"' || (php && c === '`')) {
      if (c === '`') tick = true
      const end = stringEnd(text, i, php)
      if (end < 0) {
        // 文字列の終わりを決められないときは、残りを除かずに数える。
        if (php && text.includes('`', i)) tick = true
        break
      }
      i = end
    } else if (php && text.startsWith('<<<', i)) {
      heredoc.lastIndex = i
      const match = heredoc.exec(text)
      if (!match) {
        i++
        continue
      }
      i = heredoc.lastIndex
      while (i < text.length) {
        lineStart.lastIndex = i
        if (lineStart.exec(text)[1] === match[2]) {
          i = lineStart.lastIndex
          break
        }
        while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++
        i++
      }
    } else if (!fragment && (text.startsWith('/*', i) || text.startsWith('//', i)
      || (php && c === '#' && text[i + 1] !== '['))) {
      const start = i
      if (text.startsWith('/*', i)) {
        const end = text.indexOf('*/', i + 2)
        if (end < 0) break
        i = end + 2
      } else {
        while (i < text.length && text[i] !== '\n' && text[i] !== '\r' && !text.startsWith(close, i)) i++
      }
      parts.push(text.slice(kept, start), ' ')
      kept = i
    } else {
      i++
    }
  }
  parts.push(text.slice(kept))
  return { code: parts.join(''), tick }
}

function isJspShell(text, markup) {
  // Java は \u0065 のような escape を字句の前に展開するので、同じように展開して調べる。
  const decoded = text.includes('\\u') ? text.replace(/\\u+([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))) : text
  const code = markup ? scanScript(decoded, false).code : decoded
  const exec = (jspRuntime.test(code) && jspCall.test(code)) || jspBuilder.test(code) || (jspReflect.test(code) && jspRuntimeName.test(code))
  return exec && jspInput.test(code)
}

function isPhpShell(text) {
  const { code, tick } = scanScript(text, true)
  const exec = tick || phpExec.test(code) || phpCallback.test(code)
  return (exec && phpInput.test(code)) || phpDynamic.test(code) || phpInclude.test(code)
}

/** 一致した箇所には要求の内容が含まれ得るため、真偽だけを返す。 */
export function isWebShell(text, ext) {
  const key = ext.toLowerCase().replace(/^\./, '').replace(/[ .]+$/, '')
  for (const language of scriptLanguages(ext)) {
    if (language === 'jsp' && isJspShell(text, key !== 'jspx')) return true
    if (language === 'php' && isPhpShell(text)) return true
    if (language === 'asp' && (aspDirect.test(text) || (aspExec.test(text) && aspInput.test(text)))) return true
    if (language === 'cfm' && cfExec.test(text) && cfInput.test(text)) return true
  }
  return false
}

function executableFormat(head, magic, size) {
  if (head.length >= 0x40 && head.readUInt16BE(0) === 0x4d5a) {
    const offset = head.readUInt32LE(0x3c)
    // MZ で始まるだけの文章は、ヘッダーの位置が file の大きさを超える。先頭の範囲を超えても file の中なら、確かめずに pe とする。
    const outside = size !== undefined && offset + 4 > size
    if (!outside && (offset + 4 > head.length || head.readUInt32BE(offset) === 0x50450000)) return 'pe'
  }
  if (magic === 0x7f454c46) return 'elf'
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return 'macho'
  // Java の class と区別するため、fat ヘッダーのアーキテクチャ数も見る。
  if ((magic === 0xcafebabe || magic === 0xcafebabf) && head.length >= 8) {
    const count = head.readUInt32BE(4)
    if (count >= 1 && count <= 30) return 'macho'
  }
  return null
}

/** 拡張子を変えた実行形式も拾えるよう、先頭のバイトを優先する。 */
export function classifyFile(name, mode, head, size) {
  const ext = extname(name).toLowerCase()
  // 先頭に PK や MZ を付けた Web シェルを実行形式やアーカイブに落とさないよう、サーバー側の script は先に調べる。
  if (isServerScript(name) && isWebShell(head.toString('utf8'), ext)) {
    return { kind: 'webshell', format: 'ext' }
  }
  const magic = head.length >= 4 ? head.readUInt32BE(0) : null
  const format = executableFormat(head, magic, size)
  if (format) return { kind: 'executable', format }
  if (magic === 0x504b0304 || magic === 0x504b0506) return { kind: 'archive', format: 'ext' }

  if (/\.(?:exe|dll|so(?:\.\d+)*|dylib|bin|elf)$/i.test(name)) return { kind: 'executable', format: 'ext' }
  if (/^\.(?:zip|jar|war|ear|apk|whl|tar|tgz|gz|7z|rar|xz|bz2|tbz2|txz|zst)$/.test(ext)) {
    return { kind: 'archive', format: 'ext' }
  }
  if (/^\.(?:sh|bash|zsh|ksh|fish|command|ps1|psm1|bat|cmd|vbs)$/.test(ext)
    || ((mode & 0o111) && head[0] === 35 && head[1] === 33)) return { kind: 'script', format: 'ext' }
  return null
}

/**
 * O_NOFOLLOW が守るのは末端だけなので、親ディレクトリの symlink は呼び出し側で点検する。
 * FIFO や device は開く前に lstat で除き、開いた後も fstat で差し替えを確かめる。
 */
function withFile(path, io, read) {
  const before = io.lstatSync(path)
  if (before.isSymbolicLink()) throw Object.assign(new Error(), { code: 'ELOOP' })
  if (!before.isFile()) throw new Error()
  const fd = io.openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = io.fstatSync(fd)
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) throw new Error()
    return read(fd, stat)
  } finally {
    io.closeSync(fd)
  }
}

export function readHead(path, { rel, isNoRead, max = headBytesFor(path), io = fs } = {}) {
  if (isNoRead?.(rel)) return { status: 'excluded' }
  try {
    return withFile(path, io, (fd, { mode, size }) => {
      const buffer = Buffer.alloc(Math.min(max, headBytesFor(path), size))
      let length = 0
      while (length < buffer.length) {
        const n = io.readSync(fd, buffer, length, buffer.length - length)
        if (!n) break
        length += n
      }
      return { status: 'ok', head: buffer.subarray(0, length), mode: mode & 0o7777, size }
    })
  } catch (error) {
    return { status: error.code === 'ELOOP' ? 'symlink' : 'unreadable' }
  }
}

export function createHashBudget(total = HASH_TOTAL_BUDGET) {
  return { remaining: Math.min(total, HASH_TOTAL_BUDGET) }
}

/** 読み取り中の追記も上限に含め、成功した分だけ予算を消費する。 */
export function hashBounded(path, { rel, isNoRead, budget = createHashBudget(), fileLimit = HASH_FILE_LIMIT, io = fs, deadline = Infinity } = {}) {
  if (isNoRead?.(rel)) return null
  try {
    const limit = Math.min(fileLimit, HASH_FILE_LIMIT)
    const available = Math.min(limit, budget.remaining)
    const result = withFile(path, io, (fd, { size }) => {
      if (size > limit) return 'too-large'
      if (size > budget.remaining) return 'budget'
      let length = 0
      const hash = createHash('sha256')
      const buffer = Buffer.alloc(Math.min(1024 * 1024, Math.max(4096, size + 1)))
      while (true) {
        if (deadline !== Infinity && Date.now() >= deadline) return 'budget'
        const n = io.readSync(fd, buffer, 0, Math.min(buffer.length, available - length + 1))
        if (!n) break
        length += n
        if (length > limit) return 'too-large'
        if (length > budget.remaining) return 'budget'
        hash.update(buffer.subarray(0, n))
      }
      return { digest: hash.digest('hex'), length }
    })
    if (typeof result === 'string') return result
    budget.remaining -= result.length
    return result.digest
  } catch {
    return 'unreadable'
  }
}
