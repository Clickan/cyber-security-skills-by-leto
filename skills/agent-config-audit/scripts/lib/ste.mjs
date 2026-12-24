/**
 * Markdown の規則に沿って、長文・セミコロン・受動態候補の件数を数える。
 * 行番号・語・抜粋などの本文は返さない。依存は同梱外に持たない。
 */
const CJK = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu
const irregular = new Set('done made given shown written sent kept read set put left found built held known seen taken told run begun chosen drawn driven broken forgotten hidden spoken stolen thrown understood bound brought bought caught fed felt got gotten heard laid led lost meant met paid said sold shut sought spent stood struck taught thought won cut hit hurt let split spread overridden rewritten withheld undone'.split(' '))
const excluded = new Set('need feed seed speed embed indeed hundred shred bed red'.split(' '))
const adverb = /^(?:not|never|also|only|always|already|then|still|just|now|first|[a-z]+ly)$/i
// 小文字の略語は大文字小文字を問わない。敬称と`No.`は大文字で始まるときだけ略語とみなす（文末の`no.`で切るため）。
const abbreviationAnyCase = /\b(?:e\.g|i\.e|vs|etc|cf|approx)\.$/i
const abbreviationTitle = /\b(?:Mr|Mrs|Ms|Dr|Prof|No|St|Sr|Jr)\.$/
const isAbbreviation = (text) => abbreviationAnyCase.test(text) || abbreviationTitle.test(text)

// コメントを同じ長さの空白にして、改行と前後の単語の境界を残す。code fenceとinline codeの中の`<!--`はコメントにしない。
function stripComments(text) {
  const rows = text.split('\n')
  let fence = null, inComment = false
  for (let n = 0; n < rows.length; n++) {
    let row = rows[n]
    if (!inComment && (fence || row.includes('`') || row.includes('~'))) {
      const marker = row.replace(/\r$/, '').match(/^\s*(`{3,}|~{3,})(.*)$/)
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
        continue
      }
      if (marker) { fence = marker[1]; continue }
    }
    if (!inComment && !row.includes('<!--')) continue
    // 行の中のbacktick列の位置。コメントの外の列だけを数え、奇数番目より後に列があれば`<!--`はinline codeの中とみなす。
    const runs = []
    for (let i = row.indexOf('`'); i >= 0 && i < row.length;) {
      let end = i + 1
      while (row.charCodeAt(end) === 96) end++
      runs.push(i)
      i = row.indexOf('`', end)
    }
    let r = 0, counted = 0, i = 0
    const parts = []
    const blank = (from, to) => { parts.push(row.slice(i, from), ' '.repeat(to - from)); i = to; while (r < runs.length && runs[r] < to) r++ }
    if (inComment) {
      const close = row.indexOf('-->')
      if (close < 0) { rows[n] = ' '.repeat(row.length); continue }
      blank(0, close + 3)
      inComment = false
    }
    for (let open = row.indexOf('<!--', i); open >= 0; open = row.indexOf('<!--', i)) {
      while (r < runs.length && runs[r] < open) { r++; counted++ }
      if (counted % 2 === 1 && r < runs.length) { parts.push(row.slice(i, open + 4)); i = open + 4; continue }
      const close = row.indexOf('-->', open + 4)
      if (close < 0) { blank(open, row.length); inComment = true; break }
      blank(open, close + 3)
    }
    parts.push(row.slice(i))
    rows[n] = parts.join('')
  }
  return rows.join('\n')
}

// CommonMarkのHTML blockの開始行。type 6（ブロック要素）とtype 1・4・5は段落を割り込み、type 7（単独のタグ行）は段落の外だけ。
const htmlBlockTags = new Set('address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param pre script search section style summary table tbody td textarea tfoot th thead title tr track ul'.split(' '))
function startsHtmlBlock(row, inParagraph) {
  const tag = row.match(/^ {0,3}<(?:\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)|[?!])/)
  if (!tag) return false
  if (!tag[1] || htmlBlockTags.has(tag[1].toLowerCase())) return true
  return !inParagraph && /^ {0,3}(?:<[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>)\s*$/.test(row)
}

/** 表の区切りを、曖昧な繰り返しの正規表現を使わず調べる。 */
function tableDelimiter(row) {
  const cells = row.trim().split('|')
  if (cells[0] === '') cells.shift()
  if (cells.at(-1) === '') cells.pop()
  return cells.length >= 2 && cells.every(cell => /^:?-{3,}:?$/.test(cell.trim()))
}

function markdownBlocks(text) {
  // コメントを空白にして、改行と前後の単語の境界を残す。
  const rows = stripComments(text).split(/\r?\n/)
  const blocks = []
  let pending = null, fence = null, indented = false, listContext = false, previousBlank = true, htmlBlock = false
  const flush = () => {
    if (pending) blocks.push({ text: pending.parts.join(' '), description: pending.description })
    pending = null
  }
  const append = (value, description = false) => {
    if (pending) pending.parts.push(value)
    else pending = { parts: [value], description }
  }
  let first = 0
  if (rows[0]?.trim() === '---' && rows.slice(1).some((row) => row.trim() === '---')) {
    const end = rows.findIndex((row, i) => i > 0 && row.trim() === '---')
    first = end + 1
    for (let i = 1; i < first - 1; i++) {
      const match = rows[i].match(/^description:\s*(.*)$/)
      if (!match) continue
      if (/^[|>][+-]?\s*$/.test(match[1])) {
        while (i + 1 < first - 1 && (/^\s+/.test(rows[i + 1]) || !rows[i + 1].trim())) {
          i++
          append(rows[i].trim(), true)
        }
      } else {
        // 値が次の行へ続くplain・quotedの複数行も、字下げした続きの行を足す。
        const parts = [match[1]]
        while (i + 1 < first - 1 && /^\s+\S/.test(rows[i + 1])) { i++; parts.push(rows[i].trim()) }
        const quote = parts[0].match(/^['"]/)?.[0]
        if (parts.length === 1) parts[0] = match[1].replace(/^(['"])(.*)\1$/, '$2')
        else if (quote && parts.at(-1).endsWith(quote)) { parts[0] = parts[0].slice(1); parts[parts.length - 1] = parts.at(-1).slice(0, -1) }
        for (const part of parts) append(part, true)
      }
      flush()
    }
  }
  const tableRows = new Set()
  // パイプが続く範囲を一度だけ走査し、区切り行がある範囲を除外する。
  const delimiters = rows.map(tableDelimiter)
  for (let i = first; i < rows.length;) {
    const start = i
    let delimiter = start > first && delimiters[start - 1]
    while (i < rows.length && rows[i].indexOf('|') !== rows[i].lastIndexOf('|')) {
      delimiter ||= delimiters[i]
      i++
    }
    if (delimiter) for (let j = start; j < i; j++) tableRows.add(j)
    if (i === start) i++
  }
  for (let i = first; i < rows.length; i++) {
    const row = rows[i], trim = row.trim()
    const marker = row.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
      continue
    }
    if (marker) { flush(); htmlBlock = false; fence = marker[1]; continue }
    if (!trim) { flush(); htmlBlock = false; previousBlank = true; indented = false; continue }
    if (htmlBlock) continue
    if (startsHtmlBlock(row, !!pending)) { flush(); htmlBlock = true; listContext = false; previousBlank = false; continue }
    // 段落の直後の===か---は、setext見出しの下線。段落を見出しとして捨てる。
    if (pending && !listContext && /^ {0,3}(?:=+|-+)\s*$/.test(row)) { pending = null; previousBlank = false; continue }
    const list = row.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/)
    if (/^\s*(?:#|>|\|)/.test(row) || tableRows.has(i) || /^(?:-{3,}|\*{3,})$/.test(trim)) {
      flush(); listContext = false; previousBlank = false; continue
    }
    if (!list && /^(?: {4}|\t)/.test(row) && (indented || (previousBlank && !listContext))) {
      flush(); indented = true; continue
    }
    if (list) { flush(); listContext = true; append(list[1]) }
    else {
      if (!/^\s/.test(row)) { if (listContext) flush(); listContext = false }
      append(trim)
    }
    previousBlank = false
  }
  flush()
  return blocks
}

/** 同じ長さの次の backtick 列を索引で探し、inline code を1語にする。 */
function inlineCode(text) {
  const runs = [...text.matchAll(/`+/g)]
  const next = new Int32Array(runs.length).fill(-1)
  const last = new Map()
  for (let i = runs.length - 1; i >= 0; i--) {
    const length = runs[i][0].length
    next[i] = last.get(length) ?? -1
    last.set(length, i)
  }
  const parts = []
  let start = 0
  for (let i = 0; i < runs.length; i++) {
    const end = next[i]
    if (end < 0) continue
    parts.push(text.slice(start, runs[i].index), 'CODE')
    start = runs[end].index + runs[end][0].length
    i = end
  }
  parts.push(text.slice(start))
  return parts.join('')
}

/** link とラベルの終端を逆方向の索引で探し、失敗時の再走査を防ぐ。 */
function inlineLabels(text) {
  const length = text.length
  const square = new Int32Array(length + 1).fill(-1)
  const paren = new Int32Array(length + 1).fill(-1)
  const destination = new Int32Array(length + 1).fill(-1)
  for (let i = length - 1; i >= 0; i--) {
    square[i] = text[i] === ']' ? i : square[i + 1]
    paren[i] = text[i] === ')' ? i : paren[i + 1]
    if (text[i] === ')') destination[i] = i
    else if (text[i] === '(') {
      const end = paren[i + 1]
      if (end >= 0) destination[i] = destination[end + 1]
    } else if (!/\s/.test(text[i])) destination[i] = destination[i + 1]
  }
  const parts = []
  let start = 0
  for (let i = 0; i < length; i++) {
    if (text[i] !== '[') continue
    const labelEnd = square[i + 1]
    if (labelEnd <= i + 1 || text[labelEnd + 1] !== '(') continue
    const end = destination[labelEnd + 2]
    if (end < 0) continue
    parts.push(text.slice(start, i), text.slice(i + 1, labelEnd))
    start = end + 1
    i = end
  }
  parts.push(text.slice(start))
  return parts.join('')
}

function sentences(block) {
  let value = inlineLabels(inlineCode(block.text))
  value = value.replace(/<https?:\/\/[^<>\s]+>|https?:\/\/[^\s<>]*[^\s<>.!?,;:)]/g, 'URL')
  // 各終端の探索は単調に進め、閉じないラベルを繰り返し探さない。
  const closes = { '「': -1, '『': -1 }
  const labels = []
  let cursor = 0
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c !== '「' && c !== '『') continue
    if (closes[c] < i) closes[c] = value.indexOf(c === '「' ? '」' : '』', i + 1)
    if (closes[c] < 0) { closes[c] = value.length; continue }
    if (closes[c] === value.length) continue
    labels.push(value.slice(cursor, i), 'LABEL')
    i = closes[c]
    cursor = i + 1
  }
  labels.push(value.slice(cursor))
  value = labels.join('')
  const result = []
  let start = 0
  const emit = end => { const text = value.slice(start, end).trim(); if (text) result.push(text); start = end }
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c === '。') emit(i + 1)
    else if (/[.!?]/.test(c) && (i + 1 === value.length || /\s/.test(value[i + 1]))) {
      // 略語の最長の接尾辞だけを見る。文頭からの繰り返しコピーを避ける。
      if (c === '.' && isAbbreviation(value.slice(Math.max(start, i - 8), i + 1))) continue
      emit(i + 1)
    }
  }
  emit(value.length)
  return result
}

function hasPassive(text) {
  const words = text.toLowerCase().match(/[a-z]+(?:['’][a-z]+)?/g) ?? []
  for (let i = 0; i < words.length; i++) {
    if (!/^(?:am|is|are|was|were|be|been|being)$/.test(words[i])) continue
    for (let n = 0; n <= 2; n++) {
      const word = words[i + n + 1]
      if (!word) break
      if (irregular.has(word) || (word.length >= 4 && word.endsWith('ed') && !excluded.has(word))) return true
      if (!adverb.test(word)) break
    }
  }
  return false
}

/** STE の規則に該当する件数だけを返し、本文を出力しない。 */
export function steCounts(text) {
  const counts = { longSentences: 0, semicolons: 0, passiveCandidates: 0 }
  for (const block of markdownBlocks(text)) {
    for (const prose of sentences(block)) {
      const words = prose.split(/\s+/)
      const latin = words.filter(word => /[a-zA-Z]/.test(word)).length
      if (!latin || (prose.match(CJK) ?? []).length > latin) continue
      const count = words.filter(word => /[a-zA-Z0-9]/.test(word)).length
        + (prose.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]+/gu) ?? []).length
      if (count > (block.description ? 25 : 20)) counts.longSentences++
      if (prose.replace(/&(?:#[0-9]+|#x[\da-f]+|[a-z][\da-z]*);/gi, '').includes(';')) counts.semicolons++
      if (hasPassive(prose)) counts.passiveCandidates++
    }
  }
  return counts
}
