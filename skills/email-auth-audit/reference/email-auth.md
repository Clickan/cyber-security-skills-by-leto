# メールのなりすまし対策の判定基準

SPF（送信元を許可する仕組み）、DKIM（電子署名で送信元を確かめる仕組み）、DMARC（認証と差出人ドメインの一致を確かめ、失敗時の扱いを示す仕組み）を、DNS（ドメイン名の情報を引く仕組み）の公開レコードから確認する。

出典の版と日付は、2026-11-01に一次情報で確認した版として固定する。RFC 9989の`t`と付録A.6の説明は2026-11-02に再確認した。エージェントは実行中にこれらを取りに行かない。説明は出典を読んだうえで自分の言葉に書き直したもので、原文を転載していない。

## 出典

| 資料 | 版・日付 | このskillで使う点 | URL |
|---|---|---|---|
| RFC 7208（SPF） | 2014-04。RFC 7372・8553・8616で更新 | SPFのレコードは1件だけ（2件以上はpermerror）、DNSを引く項目（`include` / `a` / `mx` / `ptr` / `exists` / `redirect`）は合計10回まで、void lookup（応答が空か名前が無い問い合わせ）は2回まで、`ptr`は使わない | https://www.rfc-editor.org/rfc/rfc7208 |
| RFC 6376（DKIM） | 2011-09 | 鍵のレコードの`v=`は先頭で値は`DKIM1`、`k=`の既定は`rsa`、`p=`が空なら鍵は失効、`t=y`は試験中、TXTの文字列は連結してから読む。タグの重複はタグの並び全体を無効にする（3.2節） | https://www.rfc-editor.org/rfc/rfc6376 |
| RFC 8301（DKIMの暗号アルゴリズムと鍵の長さの更新） | 2018-01 | 署名側のRSAの鍵は1024bit以上が必須で、2048bit以上を推奨する。1024bit未満の鍵の署名は検証側が無効として扱う。`rsa-sha1`は使わない | https://www.rfc-editor.org/rfc/rfc8301 |
| RFC 9989（DMARC） | 2026-05。RFC 7489とRFC 9091を廃止。`t`と付録A.6は2026-11-02に再確認 | `v=DMARC1`のまま互換を保つ。`pct`を削除したため、RFC 9989に従う受信側は`pct`を無視して全通（100%）に方針を適用する。`t`は割合ではなく試験モードの`y` / `n`の印で、`t=y`は扱いを1段弱める。`t=y` / `t=n`は`pct=0` / `pct=100`に相当するものとして説明されている。存在しないサブドメイン向けの`np`と、公開接尾辞の境界を示す`psd`を足した。組織ドメインは公開接尾辞の一覧（PSL）ではなく、DNSのTree Walk（上の階層へ1つずつ`_dmarc`を引く。8回まで）で探す。導入は`p=none`で集計レポートを受け取るところから始める | https://www.rfc-editor.org/rfc/rfc9989 |
| RFC 9990（DMARCの集計レポート） | 2026-05 | 外部のドメインを`rua`の宛先にするときは、宛先側に`<方針のドメイン>._report._dmarc.<宛先>`のTXT（先頭が`v=DMARC1`）が要る。無ければ受信側はその宛先を無視する | https://www.rfc-editor.org/rfc/rfc9990 |
| RFC 7505（null MX） | 2015-06 | メールを受け取らないドメインは、優先度0で宛先が`.`のMXを1件だけ出す。他のMXと混ぜない。送らないドメインは、あわせてSPFの`-all`を出す | https://www.rfc-editor.org/rfc/rfc7505 |
| RFC 8461（MTA-STS） | 2018-09 | `_mta-sts.<domain>`のTXTは`v=STSv1; id=<1〜32文字の英数字>`。該当する記録が1件でなければ方針が無いものとして扱われる。方針の本文はHTTPSで取るが、このskillは取りに行かない | https://www.rfc-editor.org/rfc/rfc8461 |
| RFC 8460（TLS-RPT） | 2018-09 | `_smtp._tls.<domain>`のTXTは`v=TLSRPTv1`と`rua`（`mailto:`か`https:`）。該当する記録が1件でなければ設定が無いものとして扱われる | https://www.rfc-editor.org/rfc/rfc8460 |
| Google「メール送信者のガイドライン」 | ページに更新日の記載なし（2026-11-01確認）。要件の適用開始は2024-02-01 | 全送信者はSPFかDKIMのどちらか、送信IPの正引きと逆引き、TLS、迷惑メール率0.3%未満。Gmailの個人アカウントへ1日5,000通以上を送る一括送信者は、SPFとDKIMの両方、DMARC（`p=none`でもよい）、From:のドメインとSPFかDKIMのドメインの一致（alignment）、ワンクリックの配信停止が要る | https://support.google.com/a/answer/81126 |
| Yahoo「Sender Best Practices」 | ページに更新日の記載なし（2026-11-01確認）。要件の適用開始は2024-02 | 一括送信者はSPFとDKIMの両方、`p=none`以上の有効なDMARC、alignment、ワンクリックの配信停止（2日以内に処理）、迷惑メール率0.3%未満 | https://senders.yahooinc.com/best-practices/ |
| Microsoft Learn「Set up SPF to identify valid email sources for your Microsoft 365 domain」 | ms.date 2026-07-03 | Microsoft 365は`include:spf.protection.outlook.com`。`-all`を推奨する。使っていないドメインは`v=spf1 -all` | https://learn.microsoft.com/en-us/defender-office-365/email-authentication-spf-configure |
| Microsoft Learn「How to use DKIM for email in your custom domain」 | ms.date 2026-07-03 | selectorは`selector1`と`selector2`で、Microsoft側の名前へのCNAMEで委任する。鍵の長さは1024bit（既定）か2048bit | https://learn.microsoft.com/en-us/defender-office-365/email-authentication-dkim-configure |
| Google Workspace管理者ヘルプ「DKIMを設定する」 | ページに更新日の記載なし（2026-11-01確認） | selectorの既定の接頭辞は`google`。DNSの事業者が対応していれば2048bitの鍵を選ぶ | https://knowledge.workspace.google.com/admin/security/set-up-dkim |
| Google Workspace管理者ヘルプ「SPFを設定する」 | ページに更新日の記載なし（2026-11-01確認） | `include:_spf.google.com`。Googleは`~all`を勧めている | https://knowledge.workspace.google.com/admin/security/set-up-spf |
| Twilio SendGrid「How to set up domain authentication」 | ページに更新日の記載なし（2026-11-01確認） | Automated Securityを有効にすると、selector`s1`と`s2`をSendGrid側へCNAMEで委任し、SPFもCNAMEで任せる。無効のときは`include:sendgrid.net`。selectorは任意の3文字にも変えられる | https://www.twilio.com/docs/sendgrid/ui/account-and-settings/how-to-set-up-domain-authentication |
| Amazon SES「Easy DKIM in Amazon SES」 | ページに更新日の記載なし（2026-11-01確認） | Easy DKIMは2048bitが既定で1024bitも選べる。selectorはSESが発行するランダムな文字列で、推測できない | https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dkim-easy.html |

確かめられなかったもの:

- Mailchimpのselector（`k1` / `k2` / `k3`）と委任先（`mcsv.net`の下）。公式のヘルプ（https://mailchimp.com/help/set-up-email-domain-authentication/ ）はCNAMEを2件足すとだけ書き、selectorの名前は載せていなかった。selectorの名前は第三者の解説で見ただけなので**未確認**として扱い、候補として引くだけにする。見つからなくても「無い」と判定しない。
- M3AAWG（Messaging, Malware and Mobile Anti-Abuse Working Group）の「DKIM Key Rotation Best Common Practices」（https://www.m3aawg.org/DKIMKeyRotation ）。PDFは取得できたが本文を抽出できず、版と推奨内容（鍵の交換の間隔など）は**未確認**。鍵の長さの基準にはRFC 8301を使い、交換の間隔は数字を出さずに「定期的に交換する」とだけ勧める。

## 送信サービスごとの設定の例

`include`の値とselectorは、利用者のアカウントの設定画面に出る値が正しい。この表は、聞き取りで分かった送信サービスと、scriptの`includeDomains`・DKIMの`provider`を突き合わせる目安に使う。

| 送信サービス | SPF | DKIMのselector | 委任先の判定（scriptの`provider`） |
|---|---|---|---|
| Google Workspace | `include:_spf.google.com` | `google`（既定の接頭辞。変えられる） | `google` |
| Microsoft 365 | `include:spf.protection.outlook.com` | `selector1`、`selector2` | `microsoft-365` |
| SendGrid | Automated SecurityならCNAMEで委任、無効なら`include:sendgrid.net` | `s1`、`s2`（変えられる） | `sendgrid` |
| Mailchimp | 未確認 | `k1`、`k2`、`k3`（未確認） | `mailchimp` |
| Amazon SES | 独自のMAIL FROMを使うときにそのサブドメインに出す。値は聞き取りかSESの画面で確かめる | ランダムな文字列のため聞き取りだけ。scriptは推測しない | `amazon-ses` |
| 自社のメールサーバー | `ip4:` / `ip6:` / `a` / `mx`で送信元を示す | 運用者が決めた名前（`default`、`dkim`、`mail`がよく使われる） | `other`か委任なし |

既知のselector候補（scriptと一致）: `google`, `selector1`, `selector2`, `s1`, `s2`, `k1`, `k2`, `k3`, `default`, `dkim`, `mail`

候補で見つからないselectorは、無いとは判定できない。DKIMは送信サービスごとに別のselectorを使うので、見つからなかったサービスは聞き取りでselectorを尋ねるか、「確認できなかった」として情報に書く。

`_domainkey`の下にワイルドカードのレコードを置いたドメインでは、どのselectorを引いても同じ鍵（または失効の印）が返る。scriptはランダムな名前のselectorを1回引き、鍵が返れば`dkim.wildcard`を`true`にする。このときの候補の結果は、送信サービスごとにDKIMを設定した根拠にならない。すべての候補が失効として返ることもある。

## 重大度の基準

送信に使っているドメインと、メールを送らないドメインで基準を分ける。どちらかは聞き取りで決め、分からなければ送信に使っているものとして扱う。

| 観察 | 送信に使うドメイン | 送らないドメイン |
|---|---|---|
| SPFが無い | HIGH | HIGH |
| SPFが2件以上、DNSを引く項目が10回を超える、void lookupが2回を超える、include先にSPFが無い、構文の誤り、ループ（どれもpermerrorで、受信側はSPFを無効として扱い得る） | HIGH | HIGH |
| `+all`（誰でも送信元として認める） | HIGH | HIGH |
| `?all`、または`all`が無い（判定を何もしない） | HIGH | HIGH |
| `~all`で、DMARCが`p=none`か無い | MEDIUM | HIGH（送らないなら`-all`にできる） |
| `~all`で、DMARCが`p=quarantine`か`p=reject` | 情報（Googleは`~all`を勧め、Microsoftは`-all`を勧める。DMARCが強制していれば差は小さい） | MEDIUM |
| `ptr`を使っている | LOW | LOW |
| DMARCが無い | HIGH | HIGH |
| DMARCが2件以上、`p`が無いか不正 | HIGH | HIGH |
| DMARCが`p=none` | MEDIUM（集計レポートを読んで次の段へ進む） | HIGH（送らないなら最初から`p=reject`にできる） |
| `p=quarantine`、`t=y`、または旧仕様の受信側向けに`pct`が100未満 | LOW（段階の途中。`pct`はRFC 9989の受信側には効かない） | MEDIUM |
| `rua`が無い（集計レポートを受け取れない） | MEDIUM | LOW |
| 外部の`rua`の宛先に承認のレコードが無い | MEDIUM（その宛先にはレポートが届かない） | LOW |
| 親のドメインから継承したDMARCで、`sp`か`np`が`none` | MEDIUM | MEDIUM |
| DKIMの鍵が1つも見つからない（候補と聞き取りのselectorで） | 確度が低いので情報。聞き取りで送信サービスのselectorが分かっていて見つからなければHIGH | 対象外 |
| DKIMのRSAの鍵が1024bit未満 | HIGH（検証側が無効として扱う） | 対象外 |
| DKIMのRSAの鍵が1024bit | LOW（2048bitを推奨） | 対象外 |
| DKIMの鍵が失効（`p=`が空）、委任先に鍵が無い | LOW（使っていないselectorなら問題は無い。使っているなら署名が失敗する） | 対象外 |
| DKIMが`invalid`（鍵のレコードの構文が不正、鍵を読めない、タグの重複）、または`multiple`（同じselectorに鍵のレコードが2件以上） | LOW（使っていないselectorの場合）。聞き取りで使用中と確認できたselectorならMEDIUM（署名の検証に失敗する） | 対象外 |
| DKIMが`t=y`（試験中） | LOW | 対象外 |
| null MXと他のMXが混在 | MEDIUM | MEDIUM |
| 送受信ともにしないドメインでnull MXが無い | 対象外 | LOW |
| MTA-STSもTLS-RPTも無い、または`id`が不正・複数 | 情報 | 対象外 |

Gmail・Yahooへの一括送信（1日5,000通以上）があるかを聞き取りで確かめ、ある場合は、SPFとDKIMの両方、DMARCとalignmentが無いことを、配信できなくなる理由としてHIGHに上げる。ワンクリックの配信停止と迷惑メール率は、DNSでは確かめられないので情報に書く。

## DMARCを段階的に強める手順

今の設定がどの段にあるかを判定し、レポートには次の一歩だけを具体的に書く。残りの段は流れとして短く示す。

1. `p=none`と`rua`で集計レポートを受け取る。レポートはXMLで届くので、読み取りのサービスを使うか担当者を決める。
2. 集計レポートから、自社のドメインを名乗って送っている送信元を洗い出す。正規の送信サービスごとに、SPFの`include`とDKIMの署名を設定し、From:のドメインとalignmentが取れていることを確かめる。知らない送信元は、なりすましか、把握していない社内の利用かを確かめる。
3. `p=quarantine`に上げる（まず`t=y`で試す）。`t`は割合ではなく試験モードの`y` / `n`の印である。RFC 9989に従う受信側では、`t=y`にすると`quarantine`は`none`、`reject`は`quarantine`として扱われ、方針が1段弱まる。集計レポートで正規のメールの失敗が無いことを確かめてから、`t=n`にするか`t`を削除する。RFC 9989は`t=y` / `t=n`を`pct=0` / `pct=100`に相当するものとして説明している。`pct`はRFC 9989で削除されたため、同仕様の受信側は`pct`を無視し、公開された`p`を認証に失敗したメールの全通（100%）に適用する（`t=y`なら扱いは1段弱まる）。割合を使うのは旧仕様のRFC 7489に従う受信側だけであり、受信側をまたいだ適用割合は保証できない。旧仕様の受信側向けに`pct`を使いたい場合は`t`と併記してよいが、RFC 9989の受信側では100%に適用されるため、`pct`を安全策として頼らない。
4. `p=reject`（受け取りを拒否する）に上げる。サブドメインは`sp`、存在しないサブドメインは`np`で同じ強さにする。

メールを送らないドメインは、段を踏まずに最初から`v=spf1 -all`と`p=reject`（`rua`は任意）を勧める。null MX（`0 .`）は、聞き取りで送受信ともにしないと確認したドメインに限る。受信している場合や受信の有無が不明な場合は、null MXを勧めない。

## このskillで確かめられないこと

- 送信元のIPが実際にSPFで許可されるか、メールに付いたDKIMの署名が検証に通るか。scriptはDNSの公開レコードの構造だけを見て、メールそのものは見ない。
- alignmentが実際に取れているか。DNSだけでは、送信サービスがどのドメインで署名し、どのアドレスをMAIL FROMに使っているかが分からない。集計レポートで確かめる。
- 組織ドメインの境界。scriptは公開接尾辞の一覧を持たず、RFC 9989のTree Walkで上の階層の`_dmarc`を8回まで引く。上の階層が公開接尾辞で、そこに`psd=y`のDMARCがある場合などは、レポートに限界として書く。
- Tree Walkの途中の階層でDNSの問い合わせが失敗すると、`incomplete`が`true`になり、`failedLevels`に失敗した階層の数が入る。この場合、上の階層からの継承（`inherited: true`）も、レコードが見つからない結果（`status: "none"`）も未確認である。HIGHの「DMARCが無い」や継承した方針を確定した事実として報告せず、「確認の限界」に「途中の階層のDNSの問い合わせに失敗したため、継承の結果は未確認」と書き、確認できたことだけを判定する。
- SPFの`mx`ではMX（メールの受信先）のレコードを読むが、MXホストのA / AAAA（IPv4 / IPv6のアドレス）の名前解決はしない。RFC 7208が上限10回として数えるMXホストごとの問い合わせと、そのホストのvoid lookupは数えないため、`mx`の実際の問い合わせ回数とvoid lookupの回数は報告値より多い可能性がある。
- MTA-STSの方針の本文（`mode`や`mx`）。HTTPSで取る必要があり、このskillはHTTPを使わない。
- 送信量、迷惑メール率、ワンクリックの配信停止、送信IPの逆引き。聞き取りで尋ねる。
