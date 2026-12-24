/**
 * secret の形と URL の接続先を分類する module。
 * 資格情報を監査結果へ漏らさないため、値ではなく判定ラベルだけを返す。
 */
const boundary = '(?<![A-Za-z0-9_-])'
// 左の境界の有無だけが違う2組を同じ元から作る。境界なしは出力の列（path・名前・版）だけに使う。
const tokenSources = [
  'gh[pousr]_[A-Za-z0-9]{30,}',
  'github_pat_[A-Za-z0-9_]{30,}',
  'glpat-[A-Za-z0-9_-]{20,}',
  'xox[abprs]-[A-Za-z0-9-]{10,}',
  '(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])',
  'AIza[A-Za-z0-9_-]{35}',
  // 量指定に上限を置き、境界の無い照合でも二次時間にしない。
  'eyJ[A-Za-z0-9_-]{8,4096}\\.eyJ[A-Za-z0-9_-]{8,4096}\\.[A-Za-z0-9_-]{0,4096}',
  'npm_[A-Za-z0-9]{36}',
  'hf_[A-Za-z0-9]{30,}',
  '(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}',
  'ya29\\.[A-Za-z0-9_-]{20,}',
  'gsk_[A-Za-z0-9]{20,}',
  'xai-[A-Za-z0-9]{20,}',
  'pplx-[A-Za-z0-9]{20,}',
]
const bearerSource = 'Bearer\\s+[A-Za-z0-9._~+/=-]{20,}'
const tokenPatterns = [
  ...tokenSources.map(source => new RegExp(boundary + source)),
  new RegExp(boundary + bearerSource, 'i'),
]
// 短い接頭辞（sk- など）は task-・flask- のような普通の語の終わりにも現れるので、直前が英数字のときだけ除く。
// backup-sk-... のように記号で続いたものは拾う。
const wordPrefixes = /^(?:\(\?:sk\|rk\)_|hf_|gsk_|npm_|xai-|pplx-)/
const wordBoundary = '(?<![A-Za-z0-9])'
const looseTokenPatterns = [
  ...tokenSources.map(source => new RegExp((wordPrefixes.test(source) ? wordBoundary : '') + source)),
  new RegExp(bearerSource, 'i'),
]
// sk- は slug（sk-learn-...）と区別するため、数字と英大文字の両方を含むものだけにする。
const openAiPattern = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g
const looseOpenAiPattern = /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g
const secretKeyPattern = /token|secret|passw(or)?d|api[-_]?key|apikey|auth|credential|bearer|cookie|session|private[-_]?key/i

/** 値全体が展開前の変数参照か判定する。 */
export function isVariableReference(value) {
  return typeof value === 'string'
    && /^(?:\$[A-Za-z_][A-Za-z0-9_]*|\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}|\$\{input:[A-Za-z0-9_.-]+\})$/.test(value)
}

function matchesToken(value, patterns, openAi) {
  if (typeof value !== 'string') return false
  if (patterns.some((pattern) => pattern.test(value))) return true
  for (const match of value.matchAll(openAi)) {
    if (/[0-9]/.test(match[0]) && /[A-Z]/.test(match[0])) return true
  }
  return false
}

/** 既知の資格情報の形を探し、値を返さず真偽だけを返す。 */
export function hasTokenShape(value) {
  return matchesToken(value, tokenPatterns, openAiPattern)
}

// 出力する列の値はどれも短い。これより長い値は照合せず、token の形として扱う。
const LOOSE_LIMIT = 512

/** 出力する path・名前・版・host 用。前の文字と続いた token（backup-ghp_...）も形として拾う。 */
export function hasLooseTokenShape(value) {
  if (typeof value === 'string' && value.length > LOOSE_LIMIT) return true
  return matchesToken(value, looseTokenPatterns, looseOpenAiPattern)
}

/** URL の fallback で、不正な percent encoding は生のまま判定する。 */
function decodeParam(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** query 文字列の param を名前と値の組に分ける。 */
function queryPairs(query) {
  const pairs = []
  for (const entry of query.split('&')) {
    if (entry === '') continue
    const equal = entry.indexOf('=')
    pairs.push([
      decodeParam((equal === -1 ? entry : entry.slice(0, equal)).replace(/\+/g, ' ')),
      decodeParam((equal === -1 ? '' : entry.slice(equal + 1)).replace(/\+/g, ' ')),
    ])
  }
  return pairs
}

/** URL（scheme の無い host/path?query を含む）を内部用の部品に分ける。値は外へ返さない。 */
function urlParts(raw) {
  const parts = { scheme: 'none', host: '', hostTokenShape: false, userinfo: false, hasPass: false, query: '', rest: '' }
  if (typeof raw !== 'string' || raw.trim() === '' || /\s/.test(raw.trim())) return parts
  const text = raw.trim()
  const fragmentAt = text.indexOf('#')
  const beforeFragment = fragmentAt === -1 ? text : text.slice(0, fragmentAt)
  const fragment = fragmentAt === -1 ? '' : text.slice(fragmentAt + 1)
  const queryAt = beforeFragment.indexOf('?')
  parts.query = queryAt === -1 ? '' : beforeFragment.slice(queryAt + 1)
  const base = queryAt === -1 ? beforeFragment : beforeFragment.slice(0, queryAt)
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(.*)$/s.exec(base)
  let authority
  let path
  if (schemeMatch) {
    parts.scheme = schemeMatch[1].toLowerCase()
    authority = schemeMatch[2]
    path = schemeMatch[3]
  } else {
    // scheme の無い host/path?query。先頭の要素を authority とみなす。
    const slash = base.indexOf('/')
    authority = slash === -1 ? base : base.slice(0, slash)
    path = slash === -1 ? '' : base.slice(slash)
    if (!/^[A-Za-z0-9._~%!$&'()*+,;=:@[\]-]+$/.test(authority) || !/\./.test(authority)) authority = ''
  }
  const at = authority.lastIndexOf('@')
  if (at !== -1) {
    parts.userinfo = true
    const info = authority.slice(0, at)
    const colon = info.indexOf(':')
    parts.hasPass = colon !== -1 && colon < info.length - 1
  }
  let host = authority.slice(at + 1)
  if (host.startsWith('[')) {
    const close = host.indexOf(']')
    host = close === -1 ? '' : host.slice(1, close)
  } else {
    const colon = host.lastIndexOf(':')
    if (colon !== -1) host = host.slice(0, colon)
  }
  const decodedHost = decodeParam(host)
  parts.hostTokenShape = hasLooseTokenShape(decodedHost)
  parts.host = decodedHost.toLowerCase().replace(/\.$/, '')
  parts.rest = `${decodeParam(path)}#${decodeParam(fragment)}`
  return parts
}

// query の値が更に URL を含む入れ子の深さの上限。超える値は、判定せず疑わしい値として扱う。
const MAX_URL_NESTING = 8

/** query の param に secret らしいものがあるか（token 形かどうか）を返す。 */
function queryLabel(query, depth) {
  let label = 'none'
  for (const [name, value] of queryPairs(query)) {
    const result = classifySecret(name, value, depth + 1)
    if (result === 'token-shape') return 'token-shape'
    if (result === 'key-name') label = 'key-name'
  }
  return label
}

/** 変数参照や設定値を除外して secret の疑いを分類する。 */
export function classifySecret(key, value, depth = 0) {
  if (typeof value !== 'string' || value === '' || isVariableReference(value)) return 'none'
  if (hasTokenShape(value)) return 'token-shape'
  if (/^(?:Basic|Token|Bearer)\s+[^\s$]\S{11,}$/i.test(value)) return 'key-name'
  if (!/\s/.test(value) && (value.includes('://') || value.includes('?'))) {
    // 入れ子の query で呼び出しが深くなり過ぎる値は、止めて疑わしい値とする。
    if (depth >= MAX_URL_NESTING) return 'key-name'
    const parts = urlParts(value)
    if (parts.hasPass) return 'key-name'
    if (parts.query !== '' && queryLabel(parts.query, depth) !== 'none') return 'key-name'
  }
  if (typeof key !== 'string' || !secretKeyPattern.test(key)) return 'none'
  if (value.length < 12 || /\s/.test(value)
    || /^[-+]?\d+(\.\d+)?$/.test(value)
    || /^(true|false|yes|no|on|off)$/i.test(value)
    || /^[A-Za-z]+$/.test(value)
    || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)
    || /^(?:\/|~\/|\.\/|\.\.\/)/.test(value)
    || value.includes('${')) return 'none'
  return 'key-name'
}

// 解析側が状態の語として読む値は、名前や版として出さない。
const reservedWord = /^(?:error|skipped|incomplete|unreadable|parse-error|too-large|symlink)$/i

/** 出力に使える短い識別子だけをそのまま返す。token 形と状態の語は識別子として出さない。 */
export function identifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._+-]{1,64}$/.test(value)
    && !hasLooseTokenShape(value) && !reservedWord.test(value)
    ? value : 'invalid'
}

const MAX_SEGMENT = 128
const SEGMENT_LABEL = /^invalid(?:-\d+)?$/
// 元の dir 名から、同じ run で安定した番号つきの名前を引く。元の名前は出力へ戻さない。
const segmentOrdinals = new Map()

function safeSegment(value) {
  return typeof value === 'string' && value.length <= MAX_SEGMENT && /^[A-Za-z0-9._+-]+$/.test(value)
    && !hasLooseTokenShape(value) && !SEGMENT_LABEL.test(value)
}

function ordinalLabel(raw) {
  let number = segmentOrdinals.get(raw)
  if (number === undefined) {
    number = segmentOrdinals.size + 1
    segmentOrdinals.set(raw, number)
  }
  return 'invalid-' + number
}

/**
 * plugin の dir 名を path の列へ出す名前にする。安全な文字なら128文字まで元のまま、
 * それ以外は invalid-N にして、別の dir が同じ名前にならないようにする。
 * 番号は呼び出した順で、plugin の走査（findPluginRoots）が先に登録するため、check やページが違っても同じ dir は同じ番号になる。
 */
export function pathSegment(raw) {
  return safeSegment(raw) ? raw : ordinalLabel(raw)
}

/** plugin の位置より深い segment 用。token の形だけ番号つきの名前にする。 */
export function deepSegment(raw) {
  return hasLooseTokenShape(raw) ? ordinalLabel(raw) : raw
}

const MAX_PRINT_SEGMENT = 200
// 長い segment は先頭だけを残し、run の中で安定した番号を付ける。元の名前は出力へ戻さない。
const longSegments = new Map()

function boundSegment(part) {
  if (part.length <= MAX_PRINT_SEGMENT) return part
  let number = longSegments.get(part)
  if (number === undefined) {
    number = longSegments.size + 1
    longSegments.set(part, number)
  }
  return part.slice(0, MAX_PRINT_SEGMENT - 12) + '~long-' + number
}

/** TSV や表示方向を壊す文字（制御文字・書式文字・行区切り）を path から除き、長い segment を縮める。 */
export function cleanPath(p) {
  return String(p).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?').split('/').map(boundSegment).join('/')
}

/** URL を接続先と真偽のみに縮約し、path や資格情報は返さない。 */
export function classifyUrl(raw) {
  const result = { scheme: 'none', hostClass: 'none', host: 'none', userinfo: false, querySecretLike: false, pathTokenShape: false }
  if (typeof raw !== 'string' || raw.trim() === '') return result
  const parts = urlParts(raw)
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(raw.trim())
  const scheme = parts.scheme !== 'none' ? parts.scheme : schemeMatch?.[1].toLowerCase()
  result.scheme = ['https', 'http', 'wss', 'ws'].includes(scheme) ? scheme : 'other'
  result.userinfo = parts.userinfo
  result.querySecretLike = parts.query !== '' && queryLabel(parts.query, 0) !== 'none'
  result.pathTokenShape = hasTokenShape(parts.rest)
  const host = parts.host
  if (host !== '') {
    result.hostClass = host === 'localhost' || host === '127.0.0.1' || host === '::1'
      || host.endsWith('.localhost') ? 'local' : 'remote'
    result.host = parts.hostTokenShape ? 'invalid' : identifier(host)
  }
  return result
}
