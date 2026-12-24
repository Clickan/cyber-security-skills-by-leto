#!/usr/bin/env node
import { constants, lstatSync, openSync, fstatSync, readFileSync, closeSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { inflateRawSync } from 'node:zlib'

process.stdout.on('error', () => {})

const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_ENTRY_BYTES = 32 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_ROWS = 2000
const DEFAULT_LIMIT = 50
const MAX_SHEETS = 20
const MAX_OUTPUT_CHARS = 8 * 1024 * 1024
const MAX_NODES_PER_PART = 1_000_000
const MAX_NODES_TOTAL = 4_000_000
const MAX_DEPTH = 256
const failures = new WeakMap()
function fail(label) {
  const error = new Error()
  failures.set(error, label)
  throw error
}
function assertFile(stat) {
  if (!stat.isFile()) fail('not-a-file')
  if (stat.size > MAX_FILE_BYTES) fail('too-large')
}
function readSource(path) {
  let stat
  try { stat = lstatSync(path) } catch (error) {
    if (error.code === 'ENOENT') fail('not-found')
    throw error
  }
  if (stat.isSymbolicLink()) fail('symlink')
  assertFile(stat)
  let fd
  try {
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) } catch (error) {
      if (error.code === 'ELOOP') fail('symlink')
      if (error.code === 'ENOENT') fail('not-found')
      throw error
    }
    assertFile(fstatSync(fd))
    const input = readFileSync(fd)
    if (input.length > MAX_FILE_BYTES) fail('too-large')
    return input
  } finally { if (fd !== undefined) closeSync(fd) }
}
function crc32(data) {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function safeName(name) {
  if (name.includes('\\') || name.startsWith('/') || name.split('/').includes('..') || /^[A-Za-z]:/.test(name) || name.includes('\u0000')) fail('invalid-entry')
}
function unzip(input) {
  const bounds = (offset, size, limit = input.length) => {
    if (offset < 0 || offset + size > limit) fail('invalid-zip')
  }
  let end = -1
  for (let position = input.length - 22; position >= Math.max(0, input.length - 65557); position--) {
    if (input.readUInt32LE(position) === 0x06054b50 && position + 22 + input.readUInt16LE(position + 20) === input.length) {
      end = position
      break
    }
  }
  if (end < 0) fail('invalid-zip')
  if (input.readUInt16LE(end + 4) || input.readUInt16LE(end + 6)) fail('invalid-zip')
  const count = input.readUInt16LE(end + 10), directory = input.readUInt32LE(end + 16)
  if (count !== input.readUInt16LE(end + 8) || directory + input.readUInt32LE(end + 12) !== end) fail('invalid-zip')
  const entries = new Map(), ranges = []
  let position = directory, declaredTotal = 0, actualTotal = 0
  for (let index = 0; index < count; index++) {
    bounds(position, 46, end)
    if (input.readUInt32LE(position) !== 0x02014b50 || input.readUInt16LE(position + 34)) fail('invalid-zip')
    const flags = input.readUInt16LE(position + 8), method = input.readUInt16LE(position + 10)
    const crc = input.readUInt32LE(position + 16), size = input.readUInt32LE(position + 20), expanded = input.readUInt32LE(position + 24)
    const nameSize = input.readUInt16LE(position + 28), extra = input.readUInt16LE(position + 30), comment = input.readUInt16LE(position + 32)
    const local = input.readUInt32LE(position + 42), next = position + 46 + nameSize + extra + comment
    bounds(position, next - position, end)
    if (flags & 1 || ![0, 8].includes(method)) fail('invalid-zip')
    if (expanded > MAX_ENTRY_BYTES || (declaredTotal += expanded) > MAX_TOTAL_BYTES) fail('too-large')
    const filename = input.subarray(position + 46, position + 46 + nameSize), name = filename.toString('utf8')
    safeName(name)
    if (entries.has(name)) fail('invalid-zip')
    bounds(local, 30, directory)
    if (input.readUInt32LE(local) !== 0x04034b50) fail('invalid-zip')
    const localFlags = input.readUInt16LE(local + 6), localMethod = input.readUInt16LE(local + 8)
    if (localFlags & 1 || ![0, 8].includes(localMethod)) fail('invalid-zip')
    if (localFlags !== flags || localMethod !== method) fail('invalid-zip')
    const localNameSize = input.readUInt16LE(local + 26)
    const dataOffset = local + 30 + localNameSize + input.readUInt16LE(local + 28)
    bounds(local, dataOffset + size - local, directory)
    const localName = input.subarray(local + 30, local + 30 + localNameSize)
    safeName(localName.toString('utf8'))
    if (!filename.equals(localName)) fail('invalid-zip')
    if (!(flags & 8) && (input.readUInt32LE(local + 14) !== crc || input.readUInt32LE(local + 18) !== size || input.readUInt32LE(local + 22) !== expanded)) fail('invalid-zip')
    let localEnd = dataOffset + size
    if (flags & 8) {
      bounds(localEnd, 12, directory)
      const descriptor = localEnd + (input.readUInt32LE(localEnd) === 0x08074b50 ? 4 : 0)
      bounds(descriptor, 12, directory)
      if (input.readUInt32LE(descriptor) !== crc || input.readUInt32LE(descriptor + 4) !== size || input.readUInt32LE(descriptor + 8) !== expanded) fail('invalid-zip')
      localEnd = descriptor + 12
    }
    ranges.push([local, localEnd])
    const compressed = input.subarray(dataOffset, dataOffset + size)
    let data
    try { data = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES }) } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') fail('too-large')
      if (error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR') fail('invalid-zip')
      throw error
    }
    if (data.length > MAX_ENTRY_BYTES || (actualTotal += data.length) > MAX_TOTAL_BYTES) fail('too-large')
    if (data.length !== expanded || crc32(data) !== crc) fail('invalid-zip')
    entries.set(name, data)
    position = next
  }
  if (position !== end) fail('invalid-zip')
  ranges.sort((a, b) => a[0] - b[0])
  for (let index = 1; index < ranges.length; index++) {
    if (ranges[index][0] < ranges[index - 1][1]) fail('invalid-zip')
  }
  return entries
}
function decode(text) {
  return text.replace(/&([^;]*);|&/g, (match, entity) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (Object.hasOwn(named, entity)) return named[entity]
    if (!/^(?:#\d+|#x[0-9a-f]+)$/i.test(entity ?? '')) fail('invalid-xlsx')
    const value = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    if (!(value === 9 || value === 10 || value === 13 || (value >= 32 && value <= 0xd7ff) || (value >= 0xe000 && value <= 0xfffd) || (value >= 0x10000 && value <= 0x10ffff))) fail('invalid-xlsx')
    return String.fromCodePoint(value)
  }).replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}
function xml(text, state) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) fail('invalid-xlsx')
  const root = { children: [] }, stack = [root]
  let nodes = 0
  const reserveNode = () => {
    if (nodes >= MAX_NODES_PER_PART || state.nodes >= MAX_NODES_TOTAL) fail('too-large')
    nodes++
    state.nodes++
  }
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?(?:[^<>"']|"[^"]*"|'[^']*')+>|[^<]+/gy
  let offset = 0
  while (offset < text.length) {
    tokens.lastIndex = offset
    const match = tokens.exec(text)
    if (!match) fail('invalid-xlsx')
    const token = match[0], parent = stack.at(-1)
    offset = tokens.lastIndex
    if (token.startsWith('<!--')) {
      if (token.slice(4, -3).includes('--')) fail('invalid-xlsx')
      continue
    }
    if (token.startsWith('<?')) continue
    if (token.startsWith('<![CDATA[')) {
      if (stack.length === 1) fail('invalid-xlsx')
      reserveNode()
      parent.children.push({ text: token.slice(9, -3).replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))) })
    } else if (token.startsWith('</')) {
      if (stack.length < 2 || !/^<\/[A-Za-z_][\w:.-]*\s*>$/.test(token) || token.slice(2, -1).trim() !== parent.tag) fail('invalid-xlsx')
      stack.pop()
    } else if (token.startsWith('<')) {
      // The synthetic root is not an XML element; stack.length is the new element's depth.
      if (stack.length > MAX_DEPTH) fail('too-large')
      reserveNode()
      const tag = /^<([A-Za-z_][\w:.-]*)/.exec(token)?.[1]
      if (!tag) fail('invalid-xlsx')
      const attrs = Object.create(null), ending = token.endsWith('/>') ? 2 : 1
      let remainder = token.slice(tag.length + 1, -ending)
      while (remainder.length) {
        if (/^\s+$/.test(remainder)) break
        const attr = /^\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(remainder)
        if (!attr || Object.hasOwn(attrs, attr[1])) fail('invalid-xlsx')
        attrs[attr[1]] = decode(attr[2] ?? attr[3])
        remainder = remainder.slice(attr[0].length)
      }
      const node = { tag, name: tag.split(':').at(-1), attrs, children: [] }
      parent.children.push(node)
      if (ending === 1) stack.push(node)
    } else {
      if (token.includes(']]>') || (stack.length === 1 && !/^[\s\uFEFF]*$/.test(token))) fail('invalid-xlsx')
      reserveNode()
      parent.children.push({ text: decode(token) })
    }
  }
  const elements = root.children.filter(node => node.tag)
  if (stack.length !== 1 || elements.length !== 1) fail('invalid-xlsx')
  return elements[0]
}
const children = (node, name) => node?.children.filter(item => item.name === name) ?? []
const child = (node, name) => children(node, name)[0]
const content = node => node?.children.map(item => item.text ?? content(item)).join('') ?? ''
const richText = node => node?.children.map(item => item.name === 't' ? content(item) : item.name === 'r' ? richText(item) : '').join('') ?? ''
function sheetPath(target) {
  if (typeof target !== 'string') fail('invalid-xlsx')
  if (target.includes('\\') || target.includes('\u0000') || /^[A-Za-z]:/.test(target)) fail('invalid-entry')
  const parts = (target.startsWith('/') ? target.slice(1) : 'xl/' + target).split('/'), normalized = []
  for (const part of parts) {
    if (part === '..') {
      if (!normalized.length) fail('invalid-entry')
      normalized.pop()
    } else if (part && part !== '.') normalized.push(part)
  }
  const path = normalized.join('/')
  safeName(path)
  if (!path.startsWith('xl/worksheets/')) fail('invalid-entry')
  return path
}
function dateFormats(styles) {
  const formats = new Map(children(child(styles, 'numFmts'), 'numFmt').map(node => [Number(node.attrs.numFmtId), node.attrs.formatCode]))
  return children(child(styles, 'cellXfs'), 'xf').map(node => {
    const id = Number(node.attrs.numFmtId)
    return (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)
      || /[ymd]/i.test((formats.get(id) ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''))
  })
}
function dateString(serial, date1904) {
  const value = Number(serial)
  if (!Number.isFinite(value)) fail('invalid-xlsx')
  const days = Math.floor(value) - (!date1904 && value >= 60 ? 1 : 0)
  const date = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31) + days * 86400000)
  if (!Number.isFinite(date.getTime())) fail('invalid-xlsx')
  return date.toISOString().slice(0, 10)
}
// Only strings containing JSON escapes need the conservative sixfold budget.
const ESCAPED = /[\u0000-\u001f"\\\ud800-\udfff]/
const outputCost = value => (ESCAPED.test(value) ? value.length * 6 : value.length) + 3
function reserveOutput(state, chars) {
  if (chars > MAX_OUTPUT_CHARS - state.outputChars) fail('too-large')
  state.outputChars += chars
}
function readRows(document, strings, state, sheet, limit) {
  const data = child(document, 'sheetData'), rows = []
  if (document.name !== 'worksheet' || !data) fail('invalid-xlsx')
  let previous = 0
  for (const row of children(data, 'row')) {
    if (row.attrs.r !== undefined && !/^[1-9]\d*$/.test(row.attrs.r)) fail('invalid-xlsx')
    const number = row.attrs.r === undefined ? previous + 1 : Number(row.attrs.r)
    if (!Number.isInteger(number) || number <= previous || number > 1048576) fail('invalid-xlsx')
    previous = number
    const values = []
    let nextColumn = 0
    for (const cell of children(row, 'c')) {
      let column = nextColumn
      if (cell.attrs.r !== undefined) {
        const reference = /^([A-Z]+)([1-9]\d*)$/.exec(cell.attrs.r)
        if (!reference || Number(reference[2]) !== number || Number(reference[2]) > 1048576) fail('invalid-xlsx')
        column = 0
        for (const letter of reference[1]) {
          column = column * 26 + letter.charCodeAt(0) - 64
          if (column > 16384) fail('invalid-xlsx')
        }
        column--
      }
      if (column < nextColumn || column >= 16384) fail('invalid-xlsx')
      nextColumn = column + 1
      const cached = child(cell, 'v')
      let value = content(cached)
      if (child(cell, 'f') && !cached) value = ''
      else if (cell.attrs.t === 's') {
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) >= strings.length) fail('invalid-xlsx')
        value = strings[Number(value)]
      } else if (cell.attrs.t === 'inlineStr') value = richText(child(cell, 'is'))
      else if (cell.attrs.t === 'e') value = ''
      else if ((!cell.attrs.t || cell.attrs.t === 'n') && state.dates[Number(cell.attrs.s ?? 0)] && value !== '') value = dateString(value, state.date1904)
      if (number <= limit) {
        while (values.length < column) {
          reserveOutput(state, 3)
          values.push('')
        }
        reserveOutput(state, outputCost(value))
        values.push(value)
      }
    }
    while (rows.length < Math.min(number - 1, limit)) {
      reserveOutput(state, 3)
      rows.push([])
    }
    if (number > limit) {
      if (!sheet.truncatedRows) reserveOutput(state, 21)
      sheet.truncatedRows = true
    } else {
      while (values.at(-1) === '') values.pop()
      reserveOutput(state, 3)
      rows.push(values)
    }
  }
  return rows
}
function readWorkbook(input, limit, requestedNames) {
  const entries = unzip(input)
  // Reserve the top-level JSON structure, newline and optional missing/truncatedSheets keys.
  const state = { nodes: 0, outputChars: 80 }
  const read = name => {
    if (!entries.has(name)) fail('invalid-xlsx')
    return xml(entries.get(name).toString('utf8'), state)
  }
  const workbook = read('xl/workbook.xml'), relations = read('xl/_rels/workbook.xml.rels')
  if (workbook.name !== 'workbook' || relations.name !== 'Relationships') fail('invalid-xlsx')
  state.dates = entries.has('xl/styles.xml') ? dateFormats(read('xl/styles.xml')) : []
  state.date1904 = ['1', 'true'].includes(child(workbook, 'workbookPr')?.attrs.date1904)
  const stringsPart = entries.has('xl/sharedStrings.xml') ? read('xl/sharedStrings.xml') : undefined
  if (stringsPart && stringsPart.name !== 'sst') fail('invalid-xlsx')
  const strings = children(stringsPart, 'si').map(richText), relationships = new Map()
  for (const relation of children(relations, 'Relationship')) {
    if (relation.attrs.TargetMode === 'External') fail('invalid-xlsx')
    if (!relation.attrs.Id || relationships.has(relation.attrs.Id)) fail('invalid-xlsx')
    relationships.set(relation.attrs.Id, relation)
  }
  const result = { ok: true, sheets: [] }, names = new Set(), paths = new Set(), sheets = []
  for (const sheet of children(child(workbook, 'sheets'), 'sheet')) {
    const name = sheet.attrs.name, relation = relationships.get(sheet.attrs['r:id'])
    if (!name || names.has(name) || !relation) fail('invalid-xlsx')
    names.add(name)
    const path = sheetPath(relation.attrs.Target)
    if (paths.has(path) || !entries.has(path)) fail('invalid-xlsx')
    paths.add(path)
    sheets.push({ name, path })
  }
  if (!names.size) fail('invalid-xlsx')
  const missing = []
  for (const name of requestedNames) {
    if (!names.has(name)) {
      reserveOutput(state, outputCost(name))
      missing.push(name)
    }
  }
  if (missing.length) result.missing = missing
  for (const { name, path } of sheets) {
    if (requestedNames.size && !requestedNames.has(name)) continue
    if (result.sheets.length === MAX_SHEETS) {
      result.truncatedSheets = true
      break
    }
    reserveOutput(state, outputCost(name) + 27)
    const output = { name, rows: [] }
    output.rows = readRows(read(path), strings, state, output, limit)
    result.sheets.push(output)
  }
  return result
}

let result
try {
  const [path, ...args] = process.argv.slice(2)
  if (!path) fail('missing-arg')
  let limit = DEFAULT_LIMIT, hasLimit = false
  const requestedNames = new Set()
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]
    if (argument === '--limit') {
      const value = args[++index]
      if (hasLimit || !/^[1-9]\d*$/.test(value ?? '') || Number(value) > MAX_ROWS) fail('missing-arg')
      limit = Number(value)
      hasLimit = true
    } else {
      if (argument.startsWith('--')) fail('missing-arg')
      requestedNames.add(argument)
    }
  }
  if (!isAbsolute(path)) fail('not-absolute')
  result = readWorkbook(readSource(path), limit, requestedNames)
} catch (error) {
  result = { ok: false, error: failures.get(error) ?? 'unsupported' }
}
try {
  process.stdout.write(JSON.stringify(result) + '\n')
} catch {
  try { process.stdout.write('{"ok":false,"error":"too-large"}\n') } catch {}
}
