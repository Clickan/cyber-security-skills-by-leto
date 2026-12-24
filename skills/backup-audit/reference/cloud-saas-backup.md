# クラウド・SaaSのバックアップの確認

## 出典（2026-11-30に一次情報で確認した）

| 資料名 | 版・日付 | 使った点 | URL |
|---|---|---|---|
| Azure CLI `az backup vault list` / `az backup policy list` / `az backup item list` / `az resource show`のhelp | Azure CLI 2.93.0（coreのコマンド。extensionではない） | 引数の形 | （URLなし。CLIのhelpで確認） |
| Azure SDK `azure-mgmt-recoveryservices`（Azure CLI 2.93.0同梱）のVaultのmodel | 同上 | `securitySettings.immutabilitySettings.state`（Disabled・Unlocked・Locked）、`securitySettings.softDeleteSettings.softDeleteState`（Enabled・Disabled・AlwaysON）と`softDeleteRetentionPeriodInDays`、`securitySettings.multiUserAuthorization`（Enabled・Disabled）、`redundancySettings.standardTierStorageRedundancy`（LocallyRedundant・GeoRedundant・ZoneRedundant）と`crossRegionRestore` | （URLなし） |
| Microsoft Learn「Immutable vault for Azure Backup」 | 2026-11-19更新 | 不変（immutable）の設定は有効にしただけなら元に戻せる。ロックすると戻せなくなり、悪意のある者が不変を外して削除する操作を防ぐ | https://learn.microsoft.com/en-us/azure/backup/backup-azure-immutable-vault-concept |
| Microsoft Learn「Secure by default with soft delete for Azure Backup」 | 2026-11-24更新 | soft deleteの保持は既定で14日、14〜180日に延ばせる | https://learn.microsoft.com/en-us/azure/backup/secure-by-default |
| Microsoft Learn「Backup Vaults - Get」（REST、Microsoft.DataProtection） | api-version 2026-07-01 | Backup vaultの`securitySettings.immutabilitySettings.state`（Disabled・Unlocked・Locked）、`securitySettings.softDeleteSettings.state`（Off・On・AlwaysOn。AlwaysOnは戻せない）と`retentionDurationInDays`、`storageSettings[].type`（LocallyRedundant・GeoRedundant・ZoneRedundant）、`featureSettings.crossRegionRestoreSettings.state` | https://learn.microsoft.com/en-us/rest/api/dataprotection/backup-vaults/get |
| Microsoft Graph「sharepointSettings resource type」 | Graph v1.0、確認2026-11-30 | `deletedUserPersonalSiteRetentionPeriodInDays`は削除したユーザーのOneDriveを残す日数 | https://learn.microsoft.com/en-us/graph/api/resources/sharepointsettings?view=graph-rest-1.0 |
| Microsoft Learn「Create and configure retention policies」 | 2026-11-05更新 | 保持ポリシーの画面はMicrosoft Purview portal > Solutions > Data Lifecycle Management > Policies > Retention policies | https://learn.microsoft.com/en-us/purview/create-retention-policies |
| Google Vault API v1 reference | 確認2026-11-30 | APIのresourceはmatters・matters.exports・matters.holds・matters.holds.accounts・matters.savedQueries・operationsで、保持ルール（retention rules）を読むresourceは無い | https://developers.google.com/workspace/vault/reference/rest |
| Google Workspace Help「Manage retention rules and holds」「How retention works」 | 2026-11-10更新 | 保持ルールの画面はvault.google.comにサインインして「Retention」。既定のルール（default rules）とカスタムのルール（custom rules）があり、カスタムのルールが優先する | https://knowledge.workspace.google.com/vault/retention/manage-retention-rules-and-holds 、https://knowledge.workspace.google.com/vault/retention/how-retention-works |
| Microsoft Graph「Get sharepointSettings」 | Graph v1.0、2026-01-20更新、確認2026-12-01 | 委任権限の最小は`SharePointTenantSettings.Read.All`。委任のときログインする人はGlobal ReaderかSharePoint Administratorのロールを持つ | https://learn.microsoft.com/en-us/graph/api/sharepointsettings-get?view=graph-rest-1.0 |
| Microsoft Learn「Azure built-in roles for Storage」のBackup Reader | 2026-11-26更新 | Backup Readerは`Microsoft.RecoveryServices/Vaults/read`・`Vaults/backupPolicies/read`・`Vaults/backupProtectedItems/read`と`Microsoft.DataProtection/backupVaults/read`を含む。`Microsoft.Resources`のactionは含まない。アラートを解決する`Vaults/monitoringAlerts/write`も含む | https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/storage#backup-reader |
| Microsoft Learn「Azure built-in roles for General」のReader | 2026-11-26更新 | Readerはcontrol planeのすべての読み取り（`*/read`）を持ち、変更はできない | https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/general#reader |
| Microsoft Learn「Manage Backups with Azure role-based access control」「Understand scope for Azure RBAC」 | 2026-10-27更新、2026-11-26更新 | Backupの組み込みロールはRecovery Services vaultとBackup vaultの両方に効く。ロールの割り当ては上のscope（subscription）から下のscope（resource group・resource）に継承される | https://learn.microsoft.com/en-us/azure/backup/backup-rbac-rs-vault 、https://learn.microsoft.com/en-us/azure/role-based-access-control/scope-overview |

## 未確認

- Recovery Services vaultの`softDeleteState`の`AlwaysON`を戻せないことは、SDKの値の名前から読んだだけで、一次情報の説明では確かめていない。Backup vaultの`AlwaysOn`はRESTの資料で確かめた。
- 保持ロック（Preservation Lock）が管理者でも外せないこと、Resource Guardが重要な操作に別の承認を求めること、Microsoft 365 Backupが別料金であることは、このファイルの出典では確かめていない。聞き取りで補い、断定しない。
- 保持ラベル、訴訟ホールド、Microsoft 365 Backup、Resource Guard、Backup vaultのポリシーの画面の表記は確かめていない。
- Azureの6つのコマンドがそれぞれどのactionを要するかの対応と、コマンドごとの最小のロールは確かめていない。Backup Readerだけで`az resource list`の一覧が返るか、subscriptionより狭いscope（resource groupなど）の割り当てで一覧に何が返るかも確かめていない。

## サービスごとの経路

依頼でサービスの指定がなければ、Google Cloud、AWS、Azure、Cloudflare、GitHub、Google Workspace、Microsoft 365、Slack、「どれも使っていない」、自由記述から複数選べる形で聞く。依頼や回答で利用者が挙げたサービスだけを確認する。CLIで読むか、どのサービスを読むかは別に聞いて回答を待つ。手順3に読み取りの手順があり、利用者が同意したサービスだけを読む。

| サービス | CLIで読むもの | 聞き取りで補うもの |
|---|---|---|
| Azure | Recovery Services vaultとそのbackup policy、保護しているitemの状態。Backup vaultの不変・soft delete・冗長性。ログインする人は、監査するsubscriptionのscopeでReader（`*/read`）を持つこと。Backup Readerは両方のvaultとbackup policy・保護しているitemの読み取りを含むが、`Microsoft.Resources`のactionを含まないため、`az resource list`まで通るかは未確認。権限で断られた確認は「権限不足で未確認」とし、ロールを足すかはユーザーに任せる | Backup vaultの保存のポリシー。`az dataprotection`はAzure CLIのextensionで、このskillはextensionを入れたり使ったりしない。`az rest`も使わない。Resource Guard（複数ユーザー承認の守り）の持ち主が本番の管理者と分かれているかも聞く。 |
| Microsoft 365 | `m365 status`とSharePoint設定の`deletedUserPersonalSiteRetentionPeriodInDays`だけ。saas-auditの準備で付けた4つの委任権限の1つ`SharePointTenantSettings.Read.All`で読める範囲。ログインする人はGlobal ReaderかSharePoint Administratorのロールを持つこと（saas-auditの`reference/microsoft-365.md`の表と同じ） | Purviewの保持ポリシーと保持ラベル、保持ロック（Preservation Lock）、訴訟ホールド、Microsoft 365 Backupや他社のバックアップ製品の有無。既存の4権限の範囲外で、このskillは権限を足して読まない。 |
| Google Workspace | 聞き取りだけ。`saas-audit`の準備で付けるのはDirectory APIの読み取りの2つのscopeだけで、Vault APIには保持ルールを読むresourceが無い。このskillから`gws`を実行しない。 | Vaultの保持ルール・ホールド、バックアップの有無と管理権限 |
| GitHub・Cloudflare・Slack | 対象外（聞き取りで確かめる）。CLIもreaderも使わない。 | 下のサービスごとの質問で複製・保持・復元の実態を聞く。 |

AzureのsubscriptionとMicrosoft 365のテナントは依頼にあるものを使い、無ければ聞いて待つ。CLIの設定から探さない。未ログイン・CLIが無い・権限で断られた場合は聞き取りで続け、該当の確認を「未確認」として理由を残す。AIエージェントのsandboxかネットワークの制限で止まったら、CLIの確認を中止し、手順3の定型文を伝える。別の方法での再試行、権限昇格の要求、迂回はしない。該当の確認を「未確認」として聞き取りで続ける。手順3にある読み取り専用のコマンドだけを使い、認証を行わず、tokenを表示・保存せず、資格情報ファイルを開かない。

## 聞き取りの項目

エージェントは設定を見てもらい、値・有無・役割と人数だけを聞く。設定の変更は頼まず、名前・メールアドレス・tokenを求めない。画面の確認日は下表に示す。表記が変わっていたら近い名前を探してもらい、見つからなければ「未確認」とする。画面の出典が無い項目は口頭で聞き、メニュー名を推測で足さない。

| サービス・項目 | 開く画面・確認日 | ユーザーに聞くこと |
|---|---|---|
| Microsoft 365の保持ポリシー | Microsoft Purview portal > Solutions > Data Lifecycle Management > Policies > Retention policies（確認2026-11-30、資料は2026-11-05更新） | 「Exchange・SharePoint・OneDrive・Teamsのどれに保持ポリシーがありますか。保持する期間と、期間の後に削除する設定かを教えてください」「保持ポリシーに保持ロック（Preservation Lock。管理者でも外せなくする設定）をかけていますか」 |
| Microsoft 365の保持ラベル・訴訟ホールド | 聞き取り（画面の表記は未確認） | 「保持ラベルや訴訟ホールドを使っていますか。対象と保持する期間を教えてください」 |
| Microsoft 365のバックアップ | 聞き取り（画面の表記は未確認） | 「Microsoft 365 Backup（別料金のバックアップ機能）や他社のバックアップ製品を使っていますか。使っていれば、その管理者は普段のMicrosoft 365の管理者と分かれていますか」 |
| Microsoft 365の保持の管理権限 | 保持ポリシーの画面は上記と同じ。権限の画面の表記は未確認 | 「保持ポリシーを変更・削除できるのは誰（役割と人数）ですか」 |
| Google Workspaceの保持ルール | vault.google.comにサインインして「Retention」（確認2026-11-30、資料は2026-11-10更新） | 「Gmail・Drive・Chatなどのサービスごとに既定の保持ルールはありますか。保持する期間と、期間の後に削除する設定かを教えてください」「組織部門ごとのカスタムの保持ルールやホールド（holds）はありますか」 |
| Google Workspaceのバックアップ | 聞き取り（画面の表記は未確認） | 「Google Workspaceのデータを他社のバックアップ製品や別の保管先に複製していますか」 |
| Google WorkspaceのVaultの権限・プラン | 聞き取り（権限の画面の表記は未確認） | 「Vaultの保持ルールを変更できるのは誰（役割と人数）ですか」。Vaultを使えないプランと確認できたら「Vaultの無いプラン」と記録し、プランを推測で決めない。 |
| AzureのBackup vaultの保存のポリシー | Azure portalのBusiness Continuity CenterまたはBackup centerのBackup policies（2026-11-30時点で表記は未確認。見つからなければ「未確認」） | 「Backup vaultのバックアップポリシーの保持期間と頻度を教えてください」 |
| AzureのResource Guard | 聞き取り（画面の表記は未確認） | 「Recovery Services vaultまたはBackup vaultでResource Guard（複数ユーザー承認）を使っていますか。Resource Guardを管理する人は、vaultの管理者と別の人ですか」 |
| AzureのCLIで読めなかった・断られた設定 | 聞き取り（追加の画面名は未確認） | 「vaultの不変の設定はLocked・Unlocked・Disabledのどれですか。soft deleteの状態と保持日数、冗長性、保持期間と頻度、保護の状態を分かる範囲で教えてください」。読めた値と聞き取りの答えを区別し、拒否の理由を残す。 |
| GitHub（対象外（聞き取りで確かめる）） | 聞き取り（画面の指定なし） | 「リポジトリ（コード・Issue・Wiki・Actionsの設定）を、GitHubとは別の場所に複製していますか（ミラー、定期のclone、エクスポートなど）。頻度と保管先を教えてください」「組織の所有者アカウントを乗っ取られても消せない複製はありますか」「その複製から実際に戻したことはありますか」 |
| Cloudflare（対象外（聞き取りで確かめる）） | 聞き取り（画面の指定なし） | 「DNSのゾーン、WAF、Workers・Pagesなどの設定を、Terraformなどのコードやエクスポートで別に持っていますか」「R2やD1などに置いたデータを別の場所に複製していますか」「アカウントを乗っ取られたときに、設定を作り直す手順はありますか」 |
| Slack（対象外（聞き取りで確かめる）） | 聞き取り（画面の指定なし） | 「メッセージとファイルの保持期間をどう設定していますか」「エクスポートを取っていますか。プランによって取れる範囲が違うので、取れる範囲も教えてください」「業務に要る情報がSlackにしか無い状態になっていますか。別の保管先はありますか」 |

## 判定の観点

エージェントは読めた値と聞き取りの答えを区別し、`backup-criteria.md`の3-2-1、オフラインと不変の複製、削除権限の分離、復旧訓練の基準に当てる。設定が読めないことだけで対策の欠落とは判定しない。3つの複製と2種類の媒体、別の場所の有無は聞き取りで補い、保持や冗長性の設定だけで3-2-1を満たすとは判定しない。

### Azure

Recovery Services vaultとBackup vaultの不変は`Locked`だけを不変の複製の候補に数える。`Unlocked`は十分な権限で外せるので、AWSのgovernance modeと同じく不変の複製に数えない。`Disabled`は不変なしとする。候補となる場合も、保持期間と保護するデータを聞く。

Backup vaultのsoft deleteが`AlwaysOn`なら外せない（RESTの資料で確かめた範囲）。Recovery Services vaultの`AlwaysON`が外せないことは一次情報で確かめていないので断定せず、soft deleteを無効に戻せない設定にしたかを聞き取りで補う。どちらのvaultでもsoft deleteの保持は14〜180日に限られ、それだけで不変の複製とはしない。GCSのsoft deleteと同じ扱いにする。

`multiUserAuthorization`が`Enabled`なら、Resource Guardで重要な操作に別の承認が要る。エージェントはResource Guardの持ち主が本番の管理者と別かを聞き取りで確かめ、値だけで削除権限の分離を認定しない。

冗長性`LocallyRedundant`は同じregionの中だけの複製である。`GeoRedundant`と`crossRegionRestore`（Backup vaultは`crossRegionRestoreSettings.state`）が`Enabled`なら別regionへの複製の候補だが、同じsubscriptionと同じ管理者のままなら削除権限の分離の判定は変えない。

backup policyは保持期間（日・週・月・年の保持）と頻度を読み、侵害の発見までの時間とRPOに足りるかを聞き取りと合わせて見る。Backup vaultの保存のポリシーは聞き取りで補う。保持の設定だけで復元できるとは判定せず、最後に実際に戻した時期と結果、RPO/RTOを満たしたかを聞く。

保護しているitemの`lastBackupStatus`が失敗のものは、バックアップが取れていない可能性として聞き取りで確かめる。`protectionState`も根拠にする。itemの一覧はバックアップの対象の網羅を示さないので、保護していない重要なリソースがあるかは聞き取りで確かめる。復旧ポイントを一覧しない。

### Microsoft 365とGoogle Workspace

Microsoft 365の`deletedUserPersonalSiteRetentionPeriodInDays`は削除したユーザーのOneDriveが残る日数で、バックアップではない。

Microsoft 365とGoogle Workspaceの保持ポリシー・保持ルールは、同じテナント・同じ組織の中にデータを残す仕組みで、別の場所への複製ではない。保持ロック（Preservation Lock）が確認できない保持は、管理者のアカウントを奪われると外せる。エージェントは管理権限と保持期間を聞き、ベンダーのごみ箱・保持だけに頼っている場合は既存のSEVERITY GUIDELINESのLOW（SaaS data relying only on the vendor's recycle bin）に当てる。

Google Workspaceのカスタムの保持ルールは既定のルールに優先するので、エージェントは両方の対象と期間を聞く。Vaultの無いプランは確認できた場合だけ記録する。他社製品や別の保管先への複製がある場合は、本番と別の削除権限・資格情報か、オフラインか不変の複製かを確かめる。保持や製品の導入だけで復元できるとは判定せず、復旧訓練の実績を聞く。

### GitHub・Cloudflare・Slack

GitHub・Cloudflare・Slackは対象外なので、CLIで確かめていないことを「未確認の観点」には入れず、聞き取りの答えを根拠にする。答えが分からなければ未確認とする。エージェントは別の保管先と頻度、同じ管理者に消されない複製の有無、実際に戻した経験を既存の基準に当て、聞き取りだけで得た根拠であることを残す。
