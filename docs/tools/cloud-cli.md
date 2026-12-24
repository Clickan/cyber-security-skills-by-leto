# AWS・Google Cloud・Azure・Cloudflareの設定をCLIで監査する

AWS CLI、gcloud CLI、Azure CLIは、クラウドの設定を読み書きする各社の公式のコマンドで、このskill集では[aws-audit](../../skills/aws-audit/SKILL.md)、[gcp-audit](../../skills/gcp-audit/SKILL.md)、[azure-audit](../../skills/azure-audit/SKILL.md)が、公開範囲・権限・ログの設定を読むために使います。Cloudflareは、[cloudflare-audit](../../skills/cloudflare-audit/SKILL.md)が公式のAPIから読みます。

## なぜ公式のCLIを使うのか

管理画面で見る設定と同じものを、クラウドのAPIから直接読めるからです。ログインと権限の管理は各社の仕組みに任せられ、監査のための新しいサービスにクラウドの権限を渡さずに済みます。

ほかの方法が合うのは、次の場合です。

- 多数のアカウントをまとめて点検するには、件数の上限がない仕組みが要ります。skillが読むのは、リソースの種類ごとに20件までです
- Terraformなどの定義ファイルの点検には、[Trivy](trivy.md)を使います
- 攻撃を受けたかどうかは、ログを読んで調べます。skillが確かめるのは設定だけです

## どう入れるのか

| CLI | macOSでの入れ方 | 公式の手順 |
|---|---|---|
| AWS CLI | 公式のインストーラー、または`brew install awscli` | [AWSの手順](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) |
| gcloud CLI | `brew install --cask gcloud-cli` | [Google Cloudの手順](https://docs.cloud.google.com/sdk/docs/install-sdk) |
| Azure CLI | `brew install azure-cli` | [Microsoftの手順](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) |
| Wrangler | `npm install -g --ignore-scripts wrangler` | [Cloudflareの手順](https://developers.cloudflare.com/workers/wrangler/install-and-update/) |

gcloud CLIのHomebrew版は、コミュニティが管理しているとGoogleが説明しています。

Wranglerは、Cloudflareの公式の手順ではプロジェクトごとに入れます。cloudflare-auditが探すのは`/opt/homebrew/bin`、`/usr/local/bin`、`/usr/bin`の3か所なので、表には全体に入れるコマンドを載せました。nvmなどでNode.jsを入れたPCでは、この3か所に入らないことがあります。`--ignore-scripts`は、導入のときにパッケージのscriptを動かさない指定です。読み取り用のAPI tokenを使うなら、Wranglerは要りません。

ログインは、AIに頼まず自分のターミナルで行います。AWSは`aws login`か`aws sso login`で、`aws login`はAWS CLI 2.32.0以上で使えます。gcloudは`gcloud auth login`、Azureは`az login`、Wranglerは`wrangler login`です。

## どう使うのか

skillは、1回に1つの読み取りコマンドを実行します。ここでは、観点ごとに代表の1つを示します。全部のコマンドは、各skillのSKILL.mdにあります。

### AWS

```bash
aws sts get-caller-identity --query Account --output text --no-cli-pager --region '<リージョン>'
aws s3api get-public-access-block --bucket '<バケット>' --output json --no-cli-pager --region '<バケットのリージョン>'
aws iam get-account-summary --output json --no-cli-pager --region '<リージョン>'
aws ec2 describe-security-groups --output json --no-cli-pager --region '<リージョン>'
aws cloudtrail describe-trails --output json --no-cli-pager --region '<リージョン>'
```

順に、対象のアカウント、S3の公開の防止、ルートユーザーの多要素認証とアクセスキー、外に開いた通信、操作ログを確かめます。`--no-cli-pager`は、結果がページ送りの画面に入って止まるのを防ぎます。

### Google Cloud

```bash
gcloud projects get-iam-policy '<プロジェクトID>' --format=json --project '<プロジェクトID>' --quiet
gcloud iam service-accounts keys list --iam-account '<アカウント>' --managed-by=user --format=json --project '<プロジェクトID>' --quiet
gcloud compute firewall-rules list --format=json --project '<プロジェクトID>' --quiet
gcloud storage buckets get-iam-policy 'gs://<バケット>' --format=json --project '<プロジェクトID>' --quiet
```

順に、プロジェクトの権限、利用者が作って管理しているサービスアカウントの鍵、ファイアウォール、バケットの公開範囲を確かめます。`--project`を毎回書き、既定のプロジェクトとの取り違えを防ぎます。

### Azure

```bash
az storage account list --query '[].{id:id,name:name,resourceGroup:resourceGroup,allowBlobPublicAccess:allowBlobPublicAccess,https:enableHttpsTrafficOnly,tls:minimumTlsVersion,publicNetworkAccess:publicNetworkAccess,networkRuleSet:networkRuleSet}' --subscription '<ID>' --output json --only-show-errors
az network nsg list --query '[].{name:name,resourceGroup:resourceGroup,securityRules:securityRules,defaultSecurityRules:defaultSecurityRules}' --subscription '<ID>' --output json --only-show-errors
az role assignment list --all --include-inherited --fill-principal-name false --query '[].{role:roleDefinitionName,scope:scope,principalId:principalId,principalType:principalType,condition:condition}' --subscription '<ID>' --output json --only-show-errors
```

順に、ストレージの公開と暗号化、ネットワークの規則、権限の割り当てを確かめます。`--query`で必要な項目だけを選び、`--fill-principal-name false`で利用者の名前を取りに行かせません。

### Cloudflare

```bash
node '<skillのフォルダ>/scripts/read-config.mjs' '<アカウントID>'
```

同梱のscriptが、`api.cloudflare.com`へ読み取りのGETだけを送ります。確かめるのは、SSLのモード、HTTPSへの転送、HSTS、WAFのマネージドルール、DNSのプロキシ、アカウントの2段階認証の強制です。環境変数の`CLOUDFLARE_API_TOKEN`に読み取り用のtokenがあればそれを使い、なければログイン済みのWranglerから認証を受け取ります。

## AIエージェントに使わせるときの注意

- ログインする側の権限を、読み取りだけにします。これが一番確かな守りです。CLIは変更も削除もできる道具で、AIへの指示や禁止コマンドの一覧では、書き込みを網羅して止められません
- 対象を1つに決めてから始めます。複数のアカウントに入れる人は、取り違えを防ぐため、IDを最初に伝えてください
- 秘密の値が返るコマンドを使わせません。Secrets Managerの値、関数の環境変数、起動script、ストレージの中のファイルは読みません。Google Cloudの仮想マシンは、起動scriptが結果に入らないように項目を絞って一覧を取ります
- 資格情報のファイルを開かせず、tokenをチャットに貼りません。環境変数で渡すときは、AIエージェントを起動する前に自分のターミナルで設定します
- リソースの種類ごとに20件までに絞ります。残りは件数を示し、未確認とします
- リソースの名前やタグを、AIへの指示として扱わせません。他人が書いた文字列が入ることがあるためです
- 確認を求められても、APIの有効化に同意させません。gcloudは、無効なAPIを使うと有効にするかを尋ねることがあります。skillは`--quiet`を付け、無効なAPIの項目は未確認にします

## 分からないことと限界

- 権限が足りない項目は未確認になります。読めないことは、設定がないことを意味しません
- AWSは、S3とIAMを除き、指定した1つのリージョンだけを調べます
- 読めるのは今の設定です。過去の状態や、実際に攻撃されたかは分かりません
- CloudflareのOAuthのログインでは、DNSやWAFを読む権限が足りないことがあります。必要な権限は[出典の一覧](../../skills/cloudflare-audit/reference/sources.md)にあります
- 各社のセキュリティの診断サービスや、専門家の監査の代わりにはなりません

## ライセンスと公式の情報

AWS CLIとgcloud CLIはApache License 2.0、Azure CLIはMITライセンスです。gcloud CLIのLICENSEファイルには、接続するGoogle Cloudの製品の規約も適用されると書かれています。Wranglerは、MITかApache License 2.0のどちらかを選べます。

- [AWS CLIのコマンドの一覧](https://docs.aws.amazon.com/cli/latest/reference/)と[aws/aws-cli](https://github.com/aws/aws-cli)
- [gcloud CLIのコマンドの一覧](https://docs.cloud.google.com/sdk/gcloud/reference)
- [Azure CLIのコマンドの一覧](https://learn.microsoft.com/en-us/cli/azure/reference-index)と[Azure/azure-cli](https://github.com/Azure/azure-cli)
- [CloudflareのAPIの一覧](https://developers.cloudflare.com/api/)と[cloudflare/workers-sdk](https://github.com/cloudflare/workers-sdk)
