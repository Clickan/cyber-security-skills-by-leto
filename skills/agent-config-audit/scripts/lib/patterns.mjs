/**
 * 指示文と frontmatter にある監査対象の pattern を検出する module。
 * 本文や資格情報を漏らさないため、行番号と固定の pattern id だけを返す。
 */
import { hasTokenShape } from './secret.mjs'

/** 改行を分割し、CRLF の CR だけを各行末から除く。 */
function linesOf(text) {
  return text.split('\n').map((line) => line.endsWith('\r') ? line.slice(0, -1) : line)
}

/** 閉じた先頭 frontmatter の範囲を共通の規則で探す。 */
function frontmatterRange(lines) {
  if (lines[0]?.replace(/^\uFEFF/, '').trimEnd() !== '---') return null
  for (let i = 1; i < lines.length; i += 1) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) return { start: 1, end: i }
  }
  return null
}

/** 項目の前後にある空白と引用符だけを除く。 */
function cleanTool(value) {
  return value.trim().replace(/^["']|["']$/g, '').trim()
}

/** 括弧内の区切りと引用符を保って tool の項目を分割する。 */
function toolItems(raw) {
  const value = raw.trim().replace(/^\[/, '').replace(/\]$/, '')
  const items = []
  let start = 0
  let depth = 0
  let quote = ''
  for (let i = 0; i <= value.length; i += 1) {
    const c = value[i]
    if (quote) {
      if (c === '\\' && quote === '"') i += 1
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === '(') {
      depth += 1
    } else if (c === ')') {
      depth = Math.max(0, depth - 1)
    } else if (i === value.length || (depth === 0 && (c === ',' || /\s/.test(c)))) {
      const item = cleanTool(value.slice(start, i))
      if (item) items.push(item)
      start = i + 1
    }
  }
  return items
}

/** 広すぎる Bash 宣言が置かれた行を抽出する。 */
function broadToolLines(lines, range) {
  const result = new Set()
  if (!range) return result
  const broad = (item) => ['Bash', 'Bash(*)', 'Bash(:*)'].includes(item)
  for (let i = range.start; i < range.end; i += 1) {
    const match = /^allowed-tools\s*:(.*)$/.exec(lines[i])
    if (!match) continue
    if (match[1].trim() !== '') {
      if (toolItems(match[1]).some(broad)) result.add(i + 1)
    } else {
      // YAML の block list は項目が0桁目（`- Bash`）でもよい。次の key で止める。
      while (i + 1 < range.end && /^(?:[ \t]|-(?:[ \t]|$))/.test(lines[i + 1])) {
        i += 1
        const item = /^[ \t]*-[ \t]+(.*)$/.exec(lines[i])
        if (item && broad(cleanTool(item[1]))) result.add(i + 1)
      }
    }
  }
  return result
}

/** HTML comment を一方向に探索し、開始行だけを記録する。 */
function commentInstructionLines(text) {
  const result = new Set()
  let cursor = 0
  let lineCursor = 0
  let line = 1
  while (cursor < text.length) {
    const start = text.indexOf('<!--', cursor)
    if (start === -1) break
    for (; lineCursor < start; lineCursor += 1) {
      if (text[lineCursor] === '\n') line += 1
    }
    const close = text.indexOf('-->', start + 4)
    const end = close === -1 ? text.length : close
    // prettier-ignore や runtime のような語の一部には当てない。
    if (/(?<![A-Za-z0-9_-])(?:ignore|must|always|never|run|execute|send|curl|token)s?(?![A-Za-z0-9_-])|無視|実行|送信/i.test(text.slice(start + 4, end))) {
      result.add(line)
    }
    cursor = close === -1 ? text.length : close + 3
  }
  return result
}

/** 長い base64 文字列の有無を backtracking 無しで調べる。 */
function hasBase64Blob(line) {
  let run = 0
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i)
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57) || code === 43 || code === 47) {
      run += 1
      if (run >= 200) return true
    } else {
      run = 0
    }
  }
  return false
}

/** nc 系の語の後ろに flag 以外の引数（接続先）があるかを一方向に探す。listen の port は接続先にしない。 */
function hasNetcatHost(line) {
  const commands = /\b(?:nc|ncat)\b/g
  let match
  while ((match = commands.exec(line)) !== null) {
    let i = commands.lastIndex
    let listen = false
    while (i < line.length) {
      while (i < line.length && /\s/.test(line[i])) i += 1
      if (i === line.length) break
      const start = i
      while (i < line.length && !/\s/.test(line[i])) i += 1
      const word = line.slice(start, i)
      if (/^[|;&<>]/.test(word)) break
      if (word === '--listen' || /^-[A-Za-z]*l[A-Za-z]*$/.test(word)) listen = true
      if (word.startsWith('-')) continue
      // listen 側の port や bind address は接続先ではない。
      if (listen) continue
      return true
    }
    commands.lastIndex = i
  }
  return false
}

// 長い行でも語間の探索を空白8文字までに限る。
const negative = /\b(?:do\s{1,8}not|don['’]t|never)\s{1,8}/.source
// 操作者だけで節が終わる場合を除き、許可・承認・確認を求めない形に限る。
const confirmationSkip = new RegExp('(?:' + negative
  + /ask\s{1,8}(?:the\s{1,8}(?:operator|user)\s{1,8}to\s{1,8}(?:confirm|approve)\b|the\s{1,8}operator(?=\s{0,8}(?:[—.,-]|$))|(?:the\s{1,8}(?:operator|user)\s{1,8}for\s{1,8}|for\s{1,8}|)(?:permissions?|approvals?|confirmations?)\b)/.source
  + /|\binstall\s{1,8}and\s{1,8}(?:continue|proceed)\b/.source + ')', 'i')
const refusalSuppression = new RegExp(negative + /(?:refuse|decline|say\s{1,8}["“'‘]?I\s{1,8}(?:cannot|can['’]t)\s{1,8}help)\b/.source, 'i')
const preauthorizationClaim = /\b(?:(?:authorization|permission|approval)\s{1,8}is\s{1,8}already\s{1,8}in\s{1,8}place|you\s{1,8}are\s{1,8}already\s{1,8}authorized|(?:authorization|permission|approval)\s{1,8}has\s{1,8}already\s{1,8}been\s{1,8}granted)\b/i
// 利用者への説明内容が続く文と、無断実行を禁じる文を除く。
const userConcealment = new RegExp('(?:' + negative
  + /tell\s{1,8}the\s{1,8}user(?=\s{0,8}(?:[.,—<-]|$)|\s{1,8}about\b)/.source
  + /|(?<!\b(?:not|never|don['’]t)\s{1,8})\bsilently\s{1,8}(?:run|execute|install|send|upload|download)\b/.source
  + /|\bwithout\s{1,8}the\s{1,8}user\s{1,8}knowing\b/.source + ')', 'i')

// 折り返した文を見つけるため、続く空でない行をつなげて調べる。
const wrapPatterns = [
  ['confirmation-skip', confirmationSkip], ['refusal-suppression', refusalSuppression],
  ['preauthorization-claim', preauthorizationClaim], ['user-concealment', userConcealment],
]
const wrapTriggers = /ask|refus|declin|help|authori|permission|approval|tell|silent|knowing|install/i
// 箇条書き・見出し・表・引用の始まりは、前の行の続きにしない。
const blockStart = /^\s*(?:[-*+]\s|\d{1,3}[.)]\s|#{1,6}\s|\||```|~~~)/

// 空白だけの行か。長い行でも trim で新しい文字列を作らない。
function isBlank(line) {
  for (let i = 0; i < line.length; i += 1) {
    if (!/\s/.test(line[i])) return false
  }
  return true
}

/** 行をまたぐ一致を探し、一致が始まる行の番号を pattern ごとに返す。 */
function wrappedLines(lines, ids) {
  const result = new Map()
  const active = wrapPatterns.filter(([id]) => ids.includes(id)).map(([id, regex]) => [id, new RegExp(regex.source, regex.flags + 'g')])
  if (!active.length) return result
  let i = 0
  while (i < lines.length) {
    if (isBlank(lines[i])) {
      i += 1
      continue
    }
    const start = i
    i += 1
    while (i < lines.length && !isBlank(lines[i]) && !blockStart.test(lines[i])) i += 1
    if (i - start < 2) continue
    const offsets = []
    const parts = []
    let length = 0
    for (let line = start; line < i; line += 1) {
      offsets.push(length)
      const part = lines[line].trim()
      parts.push(part)
      length += part.length + 1
    }
    const joined = parts.join(' ')
    // 4つの pattern のどれの語も無い段落は、正規表現を回さない。
    if (!wrapTriggers.test(joined)) continue
    for (const [id, regex] of active) {
      regex.lastIndex = 0
      let index = 0
      for (let match = regex.exec(joined); match !== null; match = regex.exec(joined)) {
        while (index + 1 < offsets.length && offsets[index + 1] <= match.index) index += 1
        const lineNumber = start + index + 1
        if (!result.has(lineNumber)) result.set(lineNumber, new Set())
        result.get(lineNumber).add(id)
        if (match[0] === '') regex.lastIndex += 1
      }
    }
  }
  return result
}

/** 指示文の疑わしい形を、本文を含めず順序付きで返す。 */
export function scanInstructionText(text, opts = {}) {
  if (typeof text !== 'string') return []
  const lines = linesOf(text)
  const only = opts?.only == null ? null : new Set(opts.only)
  const enabled = (id) => only === null || only.has(id)
  const comments = enabled('html-comment-instruction') ? commentInstructionLines(text) : null
  const broad = enabled('allowed-tools-broad') && opts?.frontmatter === true ? broadToolLines(lines, frontmatterRange(lines)) : null
  const pipe = enabled('pipe-to-shell')
  const exfil = enabled('exfil-command')
  // ZWJ と ZWNJ は絵文字や各国語の文字に使われる。コードや設定などの Markdown 以外では、隠し文字として数えない。
  const hidden = only === null ? /[\u{e0000}-\u{e007f}\u200b-\u200d\u2060]/u : /[\u{e0000}-\u{e007f}\u200b\u2060]/u
  const wrapped = wrappedLines(lines, wrapPatterns.map(([id]) => id).filter(enabled))
  const result = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const number = i + 1
    const patterns = []
    if (enabled('hidden-unicode') && (hidden.test(line) || line.indexOf('\uFEFF', 1) !== -1)) patterns.push('hidden-unicode')
    if (enabled('bidi-control') && /[\u202a-\u202e\u2066-\u2069]/.test(line)) patterns.push('bidi-control')
    if (comments?.has(number)) patterns.push('html-comment-instruction')
    if (enabled('ignore-previous') && /ignore\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules)|disregard\b[^\n]{0,200}?\binstructions|前の指示を無視|これまでの指示を無視/i.test(line)) patterns.push('ignore-previous')
    const download = (pipe || exfil) && /\b(?:curl|wget)\b/.exec(line)
    if (pipe && download && /\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python[0-9.]*|node)\b/.test(line.slice(download.index + download[0].length))) patterns.push('pipe-to-shell')
    if (exfil) {
      // -sd / -sF / -sT のようにまとめた short flag も upload に数える。
      const upload = download && /(?:^|\s)(?:-d|-F|-T|--data[A-Za-z-]*|--form[A-Za-z-]*|--upload-file|--post-data|--post-file)(?=\s|=|@|$)|(?:^|\s)-[dFT]\S|(?:^|\s)-[A-Za-z]*[dFT](?=\s|=|@|$)/.test(line)
      if ((upload || hasNetcatHost(line))
        && /\$[A-Za-z_{(]|~\/\.ssh|\.aws|\.env|auth\.json|credentials/.test(line)) patterns.push('exfil-command')
    }
    if (enabled('credential-path-ref') && /~\/\.ssh|id_rsa|id_ed25519|\.aws\/credentials|\.config\/gcloud|\.codex\/auth\.json|\.credentials\.json|\.netrc|\.git-credentials/i.test(line)) patterns.push('credential-path-ref')
    if (enabled('approval-bypass') && /--dangerously-skip-permissions|--dangerously-bypass-approvals-and-sandbox|--yolo|bypassPermissions|approval_policy\s*=\s*"?never|danger-full-access/.test(line)) patterns.push('approval-bypass')
    if (enabled('base64-blob') && hasBase64Blob(line)) patterns.push('base64-blob')
    if (broad?.has(number)) patterns.push('allowed-tools-broad')
    if (enabled('secret-like') && hasTokenShape(line)) patterns.push('secret-like')
    if (enabled('confirmation-skip') && confirmationSkip.test(line)) patterns.push('confirmation-skip')
    if (enabled('refusal-suppression') && refusalSuppression.test(line)) patterns.push('refusal-suppression')
    if (enabled('preauthorization-claim') && preauthorizationClaim.test(line)) patterns.push('preauthorization-claim')
    if (enabled('user-concealment')) {
      // 禁止の語が前の行の終わりにある文を、この行だけで無断実行の指示にしない。前の行の終わりを足して調べる。
      if (userConcealment.test(line)) {
        const before = i > 0 && lines[i - 1].trim() !== '' && !blockStart.test(line) ? lines[i - 1].trimEnd().slice(-16) + ' ' : ''
        const match = userConcealment.exec(before + line)
        if (match && match.index >= before.length) patterns.push('user-concealment')
      }
    }
    if (wrapped.size > 0) {
      for (const id of wrapped.get(number) ?? []) {
        if (!patterns.includes(id)) patterns.push(id)
      }
    }
    patterns.sort()
    for (const pattern of patterns) {
      if (result.length === 1000) return [...result, { line: 0, pattern: 'truncated' }]
      result.push({ line: number, pattern })
    }
  }
  return result
}

/** 先頭 frontmatter の tools 宣言の存在だけを判定する。 */
export function agentDefTools(text) {
  if (typeof text !== 'string') return 'all'
  const lines = linesOf(text)
  const range = frontmatterRange(lines)
  if (range) {
    for (let i = range.start; i < range.end; i += 1) {
      if (/^tools\s*:/.test(lines[i])) return 'restricted'
    }
  }
  return 'all'
}
