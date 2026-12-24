# GitHub・Google Workspace・Microsoft 365・SlackをCLIで監査する

GitHub CLI、gws、CLI for Microsoft 365、Slack CLIは、SaaSの設定をコマンドで読めるツールで、このskill集では[saas-audit](../../skills/saas-audit/SKILL.md)が、2段階認証・管理者・外部共有・外部の利用者・連携アプリの5つを確かめるために使います。

## なぜCLIを使うのか

管理画面を1つずつ開かなくても、2段階認証が未設定の人数や管理者の人数を、APIから数えられるからです。画面を見た人の記憶に頼らず、読んだ値を根拠として残せます。

CLIの準備には、サービスごとに管理者の権限やアプリの登録が要ります。準備が大きいと感じたら、saas-auditは聞き取りでも進められます。利用者が管理画面を見て答え、skillが次の質問とレポートを作ります。サービスごとに、CLIか聞き取りを選べます。

saas-auditの範囲に入らないものは、次の2つです。

- メールのなりすまし対策の確認には、[email-auth-audit](../../skills/email-auth-audit/SKILL.md)を使います
- 退職者のアカウントを、複数のサービスにまたがって洗い出す用途には使えません

## どのCLIを使い、どう入れるのか

| サービス | CLI | 作っているところ | 入れ方 |
|---|---|---|---|
| GitHub | `gh` | GitHub | `brew install gh` |
| Google Workspace | `gws` | コミュニティ。Googleの公式サポートの対象外 | `brew install googleworkspace-cli` |
| Microsoft 365 | `m365` | Microsoft 365 & Power Platform Community | `npm install -g --ignore-scripts @pnp/cli-microsoft365@11.11.0` |
| Slack | `slack` | Slack | [Slackの公式の手順](https://docs.slack.dev/tools/slack-cli/) |

CLI for Microsoft 365は、skillの手順が前提にしている版を指定しています。

Googleは、公式の`gwscli`も公開しています。2026年12月24日時点の公式の文書では、対応するサービスはGmail・カレンダー・ドライブなどで、管理者と2段階認証を読むDirectory APIは載っていません。saas-auditが使うのは`gws`です。

## どう使うのか

### GitHub

```bash
gh auth status --hostname github.com
node '<skillのフォルダ>/scripts/gh-api.mjs' 'orgs/<組織名>/members?filter=2fa_disabled&per_page=100&page=1'
```

同梱の`gh-api.mjs`が、許可した読み取りのpathだけを`gh api`に渡します。2段階認証が未設定の人を調べるには、組織のownerが作る、期限の短いfine-grained personal access tokenが要ります。権限はAdministrationとMembersの読み取りだけにし、環境変数の`GH_TOKEN`で渡します。`--login`を付けると、`gh auth login --web`のログインで読める範囲だけを調べます。

### Google Workspace

```bash
gws auth login --scopes https://www.googleapis.com/auth/admin.directory.user.readonly,https://www.googleapis.com/auth/admin.directory.rolemanagement.readonly

gws admin-reports --api-version directory_v1 users list \
  --params '{"customer":"my_customer","maxResults":500,"query":"isEnrolledIn2Sv=false","fields":"users(isAdmin,isDelegatedAdmin,isEnrolledIn2Sv,isEnforcedIn2Sv,suspended,archived),nextPageToken"}'
```

1つ目は、利用者と管理者の役割を読むだけの権限でログインします。2つ目は、2段階認証が未設定の利用者を、メールアドレスを出さずに数えます。`admin-reports`に`directory_v1`を指定するのは、gws 0.22.5にDirectory APIの名前が登録されていないためです。

### Microsoft 365

```bash
m365 login --authType browser --appId '<アプリケーションID>' --tenant '<テナントID>'
m365 request --url 'https://graph.microsoft.com/v1.0/policies/identitySecurityDefaultsEnforcementPolicy'
```

`m365 request`は、メソッドを書かなければGETで読みます。先に、Microsoft Entraにアプリを登録し、管理者が読み取りの権限に同意します。使うのは`AuditLog.Read.All`、`Policy.Read.All`、`RoleManagement.Read.Directory`、`SharePointTenantSettings.Read.All`の4つです。

### Slack

```bash
node '<skillのフォルダ>/scripts/slack-api.mjs' team.info
```

同梱の`slack-api.mjs`が、許可した7つのメソッドだけを`slack api <メソッド> --method GET`で呼びます。読み取りの権限だけを付けたuser tokenを、環境変数の`SLACK_USER_TOKEN`で渡します。Slack CLIは4.12.0以上を使ってください。それより古い版は、GETを指定しても、引数とtokenを本文に入れて送っていました。

## AIエージェントに使わせるときの注意

- 読み取りの権限だけを渡します。GitHub CLIのログインには、書き込みもできる権限が含まれます。`gh api`は引数を足すだけで変更の命令にもなるので、skillは直接使わせず、読むpathを決めたscriptを通します
- tokenをチャットにもコマンドの引数にも書きません。AIエージェントを起動する前に、自分のターミナルで環境変数に設定します
- tokenを表示するコマンドを使わせません。`gh auth token`と`gh auth status --show-token`が当たります
- 信用できないフォルダで`gws`を動かしません。起動時に、今のフォルダと上のフォルダにある`.env`を読むためです。skillは`.env`がないことを確かめてから使います
- 個人の一覧を出しすぎません。最初は人数と役割だけを数えます。個別のアカウントを示すのは、サービスごとに20件までです
- 続きを読むURLも確かめます。Microsoft Graphが返す続きのURLは、宛先のホストとpathが最初と同じときだけ使います
- 使い終わったtokenは無効にします。CLI for Microsoft 365は、11.11.0ではtokenをホームフォルダに平文で保存するので、`m365 logout`も実行してください

## 分からないことと限界

- Google Workspaceのドライブの外部共有は、`gws`のこの方法では読めず、聞き取りになります
- Slackの2段階認証の必須化は、設定値を読むAPIが見つかっていないため、聞き取りになります。利用者ごとの状況も、管理者のtokenでなければ返りません
- GitHubのSAML SSOやIPアドレスの制限など、契約のプランで変わる設定は聞き取りになります
- 応答に項目がないことは、設定が無効という意味ではありません。権限や契約が足りないときも同じ応答になるので、未確認とします
- 聞き取りの結果は、答えた人の確認に頼ります。画面を見ながら答えてください

## ライセンスと公式の情報

GitHub CLIとCLI for Microsoft 365はMITライセンス、gwsとSlack CLIはApache License 2.0です。skillの手順が前提にしている版は、GitHub CLIが2.103.0、gwsが0.22.5、CLI for Microsoft 365が11.11.0です。2026年12月24日時点の最新は、順に2.108.0、0.22.5、12.1.0です。

- [GitHub CLIのマニュアル](https://cli.github.com/manual/)と[cli/cli](https://github.com/cli/cli)
- [GitHubのgoogleworkspace/cli](https://github.com/googleworkspace/cli)と[Google公式のgwscliの文書](https://developers.google.com/workspace/guides/workspace-cli)
- [CLI for Microsoft 365の文書](https://pnp.github.io/cli-microsoft365/)と[pnp/cli-microsoft365](https://github.com/pnp/cli-microsoft365)
- [Slack CLIの文書](https://docs.slack.dev/tools/slack-cli/)と[slackapi/slack-cli](https://github.com/slackapi/slack-cli)
