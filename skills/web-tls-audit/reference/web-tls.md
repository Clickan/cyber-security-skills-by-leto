# WebサイトのTLSとセキュリティヘッダの判定基準

TLS（通信を暗号化する仕組み）の接続と証明書、HTTP（Webの要求と応答の仕組み）からHTTPS（TLSで保護したHTTP）への転送、セキュリティヘッダ、Cookie（ブラウザに状態を保存する仕組み）の属性を確認する。HSTS（ブラウザにHTTPSだけを使わせる指示）、CSP（読み込んでよいスクリプトなどの出どころを制限する指示）、CORS（別のサイトからの読み取りを許す指示）は、最後に届いた応答のヘッダから判定する。

出典の版と判定基準は2026-11-05時点の知識で固定した。説明は出典の内容を自分の言葉に書き直したもので、原文を転載していない。すべての資料の最新版を取得して確かめたという意味ではない。エージェントは実行中にこれらを取りに行かない。確かめられなかった版や日付は、下の未確認の項目に残す。重大度と残り日数のしきい値は、このskillの運用上の基準である。

## 出典

| 資料 | 版・日付 | このskillで使う点 | URL |
|---|---|---|---|
| RFC 6797（HSTS） | 2012-11 | HTTPSの応答で方針を伝え、`max-age`で保持期間、`includeSubDomains`で適用範囲を示す | https://www.rfc-editor.org/rfc/rfc6797 |
| RFC 8446（TLS 1.3） | 2018-08 | 1回の接続で合意した版と暗号を読み、TLS 1.3を推奨する | https://www.rfc-editor.org/rfc/rfc8446 |
| RFC 8996（TLS 1.0と1.1の廃止） | 2021-03 | 実行環境がTLS 1.2未満を使わないため通常は出ないが、TLS 1.2未満の接続が出た場合だけHIGHとし、古い版を無効にするよう勧める | https://www.rfc-editor.org/rfc/rfc8996 |
| RFC 6265（Cookie） | 2011-04。改訂版のrfc6265bisは草案で未確定として扱う | `Secure`と`HttpOnly`の役割。`SameSite`や接頭辞は改訂草案とブラウザの実装に関わる項目として扱う | https://www.rfc-editor.org/rfc/rfc6265 |
| W3C Content Security Policy Level 3 | 草案。版の日付は未確認 | 強制するCSPとReport-Onlyを区別し、`frame-ancestors`とスクリプトの制限を読む | https://www.w3.org/TR/CSP3/ |
| OWASP Secure Headers Project | 継続更新。版の日付は未確認 | 応答ヘッダの有無と役割を整理する | https://owasp.org/www-project-secure-headers/ |
| OWASP HTTP Headers Cheat Sheet | 継続更新。版の日付は未確認 | ヘッダとCookieの設定例、CORSの誤った組み合わせ、版の露出を読む | https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html |
| CA/Browser Forum Baseline Requirements | 継続更新。採用する版と有効期間短縮の施行日・日数は未確認 | 公開証明書の有効期間を段階的に短くする決定を踏まえ、自動更新と期限の監視を勧める | https://cabforum.org/working-groups/server/baseline-requirements/requirements/ |
| hstspreload.org | 継続更新。版の日付は未確認 | preload（ブラウザが持つHTTPS専用サイトの一覧）の登録条件と、登録解除に時間がかかる点 | https://hstspreload.org/ |

確かめられなかったもの:

- RFC 8996の公開年月とTLS 1.0・1.1の廃止は固定した知識を使い、本文と最新の更新状況は**未確認**とする。
- rfc6265bisの最新版の番号、成立状況、公開日は**未確認**。この資料では草案で未確定として扱い、RFC 6265の確定した要件と混同しない。
- W3CのCSP Level 3、OWASPの2資料、hstspreload.orgの厳密な版や更新日は**未確認**。CSP Level 3は草案として扱う。
- CA/Browser Forumが決めた公開証明書の有効期間短縮について、採用する版と各段階の施行日・日数は**未確認**。具体的な数字による適合判定はせず、証明書の残り日数と更新の運用を確認する。

## 重大度の基準

`certificate`は`tls.certificate`、ヘッダの各項目は`http.headers`、`cookies`は`http.cookies`を指す。区画の`status`が`ok`で、該当する観察が完了しているものを判定に使う。失敗・省略・上限による打ち切りは未確認として残し、設定の不足や安全の根拠にはしない。同じ証明書の残り日数は、当てはまる最も高い重大度で1件にまとめる。

| 観察 | 重大度 | 理由 |
|---|---|---|
| `certificate.verifyError`が`expired` / `not-yet-valid` | HIGH | 証明書が有効期間の外にあり、通常の検証に通らない |
| `certificate.verified`が`false`。`verifyError`が`self-signed` / `untrusted-issuer` / `hostname-mismatch` / `revoked` / `other`、または`hostnameMatch`が`false` | HIGH | 接続先の信頼を確かめられない。`other`は「検証に失敗した（理由は分類できなかった）」と書く |
| `certificate.daysRemaining`が7未満 | HIGH | 期限切れか、更新までの猶予が短い。有効期間が90日以下の証明書は、下の「証明書の残り日数」の手順で判定する |
| `tls.protocol`が`TLSv1` / `TLSv1.1`などTLS 1.2未満 | HIGH | 実行環境がTLS 1.2未満を使わないため通常は出ない。出た場合だけHIGHとする。廃止された版で実際に接続した。古い版をほかにも受け付けるかは個別に試していない |
| `certificate.daysRemaining`が7以上30未満 | MEDIUM | 更新の準備と期限の監視が必要。有効期間が90日以下の証明書は、下の「証明書の残り日数」の手順で判定する |
| HTTPSの最後の応答で`strictTransportSecurity.present`が`false` | MEDIUM | 次回以降のHTTP接続をブラウザ側でHTTPSへ切り替える指示が無い |
| HTTPSの最後の応答でHSTSの`maxAge`が`null`、または0以下 | MEDIUM | 数値に読めない方針は有効に保持できず、0は保持した方針を解除する |
| `redirect.status`が`ok`で`redirectsToHttps`が`false`。`redirect.blocked`と`redirect.iap`が`true`のときは除く。入力と同じため省略した場合は、`http.redirects`の先頭または最後の応答でHTTPのままと確認できた。ただし、`http.redirects`が空で`http.blocked`が`true`のときは「WAFなどに止められたため未確認」とし、`http.iap`が`true`のときは「GoogleのIAPのログインの応答が返ったため未確認」とする | MEDIUM | HTTPで訪れた利用者をHTTPSへ転送していない。エラーによる未確認とは分ける |
| HTTPのURLへの応答がHTTPのままで、聞き取りでも別のHTTPSのURLが無いと確認できた | MEDIUM | そのサイトが暗号化した通信を使っていない。`tls`の省略だけでHTTPSが無いとは断定しない |
| `contentSecurityPolicy.present`が`false`、または`contentSecurityPolicy.reportOnly`が`true` | MEDIUM | 強制するCSPが無い。Report-Onlyは違反の観察用で、読み込みを止めない |
| 有効な埋め込みの制限が無い（`xFrameOptions.value`が`DENY` / `SAMEORIGIN`でなく、強制するCSPの`frame-ancestors`のsourceも安全な値でない）。判定は下の「埋め込みの制限の判定」に従う | MEDIUM | 外部のページへの埋め込みを制限する有効な値が無い。ヘッダやdirectiveの有無だけでは対策ありとしない。Report-Onlyだけの`frame-ancestors`は強制していない |
| HTTPSの応答の`cookies[].secure`が`false` | MEDIUM | Cookieを暗号化した通信だけに限定していない |
| `cookies[].sameSite`が`None`で`secure`が`false` | MEDIUM | 別サイトへの送信を許すCookieに保護が無く、現在のブラウザでは受け入れられない場合もある |
| セッションらしい名前のCookieで`httpOnly`が`false` | MEDIUM | ブラウザ内のスクリプトから認証用のCookieを読める可能性がある。用途は聞き取りと合わせて判断する |
| HTTPSのHSTSで`maxAge`が0より大きく15552000未満 | LOW | 保持期間が180日未満。運用が安定したら1年を勧める |
| `contentSecurityPolicy.unsafeInline` / `unsafeEval` / `wildcard`が`true` | LOW | 許可範囲が広い可能性がある。`script-src`相当に効く`unsafe-eval`や単独の`*`と確認できた場合は、理由を書いてMEDIUMに上げてよい。scriptはdirectiveを区別しないため、フラグだけでは上げない |
| `xContentTypeOptions.nosniff`が`false` | LOW | ブラウザによる内容の種類の推測を止める指示が無い |
| `referrerPolicy.present`が`false` | LOW | 参照元の情報をどこまで渡すかを明示していない。ブラウザの既定値は環境で異なる |
| `server.versionExposed` / `xPoweredBy.versionExposed`が`true` | LOW | 製品の版が外から分かる。版の露出だけでは脆弱性の存在は分からない |
| セッションらしくない名前のCookieで`httpOnly`が`false` | LOW | スクリプトから読める。画面の処理が必要としている場合は理由を添えて調整する |
| `certificate.keyType`が`RSA`で、数値の`keyBits`が2048未満 | LOW | 鍵が短い。ECなど別の種類や`null`にRSAのしきい値を当てはめない |
| `certificate.signatureAlgorithm`がSHA-1を示す | LOW | 古い署名方式を使っている。`null`なら未確認とする |
| `cors.allowOrigin`が`*`で`cors.allowCredentials`が`true` | LOW | 設定の不整合。資格情報付きの読み取りはブラウザが拒否する。修正時に`*`を任意のoriginの反射へ置き換えると危険になるため、必要なoriginだけを明示する |
| `permissionsPolicy.present`、`crossOriginOpenerPolicy.present`、`crossOriginResourcePolicy.present` | 情報 | 利用する機能や外部連携に応じて適否が変わるため、有無だけでは指摘にしない |
| `http.crossHostRedirect`がある、または`redirect.blocked`と`redirect.iap`が`true`以外で`redirect.sameHost`が`false`。`http.iap`が`true`のときは、`http.crossHostRedirect`を除く | 情報 | 別のhost名への転送。転送先は確認していない |
| `redirect.status`が`error` | 情報 | ラベルで書き分ける。`connection-refused`と`timeout`は「HTTP（80番）に接続できなかった」（情報）、`limit-reached`は「上限のため未確認」、`dns-failed`は「名前解決に失敗したため未確認」、`http-failed`は「応答を解釈できず未確認」、`helper-unavailable`は「curl_cffiが使えないため未確認」と書く。どれも指摘にせず、サーバーの設定を推測しない。転送は未確認とする |
| `strictTransportSecurity.preload`の有無 | 情報 | 登録を求める印であり、preloadリストへの登録済みを示さない。利用は任意 |

### 証明書の残り日数

`certificate.validFrom`と`certificate.validTo`の差を、証明書全体の有効期間として計算する。有効期間の全長を表すfieldは無い。

1. 有効期間が90日を超える証明書は、`daysRemaining`が7未満ならHIGH、7以上30未満ならMEDIUMにする
2. 有効期間が90日以下の証明書は、ACMEなどで自動更新する前提のため、残り日数だけで重大度を上げない。「証明書を自動更新していますか」と聞き取ってから判定する
3. 自動更新していると確認できれば、残り日数による指摘は情報にとどめる。確認できなければ、1.の従来の基準を使う
4. `validFrom`か`validTo`が`null`で期間を計算できないときも、従来の基準を使う

`expired` / `not-yet-valid`と検証の失敗は、有効期間に関わらずHIGHのままである。

### 埋め込みの制限の判定

ヘッダやdirectiveの有無だけで「対策あり」としない。値を読んで次のとおり判定する。

- 対策あり: `xFrameOptions.value`が`DENY`か`SAMEORIGIN`（大文字小文字は区別しない）。または強制するCSP（`reportOnly`が`false`）の`contentSecurityPolicy.value`にある`frame-ancestors`のsourceが`'none'`か`'self'`、または具体的なoriginだけ
- 対策なし: `frame-ancestors *`、`ALLOW-FROM`などの無効・非推奨な値、空の値。対策ありの条件のどちらも満たさなければMEDIUMにする
- 未確認: `value`が512文字で切られて`frame-ancestors`のsourceが読めないなど、判断できないとき。指摘にしない

`contentSecurityPolicy.frameAncestors`はdirectiveがあるかどうかだけのbooleanで、sourceの中身は`contentSecurityPolicy.value`で読む。`xFrameOptions`は`{present, value}`である。

サイトの用途や聞き取りに合わない重大度は、理由を添えて調整する。確度の低い項目は情報に置き、推測で重大度を上げない。Cookieの名前は用途の目安に限り、ログインがあると分かっただけで認証の実装が安全だとは判定しない。

## 推奨する設定

指摘があった項目について、そのサイトに合う例を示す。設定の変更は運用者が行う。

### HSTS

```http
Strict-Transport-Security: max-age=31536000; includeSubDomains
```

`includeSubDomains`を付ける前に、すべてのサブドメインがHTTPSで動くことを確かめる。preloadは任意で、hstspreload.orgの条件には有効な証明書、HTTPから同じhostのHTTPSへの転送、すべてのサブドメインのHTTPS対応、1年以上の`max-age`、`includeSubDomains`と`preload`の指定があり、登録を外してブラウザに反映されるまで時間がかかる。

### CSP

```http
Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; upgrade-insecure-requests
```

既存のサイトの読み込みを止める可能性があるため、まず`Content-Security-Policy-Report-Only`で試し、必要な出どころを確かめてから強制する。`unsafe-inline`の代わりにnonce（応答ごとに作る使い捨ての許可用文字列）かhash（許可する内容から計算した値）を使う。

### 内容の種類

```http
X-Content-Type-Options: nosniff
```

ブラウザが応答の内容から種類を推測することを止める。配信側でも正しい`Content-Type`を設定する。

### 参照元の情報

```http
Referrer-Policy: strict-origin-when-cross-origin
```

別サイトへ送る参照元の情報をorigin（scheme・host・port）までに抑える。参照元を使う外部連携への影響を確かめる。

### 埋め込みの制限

```http
X-Frame-Options: DENY
Content-Security-Policy: frame-ancestors 'none'
```

ページの埋め込みを許さない例であり、CSPはサイトの既存の方針へ統合する。同じサイトの中で埋め込む必要があるなら、それぞれ`SAMEORIGIN`と`'self'`を選ぶ。

### ブラウザの機能

```http
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

使わないカメラ・マイク・位置情報を止める例である。使う機能と外部への委任が必要な機能を確かめて調整する。

### 別サイトとの分離

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
```

COOP（別のoriginのウィンドウとの関係を分離する指示）とCORP（別のoriginからの資源の読み込みを制限する指示）は情報として扱う。埋め込みや外部のログイン連携を壊す可能性があるため、有無だけで導入を勧めない。

### 製品の版

```nginx
server_tokens off;
```

nginxで`Server`の版を隠す設定の例である。`X-Powered-By`も版の公開を抑え、製品ごとの手順と実際の応答は運用者が確かめる。

### Cookieの属性

```http
Set-Cookie: <name>=<value>; Secure; HttpOnly; SameSite=Lax; Path=/
```

`<value>`は例のままとし、実際の値は聞かずレポートにも書かない。`__Host-`接頭辞のCookieは`Secure`と`Path=/`を付け、`Domain`を付けずにhostへ範囲を限定できるが、スクリプトが読む必要や別サイトとの連携に合わせて`HttpOnly`と`SameSite`を選ぶ。

### TLSと証明書

```text
TLS: TLS 1.2以上だけを有効にし、TLS 1.3を有効にする
証明書: ACMEなどで自動更新し、有効期限の監視を入れる
```

ACME（証明書の発行と更新を自動化する手順）などを使い、更新の失敗を期限前に検知する。設定の製品別の書き方は運用環境に合わせ、1回の接続の結果から古い版が無効になっているとは断定しない。

### HTTPからHTTPSへの転送

```text
http://<host>/ → 301または308 → https://<host>/
```

同じhostのHTTPSへ恒久的に転送する。80番を受け付けていない場合は情報にとどめ、転送を設けるためだけにポートを開けるとは勧めない。

### CORS

```http
Access-Control-Allow-Origin: https://<許可するhost>
Access-Control-Allow-Credentials: true
Vary: Origin
```

資格情報付きの読み取りが必要な場合だけ、許可するoriginを明示して応答を返す。入力されたoriginをそのまま反射せず、資格情報が不要なら`Access-Control-Allow-Credentials`を付けない。

## WAFに止められた応答の判定

WAF（Webアプリケーションへの攻撃を止める仕組み）やボット対策が遮断のページを返すと、そのヘッダとCookieは遮断のページのもので、サイトの設定を表さない。scriptは最後の応答が次の規則に当てはまるとき、`http.blocked`を`true`にする。

- 状態コードが202で`x-amzn-waf-action`の値が`challenge`、または状態コードが405で同じヘッダの値が`captcha`である。AWS WAFのチャレンジとCAPTCHAの応答がこの組になる。202や405だけでは遮断と数えない。
- 状態コードが403か503で、`cf-mitigated`の値が`challenge`である。
- 状態コードが403か503で、下の表のヘッダのどれかがある。scriptはヘッダの有無だけを見て、値は見ない。
- 状態コードが403で、`Server`ヘッダの値が`AkamaiGHost`である。scriptは値の前後の空白を除き、大文字小文字を区別せずに比べる。`Server`だけの判定を403に限るのは、503はサイトの本体のサーバーが止まったときにも返るためである。`Server: cloudflare`だけでは遮断と数えない。Cloudflareの背後のoriginが返す403を、遮断と取り違えないためである。

| ヘッダ | 付ける仕組み |
|---|---|
| `cf-chl-bypass` | Cloudflareのチャレンジ |
| `x-amzn-waf-action` | AWS WAFのブロック。チャレンジとCAPTCHAは上の202と405の組で見る |
| `x-sucuri-block` | SucuriのWAF |
| `x-datadome` | DataDomeのボット対策 |
| `x-datadome-cid` | DataDomeのボット対策 |
| `x-px-block` | HUMAN（旧PerimeterX）のボット対策 |

| `Server`の値 | 付ける仕組み |
|---|---|
| `AkamaiGHost` | Akamai |

この一覧はscriptの`WAF_BLOCK_HEADERS`と`WAF_BLOCK_SERVERS`と同じに保つ。scriptは名前を固定した一覧だけを見る。値や用途が広いheaderを遮断と取り違えないためで、`x-akamai-*`や`x-px-*`のような接頭辞では数えない。一覧に無いWAFの遮断は判定できず、scriptは通常の応答として判定するため、遮断のページから誤った指摘が出ることがある。その場合は「情報」に、遮断された可能性を書いてよい。

`http.blocked`が`true`でも、scriptは遮断のページの`http.headers`と`http.cookies`を返す。セキュリティヘッダとCookieの判定は「WAFなどに止められたため未確認」とし、指摘にしない。`redirect`の区画は`http://<host>/`への別の1回の取得であり、同じ規則で`redirect.blocked`を返す。`true`なら転送の判定を「WAFなどに止められたため未確認」とし、`redirectsToHttps`と`sameHost`から指摘を作らない。入力と同じため`redirect`を省略し、`http.redirects`が空で`http.blocked`が`true`のときも、転送の判定を「WAFなどに止められたため未確認」とし、`http.statusCode`と`http.finalUrl`から指摘を作らない。

`http.blocked`の`false`はWAFが無いことを示さない。

## IAPのログインの応答の判定

IAPは、サイトの手前でGoogleのログインをかけるGoogle Cloudの仕組みである。未ログインの利用者には、IAPがログイン用の応答を返す。そのヘッダとCookieはIAPのもので、本体のサービスの設定を表さない。scriptは最後の応答が次のどちらかに当てはまるとき、`http.iap`を`true`にする。

- 状態コードが2xxでなく、`x-goog-iap-generated-response`の値が、前後の空白を除いて大文字小文字を区別せずに`true`である。値が`,`で連結されていれば（重複したヘッダは`, `で連結される）、`,`で分けて、どれかが`true`なら一致と数える。302、401、403のどれでも数える。2xxの応答は、印があってもIAPと数えない。本体のサービスが印のヘッダを付けて200を返すだけで、ヘッダとCookieの指摘を隠せてしまうためである。
- 状態コードが302で、`Location`のhostが`accounts.google.com`と完全に一致し、`Set-Cookie`の名前のどれかが`GCP_IAP_XSRF_NONCE_`で始まる。Cookieの数は、出力に載せる20件の上限と関係なく、生の`Set-Cookie`の行をすべて見る。

`Location`は、IAP固有のCookieと組で見る。`Location`だけで判定すると、自前のGoogleログインを使うサイトまでIAPと見なしてしまうためである。hostは部分一致で比べず、`accounts.google.com.example.com`のような名前は一致と数えない。

`http.iap`が`true`のときは、`http.headers`と`http.cookies`のセキュリティヘッダとCookieの判定を「GoogleのIAPのログインが要るため、本体のサービスのヘッダとCookieは未確認」とし、指摘にしない。`http.crossHostRedirect`も別のhost名への転送として報告しない。`redirect`の区画は`http://<host>/`への別の1回の取得であり、同じ規則で`redirect.iap`を返す。`true`なら転送の判定を未確認とし、`redirectsToHttps`と`sameHost`から指摘を作らない。入力と同じため`redirect`を省略し、`http.redirects`が空で`http.iap`が`true`のときも、転送は未確認とする。

証明書とTLSの判定は、IAPの応答でも続ける。IAPの手前のロードバランサの証明書でも、本体の公開の入口の証明書だからである。

転送については「確認の限界」に「GoogleのIAPのログインの応答が返ったため、HTTPからHTTPSへの転送は未確認」と書く。このskillはログインせず、再試行もログインの回避もしない。

この印は、対象のサイトが自分でヘッダを付けて偽装できる。判定はIAPの使用を証明しない。IAPを使っていないサイトでこの表示が出たら、サイトの構成を確かめるよう利用者に伝える。

## セッションらしいCookieの名前

`session`、`sess`、`sid`、`token`、`auth`、`jwt`、`PHPSESSID`、`JSESSIONID`、`connect.sid`、`ASP.NET_SessionId`などを名前に含むものを、大文字小文字を区別せず目安にする。これは名前からの推定であり、実際に認証に使うかは聞き取りと合わせて判断する。値を尋ねたり、値から用途を推定したりしない。

`name`が空文字のCookie（`=`の無い`Set-Cookie`）は「名前の無いCookie」としてレポートする。セッションらしい名前の目安には当てはめず、`secure` / `httpOnly` / `sameSite`の属性だけで判定する。名前から用途を推定できないので、`httpOnly`が`false`の場合はセッションらしくない名前のCookieと同じLOWにとどめる。

## このskillで確かめられないこと

- WAFに止められた応答のサイトのヘッダとCookie。`http.blocked`が`true`なら、見えたのは遮断のページだけである。
- WAFに止められた80番ポートのHTTPからHTTPSへの転送。`redirect.blocked`が`true`なら、転送は未確認とする。
- IAPの奥の本体のサービスのヘッダとCookie。`http.iap`が`true`なら、見えたのはIAPのログイン用の応答だけである。
- 接続の確立後に、サーバーが接続を切ったとき（ECONNRESETなど）の原因。curl_cffiを使うヘルパーは`http-failed`で返す。接続できなかったことと同じ意味で扱わない。
- curl_cffiが使えなかったときのHTTPの応答。`helper-unavailable`の区画は、転送・セキュリティヘッダ・Cookieの属性を確かめていない。証明書とTLSは通常どおり判定する。入力が`http://`ならTLSは省略されるため、同じサイトの`https://`のURLを尋ねる。
- TLSの古い版（1.0 / 1.1）や弱い暗号を受け付けるか。既定の設定で1回だけ接続し、版や暗号を1つずつ試さない。
- `tls-failed`の原因。`tls-failed`は、TLS 1.2以上で接続できなかったことを示す。サーバーが古い版（TLS 1.0・1.1）しか受け付けない可能性もあるが、このskillでは確かめていない（未確認）。実行環境のNodeが既定でTLS 1.2未満を使わないため、TLS 1.2未満の接続が成立することは通常ない。
- CORSのoriginの反射とoriginごとの許可条件。Originヘッダとpreflightを送らないので、originの反射とoriginごとの許可条件は確かめていない。
- 証明書の失効の問い合わせ。OCSP（証明書の失効状態を問い合わせる仕組み）やCRL（失効した証明書の一覧）へ接続しておらず、`revoked`はNodeが分類できた場合だけである。
- 証明書のチェーンの一覧とSAN（証明書に記載された接続先の名前）のほかのhost名。scriptは一覧を返さない。
- ほかのpathやページのヘッダ。見たのは指定した1つのURLの最後の応答だけである。
- 本文の`<meta http-equiv>`によるCSP。本文は読まない。
- 別のhost名への転送の先。scriptは転送先のhost名を返して止まり、追わない。
- HSTS preloadリストへの登録状況。ヘッダの`preload`だけでは登録済みか分からない。
- ログインの後のページとCookie。この確認ではログインせず、認証情報も送らない。
- 最後の応答以外で設定されたCookie。scriptが返すのは最後の応答のCookieの属性だけである。
- HTTP/2・HTTP/3の対応。このskillは対応状況を調べない。
- CDN（利用者に近い場所から配信する仕組み）の手前と奥の違い。観察した接続先の応答だけを扱う。
- TLSの接続の版は、サーバーとNode.jsの実行環境のTLSの実装との間で決まったものであり、すべての利用者の環境を代表しない。
- 失敗・省略・打ち切りの区画。`error`・`skipped`・`truncated`をすべてレポートに残し、`truncated: true`では「上限で途中までしか確かめられなかった（未確認）」と書く。これらを弱点の根拠にも、問題が無い根拠にも使わない。
