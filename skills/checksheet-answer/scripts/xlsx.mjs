import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { Buffer } from 'node:buffer'

const invalid = () => Object.assign(new Error('Invalid workbook'), { reason: 'invalid-xlsx' })
const MAX_BYTES = 64 * 1024 * 1024
function crc32(data) {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function unzip(input) {
  const entries = new Map(), records = new Map()
  let end = input.length - 22
  for (; end >= Math.max(0, input.length - 65557); end--) {
    if (input.readUInt32LE(end) === 0x06054b50 && end + 22 + input.readUInt16LE(end + 20) === input.length) break
  }
  if (end < 0 || input.readUInt16LE(end + 4) || input.readUInt16LE(end + 6)) throw invalid()
  const count = input.readUInt16LE(end + 10), directory = input.readUInt32LE(end + 16)
  if (count !== input.readUInt16LE(end + 8) || directory + input.readUInt32LE(end + 12) !== end) throw invalid()
  let position = directory, total = 0
  for (let index = 0; index < count; index++) {
    if (input.readUInt32LE(position) !== 0x02014b50) throw invalid()
    const flags = input.readUInt16LE(position + 8), method = input.readUInt16LE(position + 10)
    const size = input.readUInt32LE(position + 20), expanded = input.readUInt32LE(position + 24)
    const nameSize = input.readUInt16LE(position + 28), extra = input.readUInt16LE(position + 30), comment = input.readUInt16LE(position + 32)
    const localOffset = input.readUInt32LE(position + 42), next = position + 46 + nameSize + extra + comment
    if (next > end || flags & 1 || ![0, 8].includes(method) || expanded > MAX_BYTES || (total += expanded) > MAX_BYTES) throw invalid()
    const name = input.subarray(position + 46, position + 46 + nameSize).toString('utf8')
    if (entries.has(name) || name.includes('..') || name.startsWith('/')) throw invalid()
    if (input.readUInt32LE(localOffset) !== 0x04034b50) throw invalid()
    const dataOffset = localOffset + 30 + input.readUInt16LE(localOffset + 26) + input.readUInt16LE(localOffset + 28)
    if (dataOffset + size > directory) throw invalid()
    const compressed = input.subarray(dataOffset, dataOffset + size)
    const data = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_BYTES })
    if (data.length !== expanded || crc32(data) !== input.readUInt32LE(position + 16)) throw invalid()
    let localEnd = dataOffset + size
    if (flags & 8) localEnd += input.readUInt32LE(localEnd) === 0x08074b50 ? 16 : 12
    if (localEnd > directory) throw invalid()
    entries.set(name, data)
    records.set(name, { data, local: input.subarray(localOffset, localEnd), central: input.subarray(position, next) })
    position = next
  }
  if (position !== end) throw invalid()
  return { entries, records }
}
function zip(entries, records = new Map()) {
  const locals = [], directory = []
  let offset = 0
  for (const [name, data] of entries) {
    const original = records.get(name)
    let local, central
    if (original && data.equals(original.data)) {
      local = original.local; central = Buffer.from(original.central)
    } else {
      const filename = Buffer.from(name), compressed = deflateRawSync(data), crc = crc32(data)
      const header = Buffer.alloc(30)
      header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8)
      header.writeUInt32LE(crc, 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26)
      local = Buffer.concat([header, filename, compressed])
      central = Buffer.alloc(46 + filename.length)
      central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10)
      central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(filename.length, 28); filename.copy(central, 46)
    }
    central.writeUInt32LE(offset, 42); locals.push(local); directory.push(central); offset += local.length
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.size, 8); end.writeUInt16LE(entries.size, 10)
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}
function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) => {
    if (entity[0] === '#') return String.fromCodePoint(entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)))
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[entity]
  }).replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}
function escape(text) {
  return String(text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/_x[0-9a-f]{4}_/gi, value => '_x005f_' + value.slice(1))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;')
}
// Small, non-expanding XML parser. Offsets retain the exact XML of unchanged cells.
function xml(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw invalid()
  const root = { children: [] }, stack = [root]
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/?[^>]+>|[^<]+/g
  for (const match of text.matchAll(tokens)) {
    const token = match[0], parent = stack.at(-1)
    if (token.startsWith('<?') || token.startsWith('<!--')) continue
    if (token.startsWith('</')) {
      if (stack.length < 2 || token.slice(2, -1).trim() !== parent.tag) throw invalid()
      parent.end = match.index + token.length; stack.pop()
    } else if (token.startsWith('<')) {
      const tag = /^<([\w:.-]+)/.exec(token)?.[1]
      if (!tag) throw invalid()
      const attrs = {}
      for (const attr of token.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[attr[1]] = decode(attr[2] ?? attr[3])
      const node = { tag, name: tag.split(':').at(-1), attrs, children: [], start: match.index, openEnd: match.index + token.length, end: match.index + token.length }
      parent.children.push(node)
      if (!token.endsWith('/>')) stack.push(node)
    } else parent.children.push({ text: decode(token) })
  }
  if (stack.length !== 1 || root.children.filter(node => node.tag).length !== 1) throw invalid()
  return root.children.find(node => node.tag)
}
const children = (node, name) => node?.children.filter(child => child.name === name) ?? []
const child = (node, name) => children(node, name)[0]
const content = node => node?.children.map(item => item.text ?? content(item)).join('') ?? ''
function richText(node) { return node?.children.map(item => item.name === 't' ? content(item) : item.name === 'r' ? richText(item) : '').join('') ?? '' }
function columnNumber(reference) {
  const match = /^([A-Z]+)([1-9]\d*)$/.exec(reference ?? '')
  if (!match) throw invalid()
  const column = [...match[1]].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0)
  if (column > 16384 || Number(match[2]) > 1048576) throw invalid()
  return column - 1
}
function columnName(index) {
  let name = ''
  for (index++; index; index = Math.floor((index - 1) / 26)) name = String.fromCharCode(65 + (index - 1) % 26) + name
  return name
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
  if (!Number.isFinite(value)) throw invalid()
  const days = Math.floor(value) - (!date1904 && value >= 60 ? 1 : 0)
  const date = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31) + days * 86400000)
  if (!Number.isFinite(date.getTime())) throw invalid()
  return date.toISOString().slice(0, 10)
}
export function readWorkbook(input) {
  try {
    const { entries, records } = unzip(input)
    const read = name => { if (!entries.has(name)) throw invalid(); return xml(entries.get(name).toString('utf8')) }
    const workbook = read('xl/workbook.xml'), relations = read('xl/_rels/workbook.xml.rels')
    const strings = entries.has('xl/sharedStrings.xml') ? children(read('xl/sharedStrings.xml'), 'si').map(richText) : []
    const dates = entries.has('xl/styles.xml') ? dateFormats(read('xl/styles.xml')) : []
    const date1904 = ['1', 'true'].includes(child(workbook, 'workbookPr')?.attrs.date1904)
    const seen = new Set()
    const sheets = children(child(workbook, 'sheets'), 'sheet').map(sheet => {
      const relation = children(relations, 'Relationship').find(item => item.attrs.Id === sheet.attrs['r:id'])
      if (!relation || relation.attrs.TargetMode === 'External' || seen.has(sheet.attrs.name)) throw invalid()
      seen.add(sheet.attrs.name)
      const parts = (relation.attrs.Target.startsWith('/') ? relation.attrs.Target.slice(1) : 'xl/' + relation.attrs.Target).split('/')
      const normalized = []
      for (const part of parts) { if (part === '..') normalized.pop(); else if (part && part !== '.') normalized.push(part) }
      const path = normalized.join('/'), source = entries.get(path)?.toString('utf8'), document = read(path)
      const data = child(document, 'sheetData')
      if (!data) throw invalid()
      const rows = [], cells = []
      for (const row of children(data, 'row')) {
        const number = row.attrs.r === undefined ? rows.length + 1 : Number(row.attrs.r)
        if (!Number.isInteger(number) || number <= rows.length || number > 1048576) throw invalid()
        while (rows.length < number - 1) { rows.push([]); cells.push([]) }
        const values = [], metadata = []
        for (const cell of children(row, 'c')) {
          const column = cell.attrs.r ? columnNumber(cell.attrs.r) : values.length
          if (column < values.length || (cell.attrs.r && Number(cell.attrs.r.match(/\d+$/)[0]) !== number)) throw invalid()
          while (values.length < column) values.push('')
          let value = content(child(cell, 'v'))
          if (cell.attrs.t === 's') {
            if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) throw invalid()
            value = strings[Number(value)]
          } else if (cell.attrs.t === 'inlineStr') value = richText(child(cell, 'is'))
          else if (cell.attrs.t === 'e') value = ''
          else if ((!cell.attrs.t || cell.attrs.t === 'n') && dates[Number(cell.attrs.s ?? 0)] && value !== '') value = dateString(value, date1904)
          values.push(value)
          metadata[column] = { value, attrs: cell.attrs, raw: source.slice(cell.start, cell.end), formula: child(cell, 'f') ? content(child(cell, 'f')) : undefined }
        }
        rows.push(values); cells.push(metadata)
      }
      return { name: sheet.attrs.name, path, rows, cells, source, data }
    })
    if (!sheets.length) throw invalid()
    return { entries, records, sheets }
  } catch { throw invalid() }
}
function cellXml(value, reference, attrs = {}) {
  const attributes = { ...attrs, r: reference }; delete attributes.t
  const attributesXml = Object.entries(attributes).map(([key, item]) => ` ${key}="${escape(item)}"`).join('')
  return value === '' ? `<c${attributesXml}/>` : `<c${attributesXml} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
}
function sheetData(rows, cells = []) {
  return rows.map((row, r) => `<row r="${r + 1}">` + row.map((value, c) => {
    const previous = cells[r]?.[c], reference = columnName(c) + (r + 1)
    return previous && !previous.replace && previous.value === value && previous.attrs.r === reference ? previous.raw : cellXml(value, reference, previous?.attrs)
  }).join('') + '</row>').join('')
}
export function writeWorkbook(workbook) {
  const entries = new Map(workbook.entries)
  for (const sheet of workbook.sheets) {
    const { source, data } = sheet
    const opening = source.slice(data.start, data.openEnd)
    const replacement = opening.endsWith('/>') ? opening.slice(0, -2) + '>' : opening
    entries.set(sheet.path, Buffer.from(source.slice(0, data.start) + replacement + sheetData(sheet.rows, sheet.cells) + `</${data.tag}>` + source.slice(data.end)))
  }
  return zip(entries, workbook.records)
}
// Add parts without serializing existing sheets or changing the workbook's styles.
export function addWorkbookSheets(workbook, sheets) {
  const entries = new Map(workbook.entries)
  const source = name => {
    if (!entries.has(name)) throw invalid()
    return entries.get(name).toString('utf8')
  }
  const append = (text, node, additions) => text.slice(0, node.start) +
    (text.slice(node.start, node.openEnd).endsWith('/>')
      ? text.slice(node.start, node.openEnd - 2) + '>' + additions + `</${node.tag}>`
      : text.slice(node.start, node.end - node.tag.length - 3) + additions + `</${node.tag}>`) + text.slice(node.end)
  let bookXml = source('xl/workbook.xml'), relsXml = source('xl/_rels/workbook.xml.rels'), typesXml = source('[Content_Types].xml')
  const book = xml(bookXml), rels = xml(relsXml), types = xml(typesXml), list = child(book, 'sheets')
  if (!list || rels.name !== 'Relationships' || types.name !== 'Types') throw invalid()
  const sheetIds = new Set(children(list, 'sheet').map(node => node.attrs.sheetId))
  const relationIds = new Set(children(rels, 'Relationship').map(node => node.attrs.Id))
  const partNames = new Set(children(types, 'Override').map(node => node.attrs.PartName))
  const names = new Set(workbook.sheets.map(sheet => sheet.name))
  const styles = entries.has('xl/styles.xml') ? xml(source('xl/styles.xml')) : undefined
  const fonts = children(child(styles, 'fonts'), 'font')
  const formats = children(child(styles, 'cellXfs'), 'xf')
  const textStyle = formats.findIndex(node => node.attrs.numFmtId === '49' && !child(fonts[Number(node.attrs.fontId ?? 0)], 'b'))
  const headerStyle = formats.findIndex(node => node.attrs.numFmtId === '49' && child(fonts[Number(node.attrs.fontId ?? 0)], 'b'))
  const generated = readWorkbook(createWorkbook(sheets))
  const newSheets = [], newRelations = [], newTypes = []
  for (const [index, sheet] of sheets.entries()) {
    if (names.has(sheet.name)) throw invalid()
    names.add(sheet.name)
    let sheetId = 1, relationId = 1, part = 1
    while (sheetIds.has(String(sheetId))) sheetId++
    while (relationIds.has('rId' + relationId)) relationId++
    while (entries.has(`xl/worksheets/sheet${part}.xml`) || partNames.has(`/xl/worksheets/sheet${part}.xml`)) part++
    const path = `xl/worksheets/sheet${part}.xml`, id = 'rId' + relationId
    sheetIds.add(String(sheetId)); relationIds.add(id); partNames.add('/' + path)
    // Reuse the same widths and frozen pane as new workbooks, but resolve style IDs
    // against this workbook rather than assuming that 0 and 1 mean text and bold.
    const template = generated.sheets[index]
    const cells = sheet.rows.map((row, r) => row.map(() => ({ attrs: {
      ...((r === 0 ? headerStyle : textStyle) >= 0 ? { s: String(r === 0 ? headerStyle : textStyle) } : {}),
    } })))
    let data = sheetData(sheet.rows, cells)
    // Custom workbooks may lack a bold text style. Inline rich text keeps headers
    // bold and values textual without modifying their shared style table.
    if (headerStyle < 0) data = data.replace(/<row r="1">[\s\S]*?<\/row>/, row => row.replace(/<is><t ([\s\S]*?)<\/t><\/is>/g, '<is><r><rPr><b/></rPr><t $1</t></r></is>'))
    entries.set(path, Buffer.from(template.source.slice(0, template.data.openEnd) + data + `</${template.data.tag}>` + template.source.slice(template.data.end)))
    const prefix = list.tag.includes(':') ? list.tag.split(':')[0] + ':' : ''
    newSheets.push(`<${prefix}sheet name="${escape(sheet.name)}" sheetId="${sheetId}" r:id="${id}"/>`)
    const relPrefix = rels.tag.includes(':') ? rels.tag.split(':')[0] + ':' : ''
    newRelations.push(`<${relPrefix}Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${path.slice(3)}"/>`)
    const typePrefix = types.tag.includes(':') ? types.tag.split(':')[0] + ':' : ''
    newTypes.push(`<${typePrefix}Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
  }
  bookXml = append(bookXml, list, newSheets.join(''))
  relsXml = append(relsXml, rels, newRelations.join(''))
  typesXml = append(typesXml, types, newTypes.join(''))
  entries.set('xl/workbook.xml', Buffer.from(bookXml))
  entries.set('xl/_rels/workbook.xml.rels', Buffer.from(relsXml))
  entries.set('[Content_Types].xml', Buffer.from(typesXml))
  return zip(entries, workbook.records)
}
export function createWorkbook(sheets) {
  const entries = new Map(), put = (name, text) => entries.set(name, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + text))
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  put('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>')
  put('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
  put('xl/workbook.xml', `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>` + sheets.map((sheet, i) => `<sheet name="${escape(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>')
  put('xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + `<Relationship Id="styles" Type="${rel}/styles" Target="styles.xml"/></Relationships>`)
  put('xl/styles.xml', `<styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/></styleSheet>`)
  sheets.forEach((sheet, index) => {
    const cells = sheet.rows.map((row, r) => row.map(() => ({ attrs: { s: r === 0 ? '1' : '0' } })))
    const cols = (sheet.rows[0] ?? []).map((name, c) => `<col min="${c + 1}" max="${c + 1}" width="${Math.max(12, Math.min(40, [...name].length * 2 + 2))}" customWidth="1"/>`).join('')
    put(`xl/worksheets/sheet${index + 1}.xml`, `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${sheetData(sheet.rows, cells)}</sheetData></worksheet>`)
  })
  return zip(entries)
}
