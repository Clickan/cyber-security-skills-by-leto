/**
 * 宣言されたライセンスと LICENSE の本文を固定の表で SPDX に分類し、方針を判定する module。
 * 監査対象の文字列は返さず、表にある id・NOASSERTION・none だけを返す。
 */
import fs, { constants } from 'node:fs'
import { join } from 'node:path'
import { hasTokenShape, identifier } from './secret.mjs'

export const LICENSE_TEXT_LIMIT = 64 * 1024
const unknown = 'NOASSERTION'
const ids = new Set([
  'MIT', 'MIT-0', 'Apache-2.0', 'Apache-1.1', 'BSD-2-Clause', 'BSD-3-Clause', 'BSD-3-Clause-Clear',
  '0BSD', 'ISC', 'MPL-2.0', 'MPL-1.1', 'SSPL-1.0', 'PolyForm-Noncommercial-1.0.0',
  'PolyForm-Strict-1.0.0', 'PolyForm-Shield-1.0.0', 'PolyForm-Small-Business-1.0.0',
  'PolyForm-Perimeter-1.0.0', 'Unlicense', 'CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0',
  'Zlib', 'BSL-1.0', 'EPL-1.0', 'EPL-2.0', 'Artistic-2.0', 'Python-2.0', 'PSF-2.0',
  'WTFPL', 'BlueOak-1.0.0', 'UPL-1.0', 'EUPL-1.2', 'CDDL-1.0', 'OFL-1.1', 'Elastic-2.0', 'BUSL-1.1',
])
const fields = new Map([
  ['mit license', 'MIT'], ['apache 2.0', 'Apache-2.0'], ['apache license 2.0', 'Apache-2.0'],
  ['apache-2', 'Apache-2.0'],
])
for (const base of ['GPL-2.0', 'GPL-3.0', 'LGPL-2.0', 'LGPL-2.1', 'LGPL-3.0', 'AGPL-1.0', 'AGPL-3.0']) {
  ids.add(base + '-only')
  ids.add(base + '-or-later')
  const key = base.toLowerCase()
  fields.set(key, base + '-only')
  fields.set(key + '+', base + '-or-later')
  fields.set(key.replace('-', 'v').replace(/\.0$/, ''), base + '-only')
}
for (const suffix of ['', '-SA', '-ND']) {
  for (const version of ['1.0', '2.0', '2.5', '3.0', '4.0']) ids.add('CC-BY-NC' + suffix + '-' + version)
}
for (const id of ids) fields.set(id.toLowerCase(), id)

export function policyOf(spdx) {
  if (identifier(spdx) !== spdx) return 'unknown'
  if (/^(?:AGPL-|SSPL-1\.0$|PolyForm-(?:Noncommercial|Strict)-|CC-BY-NC)/.test(spdx)) return 'forbidden'
  return ids.has(spdx) ? 'ok' : 'unknown'
}

/** 式は OR でも禁止の ID を優先し、なければ最初の既知の ID を使う。WITH の例外名は無視する。 */
export function spdxFromField(value) {
  if (value == null) return 'none'
  if (typeof value !== 'string') return unknown
  const field = value.trim()
  if (!field) return 'none'
  if (value.length > 256 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]|:\/\//.test(value) || hasTokenShape(value)) return unknown
  if (/^see license in\b/i.test(field)) return unknown
  const tokens = field.toLowerCase()
    .split(/([()]|(?<![^\s()])(?:or|and)(?![^\s()]))/)
    .map(t => t.trim()).filter(Boolean)
  const idOf = token => fields.get(token.split(/\s+with\s+/, 1)[0]) ?? unknown
  // 括弧などが壊れた式でも禁止の ID を見逃さないよう、構文より先に探す。
  const forbidden = tokens.map(idOf).find(id => policyOf(id) === 'forbidden')
  if (forbidden) return forbidden
  let index = 0
  let invalid = false

  function operand() {
    const token = tokens[index++]
    if (token === '(') {
      const id = expression()
      if (tokens[index++] !== ')') invalid = true
      return id
    }
    if (!token || token === ')' || token === 'and' || token === 'or') {
      invalid = true
      return unknown
    }
    return idOf(token)
  }

  function conjunction() {
    let id = operand()
    while (tokens[index] === 'and') {
      index++
      if (operand() === unknown) id = unknown
    }
    return id
  }

  function expression() {
    let id = conjunction()
    while (tokens[index] === 'or') {
      index++
      const right = conjunction()
      if (id === unknown) id = right
    }
    return id
  }

  const result = expression()
  return invalid || index !== tokens.length ? unknown : result
}

/** 式に含まれる既知の ID をすべて返す。OR で選べる複数のライセンスを、衝突と数えないために使う。 */
export function spdxAlternatives(value) {
  if (typeof value !== 'string' || value.length > 256 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]|:\/\//.test(value)) return []
  const found = new Set()
  for (const token of value.toLowerCase().split(/[()]|(?<![^\s()])(?:or|and)(?![^\s()])/)) {
    const id = fields.get(token.trim().split(/\s+with\s+/, 1)[0])
    if (id) found.add(id)
  }
  return [...found]
}

const headingLimit = 20
const headings = new Map([
  ['polyform noncommercial license', { '1.0.0': 'PolyForm-Noncommercial-1.0.0' }],
  ['polyform strict license', { '1.0.0': 'PolyForm-Strict-1.0.0' }],
  ['mozilla public license', { '2.0': 'MPL-2.0' }],
  ['apache license', { '2.0': 'Apache-2.0' }],
  ['server side public license', { '': 'SSPL-1.0', '1.0': 'SSPL-1.0' }],
  ['gnu affero general public license', { '': 'AGPL-3.0-only', '3.0': 'AGPL-3.0-only' }],
  ['gnu library general public license', { '2.0': 'LGPL-2.0-only' }],
  ['gnu lesser general public license', { '2.1': 'LGPL-2.1-only', '3.0': 'LGPL-3.0-only' }],
  ['gnu general public license', { '2.0': 'GPL-2.0-only', '3.0': 'GPL-3.0-only' }],
])

function undecorated(line) {
  // 長い飾りを末尾の正規表現で何度も走査しない。
  let start = 0
  let end = line.length
  const decoration = /[ #*=_~-]/
  while (start < end && decoration.test(line[start])) start++
  while (end > start && decoration.test(line[end - 1])) end--
  return line.slice(start, end)
}

const versionLine = /^(?:version |v)?(\d+(?:\.\d+){0,2})(?:, (?:\d{1,2} )?[a-z]+ \d{4})?$/

const ccTitle = /^(?:creative commons )?attribution-noncommercial(?:-(sharealike|noderivatives|noderivs))?(?: ([1-4]\.0|2\.5))?(?: international| unported| generic)?(?: public)?(?: license)?(?: \(cc[ -]by-nc(?:-sa|-nd)?(?:[ -]\d\.\d)?\))?$/

function ccId(variant, version = '4.0') {
  const suffix = variant === 'sharealike' ? '-SA' : variant ? '-ND' : ''
  return 'CC-BY-NC' + suffix + '-' + version
}

function headingOf(text) {
  const lines = text.toLowerCase().split(/\r\n?|\n/).map(line => line.trim().replace(/\s+/g, ' '))
  let count = 0
  for (const [i, line] of lines.entries()) {
    if (!line) continue
    if (++count > headingLimit) break
    // 段落の途中で折り返した言及を題名と数えない。
    const previous = undecorated(lines[i - 1] ?? '')
    if (previous && !/^(?:copyright\b|©|\(c\))/.test(previous)) continue
    const plain = undecorated(line)
    const cc = ccTitle.exec(plain)
    if (cc) return ccId(cc[1], cc[2])
    const title = plain.replace(/^the /, '')
    for (const [name, versions] of headings) {
      if (!title.startsWith(name)) continue
      const suffix = title.slice(name.length)
      let version
      if (suffix) {
        if (!/^,? /.test(suffix)) continue
        version = versionLine.exec(suffix.replace(/^,? /, ''))?.[1]
        if (!version) continue
      } else {
        let next = i + 1
        // Markdown の下線の行も飛ばす。
        while (next < lines.length && !undecorated(lines[next])) next++
        version = versionLine.exec(undecorated(lines[next] ?? ''))?.[1] ?? ''
      }
      // 本文が別のライセンスを引用するため、最初の題名で決める。
      if (version && !version.includes('.')) version += '.0'
      return versions[version] ?? unknown
    }
  }
}

const mitGrant = 'permission is hereby granted, free of charge, to any person obtaining a copy'
const mitCondition = 'shall be included in all copies or substantial portions'
const MIT_PREFIX_LIMIT = 300

/** 題名と著作権の行だけを挟んで MIT の許諾文と条件が揃うか。位置で決め、後ろの引用では決めない。 */
function startsWithMit(body) {
  const start = body.indexOf(mitGrant)
  if (start < 0 || start > MIT_PREFIX_LIMIT) return false
  // 先頭に別のライセンスの題名があるなら、MIT の全文は後ろの引用なので決めない。
  if (/licen[sc]e|public|agreement/.test(body.slice(0, start).replaceAll(/\b(?:the )?mit licen[sc]e\b/g, ''))) return false
  return body.indexOf(mitCondition, start) > start
}

/** ライセンスの本文から固定の目印だけで SPDX を決め、本文は返さない。 */
export function spdxFromText(text) {
  if (typeof text !== 'string') return unknown
  const head = text.slice(0, LICENSE_TEXT_LIMIT)
  const line = /^[ \t]*SPDX-License-Identifier:(.*)$/im.exec(head)
  if (line) {
    const id = spdxFromField(line[1])
    if (id !== unknown && id !== 'none') return id
  }
  const body = head.toLowerCase().replace(/\s+/g, ' ')
  // MIT の全文で始まる本文は、後ろに第三者の注意書きの題名が続いても MIT とする。
  if (startsWithMit(body)) return 'MIT'
  const heading = headingOf(head)
  if (heading) return heading
  if (body.includes('redistribution and use in source and binary forms')) {
    return /neither the name|endorse or promote/.test(body) ? 'BSD-3-Clause' : 'BSD-2-Clause'
  }
  // ISC は著作権表示を残す条件が付く。付かない同じ文は 0BSD。
  const grant = /permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted/.exec(body)
  if (grant) {
    const rest = body.slice(grant.index + grant[0].length, grant.index + grant[0].length + 120)
    return /^,? provided that the above copyright notice and this permission notice appear in all copies/.test(rest) ? 'ISC' : '0BSD'
  }
  if (body.includes('permission is hereby granted, free of charge, to any person obtaining a copy')
    && body.includes('shall be included in all copies or substantial portions')) return 'MIT'
  const cc = /\blicensed under (?:(?:a|the) )?(?:creative commons )?attribution-noncommercial(?:-(sharealike|noderivatives|noderivs))? ([1-4]\.0|2\.5)\b(?!\.\d)/.exec(body)
  if (cc) return ccId(cc[1], cc[2])
  const poly = /\blicensed under (?:(?:a|the) )?polyform (noncommercial|strict) license 1\.0\.0\b(?!\.\d)/.exec(body)
  if (poly) return poly[1] === 'strict' ? 'PolyForm-Strict-1.0.0' : 'PolyForm-Noncommercial-1.0.0'
  // 題名が無くコピーレフトの名前もある文は、言及だけでは MPL や Apache に決めない。
  if (!/gnu (?:affero |lesser |library )?general public license|server side public license/.test(body)) {
    if (body.includes('mozilla public license') && body.includes('2.0')) return 'MPL-2.0'
    if (body.includes('apache license') && body.includes('version 2.0')) return 'Apache-2.0'
  }
  return unknown
}

const names = [
  'license', 'licence', 'copying', 'unlicense', 'copyright',
  'license-mit', 'license-apache', 'license-bsd', 'license-isc', 'licence-mit', 'licence-apache',
].flatMap(base => [base, base + '.md', base + '.txt'])

const entryLimit = 20_000

/** 子ディレクトリの別の部品と混同しないよう、直下だけを探す。 */
function scanLicense(root, { rel, isNoRead, io = fs, entries = entryLimit } = {}) {
  const namesRead = []
  const limit = Number.isInteger(entries) ? Math.min(entries, entryLimit) : entryLimit
  let incomplete = false
  try {
    const dir = io.opendirSync(root)
    try {
      for (;;) {
        const entry = dir.readSync()
        if (!entry) break
        // 上限と同数なら打ち切りにしない。
        if (namesRead.length >= limit) {
          incomplete = true
          break
        }
        namesRead.push(entry.name)
      }
    } finally {
      dir.closeSync()
    }
  } catch {
    return { path: null, incomplete }
  }
  namesRead.sort()
  for (const expected of names) {
    for (const name of namesRead) {
      if (name.toLowerCase() !== expected || isNoRead?.(rel ? rel + '/' + name : name)) continue
      const path = join(root, name)
      try {
        if (io.lstatSync(path).isFile()) return { path, incomplete }
      } catch {
        // 列挙後に消えた候補は飛ばす。
      }
    }
  }
  return { path: null, incomplete }
}

export function findLicenseFile(root, options) {
  return scanLicense(root, options).path
}

/** 探索後の差し替えに備え、開いたファイルも点検する。 */
export function licenseFromFile(path, { max = LICENSE_TEXT_LIMIT, io = fs } = {}) {
  try {
    const before = io.lstatSync(path)
    if (!before.isFile()) return unknown
    const fd = io.openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = io.fstatSync(fd)
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return unknown
      const buffer = Buffer.alloc(Math.min(max, LICENSE_TEXT_LIMIT))
      let length = 0
      while (length < buffer.length) {
        const n = io.readSync(fd, buffer, length, buffer.length - length)
        if (!n) break
        length += n
      }
      return spdxFromText(buffer.toString('utf8', 0, length))
    } finally {
      io.closeSync(fd)
    }
  } catch {
    return unknown
  }
}

export function licenseOfRoot(root, options) {
  const { path, incomplete } = scanLicense(root, options)
  const result = path ? { file: 'yes', spdx: licenseFromFile(path, { io: options?.io }) } : { file: 'no', spdx: 'none' }
  return incomplete ? { ...result, incomplete: true } : result
}
