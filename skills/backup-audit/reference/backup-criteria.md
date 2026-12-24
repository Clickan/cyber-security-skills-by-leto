# バックアップとランサムウェア対策の判定基準

出典の版と日付は、2026-11-01に一次情報で確認した版として固定する。

| 機構名・資料名 | 版・日付 | 使った点 | URL |
|---|---|---|---|
| IPA「中小企業の情報セキュリティ対策ガイドライン」 | 第4.0版。2026-03-27公開、2026-09-30最終更新 | 第4.0版では「バックアップを取ろう!」を足し、従来の情報セキュリティ5か条を情報セキュリティ6か条にした。 | https://www.ipa.go.jp/security/guide/sme/about.html |
| IPA「情報セキュリティ10大脅威 2026」 | 2026-01-29公開 | 組織編の首位は「ランサム攻撃による被害」。11年連続11回目となる。 | https://www.ipa.go.jp/security/10threats/10threats2026.html |
| 警察庁「ランサムウェア対策」 | ページに更新日の表示なし | 頻繁なバックアップと、ネットワークから離したオフライン保管などを勧めている。バックアップまで暗号化される例や復旧に失敗する例を踏まえ、復旧手順の確認も必要としている。 | https://www.npa.go.jp/bureau/cyber/countermeasures/ransom.html |
| CISA、MS-ISACほか「#StopRansomware Guide」 | 2023-09。2020-09のRansomware Guideを改訂 | 暗号化したバックアップをオフラインで持ち、復旧時の可用性・完全性を定期的に検証する。ゴールデンイメージとIaCのテンプレートもオフラインに置く。不変（immutable）の保管や、管理者用と日常用のアカウントの分離も扱う。 | https://www.cisa.gov/stopransomware/ransomware-guide |
| CISA「Back Up Business Data」 | 日付の表示なし | 3-2-1は重要ファイルの複製3つ、媒体2種類、別の場所に1つ。全体と部分の復元を試し、少なくとも7日前まで戻せるようにする。復旧テストでRPO/RTOを見直す。物理的保護・暗号化・オフラインの複製を組み合わせる。 | https://www.cisa.gov/audiences/small-and-medium-businesses/secure-your-business/back-up-business-data |
| NIST IR 8374 Rev. 1「Ransomware Risk Management: A Cybersecurity Framework 2.0 Community Profile」 | 2026-06。旧版IR 8374（2022-02）は2026-06-11に置き換え | ランサムウェアを対象とするCSF 2.0のプロファイルである。 | https://csrc.nist.gov/pubs/ir/8374/r1/final |
| AWS「AWS Backup Vault Lock」、logically air-gapped vault | 版・日付の指定なし | governance modeは十分なIAM権限で解除できる。compliance modeは最低3日の猶予期間後、復旧ポイントがある間はrootユーザーやAWSも変更・削除できない。`DescribeBackupVault`の`Locked`と猶予期間の終わりを示す`LockDate`を併せて見る。logically air-gapped vaultは`VaultType`が`LOGICALLY_AIR_GAPPED_BACKUP_VAULT`で、compliance modeのVault Lockを備える。 | https://docs.aws.amazon.com/aws-backup/latest/devguide/vault-lock.html 、https://docs.aws.amazon.com/aws-backup/latest/devguide/logicallyairgappedvault.html |
| AWS「Amazon S3 Object Lock」 | 版・日付の指定なし | WORMの保管で、S3 Versioningが有効なbucketでのみ使える。compliance modeでは保持期間中、rootユーザーも上書き・削除できない。governance modeは`s3:BypassGovernanceRetention`権限があれば解除できる。 | https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html |
| AWS「Amazon RDS backup retention period」 | 版・日付の指定なし | DBインスタンスの保持期間は0〜35日。0は自動バックアップ無効。作成時の既定はAPI/CLIでは1日、コンソールでは7日。 | https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html |
| Google Cloud「Cloud Storage soft delete」 | 2026-10-30更新 | 対応bucketでは既定で有効。保持の既定は7日で、7〜90日の範囲で変えられる。 | https://docs.cloud.google.com/storage/docs/soft-delete |
| Google Cloud「Bucket Lock / retention policy」 | 2026-10-30更新 | `retention_policy`の`retentionPeriod`は秒数、`isLocked`はロックの有無を示す。 | https://docs.cloud.google.com/storage/docs/using-bucket-lock |
| Google Cloud「Cloud SQL backups」 | 2026-10-26更新 | 自動バックアップの既定は7件。インスタンス削除時のfinal backupは既定で30日残る。enhanced backupsはBackup and DR Serviceを使い、別projectのbackup vaultに保管する。 | https://docs.cloud.google.com/sql/docs/mysql/backup-recovery/backups |

## 未確認

- 3-2-1-1-0（オフラインか不変の複製を1つ、復元テストでエラー0）は業界の慣行として扱う。公的な出典では確認していない。
- 警察庁の統計にある、被害組織のバックアップからの復元の割合は、一次資料（PDF）の本文を確認できなかったため数字を載せない。
- 国家サイバー統括室（NCO。旧NISC）「ストップ！ランサムウェア特設ページ」https://security-portal.cyber.go.jp/stopransomware/ は、ページ自体にバックアップの記載と更新日が見当たらなかった。
- NIST CSF 2.0のPR.DS-11（バックアップを作り、守り、保ち、試す）の文言は第三者のサイトでだけ確かめた。一次情報を確認した文言として引用しない。
- IPAのランサムウェア対策特設ページ（2026-09-17更新）にはバックアップの記載が無かった。
- Google CloudのBackup and DR backup vaultのCLIでの確認方法は確かめていない。エージェントは聞き取りで補う。

## 判定の基準

### 3-2-1と3-2-1-1-0

エージェントは重要データの複製が3つ、媒体が2種類、別の場所に1つあるかを聞く。別のインフラベンダー（本番と別のクラウドやデータセンターの事業者）への複製は「別の場所」に数え、本番の事業者の障害やアカウントの停止にも備えられる点を評価する。ただし、本番と同じ管理者アカウントや資格情報、同じ認証基盤で消せるなら、削除権限の分離の判定は変えない。3-2-1-1-0は追加の目安として示し、公的な必須要件とは書かない。世代数・保持期間・頻度が、侵害の発見までの時間と業務のRPOに足りるかを確かめる。保持の設定だけで復元可能とは判定しない。

### オフラインと不変の複製

エージェントは、ネットワークから切り離した媒体、Vault Lockのcompliance mode、S3 Object Lockのcompliance mode、GCSのロックしたretention policyを候補として確かめる。保持期間と保護の対象も聞き、設定の有効化だけで全バックアップが保護されたとは断定しない。

Vault Lockは`Locked`だけでは足りない。`LockDate`の有無と猶予期間が終わっているかを確認し、不明ならcompliance mode確定とはしない。governance modeは十分な管理者権限で外せるため、不変の複製に数えない。soft deleteも不変の複製には数えない。管理者資格情報の侵害に対する保護を断定できず、保持も7〜90日に限られる。S3のversioningやMFADeleteも、それだけで不変の複製とはしない。

### 削除権限と資格情報の分離

エージェントはバックアップの管理者を本番の管理者と分けているか、同じ資格情報で両方を消せないか、MFAを使っているかを聞く。Active Directoryなど本番と同じ認証基盤にバックアップ先を入れていないかも確認する。アカウント名の違いだけで分離を認定しない。CLIで読めたaccess policyだけでは実効権限全体を証明できない。

### 暗号化と鍵の置き場所

エージェントは暗号化の有無と鍵の種類・保管場所だけを聞き、値は求めない。鍵がバックアップと同じ場所、または本番の管理者だけが持つ場所にあれば指摘する。鍵を失ったときにも復元できる管理体制かを聞き取りで補う。

### 復旧訓練

エージェントは最後に実際に復元した時期、結果、頻度を聞く。少なくとも年1回はこのskillの推奨であり、引用元共通の義務ではない。重要システムを隔離した環境で手順書どおりに復元し、RTO/RPOを満たしたか、データの完全性を確かめたかを記録するよう勧める。既存の手順書は読まず、有無と最終見直し時期だけを聞く。

### RPOとRTO

エージェントはRPO（目標復旧時点）とRTO（目標復旧時間）を業務ごとに決めているかを聞く。不明なら未定と記録し、推測の目標値を埋めない。バックアップの間隔と復旧訓練の実績から、目標を満たせたかを区別する。

### SaaSのデータ

エージェントはGoogle Drive、Microsoft 365、GitHubなどの業務データを確認する。ベンダーのごみ箱や版の履歴は期間が限られ、管理者アカウントを奪われると消せるため、別の保管先を検討するよう勧める。契約やサービスごとの保護範囲は聞き取りで補い、未確認を欠落と扱わない。

Google WorkspaceとMicrosoft 365の保持ポリシー・保持ルールは同じテナント・組織の中にデータを残す仕組みで、別の場所への複製ではない。エージェントはGitHub・Cloudflare・Slackを聞き取りで確かめ、詳細は[cloud-saas-backup.md](cloud-saas-backup.md)を参照する。

### 端末

エージェントはPC・スマートフォンにしか無い業務データと、そのバックアップ先・頻度・復元経験を聞く。同期だけで削除や暗号化も伝わる構成かを確認する。端末の中身は読まない。

### クラウドで見る項目

エージェントは次のフィールドだけを根拠に使い、不明な実効権限や復元実績は聞き取りで補う。設定を変更せず、ARNやaccount IDを文書や指摘に転記しない。

| サービス | 見る項目 | 判定時の注意 |
|---|---|---|
| AWS Backup | `Locked`、`LockDate`、`VaultType`、`MinRetentionDays`、`CopyActions` | 猶予期間とmodeを区別する。コピーは別region・別accountの有無だけをラベルで報告する。 |
| S3 | versioningの`Status`、`MFADelete`、`ObjectLockEnabled`、DefaultRetentionの`Mode` | バックアップ先のbucketだけを見る。オブジェクトは列挙しない。既定の保持設定だけで全オブジェクトの保護を断定しない。 |
| RDS | `BackupRetentionPeriod`、`DeletionProtection`、`StorageEncrypted` | DBインスタンスの保持期間0は自動バックアップ無効。clusterのエンジン差を推測で補わない。削除保護だけで不変とはしない。 |
| Cloud SQL | `backupConfiguration.enabled`、`pointInTimeRecoveryEnabled`、`backupRetentionSettings`、`deletionProtectionEnabled` | backupConfigurationはsettings内、deletionProtectionEnabledもsettings内で確認する。最近のbackupはstatusのみを見る。 |
| GCS | `versioning_enabled`、`soft_delete_policy`、`retention_policy.isLocked` | retentionPeriodの秒数も読む。soft deleteとロック済み保持を区別する。 |
| Azure Recovery Services vault | `immutabilitySettings.state`、`softDeleteState`、`softDeleteRetentionPeriodInDays`、`multiUserAuthorization`、`standardTierStorageRedundancy`、`crossRegionRestore` | `Locked`だけを不変の複製に数える。soft deleteは不変に数えない。 |
| Azure backup policy・item | 保持と頻度、`protectionState`・`lastBackupStatus` | 復旧ポイントを一覧しない。 |
| Azure Backup vault | `immutabilitySettings.state`、`softDeleteSettings.state`、`retentionDurationInDays`、`storageSettings[].type`、`crossRegionRestoreSettings.state` | 保存のポリシーは聞き取りで補う。 |
| Microsoft 365 | `deletedUserPersonalSiteRetentionPeriodInDays` | 削除したユーザーのOneDriveが残る日数で、バックアップではない。保持ポリシーは聞き取りで補う。 |
