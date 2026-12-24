/**
 * 監査設定に必要な TOML の部分集合を読む module。
 * 設定値を例外へ漏らさないため、失敗時は検出位置の行番号だけを返す。
 */

/** 入力の断片や元の例外を保持しない parse error。 */
export class TomlParseError extends Error {
  constructor(line) {
    super(`line ${line}`)
    this.name = 'TomlParseError'
  }
}

/** prototype の特別な key も普通のデータとして追加する。 */
function put(object, key, value) {
  Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true })
}

/** 日時の構文と各成分の範囲を検証する（値は元の表記で保持する）。 */
function isDateTime(token) {
  const match = /^(?:(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))?)?|(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?)$/.exec(token)
  if (!match) return false
  if (match[1] !== undefined) {
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return false
    if (match[4] !== undefined && (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 60)) return false
    if (match[7] !== undefined && (Number(match[8]) > 23 || Number(match[9]) > 59)) return false
  } else if (Number(match[10]) > 23 || Number(match[11]) > 59 || Number(match[12]) > 60) {
    return false
  }
  return true
}

/** index pointer で設定を読み、内部の定義状態は返り値に残さない。 */
export function parseToml(text) {
  if (typeof text !== 'string') throw new TomlParseError(0)
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  let line = 1
  try {
    const root = {}
    const tables = new WeakSet([root])
    const explicit = new WeakSet()
    const dotted = new WeakSet()
    const closed = new WeakSet()
    const skipped = { children: new Map(), skip: false }
    let current = root
    let currentSkipNode = skipped
    let currentSkipped = false

    /** 現在位置で、安全な例外を発生させる。 */
    function fail() {
      throw new TomlParseError(line)
    }

    /** LF と CRLF を同じ改行として消費する。 */
    function newline() {
      if (text[i] === '\r') {
        if (text[i + 1] !== '\n') fail()
        i += 1
      }
      if (text[i] !== '\n') fail()
      i += 1
      line += 1
    }

    /** 同じ行の空白だけを消費する。 */
    function spaces() {
      while (text[i] === ' ' || text[i] === '\t') i += 1
    }

    /** 配列や inline table 内の空白、改行、コメントを消費する。 */
    function gap() {
      while (i < text.length) {
        spaces()
        if (text[i] === '#') {
          while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
            const code = text.charCodeAt(i)
            if ((code < 32 && code !== 9) || code === 127) fail()
            i += 1
          }
        }
        if (text[i] === '\n' || text[i] === '\r') newline()
        else break
      }
    }

    /** statement の後ろに余計な token が無いことを確認する。 */
    function endLine() {
      spaces()
      if (text[i] === '#') {
        while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
          const code = text.charCodeAt(i)
          if ((code < 32 && code !== 9) || code === 127) fail()
          i += 1
        }
      }
      if (i === text.length) return
      if (text[i] !== '\n' && text[i] !== '\r') fail()
      newline()
    }

    /** エスケープを処理し、文字列の内容だけを構築する。 */
    function string(key = false) {
      const quote = text[i]
      const basic = quote === '"'
      const multi = !key && text[i + 1] === quote && text[i + 2] === quote
      i += multi ? 3 : 1
      if (multi && (text[i] === '\n' || text[i] === '\r')) newline()
      const parts = []
      let start = i
      while (i < text.length) {
        const c = text[i]
        if (c === quote) {
          if (!multi) {
            parts.push(text.slice(start, i))
            i += 1
            return parts.join('')
          }
          let count = 0
          while (text[i + count] === quote) count += 1
          if (count >= 3) {
            if (count > 5) fail()
            parts.push(text.slice(start, i), quote.repeat(count - 3))
            i += count
            return parts.join('')
          }
          i += count
          continue
        }
        if (basic && c === '\\') {
          parts.push(text.slice(start, i))
          i += 1
          if (multi && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r' || text[i] === '\n')) {
            spaces()
            if (text[i] !== '\n' && text[i] !== '\r') fail()
            newline()
            gapWhitespace()
          } else {
            const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\', e: '\u001b' }
            const escaped = text[i]
            if (Object.hasOwn(escapes, escaped)) {
              parts.push(escapes[escaped])
              i += 1
            } else if (escaped === 'u' || escaped === 'U') {
              const digits = escaped === 'u' ? 4 : 8
              i += 1
              const hex = text.slice(i, i + digits)
              if (hex.length !== digits || !/^[0-9A-Fa-f]+$/.test(hex)) fail()
              const code = Number.parseInt(hex, 16)
              if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail()
              parts.push(String.fromCodePoint(code))
              i += digits
            } else {
              fail()
            }
          }
          start = i
          continue
        }
        if (c === '\n' || c === '\r') {
          if (!multi) fail()
          parts.push(text.slice(start, i), '\n')
          newline()
          start = i
          continue
        }
        const code = text.charCodeAt(i)
        if ((code < 32 && code !== 9) || code === 127) fail()
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = text.charCodeAt(i + 1)
          if (!(next >= 0xdc00 && next <= 0xdfff)) fail()
          i += 2
        } else {
          if (code >= 0xdc00 && code <= 0xdfff) fail()
          i += 1
        }
      }
      fail()
    }

    /** multi-line basic の継続行で空白だけを除く。 */
    function gapWhitespace() {
      while (i < text.length) {
        spaces()
        if (text[i] === '\n' || text[i] === '\r') newline()
        else break
      }
    }

    /** quoted key と bare key を dot 区切りで読む。 */
    function keyPath() {
      const path = []
      while (true) {
        spaces()
        if (text[i] === '"' || text[i] === "'") path.push(string(true))
        else {
          const start = i
          while (i < text.length && /[A-Za-z0-9_-]/.test(text[i])) i += 1
          if (start === i) fail()
          path.push(text.slice(start, i))
        }
        spaces()
        if (text[i] !== '.') return path
        i += 1
      }
    }

    /** table として拡張できる object のみを受け付ける。 */
    function openTable(value) {
      if (!tables.has(value) || closed.has(value)) fail()
      return value
    }

    /** dotted key の中間 table を作り、重複 key を拒否する。 */
    function assign(object, path, value) {
      for (let j = 0; j < path.length - 1; j += 1) {
        const key = path[j]
        if (!Object.hasOwn(object, key)) {
          const child = {}
          tables.add(child)
          dotted.add(child)
          put(object, key, child)
        }
        object = openTable(object[key])
        dotted.add(object)
      }
      const key = path[path.length - 1]
      if (Object.hasOwn(object, key)) fail()
      put(object, key, value)
    }

    /** scalar token を一度だけ切り出して、その文法を判定する。 */
    function scalar() {
      const start = i
      while (i < text.length && !/[ \t\r\n#,\]}]/.test(text[i])) i += 1
      if (i - start === 10 && /^\d{4}-\d{2}-\d{2}$/.test(text.slice(start, i))
        && text[i] === ' ' && /[0-9]/.test(text[i + 1] ?? '')) {
        i += 1
        while (i < text.length && !/[ \t\r\n#,\]}]/.test(text[i])) i += 1
      }
      const token = text.slice(start, i)
      if (token === 'true') return true
      if (token === 'false') return false
      if (isDateTime(token)) return token
      if (/^[+-]?inf$/.test(token)) return token[0] === '-' ? -Infinity : Infinity
      if (/^[+-]?nan$/.test(token)) return NaN
      if (/^0x[0-9A-Fa-f]/.test(token) || /^0o[0-7]/.test(token) || /^0b[01]/.test(token)) {
        const digits = token.slice(2)
        const digitPattern = token[1] === 'x' ? /^[0-9A-Fa-f_]+$/ : token[1] === 'o' ? /^[0-7_]+$/ : /^[01_]+$/
        if (!digitPattern.test(digits) || digits.endsWith('_') || digits.includes('__')) fail()
        return Number(token.replace(/_/g, ''))
      }
      for (let j = 0; j < token.length; j += 1) {
        if (token[j] === '_' && (!/[0-9]/.test(token[j - 1] ?? '') || !/[0-9]/.test(token[j + 1] ?? ''))) fail()
      }
      const number = token.replace(/_/g, '')
      if (!/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(number)) fail()
      return Number(number)
    }

    /** 配列と inline table の深さを制限して値を読む。 */
    function value(depth = 0) {
      if (depth > 128) fail()
      if (text[i] === '"' || text[i] === "'") return string()
      if (text[i] === '[') {
        i += 1
        const array = []
        gap()
        while (text[i] !== ']') {
          array.push(value(depth + 1))
          gap()
          if (text[i] === ']') break
          if (text[i] !== ',') fail()
          i += 1
          gap()
        }
        i += 1
        return array
      }
      if (text[i] === '{') {
        i += 1
        const object = {}
        tables.add(object)
        gap()
        while (text[i] !== '}') {
          const path = keyPath()
          if (text[i] !== '=') fail()
          i += 1
          gap()
          assign(object, path, value(depth + 1))
          gap()
          if (text[i] === '}') break
          if (text[i] !== ',') fail()
          i += 1
          gap()
        }
        i += 1
        closed.add(object)
        return object
      }
      return scalar()
    }

    /** array table の path を trie で記録し、その子孫も読み飛ばす。 */
    function skipPath(path, array) {
      let node = skipped
      for (const key of path) {
        if (node.skip) return true
        if (!node.children.has(key)) {
          if (!array) return false
          node.children.set(key, { children: new Map(), skip: false })
        }
        node = node.children.get(key)
      }
      if (array) node.skip = true
      return node.skip
    }

    /** 読み飛ばした array table と衝突する通常の key 定義を拒否する。 */
    function reservedPath(path) {
      let node = currentSkipNode
      if (!node) return false
      for (const key of path) {
        if (node.skip) return true
        if (!node.children.has(key)) return false
        node = node.children.get(key)
      }
      return node.skip || node.children.size > 0
    }

    /** array header でも、既存の scalar や通常 table は再定義しない。 */
    function validateArrayPath(path) {
      let object = root
      for (let j = 0; j < path.length; j += 1) {
        if (!Object.hasOwn(object, path[j])) return
        if (j === path.length - 1) fail()
        object = openTable(object[path[j]])
      }
    }

    /** header の暗黙 table と明示 table の再定義を区別する。 */
    function header() {
      const array = text[i + 1] === '['
      i += array ? 2 : 1
      const path = keyPath()
      if (text[i] !== ']') fail()
      i += 1
      if (array) {
        if (text[i] !== ']') fail()
        i += 1
      }
      const alreadySkipped = skipPath(path, false)
      if (array && !alreadySkipped) validateArrayPath(path)
      currentSkipped = alreadySkipped || skipPath(path, array)
      currentSkipNode = skipped
      for (const key of path) {
        currentSkipNode = currentSkipNode?.children.get(key)
        if (!currentSkipNode) break
      }
      if (currentSkipped) {
        current = {}
        tables.add(current)
      } else {
        current = root
        for (const key of path) {
          if (!Object.hasOwn(current, key)) {
            const child = {}
            tables.add(child)
            put(current, key, child)
          }
          current = openTable(current[key])
        }
        if (explicit.has(current) || dotted.has(current)) fail()
        explicit.add(current)
      }
      endLine()
    }

    while (i < text.length) {
      gap()
      if (i === text.length) break
      if (text[i] === '[') header()
      else {
        const path = keyPath()
        if (text[i] !== '=') fail()
        i += 1
        spaces()
        const parsed = value()
        if (!currentSkipped && reservedPath(path)) fail()
        assign(current, path, parsed)
        endLine()
      }
    }
    return root
  } catch (error) {
    if (error instanceof TomlParseError) throw error
    throw new TomlParseError(line)
  }
}
