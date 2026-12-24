# Slack

Slack CLIの読み取りと管理画面の聞き取りで、2段階認証（2FA）の強制と未設定者、管理者権限、外部共有、外部利用者、サードパーティのアプリ連携を確認する。CLIで得る個人の2FA状態と、聞き取りで得る必須化の設定を分けて判定する。

## 出典

出典は2026-11-01に一次情報で確認した。Slack CLIは4.12.0以上を前提とする。

| 資料名 | 版・日付 | このファイルでの使い道 | URL |
|---|---|---|---|
| slack api・変更履歴 | APIコマンド追加4.1.0（2026-05-19）、GET修正4.12.0（2026-10-30） | GET指定、tokenの解決順、版の下限 | https://docs.slack.dev/tools/slack-cli/reference/commands/slack_api 、https://docs.slack.dev/changelog/2026/05/19/slack-cli/ 、https://docs.slack.dev/changelog/2026/10/30/slack-cli/ |
| CLIのインストール・認証 | 確認2026-11-01 | 公式配布と資格情報の扱い | https://docs.slack.dev/tools/slack-cli/guides/installing-the-slack-cli-for-mac-and-linux 、https://docs.slack.dev/tools/slack-cli/guides/authorizing-the-slack-cli |
| users.list・user object | 確認2026-11-01 | scope、ページ送り、役割と2FAの可視性 | https://docs.slack.dev/reference/methods/users.list 、https://docs.slack.dev/reference/objects/user-object |
| team.info・Web API・管理API | 確認2026-11-01 | workspaceの識別、tokenの送信、Enterpriseの制約 | https://docs.slack.dev/reference/methods/team.info 、https://docs.slack.dev/apis/web-api/ 、https://docs.slack.dev/admins/managing-users/ |
| アプリ作成・token | 確認2026-11-01 | ユーザートークンの準備 | https://docs.slack.dev/app-management/quickstart-app-settings/ 、https://docs.slack.dev/authentication/tokens |
| 2FA必須化 | 確認2026-11-01 | 強制の画面、状態のフィルタ、SSOとプランの違い | https://slack.com/intl/en-gb/help/articles/212221668-Mandatory-workspace-two-factor-authentication |
| メンバーの種別・ゲスト | 確認2026-11-01 | Account typeと有料プランの制約 | https://slack.com/intl/en-gb/help/articles/360003534892-Browse-people-and-user-groups-in-Slack 、https://slack.com/intl/en-in/help/articles/202518103-Understand-guest-roles-in-Slack |
| Slack Connect | 確認2026-11-01 | 外部接続の管理画面 | https://slack.com/intl/en-gb/help/articles/6705229084563-Slack-Connect--Manage-your-organisation%E2%80%99s-connections |
| アプリ承認・公開ファイル共有 | 確認2026-11-01 | 聞き取りの画面とプラン | https://slack.com/intl/en-gb/help/articles/222386767-Manage-app-approval-for-your-workspace 、https://slack.com/intl/en-gb/help/articles/4412651915539-Manage-public-file-sharing |

## 観点と経路

| 観点 | CLIで読める範囲と権限 | 聞き取りで補う範囲 |
|---|---|---|
| 2段階認証の強制と未設定のアカウント | users.list、users:read。has_2faは呼び出す人がadminのときだけ | 必須化の設定、SSOの場合のIdP側の強制 |
| 管理者権限の付与状況 | users.list、users:read。owner・primary owner・adminの人数。usergroups.list、usergroups:read（Standard以上）。ユーザーグループの数 | 必要性と見直し状況 |
| 外部との共有設定 | conversations.list、channels:readとgroups:read。外部と共有しているチャンネル（`is_ext_shared`・`is_pending_ext_shared`）の数。非公開チャンネルはtokenを作った人が入っているものだけ。files.list、files:read。公開リンクで共有しているファイル（`public_url_shared`）の数。team.preferences.list、team.preferences:read。返った設定の値（返るfieldは公式文書に全部は無い） | 自分が入っていない非公開の共有チャンネル、Slack Connectの方針、公開ファイル共有の設定 |
| 外部の利用者 | users.list、users:read。ゲストとシングルチャンネルゲストの人数 | ゲストの必要性、Slack Connectの接続 |
| サードパーティのアプリ連携 | 対象コマンドでは承認設定を読めない | アプリの承認と点検状況 |

team.infoのteam:readで対象workspaceを確認する。`admin.*`はEnterprise専用なので、この監査では使わない。`admin`のscopeは、Business+ではSCIMによるユーザーの作成・変更・無効化もできるので付けない（連携アプリの履歴とログインの記録は聞き取りで補う）。

## CLIで読む

### ユーザーが行う準備

1. https://api.slack.com/apps の「Create New App」→「From a manifest」で次のmanifestを使う。User Token Scopesは読み取りの7つだけとし、botのscopeは付けない。scopeが足りないtokenでは該当項目が「権限不足で未確認」になる。
2. 対象のworkspaceを選び、次のJSONを貼り付けて作成する。

   ```json
   {
     "display_information": { "name": "SaaS audit (read-only)" },
     "oauth_config": {
       "scopes": {
         "user": ["users:read", "team:read", "channels:read", "groups:read", "files:read", "team.preferences:read", "usergroups:read"]
       }
     }
   }
   ```

3. 「Install to Workspace」で許可する。管理者の承認が要るworkspaceもある。2段階認証の状態（`has_2fa`）まで見るなら、Slackの管理者かオーナーがインストールする。
4. 「OAuth & Permissions」の「User OAuth Token」をコピーする。

エージェントを起動する前に、自分のターミナル（bashかzsh）で次を実行する。

```sh
read -rs SLACK_USER_TOKEN && export SLACK_USER_TOKEN
```

ユーザートークンを貼り付けてEnterを押す。値は画面にもshellの履歴にも残らない。チャットには貼らない。同じターミナルからClaude Codeやcodexを起動する。

そのターミナルから起動したエージェントとその子processは環境変数を読める。codexの`shell_environment_policy`によっては、名前にTOKENなどを含む環境変数がコマンドに渡らない。agentは値を確認せず、設定の有無は同梱scriptの案内だけで判断する。

不要になったらエージェントを終了し、同じターミナルで`unset SLACK_USER_TOKEN`を実行する。Slackのアプリ管理画面でtokenを失効させるか、作成したアプリを削除する。

Slack CLIは4.12.0以上が必要。未インストールなら[公式の導入手順](https://docs.slack.dev/tools/slack-cli/guides/installing-the-slack-cli-for-mac-and-linux)をユーザーに案内し、自分のターミナルで実行してもらう。agentはインストールしない。

### 最初の確認

同梱scriptだけを実行する。`<skill dir>`はこのSKILL.mdのあるdirの絶対pathに置き換える。tokenを引数やチャットに出さない。

```bash
node '<skill dir>/scripts/slack-api.mjs' auth.test
```

scriptは`SLACK_USER_TOKEN`が空か未設定なら`SLACK_TOKEN`を使う。子processにはtokenを`SLACK_USER_TOKEN`だけで渡す。shellを使わず、`slack api <method> --method GET`を起動する。CLIの版もtoken無しで確かめる。

- `ok`がtrueで`has_bot_id`がfalseことを確かめてから進む。確証が得られなければ止めて聞き取りを提案する。
- tokenが未設定または形式が違う場合は止め、同梱scriptの案内に従って上の準備か聞き取りを提案する。
- 認証失敗、CLIの版不足、アプリ選択の対話になったら止める。アプリを選ばず、上の準備や聞き取りを案内する。
- AIエージェントのsandboxかネットワークの制限で`Operation not permitted`、プロキシ接続の拒否、許可リスト外のドメインなら止め、「AIエージェントのsandboxかネットワークの制限で、CLIを実行できませんでした。制限を緩めるかはご自分で判断してください。聞き取りに切り替えることもできます。」と伝える。別コマンドや権限昇格で再試行しない。

### 読み取りのコマンド

1回のtool呼び出しにつき1コマンドだけ実行する。許すmethodは`auth.test`・`team.info`・`users.list`・`conversations.list`・`files.list`・`team.preferences.list`・`usergroups.list`だけ。引数は、`users.list`が`limit=1..200`・`cursor`・`include_names=true|false`、`conversations.list`が`types`・`limit=1..200`・`cursor`・`exclude_archived`、`files.list`が`count=1..100`と`page=1..100`、`usergroups.list`が`include_count`と`include_disabled`だけ。権限エラーは「権限不足で未確認」として他の項目を続け、認証失敗ならCLI経路を止める。

#### 対象workspace

```bash
node '<skill dir>/scripts/slack-api.mjs' team.info
```

team:readが必要。`name`と`domain`で依頼されたworkspaceと一致することを確認する。`enterprise_id`があればEnterpriseとして扱う。他のworkspaceを列挙しない。

#### 2FA・管理者・ゲスト

```bash
node '<skill dir>/scripts/slack-api.mjs' users.list limit=200
```

users:readが必要。応答の`response_metadata.next_cursor`が空でなければ、その値を単一引用符で囲む次のコマンドを別の1回で実行する。

```bash
node '<skill dir>/scripts/slack-api.mjs' users.list limit=200 cursor='<response_metadata.next_cursorの値>'
```

cursorは引用符の中の値として置き換え、安全な1引数にできなければ実行しない。全ページを読み終わるまで総人数を断定しない。

- 有効なアカウントは`deleted`がfalse、`is_bot`がfalse、`is_app_user`がfalseのものを数える。
- その中で`is_owner`、`is_primary_owner`、`is_admin`をそれぞれ集計する。役割が重なるので、各人数を足して管理者総人数にしない。
- `is_restricted`でゲスト、`is_ultra_restricted`でシングルチャンネルゲストを数える。シングルチャンネルでないゲストは前者のうち後者がtrueでないものとして区別する。
- `has_2fa`がfalseの人数を、owner・adminとその他に分ける。呼び出す人がadminでなければこのfieldは出ないので「権限不足で未確認」とする。fieldが無いことをfalseと数えない。
- scriptは`id`と上記の状態・役割、`is_invited_user`、`two_factor_type`（あれば）だけを返す。`has_2fa`が無い場合は出力にも含めない。`name`・`real_name`・`profile`は既定で返さない。名前が必要で手順1の同意がある場合だけ、`users.list`に`include_names=true`を足して`name`だけを取得する。この引数はscript内部で処理し、Slack APIへは渡さない。
- 既定で人数と役割だけを報告し、メールアドレスやプロフィールは出さない。アカウント名はSKILL.mdの手順1で同意がある場合だけサービス全体で20件まで。上限で打ち切ったら「N 件中 20 件を確認」、ページ未完了なら総数不明とし、未確認者を安全扱いしない。

#### 外部と共有しているチャンネル

```bash
node '<skill dir>/scripts/slack-api.mjs' conversations.list types=public_channel,private_channel exclude_archived=true limit=200
```

channels:readとgroups:readが必要。`response_metadata.next_cursor`が空でなければ、`cursor='<値>'`を足した同じコマンドを別の1回で実行し、全ページを読む。`is_ext_shared`または`is_pending_ext_shared`がtrueのチャンネルの数を、公開と非公開に分けて数える。scriptは`id`・`is_private`・`is_archived`・`is_ext_shared`・`is_pending_ext_shared`・`is_shared`・`is_org_shared`・`num_members`（あれば）だけを返し、チャンネル名は返さない。非公開チャンネルはtokenを作った人が入っているものだけが返るので、「自分が入っていない非公開チャンネルは未確認」と書く。

#### 公開リンクで共有しているファイル

```bash
node '<skill dir>/scripts/slack-api.mjs' files.list count=100 page=1
```

files:readが必要。`paging.pages`が`page`より大きければ`page`を1つずつ増やして読む（上限は10ページ）。10ページで未完了なら、確認済みのページ数とファイル数を記し、総数は未確認とする。scriptは各ファイルの`id`・`is_public`・`public_url_shared`・`is_external`と、`paging`の`count`・`total`・`page`・`pages`だけを返す。`public_url_shared`がtrueのファイルの数を数え、ファイル名やURLは出さない。返るのはtokenを作った人に見えるファイルだけなので、全体の数とは断定しない。

#### workspaceの設定

```bash
node '<skill dir>/scripts/slack-api.mjs' team.preferences.list
```

team.preferences:readが必要。返ったfieldだけを根拠にし、返らない設定は「未確認」とする（返るfieldの一覧は公式文書に全部は無い）。

#### ユーザーグループ

```bash
node '<skill dir>/scripts/slack-api.mjs' usergroups.list include_count=true include_disabled=false
```

usergroups:readが必要（Standardプラン以上。Freeでは「プランの制限で未確認」）。scriptが返す`id`・`is_external`・`date_delete`・`user_count`で、有効なグループの数、外部グループの数、メンバー数を集計する。グループ名とメンバーの名前は返さない。

2FA必須の設定値を返す公開APIは見つからない。未設定者の有無から状況を推定できても、設定値そのものは聞き取りで確認する。アプリ承認と今入っている連携アプリの一覧、Slack Connectの方針は、このコマンド群では読めない。追加の`admin.*`コマンドを使わず、聞き取りに回す。

## 聞き取り

メニュー名の確認日は2026-11-01。表記が変わっていたら近い名前の項目を探してもらい、見つからなければ「未確認」にする。設定は変更してもらわない。

| 観点 | 開く画面（メニューのたどり方） | 見る項目 | ユーザーに聞くこと |
|---|---|---|---|
| 2FAの強制 | Admin > Workspace settings > Security > Two-factor authentication for email sign-in > Edit | Require members to have 2FA set up | 「2FAの必須化はONですか。SSOを使っていますか」 |
| 2FAの状態 | Admin > Workspace settings > People > Filter > Authentication > Two-factor (2FA) | 未設定者の人数と役割 | 「2FAの無いowner・adminと一般メンバーはそれぞれ何人ですか」 |
| 管理者 | Home > Directories > People > Filters > Account type | Owner / Adminと人数 | 「ownerとadminは何人ですか。全員にその権限が必要ですか」 |
| 外部利用者 | Home > Directories > People > Filters > Account type | Guest / Deactivated、ゲストの種別 | 「有効なゲストは何人ですか。シングルチャンネルでないゲストは何人ですか」 |
| 外部共有・利用者 | Home > Directories > External > 歯車 > Manage connections（Pro / Business+）またはView connections（Enterprise） | Slack Connectの外部接続 | 「外部接続は何件あり、不要な接続は残っていますか」 |
| アプリ連携 | Admin > Apps and workflows > App management settings > Require approved apps | Only allow pre-approved apps | 「承認済みのアプリだけを許可していますか。連携を定期的に点検していますか」 |
| 外部共有 | Admin > Workspace settings > Permissions > Public file sharing | 公開ファイル共有の可否 | 「公開ファイル共有はONですか。業務上必要ですか」 |

2FAの必須化は全プランで、Org owner・Org admin・Workspace ownerが設定できる。必須化後、メンバーには24時間の猶予がある。有料プランのowner・adminはこの設定に関係なく2FA必須なので、未設定という結果は状況を確認してから判断する。
ゲストとSlack Connectは有料プランだけで、公開ファイル共有はPro / Business+ / Enterpriseが対象。プランによる利用不可は「ライセンス・プランの制約で未確認」と分け、機能が使えると推測しない。
SSO（シングルサインオン）のworkspaceはIdP（認証を提供するサービス）側の2FA設定を聞く。「IdP側で全員と管理者に2FAを必須にしていますか。例外は何人ですか」と確認する。

## 判定の基準

未確認の設定は情報として分ける。owner・adminの適正人数に固定の閾値を置かず、規模と必要性で判断する。

| 観点 | 値・状態 | 重要度の目安 |
|---|---|---|
| 2FA | 必須化がOFFで2FAの無いowner・adminがいる | 高。有料プランではowner・adminは必須なので、該当すればまず情報として確認を促す |
| 2FA | 必須化がOFFで2FAの無いメンバーがいる | 中 |
| 2FA | 必須化がOFFで、未設定者は確認されない | 中。強制していない点を扱う |
| 2FA | SSOのworkspace | 情報。IdP側で判定し、Slackのfieldだけで断定しない |
| 管理者 | owner・adminが必要以上に多い | 中 |
| アプリ連携 | アプリ承認がOFFで誰でもインストールできる | 中 |
| 外部共有 | 公開ファイル共有がON | 低〜中。必要性と公開範囲で調整 |
| 外部利用者 | シングルチャンネルでないゲストが多い | 低。必要性と見直しを確認 |
| 外部共有 | Slack Connectの接続を定期点検していない | 低。不要な外部アクセスが確認できれば影響に応じて調整 |

## 未確認の事項

- `SLACK_USER_TOKEN`だけで`slack login`無しに動くかは未確認。認証確認で動かなければ聞き取りへ切り替える。
- アプリ選択のプロンプトが非TTYでどう動くかは未確認。待機・対話になったら止め、アプリを選ばない。
- 「User Token Scopes」の見出し表記は未確認。ユーザーにユーザートークン用scopeの欄を確認してもらい、分からなければ準備を止める。
- auth.testの応答でbot tokenに`bot_id`が含まれるという区別はdocsで未確認。token種別を確かめられない場合は止めて聞き取りで補う。
- 役割を変更する画面の経路は未確認。この監査は変更しないので、Account typeから人数を聞く。
- 2FA必須を返す非admin APIは見つからない。Security画面の必須化と、SSOならIdP側の設定を聞く。
