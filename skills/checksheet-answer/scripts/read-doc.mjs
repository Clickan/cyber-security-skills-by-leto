#!/usr/bin/env node
// Reads only the body text of a .docx (paragraphs and table cells in word/document.xml).
// Keep the same ZIP and XML readers and limits as read-ledger.mjs in this directory.
// Each skill keeps its own copy so it can run independently.
import { constants, lstatSync, openSync, fstatSync, readFileSync, closeSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { inflateRawSync } from 'node:zlib'

process.stdout.on('error', () => {})

const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_ENTRY_BYTES = 32 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_NODES_PER_PART = 1_000_000
const MAX_NODES_TOTAL = 4_000_000
const MAX_DEPTH = 256
// The output enters the agent's context, so keep it far below the ledger reader's 8M chars.
const MAX_PARAGRAPHS = 2000
const MAX_OUTPUT_CHARS = 200_000
const DOCUMENT_PART = 'word/document.xml'
const DOCUMENT_RELS = 'word/_rels/document.xml.rels'
// Ordinary hyperlinks are External relationships in almost every Word file; this script
// never dereferences a relationship, so only other External targets (remote templates,
// linked objects and images) are rejected.
const HYPERLINK_TYPE = /\/relationships\/hyperlink$/
const TABLE_CELL_SEPARATOR = ' | '
// Embedded objects, drawings and alternate content are not body text; AlternateContent also
// repeats its text in Choice and Fallback. Property containers are skipped because tab-stop
// definitions in pPr share the local name `tab` with the tab character. `rt` is ruby text
// (furigana), which would otherwise be glued in front of the base text.
const SKIPPED = new Set([
  'drawing', 'pict', 'object', 'AlternateContent', 'delText', 'delInstrText', 'instrText', 'del', 'moveFrom', 'rt',
  'pPr', 'rPr', 'tblPr', 'tblPrEx', 'trPr', 'tcPr', 'sectPr',
])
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
  if (name.includes('\\') || name.startsWith('/') || name.split('/').includes('..') || /^[A-Za-z]:/.test(name) || name.includes('\u0000')) fail('invalid-docx')
}
function unzip(input) {
  const bounds = (offset, size, limit = input.length) => {
    if (offset < 0 || offset + size > limit) fail('invalid-docx')
  }
  let end = -1
  for (let position = input.length - 22; position >= Math.max(0, input.length - 65557); position--) {
    if (input.readUInt32LE(position) === 0x06054b50 && position + 22 + input.readUInt16LE(position + 20) === input.length) {
      end = position
      break
    }
  }
  if (end < 0) fail('invalid-docx')
  if (input.readUInt16LE(end + 4) || input.readUInt16LE(end + 6)) fail('invalid-docx')
  const count = input.readUInt16LE(end + 10), directory = input.readUInt32LE(end + 16)
  if (count !== input.readUInt16LE(end + 8) || directory + input.readUInt32LE(end + 12) !== end) fail('invalid-docx')
  const entries = new Map(), ranges = []
  let position = directory, declaredTotal = 0, actualTotal = 0
  for (let index = 0; index < count; index++) {
    bounds(position, 46, end)
    if (input.readUInt32LE(position) !== 0x02014b50 || input.readUInt16LE(position + 34)) fail('invalid-docx')
    const flags = input.readUInt16LE(position + 8), method = input.readUInt16LE(position + 10)
    const crc = input.readUInt32LE(position + 16), size = input.readUInt32LE(position + 20), expanded = input.readUInt32LE(position + 24)
    const nameSize = input.readUInt16LE(position + 28), extra = input.readUInt16LE(position + 30), comment = input.readUInt16LE(position + 32)
    const local = input.readUInt32LE(position + 42), next = position + 46 + nameSize + extra + comment
    bounds(position, next - position, end)
    if (flags & 1 || ![0, 8].includes(method)) fail('invalid-docx')
    if (expanded > MAX_ENTRY_BYTES || (declaredTotal += expanded) > MAX_TOTAL_BYTES) fail('too-large')
    const filename = input.subarray(position + 46, position + 46 + nameSize), name = filename.toString('utf8')
    safeName(name)
    if (entries.has(name)) fail('invalid-docx')
    bounds(local, 30, directory)
    if (input.readUInt32LE(local) !== 0x04034b50) fail('invalid-docx')
    const localFlags = input.readUInt16LE(local + 6), localMethod = input.readUInt16LE(local + 8)
    if (localFlags & 1 || ![0, 8].includes(localMethod)) fail('invalid-docx')
    if (localFlags !== flags || localMethod !== method) fail('invalid-docx')
    const localNameSize = input.readUInt16LE(local + 26)
    const dataOffset = local + 30 + localNameSize + input.readUInt16LE(local + 28)
    bounds(local, dataOffset + size - local, directory)
    const localName = input.subarray(local + 30, local + 30 + localNameSize)
    safeName(localName.toString('utf8'))
    if (!filename.equals(localName)) fail('invalid-docx')
    if (!(flags & 8) && (input.readUInt32LE(local + 14) !== crc || input.readUInt32LE(local + 18) !== size || input.readUInt32LE(local + 22) !== expanded)) fail('invalid-docx')
    let localEnd = dataOffset + size
    if (flags & 8) {
      bounds(localEnd, 12, directory)
      const descriptor = localEnd + (input.readUInt32LE(localEnd) === 0x08074b50 ? 4 : 0)
      bounds(descriptor, 12, directory)
      if (input.readUInt32LE(descriptor) !== crc || input.readUInt32LE(descriptor + 4) !== size || input.readUInt32LE(descriptor + 8) !== expanded) fail('invalid-docx')
      localEnd = descriptor + 12
    }
    ranges.push([local, localEnd])
    const compressed = input.subarray(dataOffset, dataOffset + size)
    let data
    try { data = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES }) } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') fail('too-large')
      if (error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR') fail('invalid-docx')
      throw error
    }
    if (data.length > MAX_ENTRY_BYTES || (actualTotal += data.length) > MAX_TOTAL_BYTES) fail('too-large')
    if (data.length !== expanded || crc32(data) !== crc) fail('invalid-docx')
    entries.set(name, data)
    position = next
  }
  if (position !== end) fail('invalid-docx')
  ranges.sort((a, b) => a[0] - b[0])
  for (let index = 1; index < ranges.length; index++) {
    if (ranges[index][0] < ranges[index - 1][1]) fail('invalid-docx')
  }
  return entries
}
// Unlike SpreadsheetML, WordprocessingML has no _xHHHH_ escape, so only XML entities are decoded.
function decode(text) {
  return text.replace(/&([^;]*);|&/g, (match, entity) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (Object.hasOwn(named, entity)) return named[entity]
    if (!/^(?:#\d+|#x[0-9a-f]+)$/i.test(entity ?? '')) fail('invalid-docx')
    const value = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    if (!(value === 9 || value === 10 || value === 13 || (value >= 32 && value <= 0xd7ff) || (value >= 0xe000 && value <= 0xfffd) || (value >= 0x10000 && value <= 0x10ffff))) fail('invalid-docx')
    return String.fromCodePoint(value)
  })
}
function xml(text, state) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) fail('invalid-docx')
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
    if (!match) fail('invalid-docx')
    const token = match[0], parent = stack.at(-1)
    offset = tokens.lastIndex
    if (token.startsWith('<!--')) {
      if (token.slice(4, -3).includes('--')) fail('invalid-docx')
      continue
    }
    if (token.startsWith('<?')) continue
    if (token.startsWith('<![CDATA[')) {
      if (stack.length === 1) fail('invalid-docx')
      reserveNode()
      parent.children.push({ text: token.slice(9, -3) })
    } else if (token.startsWith('</')) {
      if (stack.length < 2 || !/^<\/[A-Za-z_][\w:.-]*\s*>$/.test(token) || token.slice(2, -1).trim() !== parent.tag) fail('invalid-docx')
      stack.pop()
    } else if (token.startsWith('<')) {
      // The synthetic root is not an XML element; stack.length is the new element's depth.
      if (stack.length > MAX_DEPTH) fail('too-large')
      reserveNode()
      const tag = /^<([A-Za-z_][\w:.-]*)/.exec(token)?.[1]
      if (!tag) fail('invalid-docx')
      const attrs = Object.create(null), ending = token.endsWith('/>') ? 2 : 1
      let remainder = token.slice(tag.length + 1, -ending)
      while (remainder.length) {
        if (/^\s+$/.test(remainder)) break
        const attr = /^\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(remainder)
        if (!attr || Object.hasOwn(attrs, attr[1])) fail('invalid-docx')
        attrs[attr[1]] = decode(attr[2] ?? attr[3])
        remainder = remainder.slice(attr[0].length)
      }
      const node = { tag, name: tag.split(':').at(-1), attrs, children: [] }
      parent.children.push(node)
      if (ending === 1) stack.push(node)
    } else {
      if (token.includes(']]>') || (stack.length === 1 && !/^[\s\uFEFF]*$/.test(token))) fail('invalid-docx')
      reserveNode()
      parent.children.push({ text: decode(token) })
    }
  }
  const elements = root.children.filter(node => node.tag)
  if (stack.length !== 1 || elements.length !== 1) fail('invalid-docx')
  return elements[0]
}
const children = (node, name) => node?.children.filter(item => item.name === name) ?? []
const child = (node, name) => children(node, name)[0]
const content = node => node?.children.map(item => item.text ?? content(item)).join('') ?? ''
function checkRelationships(entries, state) {
  if (!entries.has(DOCUMENT_RELS)) return
  const relations = xml(entries.get(DOCUMENT_RELS).toString('utf8'), state)
  if (relations.name !== 'Relationships') fail('invalid-docx')
  for (const relation of children(relations, 'Relationship')) {
    if (relation.attrs.TargetMode === 'External' && !HYPERLINK_TYPE.test(relation.attrs.Type ?? '')) fail('invalid-docx')
  }
}
// Text of one paragraph. Nested paragraphs (text boxes) sit under skipped drawing nodes.
function paragraphText(node) {
  let text = ''
  for (const item of node.children) {
    if (item.text !== undefined) continue
    if (SKIPPED.has(item.name)) continue
    if (item.name === 't') text += content(item)
    else if (item.name === 'tab') text += '\t'
    else if (item.name === 'br' || item.name === 'cr') text += '\n'
    else text += paragraphText(item)
  }
  return text
}
// A table cell can hold several paragraphs and nested tables; flatten them into one line.
function cellText(cell) {
  const parts = []
  const walk = node => {
    for (const item of node.children) {
      if (item.text !== undefined || SKIPPED.has(item.name)) continue
      if (item.name === 'p') {
        const text = paragraphText(item).trim()
        if (text) parts.push(text)
      } else walk(item)
    }
  }
  walk(cell)
  return parts.join(' ')
}
// Cells of one row in document order. Content controls (sdt > sdtContent) and customXml
// can wrap a cell, so look through any non-skipped wrapper; a nested table's cells sit
// inside their own tc and are read by cellText instead.
function rowCells(node) {
  return node.children.flatMap(item => {
    if (item.text !== undefined || SKIPPED.has(item.name)) return []
    return item.name === 'tc' ? [item] : rowCells(item)
  })
}
function collect(body, result, state) {
  const push = text => {
    if (!text.trim()) return true
    const cost = JSON.stringify(text).length + 1
    if (result.paragraphs.length >= MAX_PARAGRAPHS || cost > MAX_OUTPUT_CHARS - state.outputChars) {
      result.truncated = true
      return false
    }
    state.outputChars += cost
    result.paragraphs.push(text)
    return true
  }
  const walk = node => {
    for (const item of node.children) {
      if (item.text !== undefined || SKIPPED.has(item.name)) continue
      if (item.name === 'p') {
        if (!push(paragraphText(item))) return false
      } else if (item.name === 'tr') {
        if (!push(rowCells(item).map(cellText).join(TABLE_CELL_SEPARATOR))) return false
      } else if (!walk(item)) return false
    }
    return true
  }
  walk(body)
}
function readDocument(input) {
  const entries = unzip(input)
  // Reserve the top-level JSON structure, newline and the optional truncated key.
  const state = { nodes: 0, outputChars: 64 }
  if (!entries.has(DOCUMENT_PART)) fail('invalid-docx')
  checkRelationships(entries, state)
  const document = xml(entries.get(DOCUMENT_PART).toString('utf8'), state)
  const body = child(document, 'body')
  if (document.name !== 'document' || !body) fail('invalid-docx')
  const result = { ok: true, paragraphs: [] }
  collect(body, result, state)
  return result
}

let result
try {
  const args = process.argv.slice(2)
  const [path] = args
  if (!path || args.length !== 1) fail('missing-arg')
  if (!isAbsolute(path)) fail('not-absolute')
  result = readDocument(readSource(path))
} catch (error) {
  result = { ok: false, error: failures.get(error) ?? 'unsupported' }
}
try {
  process.stdout.write(JSON.stringify(result) + '\n')
} catch {
  try { process.stdout.write('{"ok":false,"error":"too-large"}\n') } catch {}
}
