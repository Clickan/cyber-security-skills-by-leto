# GitHub

指定された組織の2段階認証（2FA）、管理者権限、外部共有、外部の利用者、サードパーティのアプリ連携を読む。設定は変えず、CLIで読めない項目は組織の管理画面で聞き取る。

## 出典

出典は2026-11-01に一次情報で確認し、プランとEnterprise Cloudの観点は2026-11-02に確認した。CLIの確認版はgh 2.103.0。以下は確認済みのfactsを手順にしたもので、監査時にWebへ照会しない。

| 資料名 | 版・日付 | このファイルでの使い道 | URL |
|---|---|---|---|
| GitHub CLI manual | gh 2.103.0、2026-11-01確認 | インストール、GET、ログイン、認証確認 | https://cli.github.com/manual/ 、https://cli.github.com/manual/gh_api 、https://cli.github.com/manual/gh_auth_login 、https://cli.github.com/manual/gh_auth_status |
| Get an organization | REST API 2022-11-28、2026-11-02確認 | 組織の設定、plan、ownerとscopeの条件 | https://docs.github.com/en/rest/orgs/orgs?apiVersion=2022-11-28#get-an-organization |
| Organization members / outside collaborators | REST API 2022-11-28、同日確認 | 人数と2FAのfilter | https://docs.github.com/en/rest/orgs/members?apiVersion=2022-11-28#list-organization-members 、https://docs.github.com/en/rest/orgs/outside-collaborators?apiVersion=2022-11-28#list-outside-collaborators-for-an-organization |
| List app installations | REST API 2022-11-28、同日確認 | GitHub Appsの確認 | https://docs.github.com/en/rest/orgs/orgs?apiVersion=2022-11-28#list-app-installations-for-an-organization |
| Fine-grained PAT permissions / OAuth scopes | 2026-11-01確認 | 読み取り権限とclassicの制約 | https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens 、https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps |
| Managing personal access tokens / token policy | 同日確認 | 作成、期限、承認、組織のpolicy | https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens 、https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/setting-a-personal-access-token-policy-for-your-organization |
| Requiring / viewing 2FA | 同日確認 | 必須化とPeopleの確認 | https://docs.github.com/en/organizations/keeping-your-organization-secure/managing-two-factor-authentication-for-your-organization/requiring-two-factor-authentication-in-your-organization 、https://docs.github.com/en/organizations/keeping-your-organization-secure/managing-two-factor-authentication-for-your-organization/viewing-whether-users-in-your-organization-have-2fa-enabled |
| Viewing people's roles | 同日確認 | Roleの絞り込み | https://docs.github.com/en/account-and-profile/how-tos/organization-membership/viewing-peoples-roles-in-an-organization |
| OAuth app restrictions / installed GitHub Apps | 同日確認 | アプリの制限と確認画面 | https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/enabling-oauth-app-access-restrictions-for-your-organization 、https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps |
| Repository creation / base permissions / forking policy | 同日確認 | Member privilegesの確認 | https://docs.github.com/en/organizations/managing-organization-settings/restricting-repository-creation-in-your-organization 、https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/setting-base-permissions-for-an-organization 、https://docs.github.com/en/organizations/managing-organization-settings/managing-the-forking-policy-for-your-organization |
| Restricting repository creation | 2026-11-02確認 | privateのみの作成制限はEnterprise Cloud限定、作成全体の停止は全プラン | https://docs.github.com/en/organizations/managing-organization-settings/restricting-repository-creation-in-your-organization |
| SAML SSO / enforcement | 2026-11-02確認 | Enterprise CloudのSSOとenterprise側の必須化の優先 | https://docs.github.com/en/enterprise-cloud@latest/organizations/managing-saml-single-sign-on-for-your-organization/about-identity-and-access-management-with-saml-single-sign-on 、https://docs.github.com/en/enterprise-cloud@latest/organizations/managing-saml-single-sign-on-for-your-organization/enforcing-saml-single-sign-on-for-your-organization |
| IP allow list | 2026-11-02確認 | Enterprise Cloud限定、GitHub Appsと継承の確認 | https://docs.github.com/en/enterprise-cloud@latest/organizations/keeping-your-organization-secure/managing-security-settings-for-your-organization/managing-allowed-ip-addresses-for-your-organization |
| Organization audit log / streaming | 2026-11-02確認 | 監査ログの定期確認とenterprise側のstreamingを聞き取る | https://docs.github.com/en/rest/orgs/orgs?apiVersion=2022-11-28#get-the-audit-log-for-an-organization 、https://docs.github.com/en/enterprise-cloud@latest/admin/monitoring-activity-in-your-enterprise/reviewing-audit-logs-for-your-enterprise/streaming-the-audit-log-for-your-enterprise |
| Enterprise repository management policies | 2026-11-02確認 | enterpriseが強制するMember privilegesの範囲 | https://docs.github.com/en/enterprise-cloud@latest/admin/enforcing-policies/enforcing-policies-for-your-enterprise/enforcing-repository-management-policies-in-your-enterprise |
| Enterprise Managed Users | 2026-11-02確認 | IdP管理、公開と外部協業の制約、OIDC | https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/understanding-iam-for-enterprises/about-enterprise-managed-users |
| GitHub's plans | 2026-11-02確認 | Free / Team / Enterprise Cloudの機能条件 | https://docs.github.com/en/get-started/learning-about-github/githubs-plans |
| Secret scanning / Advanced Security | 2026-11-02確認 | publicは無料、private/internalはTeamかEnterprise CloudのSecret Protection | https://docs.github.com/en/code-security/secret-scanning/introduction/about-secret-scanning 、https://docs.github.com/en/get-started/learning-about-github/about-github-advanced-security |

## プランの確認

監査の最初にGitHub Free / Team / Enterprise Cloudを確認する。GitHub Enterprise Serverは対象外。CLI経路は認証と必要な準備の後、下にある既存の`node '<skill dir>/scripts/gh-api.mjs' --login 'orgs/<org>'`またはPAT経由の同じ呼び出しで`plan.name`を読む。プラン確認のために別のコマンドや権限を追加しない。聞き取り経路では最初からユーザーに聞く。

組織の全項目はorg ownerだけに返り、classic tokenにはadmin:orgが必要。GitHub Appsで`plan`を見るには「Organization plan」権限が要る。fine-grained PATで`plan`を見るための追加権限は未確認で、推測して追加しない。`plan`には`name`、`space`、`private_repos`、`filled_seats`、`seats`があるが、プランの判断に使うのは`name`だけとする。

`plan.name`の値の一覧は公式には文書化されていない。名前に`enterprise`を含めばEnterprise Cloud、`team`ならTeam、`free`ならFreeとして扱う。それ以外または欠落なら「プランはFree / Team / Enterprise Cloud / 分からないのどれですか。組織はenterprise accountに属していますか。Enterprise Managed Users（EMU）を使っていますか」と聞く。名前から分類できてもenterpriseへの所属とEMUの利用は聞き取りで補う。分からなければ未確認のまま進める。

同じ組織の応答で`members_can_create_public_repositories`、`members_can_create_private_repositories`、`members_can_create_internal_repositories`も読む。internal repoはenterprise accountに属する組織だけが使える（この監査ではEnterprise Cloud）。欠落をfalseやプランの証拠にしない。

Teamではprivate repoのrequired reviewers / protected branches / code ownersが加わり、EnterpriseではSAML SSO、SAML/SCIM provisioning、internal repo、repository rulesが加わる。Enterprise CloudではEMU、audit log streaming、IP allow listも使える。これらの有効・無効や契約の有無はプラン名だけで決めず、以下で確かめる。

## 観点と経路

| 観点 | CLIで読めること・要る権限 | 聞き取りになること |
|---|---|---|
| 2段階認証の強制と未設定のアカウント | ownerが作るPATで組織の設定と2FAのfilterを読む。AdministrationとMembersの読み取り | PATが無い場合の必須化、未設定者、安全な方式の制限 |
| 管理者権限の付与状況 | membersのrole=adminでowner人数、membersで総数。OAuth（外部アプリへの認可方式）のログインでも読める範囲を確認 | ownerの必要性、Base permissions、CLIで欠けた設定 |
| 外部との共有設定 | org応答に含まれればpublic/private/internal repo作成・private repoのfork・既定権限 | Member privilegesの設定値 |
| 外部の利用者 | outside_collaboratorsの人数。PATで2FA未設定の人数も確認 | 読めない人数と2FAの状況 |
| サードパーティのアプリ連携 | installationsのtotal_countとapp名。org ownerが必要 | OAuth app policy、許可したOAuth app、PAT policy |
| SAML SSO（Enterprise Cloudのみ） | CLIでは読まない | SSOの有効化と必須化、enterprise側のSAML必須化またはEMU |
| IP allow list（Enterprise Cloudのみ） | CLIでは読まない | 有効化、installed GitHub Appsへの適用、enterpriseからの継承 |
| 監査ログ（Enterprise Cloudのみ） | CLIでは読まない | audit log streamingと定期確認。streamingはenterpriseの設定 |
| enterpriseのMember privileges（Enterprise Cloudのみ） | CLIでは読まない | 強制しているpolicyと管理するenterprise owner |
| internal repoの作成・fork（Enterprise Cloudのみ） | 組織の応答にあるinternal repo作成の値だけ | internal repoの作成・forkの許可とenterprise policy |
| secret scanning / push protection（全プラン、利用条件あり） | CLIでは読まない。廃止予定の既定値は証拠にしない | public repoは無料。private/internal repoはTeamかEnterprise CloudでGitHub Secret Protectionが必要。契約と各機能の有効化を聞く |

## CLIで読む

### 準備（ユーザーが行う）

ユーザーがGitHub公式manualの案内に沿ってインストールする。agentは実行しない。

```text
brew install gh
```

ユーザーが自分のターミナルで次を実行し、ブラウザでone-timeのコードを入力する。agentはログインを実行しない。

```text
gh auth login --web
```

ghのログインだけでメンバーや管理者の人数を読めます。2段階認証の必須化と未設定のメンバーまで読む場合は、fine-grained PATを使います。PATは任意で、無い場合はその観点を「未確認」とし、ghのログインで読める範囲だけで続けるか、聞き取りを提案します。

組織の全項目と2FAのfilterはorg owner限定です。PATはユーザー自身が発行します。

1. https://github.com/settings/personal-access-tokens/new でfine-grained PATの作成画面を開く。
2. 「Resource owner」に監査する組織を選ぶ。「Organization permissions」は「Administration」と「Members」をRead-onlyだけにし、Repository permissionsは付けない。
3. 期限は短くする（例: 7日）。組織が承認を求める設定ならpendingになり、承認までは使えない。owner自身の申請は自動で承認される。
4. PATを作成する。

エージェントを起動する前に、自分のターミナル（bashかzsh）で次を実行する。

```sh
read -rs GITHUB_TOKEN && export GITHUB_TOKEN
```

PATを貼り付けてEnterを押す。値は画面にもshellの履歴にも残らない。チャットには貼らない。同じターミナルからClaude Codeやcodexを起動する。

そのターミナルから起動したエージェントとその子processは環境変数を読める。codexの`shell_environment_policy`によっては、名前にTOKENなどを含む環境変数がコマンドに渡らない。agentは値を確認せず、設定の有無は同梱scriptの案内だけで判断する。

`GH_TOKEN`が空でなければ`GITHUB_TOKEN`より優先する。同梱の`gh-api.mjs`は子processにtokenを`GH_TOKEN`だけで渡す。tokenをargvに書かず、出力しない。`gh auth status`は環境変数のtokenも伏せ字で表示する。伏せ字の行も再現しない。

監査後はエージェントを終了し、同じターミナルで`unset GITHUB_TOKEN`を実行する。GitHubの管理画面で作成したPATを削除する。

### 最初の確認

```sh
gh auth status --hostname github.com
```

| 結果 | 扱い |
|---|---|
| ghが無い | 上のインストールを案内してこのサービスのCLIを止めるか、聞き取りを提案 |
| 終了コード1 | 未ログインとして自分のターミナルで準備手順に沿ってログインを頼み、CLIを止める |
| AIエージェントのsandboxかネットワークの制限による拒否・接続失敗 | 下の案内を伝え、このサービスのCLIを止める。別の経路で再試行しない |
| 成功 | ログインの成否とtoken scopesだけを読む。tokenを伏せた行も再現しない |

> AIエージェントのsandboxかネットワークの制限で、CLIを実行できませんでした。制限を緩めるかはご自分で判断してください。聞き取りに切り替えることもできます。

### 監査する組織

依頼に組織名があれば聞き直さず、その組織だけを監査する。組織名が分からない場合は、CLI経路では次の候補取得で選んでもらう。聞き取り経路では組織名を聞く。

### 組織名が分からない場合

CLI経路で組織名が分からないときは、ログイン確認後、ghのOAuthのログインで次を実行する（同梱scriptの`--login`を使い、PATは読まない）。選ばれた組織以外を一覧しない規則の例外は、この候補の取得だけ。

```sh
node '<skill dir>/scripts/gh-api.mjs' --login 'user/orgs?per_page=100'
```

返った`login`だけを候補とし、Claude Codeは`AskUserQuestion`、codexは`request_user_input`でユーザーに選んでもらう。候補が多ければ先頭の数件と「Other」を示す。選択を待ってから、その組織だけを読む。候補が0件ならGitHubは「未確認」として飛ばす。候補の一覧はレポートに書かない。候補取得が拒否された場合も迂回しない。

### 読み取りのコマンド

placeholderは引用符の中の値として置き換える。`<org>`はユーザーが指定または候補から選択した組織で`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`に限る。`<skill dir>`はこのSKILL.mdのあるdirの絶対path。1回のtool呼び出しで1コマンドだけを実行する。同梱scriptはPAT経路ではpathだけ、ログイン経路では`--login`とpathだけを受け付ける。各経路で下記のpathとpage=1〜100だけを許す。agentは`gh api`を直接呼ばない。ほかのflagや引数は足さない。

一覧は既定で人数と役割だけを数える。名前を出すのはSKILL.mdの手順1で同意がある場合だけで、このサービスの監査全体で20件まで。応答やエラーの生出力は転載しない。

OAuthのログインでは同梱scriptの`--login`を使い、ownerでなくても読める範囲から確認する。tokenの環境変数は読まず、envはPATH・HOME・TMPDIR・LANG・SHELLだけを渡す。GH_TOKEN・GITHUB_TOKEN・GH_ENTERPRISE_TOKEN・GITHUB_ENTERPRISE_TOKENは渡さず、gh自身のログイン（keyring）を使う。role=adminはownerを示す。

```sh
node '<skill dir>/scripts/gh-api.mjs' --login 'orgs/<org>/members?role=admin&per_page=100&page=1'
```

```sh
node '<skill dir>/scripts/gh-api.mjs' --login 'orgs/<org>/members?per_page=100&page=1'
```

```sh
node '<skill dir>/scripts/gh-api.mjs' --login 'orgs/<org>/outside_collaborators?per_page=100&page=1'
```

各配列の件数を合計し、順にowner、メンバー、外部コラボレータの人数にする。100件返ったらpage=2、page=3と別々に呼び、100人を超える場合も数える。途中で止めたら総数不明とし、未確認の人を安全と扱わない。

```sh
node '<skill dir>/scripts/gh-api.mjs' --login 'orgs/<org>'
```

`plan.name`、`two_factor_requirement_enabled`、`web_commit_signoff_required`、`members_can_create_public_repositories`、`members_can_create_private_repositories`、`members_can_create_internal_repositories`、`default_repository_permission`、`members_can_fork_private_repositories`を読む。含まれる項目は権限による。無い項目はfalseにせず「権限不足で未確認」。2FAの確認は上のPATの説明を経て次の経路で行う。

```sh
node '<skill dir>/scripts/gh-api.mjs' --login 'orgs/<org>/installations?per_page=100&page=1'
```

org ownerが必要。`total_count`と各appの`app_slug`・`id`・`permissions`・`repository_selection`を確認し、権限の広さを見る。`permissions`はscope名と`read`/`write`だけを返す。件数が100件を超えるときはpageを増やす。権限が無ければ「権限不足で未確認」。

PATを使う場合は同梱scriptを呼ぶ。GETが既定の`gh api <path>`だけをshell無しで実行する。

```sh
node '<skill dir>/scripts/gh-api.mjs' 'orgs/<org>'
```

PAT経由でも上のプランと設定の項目を読む。両経路の同梱scriptは許可した監査項目だけを返し、`plan`は`name`だけ、メンバーと外部コラボレータは`login`・`id`・`site_admin`だけを返す。未知のfieldやプロフィール、メール、画像URLは返さない。`advanced_security_enabled_for_new_repositories`、`dependabot_alerts_enabled_for_new_repositories`、`secret_scanning_enabled_for_new_repositories`、`secret_scanning_push_protection_enabled_for_new_repositories`など、code-securityの`*_enabled_for_new_repositories`は廃止予定のため証拠に使わない。secret scanningとpush protectionは聞き取りで補う。

`two_factor_requirement_enabled`がtrueなら、組織のrepoにアクセスできるmember、billing manager、outside collaboratorに2FAを必須にしている。

```sh
node '<skill dir>/scripts/gh-api.mjs' 'orgs/<org>/members?filter=2fa_disabled&per_page=100&page=1'
```

```sh
node '<skill dir>/scripts/gh-api.mjs' 'orgs/<org>/members?filter=2fa_insecure&per_page=100&page=1'
```

```sh
node '<skill dir>/scripts/gh-api.mjs' 'orgs/<org>/outside_collaborators?filter=2fa_disabled&per_page=100&page=1'
```

```sh
node '<skill dir>/scripts/gh-api.mjs' 'orgs/<org>/installations?per_page=100&page=1'
```

2FAの配列も100件ごとにpageを増やして人数だけを集計する。ownerで2FAが無い人数はrole=adminとfilter=2fa_disabledの両方に出るloginを照合して数える。照合した名前は同意があるときだけ上限内で出す。installationsは`total_count`と`app_slug`・`id`・`permissions`・`repository_selection`を確認する。

権限エラーは該当項目を「権限不足で未確認」にして続ける。認証エラーならこのサービスのCLIを止める。PATが未設定または形式が違う場合は、同梱scriptの案内に従い、ghのログインで読める範囲だけで続けるか、聞き取りを提案する。拒否された操作は「拒否されたため未確認」とし、回避しない。

## 聞き取り

メニュー名の確認日は2026-11-01（追加したEnterprise Cloudの項目は2026-11-02）。指定組織の画面をユーザーに開いてもらう。表記が変わっていたら近い名前を探してもらい、見つからなければ「未確認」にする。名前ではなく設定値・人数・役割を聞く。

| 観点 | 開く画面（メニューのたどり方） | 見る項目 | ユーザーに聞くこと |
|---|---|---|---|
| プラン | プラン名や契約が分かる画面（画面のpathは未確認） | Free / Team / Enterprise Cloud、enterpriseへの所属、EMU | 「プランはどれですか。分からない場合は未確認とします。enterpriseに属していますか。EMUを使っていますか」 |
| 2FAの強制 | Settings > Security > Authentication security | Require two-factor authentication for everyone in your organization、Only allow secure two-factor methods | 「2FAの必須化はONですか。安全な方式だけに制限していますか」 |
| 2FA未設定 | People > Two-factor authentication dropdown | Secure / Insecure / Disabled | 「DisabledとInsecureはそれぞれ何人ですか。Disabledのうちownerは何人ですか」 |
| 管理者 | People > Role dropdown | ownerの人数 | 「ownerは何人ですか。その人数が必要な役割を教えてください」 |
| 外部共有・既定権限 | Settings > Access > Member privileges | Repository creation、Base permissions、Repository forking | 「public/private repoの作成とprivate repoのforkを許可していますか。Base permissionsの値は何ですか。privateのみの作成制限はEnterprise Cloud限定です。Free/Teamでもメンバーの作成全体は停止できます」 |
| 外部の利用者 | People > Outside collaborators > Two-factor authentication dropdown | 人数とDisabled | 「外部コラボレータは何人で、2FA未設定は何人ですか」 |
| アプリ連携 | Settings > Third-party Access > OAuth app policy | Third-party application access policy | 「OAuth appの制限はONですか。許可したアプリを確認していますか」 |
| アプリ連携 | Settings > Third-party Access > GitHub Apps（ownerが確認） | 導入済みapp | 「appは何件ですか。不要な連携がないか確認していますか」 |
| アプリ連携 | Organization Settings > Personal access tokens > Settings | fine-grained / classicの許可、fine-grainedの承認 | 「各PATを許可していますか。fine-grainedは管理者の承認が必要ですか」 |
| secret scanning / push protection（全プラン） | 正確な設定画面のpathは未確認 | publicは無料、private/internalはTeamかEnterprise CloudのSecret Protection | 「公開範囲ごとに両機能を有効にしていますか。private/internalがあれば、対象プランでSecret Protectionを契約していますか」 |

Enterprise Cloudの次の5観点は、プランがEnterprise Cloudと確認できたときだけ聞く。プラン不明なら適用可否を未確認にし、条件付きで案内する。

| 観点 | 開く画面（メニューのたどり方） | 見る項目 | ユーザーに聞くこと |
|---|---|---|---|
| SAML SSO（Enterprise Cloud限定） | Settings > Security > Authentication security > SAML single sign-on | SAML有効化、Require SAML SSO authentication for all members of the <org> organization | 「SSOを有効にし、必須にしていますか。enterprise側のSAML必須化かEMUで管理していますか」 |
| IP allow list（Enterprise Cloud限定） | Settings > Security > Authentication security > IP allow list | Enable IP allow list、Enable IP allow list configuration for installed GitHub Apps、継承したentry | 「IP制限とGitHub Appsへの適用はONですか。enterpriseから継承したentryはありますか」 |
| audit log streaming / 定期確認（Enterprise Cloud） | Enterprise > Settings > Audit log > Log streaming | enterprise側のstreaming、監査ログを定期確認する手順 | 「streamingを設定していますか。定期確認は誰がどの頻度で行いますか」 |
| enterpriseのMember privileges（Enterprise Cloud） | Enterprise > Policies > Member privileges | 強制しているpolicy | 「下のpolicyのうちenterpriseで強制しているものはどれですか。管理するenterprise ownerは誰の役割ですか」 |
| internal repoの作成・fork（Enterprise Cloud） | Settings > Access > Member privileges | Repository creation、Repository forking（internal forkの個別UIは未確認） | 「internal repoをメンバーが作成・forkできますか。enterpriseで制限していますか」 |

enterpriseでSAMLを必須にすると組織側のSAML設定より優先される。EMUではIdPがアカウントを作成し認証するため、組織側のSAMLだけで未対策と判定しない。managed userはpublic contentを作成できずenterprise外で協業できない。OIDCではIdPのConditional Access Policyが適用される。IP allow listのenterpriseから継承したentryはorg ownerが管理できない。

enterprise ownerが全組織に強制できるMember privilegesは、base permissions、repository creation（public/private/internal）、repository forking、outside collaboratorsの招待（org ownerかenterprise ownerに限定）、default branch name、deploy keys、visibility change、repository deletion and transfer、issue deletion、branch renames。組織側で変更できない場合、対応先はenterprise ownerとする。強制時の組織側の正確なUIは未確認。

監査ログは聞き取りだけにする。orgのaudit-log endpointはorg ownerとclassicのread:audit_logを要し、個人ごとのイベントを返すためCLIの読み取りに追加しない。audit log streamingはEnterprise Cloudの機能で、組織ではなくenterpriseで設定する。

secret scanning / push protectionは全プランで聞く。public repoは無料でsecret scanningを使え、push protectionも利用できる。private/internal repoはTeamかEnterprise CloudでGitHub Secret Protectionが必要で、secret scanningとpush protectionを含む。契約と有効化の状況だけを聞き、検出したsecretや生のアラートは求めない。設定画面の正確なpathは未確認。

必須化を有効にすると2FAの無いoutside collaboratorは組織から外れ、memberは有効にするまでresourceへアクセスできない。監査では設定変更せず、推奨策にこの影響を添える。

## 判定の基準

プランによる条件: 確認したプランで使えない設定を必須の修正として提示しない。メンバーのrepo作成をprivateのみに制限するにはEnterprise Cloudが必要なので、Free/Teamに「Publicだけのチェックを外す」と一律に勧めない。Free/Teamではメンバーのrepo作成全体の停止や公開前のレビュー、TeamではGitHub Secret Protectionの利用など、そのプランで可能な対応を示す。Enterprise Cloudへの変更は「情報」か「推奨対応」（レポートの「修正方針の提案」）で、利用プランの条件を添えた選択肢としてのみ示す。プラン不明なら推奨にも利用条件を明記する。プランに制約がある項目の重要度は、組織の規模やowner以外のメンバーの有無など、調整理由を書いて変えてよい。プランの制約自体を設定不備とみなさない。

| 観点 | 目安 |
|---|---|
| 2FA | 必須化OFFかつ2FAの無いownerがいるなら高。未設定のmemberがいるなら中（ownerなら高）。OFFだけ確認できた場合も中。ONでも2fa_insecure（SMSなど）が多ければ低〜中とし、人数・影響による調整理由を書く |
| 管理者権限 | ownerが必要以上に多ければ中。目安2〜3人を組織の規模・役割に照らす。Base permissionsがWriteやAdminなら中 |
| 外部共有 | メンバーがpublic repoを作れるなら中。private repoのforkを許す場合は原則中。制限と影響を確認できた場合だけ低への調整理由を書く |
| 外部の利用者 | 外部コラボレータの2FA未設定は中。人数だけで問題と断定しない |
| アプリ連携 | OAuth app policyの制限OFFは中。導入数だけで危険と断定せず、定期確認の不足は低の目安 |
| SAML SSO（Enterprise Cloud） | SAMLが必須でなく、enterprise側のSAML必須化やEMUも無いと確認できたら中。規模などで調整する場合は理由を書く |
| IP allow list（Enterprise Cloud） | OFFなら低〜情報。利用環境と必要性に応じて理由を書く |
| 監査ログ（Enterprise Cloud） | streamingや定期確認の不足は低。streamingの対応先はenterprise owner |
| enterpriseで強制するpolicy（Enterprise Cloud） | 組織側で変更できない設定の推奨はorg ownerではなくenterprise ownerに向ける。強制自体を不備としない |
| internal repo（Enterprise Cloud） | 作成・forkの許可範囲とenterpriseでの制限を確認し、人数と影響に応じて理由を書いて判断する。許可だけで危険と断定しない |
| secret scanning / push protection | public repoは無料で利用できる。private/internal repoはTeamかEnterprise CloudでSecret Protectionが必要。未契約はプラン・ライセンスの制約として情報にし、利用条件を添えて提案する。利用可能なのに無効なら影響と理由を書いて低〜中 |
| 共通 | 未確認、権限不足、聞き取りの確度が低い事項は情報。未取得の項目を無効と推測しない |

## 未確認の事項

| 未確認の事項 | 補い方 |
|---|---|
| plan.nameの値の一覧 | 公式の列挙値は未確認。上の文字列による分類に当てはまらなければユーザーに聞く |
| fine-grained PATでplanを見るための追加権限 | 未確認。広い権限を足さずユーザーにプランを聞く |
| enterprise policy強制時の組織側の正確なUI | 未確認。enterpriseでの強制の有無を聞き、enterprise ownerに対応を提案する |
| GET /orgs/{org}のどの項目がowner限定か | 欠けた設定はownerに画面で確認してもらう |
| classic PATのread:orgで2FAを読めるか | 広いscopeを追加せず、fine-grained PATか聞き取りを選ぶ |
| installationsのclassic scope | docsのadmin:readはscope一覧に無い名前。scopeを推測せず、fine-grained PATかGitHub Apps画面で補う |
| outside_collaboratorsの2FA filterがowner限定か | 権限不足なら画面で人数を聞く |
| memberが許可したOAuth appを組織単位で一覧するREST | 見つからないためOAuth app policyと許可状況を聞く。Enterprise Cloud限定のSAMLのcredential-authorizationsはこの監査の対象外 |
