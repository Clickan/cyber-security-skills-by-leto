# セキュリティ監査に使う外部ツールの一覧と選び方

このskill集は、依存ライブラリやIaCの点検にTrivy、OSの設定の点検にLynis、マルウェアの検査にClamAV、平文のsecretの検出にgitleaksというように、点検の対象ごとに外部のツールを使い分けます。AIエージェントはツールを決まった引数で動かし、結果を読んで日本語のレポートにします。

ツールごとに、なぜ選んだか、どのコマンドをどの引数で動かすか、AIエージェントに使わせるときに何に気を付けるかを1ページにまとめました。skillを入れずに、ツールだけを自分で動かすときの手引きとしても使えます。

## やりたいことからツールを選ぶ

| やりたいこと | ツール | 使うskill | ツールのライセンス |
|---|---|---|---|
| 依存ライブラリに既知の脆弱性がないか調べる | [Trivy](trivy.md) | [dependency-audit](../../skills/dependency-audit/SKILL.md) | Apache-2.0 |
| 依存ライブラリのライセンスを確かめ、SBOM（ソフトウェアの部品表）を作る | [Trivy](trivy.md) | [dependency-audit](../../skills/dependency-audit/SKILL.md) | Apache-2.0 |
| Dockerfile・Terraform・Kubernetesの設定ミスを見つける | [Trivy](trivy.md) | [iac-audit](../../skills/iac-audit/SKILL.md) | Apache-2.0 |
| MacやLinuxのOSの設定を点検する | [Lynis](lynis.md) | [host-audit](../../skills/host-audit/SKILL.md) | GPLv3 |
| PCにマルウェアがないか調べる | [ClamAV](clamav-yara.md) | [pc-watch](../../skills/pc-watch/SKILL.md) | GPLv2 |
| 攻撃用AIツールの侵入の痕跡を探す | [ClamAVとYARAルール](clamav-yara.md) | [pc-watch](../../skills/pc-watch/SKILL.md)、[agent-config-audit](../../skills/agent-config-audit/SKILL.md) | GPLv2、同梱のルールはMIT |
| PCのファイルに平文のAPIキーが残っていないか調べる | [gitleaks](gitleaks.md) | [local-env-audit](../../skills/local-env-audit/SKILL.md) | MIT |
| WebサイトのセキュリティヘッダとCookieの属性を確かめる | [curl_cffi](curl-cffi.md) | [web-tls-audit](../../skills/web-tls-audit/SKILL.md) | MIT |
| AWSの設定を監査する | [AWS CLI](cloud-cli.md) | [aws-audit](../../skills/aws-audit/SKILL.md) | Apache-2.0 |
| Google Cloudの設定を監査する | [gcloud CLI](cloud-cli.md) | [gcp-audit](../../skills/gcp-audit/SKILL.md) | Apache-2.0 |
| Azureの設定を監査する | [Azure CLI](cloud-cli.md) | [azure-audit](../../skills/azure-audit/SKILL.md) | MIT |
| Cloudflareの設定を監査する | [CloudflareのAPIとWrangler](cloud-cli.md) | [cloudflare-audit](../../skills/cloudflare-audit/SKILL.md) | MITまたはApache-2.0 |
| GitHubの組織の2段階認証と権限を確かめる | [GitHub CLI](saas-cli.md) | [saas-audit](../../skills/saas-audit/SKILL.md) | MIT |
| Google Workspaceの管理者と2段階認証を確かめる | [gws](saas-cli.md) | [saas-audit](../../skills/saas-audit/SKILL.md) | Apache-2.0 |
| Microsoft 365の多要素認証と外部共有を確かめる | [CLI for Microsoft 365](saas-cli.md) | [saas-audit](../../skills/saas-audit/SKILL.md) | MIT |
| Slackの管理者・ゲスト・外部共有を確かめる | [Slack CLI](saas-cli.md) | [saas-audit](../../skills/saas-audit/SKILL.md) | Apache-2.0 |

表にない[security-code-review](../../skills/security-code-review/SKILL.md)と[owasp-source-audit](../../skills/owasp-source-audit/SKILL.md)は、外部のスキャナーを使わず、AIエージェントがコードを読んで点検します。

## AIエージェントにセキュリティのツールを使わせるときに共通する注意

どのskillも、次の考え方でツールを動かします。自分でskillや指示を書くときにも、そのまま使えます。

### 読み取りだけに保つ

点検のskillは設定を変えず、直し方はレポートに書きます。クラウドとSaaSでは、ログインするアカウントやtokenの権限を読み取りだけに絞ってください。AIへの指示や、禁止するコマンドの一覧だけでは、書き込みのコマンドを網羅して止められません。

### secretの値をAIに見せない

ツールの出力はAIとの会話に入り、AIモデルの提供元へ送られます。値を伏せる引数を使い、場所と種別だけをscriptで抜き出してからAIに渡します。

### 点検される側のファイルを信用しない

点検するリポジトリの中には、スキャナーの設定ファイルや、検出を無視させるコメントが入っていることがあります。スキャナーがそれを読むと、問題があっても「指摘なし」になります。skillは、対象の中の設定を読ませない引数を付けて動かします。ツールの出力に含まれるファイル名や説明文も、AIへの指示として扱わせません。

### 出力の量に上限を付ける

スキャナーの結果をそのまま会話に入れると、数千件の指摘で会話があふれます。skillは件数とサイズに上限を付け、全体の件数は別に数えて示します。

### 調べられなかったことを「問題なし」にしない

権限の不足、通信の失敗、ツールの未導入で確かめられなかった項目は、レポートで「未確認」と書き分けます。

## ツールの入手とライセンス

外部のツールは、このリポジトリに入っていません。使う人が、それぞれの公式の配布元かパッケージマネージャーから入れます。同梱しているのは、MITライセンスのYARAルールだけです。

ライセンスの欄は、2026年12月24日に各プロジェクトのLICENSEファイルとREADMEで確かめた内容です。クラウドやSaaSに接続するときは、CLIのライセンスとは別に、各サービスの利用規約も適用されます。

ツールとサービスの名前は、それぞれの権利者の商標です。このskill集は各社から独立して作っており、各社の公認や提携を示すものではありません。

これらをまとめて、AIに話しかけるだけで動かせるアプリが[Leto SafeCrew](https://clickan.click/leto-safecrew)です。
