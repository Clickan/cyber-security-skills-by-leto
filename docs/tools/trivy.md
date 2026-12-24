# Trivyで依存ライブラリの脆弱性とIaCの設定ミスを調べる

TrivyはAqua Securityが公開しているスキャナーで、このskill集では[dependency-audit](../../skills/dependency-audit/SKILL.md)が依存ライブラリの既知の脆弱性・ライセンス・SBOM（ソフトウェアの部品表）の確認に、[iac-audit](../../skills/iac-audit/SKILL.md)がDockerfile・Terraform・KubernetesなどのIaC（コードで書いたインフラの設定）の点検に使います。

## なぜTrivyを使うのか

1つのコマンドで、脆弱性、ライセンス、SBOM、IaCの設定ミスの4つを調べられるからです。道具が1つで済むと、入れる手間も、結果の読み方を覚える手間も減ります。lockfileを読むだけなので、`npm install`やビルドを実行せずに点検できます。

skillを2つに分けたのは、通信の有無が違うためです。脆弱性の確認は、最新の脆弱性DBを取りに行きます。IaCの点検は、Trivyに組み込まれたルールだけで動き、通信しません。

次の点検には、別の方法を使います。

- 自分たちが書いたコードの脆弱性は見つけられません。[security-code-review](../../skills/security-code-review/SKILL.md)を使います
- 動いているクラウドの実際の設定は、ここで使うコマンドでは確かめられません。[クラウドのCLI](cloud-cli.md)で読みます
- ファイルに書かれたsecretの検出は、このskill集では[gitleaks](gitleaks.md)に任せています

## どう入れるのか

macOSとLinuxのHomebrewでは、次のコマンドで入ります。

```bash
brew install trivy
```

Debian・Ubuntu・RHELでは、公式のaptとyumのリポジトリを追加して入れます。手順は[公式のインストールのページ](https://trivy.dev/docs/latest/getting-started/installation/)にあります。

## どう使うのか

### 依存ライブラリの脆弱性とライセンス

skillは、脆弱性DBの更新と点検を2回に分けて実行します。次は、引数の要点が分かるように、脆弱性DBの取得元とcacheの場所の指定を省いた形です。

```bash
trivy fs --download-db-only --scanners vuln \
  --config '' --ignorefile '' --quiet \
  --skip-version-check --disable-telemetry --skip-check-update

trivy fs --scanners vuln,license --format json \
  --offline-scan --skip-db-update \
  --config '' --ignorefile '' --quiet \
  --skip-version-check --disable-telemetry --skip-check-update \
  '<プロジェクトの絶対path>'
```

| 引数 | 意味 |
|---|---|
| `--scanners vuln,license` | 脆弱性とライセンスだけを調べる。省くとsecretの検出も動く |
| `--offline-scan` | 依存を特定するためのAPIへの問い合わせを止める |
| `--config ''`と`--ignorefile ''` | 点検するプロジェクトの`trivy.yaml`と`.trivyignore`を読ませない |
| `--skip-version-check`と`--disable-telemetry` | 新しい版の確認と、匿名の利用データの送信を止める |

脆弱性DBは`mirror.gcr.io`から取ります。展開すると1GBを超えるので、初回は通信量とディスクの空きに注意してください。

### SBOMの作成

```bash
trivy fs --format cyclonedx --offline-scan '<プロジェクトの絶対path>'
```

CycloneDX形式のSBOMが出ます。skillは、上の`--config ''`から`--skip-check-update`までの引数も付けて動かします。保存してよいかを聞いてから、作業フォルダの`security-deliverables/sboms/`に書きます。

### IaCの設定ミス

```bash
trivy config --format json \
  --config '' --ignorefile '' --quiet \
  --skip-version-check --disable-telemetry --skip-check-update \
  '<プロジェクトの絶対path>'
```

`--skip-check-update`を付けると、点検のルールを取りに行かず、Trivyに組み込まれたルールで調べます。

## AIエージェントに使わせるときの注意

- `--scanners`を必ず書きます。`trivy fs`の既定は`vuln,secret`で、secretの検出が動くと、見つかった行が出力に入り、そのままAIとの会話に載ります
- IaCの点検はJSONで受け取ります。表の形式では、指摘ごとに元のソースの行が出ます。JSONにもソースの行や、`RUN`の中身を含む説明文が入るので、skillは重要度・ルールのID・題名・直し方・ファイル名・行番号だけを残します
- 点検するプロジェクトの設定ファイルを読ませません。Trivy 0.76では、作業フォルダの`trivy.yaml`に`scan.scanners: [secret]`と書いてあるだけで、脆弱性が1件も出なくなりました。skillは空の一時フォルダで起動し、`TRIVY_`で始まる環境変数も渡しません
- Terraformの外部moduleを取りに行かせません。取得を止める専用の引数がないため、skillはプロキシを接続できない宛先に向け、`git`もTrivyから見えないようにします
- 指摘があってもTrivyの終了コードは0です。終了コードではなく、結果の件数で判断します
- skillは、脆弱性DBの更新に失敗したら、古いDBで続けずに止まります。結果は種類ごとに200件まで渡し、全体の件数は別に示します

## 分からないことと限界

- 出るのは、公開済みの脆弱性だけです。問題の関数を自分のコードが実際に呼んでいるかは判定しません
- `trivy fs`は、jarやwarの中身を調べません。`pom.xml`だけのプロジェクトでは、`--offline-scan`のために間接的な依存が欠けることがあります
- lockfileのないプロジェクトでは、依存が0件になることがあります。0件は「脆弱性なし」を意味しません
- npm・Yarn・pnpmの開発用の依存は、既定では結果に入りません。調べるには、対応している形式で`--include-dev-deps`を付けます
- IaCの点検が見るのは定義ファイルです。実際の環境と食い違っていることがあり、取得しなかった外部moduleの中は未確認です
- ライセンスの分類は、確かめるきっかけです。使ってよいかの法的な判断は、専門家に確認してください

## ライセンスと公式の情報

TrivyはApache License 2.0で公開されています。引数の動きはTrivy 0.76のmacOS版で確かめました。2026年12月24日時点の最新は0.77.0です。

- [Trivyの公式の文書](https://trivy.dev/docs/latest/)
- [GitHubのaquasecurity/trivy](https://github.com/aquasecurity/trivy)
- [trivy fsの引数の一覧](https://trivy.dev/docs/latest/references/configuration/cli/trivy_filesystem/)
- [Node.jsの対応範囲](https://trivy.dev/docs/latest/guide/coverage/language/nodejs/)
- [Javaの対応範囲](https://trivy.dev/docs/latest/guide/coverage/language/java/)
