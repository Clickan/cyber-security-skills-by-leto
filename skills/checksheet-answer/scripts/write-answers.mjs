#!/usr/bin/env node
// Write a new xlsx under security-deliverables/checksheets in the current working directory.
//   prepare             verify or create both directories (0700) after consent
//   write <json> <name> write <name> from security-deliverables/checksheets/.answers.json
// The agent builds the JSON from untrusted documents, so every row is validated
// here: a row without evidence can never be written as an answer.
// Output is one JSON line on stdout; contents and paths never go to stderr.
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createWorkbook } from './xlsx.mjs'

process.stdout.on('error', () => {})

const MAX_INPUT_BYTES = 8 * 1024 * 1024
const MAX_ROWS = 2000
const MAX_CELL_CHARS = 4000
// File systems cap a name at 255 bytes; Japanese characters take 3 bytes each.
const MAX_NAME_BYTES = 200
const MAX_SHEET_ROW = 1048576
const INPUT_NAME = '.answers.json'
const OUTPUT_DIR = 'checksheets'
const SHEET_NAME = '回答案'
const NOTICE = 'この回答案は下書きです。取引先へ出す前に内容を確かめてください。'
const HEADER = Object.freeze(['シート', '行', '質問', '回答案', '根拠', '確認事項', '状態'])
const ROW_KEYS = Object.freeze(['sheet', 'row', 'question', 'answer', 'evidence', 'followUp', 'status'])
const STATUS_ANSWERED = '回答案あり'
const STATUS_UNCONFIRMED = '要確認'
const STATUS_LACKING = '不足'
const STATUSES = Object.freeze([STATUS_ANSWERED, STATUS_UNCONFIRMED, STATUS_LACKING])
const controls = /[\u0000-\u001f\u007f-\u009f]/u
// Cells may keep tabs and line feeds; every other control character is rejected.
const cellControls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u
// Excel must not read a cell as a formula.
const formulaStart = /^[=+\-@\t\r]/u
const negativeNumber = /^-\d+(?:\.\d+)?$/u

class Failure {
  constructor(error, index) {
    this.error = error
    this.index = index
  }
}
const fail = (error, index) => { throw new Failure(error, index) }
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sameKeys = (value, keys) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
function isRealDirectory(dir) {
  const stat = fs.lstatSync(dir)
  return !stat.isSymbolicLink() && stat.isDirectory()
}
function exists(file) {
  try {
    fs.lstatSync(file)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
function outputDirectory(create) {
  let cwd
  try {
    cwd = process.cwd()
  } catch {
    fail('deliverables-unavailable')
  }
  if (!path.isAbsolute(cwd) || controls.test(cwd) || path.normalize(cwd) !== cwd) fail('deliverables-unavailable')
  const parent = path.join(cwd, 'security-deliverables')
  const dir = path.join(parent, OUTPUT_DIR)
  try {
    for (const component of [parent, dir]) {
      if (create && !exists(component)) fs.mkdirSync(component, { mode: 0o700 })
      if (!isRealDirectory(component)) fail('invalid-destination')
    }
  } catch (error) {
    if (error instanceof Failure) throw error
    fail('invalid-destination')
  }
  return dir
}
// The name is derived from the partner's file name, and the agent passes it through sh.
// Whitespace and characters that a shell or a file manager treats specially never pass,
// so a name that skipped SKILL.md step 7 cannot carry `$(...)`, backticks or quotes.
const unsafeNameChars = /[\s$`()';&!{}[\]~#%^=,*?"<>|:]/u
function outputName(name) {
  if (typeof name !== 'string' || controls.test(name) || unsafeNameChars.test(name)
    || name.includes('/') || name.includes('\\') || name.includes('..')
    || name.startsWith('.') || !name.endsWith('.xlsx') || name.length <= '.xlsx'.length || Buffer.byteLength(name) > MAX_NAME_BYTES) fail('invalid-name')
  return name
}
function checkDestination(dir, name) {
  try {
    const destination = path.join(dir, name)
    if (!exists(destination)) return
    // An existing answer is never replaced; anything that is not a plain file is not ours.
    if (fs.lstatSync(destination).isFile()) fail('exists')
  } catch (error) {
    if (error instanceof Failure) throw error
  }
  fail('invalid-destination')
}
// Only <checksheets>/.answers.json is read, so no other file can become an answer source.
function readInput(dir, input) {
  const file = path.join(dir, INPUT_NAME)
  if (input !== file) fail('invalid-input')
  let fd
  try {
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || !stat.isFile()) fail('invalid-input')
    if (stat.size > MAX_INPUT_BYTES) fail('too-large')
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const opened = fs.fstatSync(fd)
    if (!opened.isFile()) fail('invalid-input')
    if (opened.size > MAX_INPUT_BYTES) fail('too-large')
    const bytes = fs.readFileSync(fd)
    if (bytes.length > MAX_INPUT_BYTES) fail('too-large')
    return bytes
  } catch (error) {
    if (error instanceof Failure) throw error
    fail('invalid-input')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
function parseInput(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    fail('invalid-json')
  }
}
function cell(value, index) {
  if (typeof value !== 'string') fail('invalid-row', index)
  if (value.length > MAX_CELL_CHARS) fail('too-large', index)
  if (cellControls.test(value)) fail('invalid-row', index)
  return value
}
const isBlank = value => value.trim() === ''
function checkStatus(row, index) {
  if (!STATUSES.includes(row.status)) fail('invalid-row', index)
  if (row.status === STATUS_UNCONFIRMED) {
    // An unconfirmed row has no evidence, so it must not carry an answer.
    if (!isBlank(row.answer)) fail('answer-not-allowed', index)
    if (isBlank(row.followUp)) fail('missing-follow-up', index)
    return
  }
  if (isBlank(row.answer)) fail('missing-answer', index)
  if (isBlank(row.evidence)) fail('missing-evidence', index)
}
function validRow(value, index) {
  if (!isObject(value) || !sameKeys(value, ROW_KEYS)) fail('invalid-row', index)
  if (!Number.isSafeInteger(value.row) || value.row < 1 || value.row > MAX_SHEET_ROW) fail('invalid-row', index)
  const row = { row: value.row, status: value.status }
  for (const key of ['sheet', 'question', 'answer', 'evidence', 'followUp']) row[key] = cell(value[key], index)
  if (isBlank(row.sheet) || isBlank(row.question)) fail('invalid-row', index)
  checkStatus(row, index)
  return row
}
function validPayload(payload) {
  if (!isObject(payload) || !sameKeys(payload, ['source', 'rows'])) fail('invalid-json')
  const { source, rows } = payload
  if (typeof source !== 'string' || isBlank(source) || controls.test(source)) fail('invalid-json')
  if (source.length > MAX_CELL_CHARS) fail('too-large')
  if (!Array.isArray(rows) || rows.length === 0) fail('invalid-json')
  if (rows.length > MAX_ROWS) fail('too-large')
  return { source, rows: rows.map(validRow) }
}
const neutralize = value => formulaStart.test(value) && !negativeNumber.test(value) ? "'" + value : value
function workbookRows({ source, rows }) {
  return [
    [NOTICE],
    ['元のファイル: ' + source],
    [...HEADER],
    ...rows.map(row => [row.sheet, String(row.row), row.question, row.answer, row.evidence, row.followUp, row.status].map(neutralize)),
  ]
}
// link() never replaces an existing name.
function saveWorkbook(dir, name, bytes) {
  const destination = path.join(dir, name)
  const temporary = path.join(dir, `.answers-${randomBytes(16).toString('hex')}.tmp`)
  let created = false
  try {
    const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
    created = true
    try { fs.writeFileSync(fd, bytes) }
    finally { fs.closeSync(fd) }
    try { fs.linkSync(temporary, destination) }
    catch (error) { fail(error.code === 'EEXIST' ? 'exists' : 'write-failed') }
    fs.unlinkSync(temporary)
    created = false
    return destination
  } catch (error) {
    if (error instanceof Failure) throw error
    fail('write-failed')
  } finally {
    // A failed cleanup must not replace the original failure label.
    if (created) {
      try { fs.unlinkSync(temporary) } catch { /* Keep the original label. */ }
    }
  }
}

function prepare() {
  return { ok: true, dir: outputDirectory(true) }
}
function write(inputArgument, nameArgument) {
  const name = outputName(nameArgument)
  const dir = outputDirectory(false)
  const answers = validPayload(parseInput(readInput(dir, inputArgument)))
  checkDestination(dir, name)
  const bytes = createWorkbook([{ name: SHEET_NAME, rows: workbookRows(answers) }])
  return { ok: true, path: saveWorkbook(dir, name, bytes), rows: answers.rows.length }
}
function main(args) {
  const [command, ...rest] = args
  if (command === 'prepare' && rest.length === 0) return prepare()
  if (command === 'write' && rest.length === 2) return write(...rest)
  fail('usage')
}

let result
try {
  result = main(process.argv.slice(2))
} catch (error) {
  result = error instanceof Failure
    ? { ok: false, error: error.error, ...(error.index === undefined ? {} : { index: error.index }) }
    : { ok: false, error: 'unsupported' }
}
process.exitCode = result.ok ? 0 : 1
try { process.stdout.write(JSON.stringify(result) + '\n') } catch { /* Nothing else may be printed. */ }
