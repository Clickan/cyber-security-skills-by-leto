# Google Workspace

指定された組織の2段階認証（2SV）、管理者権限、外部共有、外部の利用者、サードパーティのアプリ連携を確認する。Directory APIでユーザーと役割を読み、組織の設定は管理コンソールで聞き取る。

## 出典

出典は2026-11-01に一次情報で確認した。CLIの確認版はgws 0.22.5（2026-03-31公開、以後releaseなし）。Googleの公式サポート外でv1.0未満のため、コマンドの形が変わることがあり、動かなければ聞き取りに切り替える。

| 資料名 | 版・日付 | このファイルでの使い道 | URL |
|---|---|---|---|
| googleworkspace/cli README | v0.22.5、2026-11-01確認 | 公式サポート外、Manual OAuth setup、認証 | https://github.com/googleworkspace/cli |
| Homebrew googleworkspace-cli | stable 0.22.5、同日確認 | インストール | https://formulae.brew.sh/formula/googleworkspace-cli |
| parse_service_and_version | v0.22.5、321〜346行 | --api-versionでDirectory APIを指定する根拠 | https://github.com/googleworkspace/cli/blob/v0.22.5/crates/google-workspace-cli/src/main.rs#L321-L346 |
| SERVICES / resolve_service | v0.22.5、56行・142〜157行 | admin-reportsのalias、adminが登録名でないこと | https://github.com/googleworkspace/cli/blob/v0.22.5/crates/google-workspace/src/services.rs#L56 、https://github.com/googleworkspace/cli/blob/v0.22.5/crates/google-workspace/src/services.rs#L142-L157 |
| Directory API呼び出しのissue 473 | 2026-11-01確認 | admin-reportsと--api-versionの回避策 | https://github.com/googleworkspace/cli/issues/473 |
| Directory API Users / search users | 同日確認 | 2SV・管理者fieldと検索条件、反映の遅れ | https://developers.google.com/workspace/admin/directory/reference/rest/v1/users 、https://developers.google.com/workspace/admin/directory/v1/guides/search-users |
| Directory API roles / roleAssignments | 同日確認 | 役割と割り当て、読み取りscope | https://developers.google.com/workspace/admin/directory/reference/rest/v1/roles/list 、https://developers.google.com/workspace/admin/directory/reference/rest/v1/roleAssignments/list |
| Cloud Identity Policy API | 同日確認 | Driveの設定を聞き取りにする理由 | https://docs.cloud.google.com/identity/docs/concepts/overview-policies |
| Deploy 2-step verification / user reports security | 2026-10-26更新、2026-11-01確認 | 強制と登録状況の画面 | https://knowledge.workspace.google.com/admin/security/deploy-2-step-verification 、https://knowledge.workspace.google.com/admin/reports/user-reports-security |
| View role assignments and privileges | 同版・同日確認 | 管理者ロールの画面 | https://knowledge.workspace.google.com/admin/users/view-role-assignments-and-privileges |
| Manage external sharing | 同版・同日確認 | Drive共有と訪問者共有の聞き取り | https://knowledge.workspace.google.com/admin/drive/manage-external-sharing-for-your-organization |
| Control third-party and internal apps | 同版・同日確認 | API controlsの画面 | https://knowledge.workspace.google.com/admin/apps/control-which-third-party-and-internal-apps-access-google-workspace-data |
| Groups organization-wide policies | 同版・同日確認 | Groupsの外部メンバー設定 | https://knowledge.workspace.google.com/admin/groups/set-organization-wide-policies-for-using-groups |

## 観点と経路

| 観点 | CLIで読めること・要る権限 | 聞き取りになること |
|---|---|---|
| 2段階認証の強制と未設定のアカウント | usersのisEnrolledIn2Sv、isEnforcedIn2Sv。user.readonlyのscopeとユーザーを読める管理者 | 組織・組織部門の2SV強制設定。ユーザーごとの強制状態とは区別 |
| 管理者権限の付与状況 | usersのisAdmin、isDelegatedAdmin。rolesとroleAssignmentsはrolemanagement.readonly | 人数の必要性、CLIで読めない割り当て |
| 外部との共有設定 | この手順のgwsでは読まない | Driveの外部共有・許可ドメイン・警告・訪問者共有 |
| 外部の利用者 | Groupsの外部メンバーはこの手順では読めない | Groups for Businessの外部メンバー許可と人数 |
| サードパーティのアプリ連携 | この手順では読めない | API controlsのアクセス制限と許可状況 |

## CLIで読む

### 準備（ユーザーが行う）

ユーザーが次でインストールする。agentは実行しない。

```text
brew install googleworkspace-cli
```

ユーザーがGoogle CloudコンソールでOAuth（外部アプリへの認可方式）のクライアントを準備する。

1. プロジェクトを選ぶ。無ければ新しく作る。
2. Admin SDK APIを有効にする。
3. OAuth同意画面でアプリ名とサポートのメールアドレスを入れる。Google Workspaceのアカウントなら「内部」、それ以外は「外部」を選び、自分をテストユーザーに追加する。
4. デスクトップアプリ型のOAuthクライアントを作り、JSONをダウンロードする。`~/.config/gws/client_secret.json`に置き、自分のターミナルで`chmod 600 ~/.config/gws/client_secret.json`を実行する。secretはチャットに貼らない。

agentは準備やログインを実行せず、資格情報ファイルを開かず、資格情報ディレクトリも一覧取得・検索しない。

ユーザーは作業dirとすべての親dirに`.env`が無い場所で、自分のターミナルから次の読み取りscope2つだけでログインする。

```sh
gws auth login --scopes https://www.googleapis.com/auth/admin.directory.user.readonly,https://www.googleapis.com/auth/admin.directory.rolemanagement.readonly
```

ログインする人はユーザー情報を読める管理者とする。特権管理者、またはUsersの読み取り権限を持つ委任管理者を想定するが、委任管理者に要る権限の詳細は推論で未確認。403になった場合は権限を確認してもらう。

gwsは起動時に作業dirとその親の`.env`を読む。agentは最初のgwsコマンドの前に、作業dirからルートまで各dirで`ls -ld '<絶対path>/.env'`を1回のtool呼び出しにつき1コマンドずつ実行し、存在だけを確認する。中身は開かない。1つでも存在するか、不在を確認できなければCLI経路を止める。作業dirにもすべての親dirにも`.env`が無い場所でエージェントを起動し直すか、聞き取りにするかをユーザーに選んでもらう。agentは`.env`を作らず、`GOOGLE_WORKSPACE_CLI_*`を設定しない。認証情報を環境変数で差し替えたり、資格情報を開いたりして回避しない。

### 最初の確認

```sh
gws admin-reports --api-version directory_v1 users list --params '{"customer":"my_customer","maxResults":1,"fields":"users(isAdmin)"}'
```

`my_customer`はログインした管理者の組織を指す。ユーザー指定の組織にログインしたことをユーザーに確認し、別の組織を列挙しない。この1件の確認だけでは人数や組織全体の状態を判定しない。

| 結果 | 扱い |
|---|---|
| gwsが無い | 上のインストールを案内し、このサービスのCLIを止めるか聞き取りを提案 |
| 認証エラー | 自分のターミナルで準備手順に沿ってログインし直すよう頼み、CLIを止める |
| 403・権限不足 | ログインした人の管理者権限を確認してもらう。該当項目は「権限不足で未確認」 |
| API無効のエラー | GCPのコンソールでAdmin SDK APIを有効にするようユーザーに案内 |
| AIエージェントのsandboxかネットワークの制限による失敗 | 次の案内を伝え、このサービスのCLIを止める。別の形で再試行しない |
| 成功 | 下の集計へ進む。欠けたfieldはfalseと推測しない |
| コマンドの形が通らない | 実行未確認の手順なので、聞き取りへの切り替えを提案する |

> AIエージェントのsandboxかネットワークの制限で、CLIを実行できませんでした。制限を緩めるかはご自分で判断してください。聞き取りに切り替えることもできます。

### 読み取りのコマンド

Directory APIにはgwsの組み込みの名前が無い。issue 473の回避策としてadmin-reportsに--api-version directory_v1を足す。v0.22.5のparse_service_and_versionとresolve_serviceで確認した形であり、`gws admin:directory_v1`はadminが登録名でないため失敗する。

以下のコマンドは実行して確かめておらず、ソースから導出した。1回のtool呼び出しで1コマンドだけを実行し、--paramsを単一引用符のJSON引数にする。helperや変更系method、--page-allは使わない。

まずprimaryEmailを含めず集計する。

```sh
gws admin-reports --api-version directory_v1 users list --params '{"customer":"my_customer","maxResults":500,"fields":"users(isAdmin,isDelegatedAdmin,isEnrolledIn2Sv,isEnforcedIn2Sv,suspended,archived),nextPageToken"}'
```

isAdminは特権管理者、isDelegatedAdminは委任管理者。isEnrolledIn2Svは登録、isEnforcedIn2Svはユーザーごとの強制状態を示す。登録済みだから組織で強制されているとは扱わない。suspendedとarchivedのアカウントは活動中の人数から分け、2SV未登録や管理者の数も分けて書く。

nextPageTokenがあれば同じ--paramsにpageTokenを足して続ける。placeholderは引用符の中の値として置き換える。JSON文字列かつ単一の引用引数として安全に表現できない値は実行しない。

```sh
gws admin-reports --api-version directory_v1 users list --params '{"customer":"my_customer","maxResults":500,"fields":"users(isAdmin,isDelegatedAdmin,isEnrolledIn2Sv,isEnforcedIn2Sv,suspended,archived),nextPageToken","pageToken":"<nextPageToken>"}'
```

人数が多い場合はqueryで絞って数える。検索への反映は最大36時間遅れるので、結果の鮮度を報告する。maxResultsは返却上限であり総数ではない。各検索もnextPageTokenがあればpageTokenを足す。

```sh
gws admin-reports --api-version directory_v1 users list --params '{"customer":"my_customer","maxResults":500,"query":"isEnrolledIn2Sv=false","fields":"users(isAdmin,isDelegatedAdmin,isEnrolledIn2Sv,isEnforcedIn2Sv,suspended,archived),nextPageToken"}'
```

```sh
gws admin-reports --api-version directory_v1 users list --params '{"customer":"my_customer","maxResults":500,"query":"isAdmin=true","fields":"users(isAdmin,isEnrolledIn2Sv,isEnforcedIn2Sv,suspended,archived),nextPageToken"}'
```

```sh
gws admin-reports --api-version directory_v1 users list --params '{"customer":"my_customer","maxResults":500,"query":"isDelegatedAdmin=true","fields":"users(isDelegatedAdmin,isEnrolledIn2Sv,isEnforcedIn2Sv,suspended,archived),nextPageToken"}'
```

管理者を名前で示すのは、SKILL.mdの手順1で同意がある場合だけ。次は特権管理者の一覧用で、primaryEmailを含む。個人を示すのはこのサービスの監査全体で20件までとし、上限後は名前を含まない集計へ戻す。

```sh
gws admin-reports --api-version directory_v1 users list --params '{"customer":"my_customer","maxResults":20,"query":"isAdmin=true","fields":"users(primaryEmail,isEnrolledIn2Sv,isEnforcedIn2Sv),nextPageToken"}'
```

役割と割り当てを読む。応答のassignedToなど個人を示す値は既定では出さない。

```sh
gws admin-reports --api-version directory_v1 roles list --params '{"customer":"my_customer"}'
```

```sh
gws admin-reports --api-version directory_v1 roleAssignments list --params '{"customer":"my_customer","maxResults":200}'
```

rolesのroleId、roleName、isSuperAdminRoleを、roleAssignmentsのroleIdと照合し、roleIdごとの割り当て数を集計する。isSuperAdminRoleがtrueのroleの割り当て数で特権管理者の人数を確認し、usersのisAdminの人数とも照合する。割り当て数を数えた範囲を明記し、不一致を推測で埋めない。

rolesとroleAssignmentsもnextPageTokenがある場合は同じ--paramsにpageTokenを足す。ページ送りが未完了なら総数は不明。個人の確認を上限で止めた場合は「N 件中 20 件を確認」とし、総数を確定できなければ総数不明と書く。未確認の人を安全と扱わない。

権限不足は該当項目を「権限不足で未確認」にして他の確認を続ける。認証エラーならこのサービスのCLIを止める。拒否された操作は「拒否されたため未確認」とし、回避しない。

Driveの外部共有設定はCloud Identity Policy APIのdrive_and_docs.external_sharingにあるが、特権管理者だけが使え、gwsにcloudidentityのaliasも無い。この経路は使わず、サードパーティアプリ、Groupsの外部メンバー、組織の2SV強制とともに聞き取る。

## 聞き取り

メニュー名の確認日は2026-11-01。管理コンソールの表記が変わっていたら近い名前を探してもらい、見つからなければ「未確認」にする。設定値・人数・役割を聞き、同意が無ければ名前やメールアドレスを求めない。

| 観点 | 開く画面（メニューのたどり方） | 見る項目 | ユーザーに聞くこと |
|---|---|---|---|
| 2SVの強制 | Menu > Security > Authentication > 2-step verification（特権管理者） | 強制の設定と適用範囲 | 「2SVを強制していますか。対象外の組織部門やユーザーはありますか」 |
| 2SVの登録と強制状態 | Menu > Reporting > User Reports > Security（Reportsの権限） | 2-Step Verification enrollment、2-Step Verification enforcement | 「未登録は何人ですか。そのうち特権管理者は何人ですか」 |
| 管理者 | Menu > Account > Admin roles > ロール > Admins | 特権管理者と各役割の割り当て | 「特権管理者と委任管理者は何人ですか。その役割が必要な理由を教えてください」 |
| 外部共有 | Menu > Apps > Google Workspace > Drive and Docs > Sharing settings > Sharing options | 組織外共有、許可ドメイン、警告 | 「外部共有はONですか。許可ドメインの制限や警告はありますか」 |
| 外部共有 | 上のDrive共有設定から訪問者共有の案内を確認（別ページの正確な経路は未確認） | Googleアカウントを持たない人との訪問者共有 | 「訪問者共有はONですか。見つからなければ未確認としてください」 |
| 外部の利用者 | Menu > Apps > Google Workspace > Groups for Business > Sharing settings | Group owners can allow external members | 「外部メンバーの許可はONですか。外部メンバーの人数を確認できますか」 |
| アプリ連携 | Menu > Security > Access and data control > API controls > Manage Third-Party App Access | Configured apps、Accessed apps | 「未設定のアプリにユーザーがアクセスを許可できますか。アクセス済みのアプリを確認していますか」 |

Securityのレポートは最大48時間遅れる。Directoryの検索の最大36時間とは区別し、参照した経路と遅れを添える。Users一覧の画面に2SV列があるとは断定せず、確認済みのReportingの経路を案内する。

## 判定の基準

| 観点 | 目安 |
|---|---|
| 2SV | 強制OFFかつ未登録の特権管理者がいれば高。強制OFFかつ未登録ユーザーがいれば中。OFFだけ確認できた場合も中。isEnrolledIn2Svだけで強制を判断しない |
| 管理者権限 | 必要以上の特権管理者は中。目安2〜3人を組織の規模と役割に照らし、人数だけで断定しない |
| 外部共有 | 組織外共有ONで許可ドメインの制限も警告も無ければ中。Googleアカウントを持たない人への訪問者共有ONも中 |
| 外部の利用者 | 外部メンバーへの開放範囲と管理実態を確認し、全メンバーに外部招待を開放していると確認できた場合は中。外部メンバーの存在だけでは断定しない |
| アプリ連携 | 未設定のサードパーティアプリにユーザーがアクセスを許可できれば中。任意のアプリへの同意を無制限に許すと確認できた場合はSKILL.mdに従い高 |
| 共通 | 影響の限られた定期確認の不足は低。未確認、権限不足、古い検索結果、確度の低い聞き取りは情報。重要度を調整した理由を書く |

## 未確認の事項

| 未確認の事項 | 補い方 |
|---|---|
| gwsのコマンドの実行結果 | ソースから導出した形であり、動かなければ管理コンソールの聞き取りに切り替える |
| 組織の制限でAdmin SDK APIを有効化できるか | Google Cloudコンソールで管理者に確認してもらう |
| Users一覧画面に2SVの列があるか | Reporting > User Reports > Securityを使う |
| Drive共有のトグルの正確なラベル、訪問者共有の詳細な経路 | 近い項目をユーザーに探してもらい、特定できなければ未確認 |
| 委任管理者に要る権限の詳細 | Usersの読み取り権限という説明は推論。ログインした管理者に権限を確認してもらい、読めない事項は聞き取りで補う |
