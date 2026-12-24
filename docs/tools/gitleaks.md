# gitleaksで平文のAPIキーやtokenを見つける

gitleaksは、ファイルやGitの履歴からパスワード・APIキー・tokenを見つけるオープンソースのツールで、このskill集では[local-env-audit](../../skills/local-env-audit/SKILL.md)が、PCのファイルに平文で残ったsecretの場所を調べるために使います。

## なぜgitleaksを使うのか

検出のルールが最初から入っていて、設定なしで主なサービスのキーの形を見分けられるからです。結果の形をテンプレートで決められるので、AIエージェントに値を渡さず、場所とルール名だけを渡せます。

次のことは、gitleaksの外で確かめます。

- 見つけたキーが今も使えるかは、発行元の管理画面で確かめます
- SSH鍵や資格情報ファイルの権限は、gitleaksではなく、local-env-auditのほかのscriptが調べます
- コードの中で、secretがどう扱われているかの点検には、[security-code-review](../../skills/security-code-review/SKILL.md)を使います

## どう入れるのか

```bash
brew install gitleaks
```

Homebrewを使わないときは、[公式のリリースのページ](https://github.com/gitleaks/gitleaks/releases)から、OSに合うファイルを取得します。Dockerのイメージも公開されています。

## どう使うのか

skillは、`gitleaks dir`で今あるファイルを調べます。

```bash
env -u GITLEAKS_CONFIG -u GITLEAKS_CONFIG_TOML \
  gitleaks dir '<調べるフォルダ>' \
  --config <skillのフォルダ>/gitleaks.toml \
  --gitleaks-ignore-path <skillのフォルダ> \
  --ignore-gitleaks-allow \
  --redact --no-banner --log-level error \
  --max-target-megabytes 10 --exit-code 0 \
  --report-format template \
  --report-template <skillのフォルダ>/report.tmpl \
  --report-path -
```

| 引数 | 意味 |
|---|---|
| `--config` | 使う設定ファイルを固定する。同梱の設定は、gitleaksの既定のルールを引き継ぐ |
| `--gitleaks-ignore-path` | 無視する検出を書いた`.gitleaksignore`を探す場所を、skillのフォルダに固定する |
| `--ignore-gitleaks-allow` | `gitleaks:allow`と書いたコメントがあっても、検出を続ける |
| `--redact` | ログと標準出力で、見つかった値を伏せる |
| `--max-target-megabytes 10` | 10MBを超えるファイルを飛ばす |
| `--exit-code 0` | 検出があっても終了コードを0にし、実行の失敗と区別する |
| `--report-template` | ファイル名・行番号・ルール名だけを出すテンプレートを使う |

出力は、見つかった場所ごとに1行です。値も、その一部も入りません。

```text
secret	projects/sample/config.js:12	rule=generic-api-key
```

### Gitの履歴も調べたいとき

一度commitしたsecretは、ファイルから消しても履歴に残ります。skillは履歴を調べないので、必要なら次のコマンドを自分のターミナルで実行してください。

```bash
gitleaks git --redact '<リポジトリのフォルダ>'
```

公式のREADMEには、commitの前に止めるpre-commitの設定も載っています。

## AIエージェントに使わせるときの注意

- 値を2段階で隠します。`--redact`だけに頼らず、テンプレートでも値の項目を出しません。JSONのレポートをそのままAIに渡さないでください
- 点検されるフォルダの設定を信用しません。gitleaksは、指定がなければ対象の`.gitleaks.toml`を読みます。そこに広い除外が書いてあると、secretがあっても0件になります。設定の場所を固定し、設定を渡す環境変数も外します
- gitleaksがないとき、`grep`で代用させません。一致した行に値がそのまま出て、会話に残るためです。skillはsecretの検出だけを飛ばし、未確認と報告します
- 見つかった値を確かめるために、AIにファイルを開かせません。人が自分で開いて確かめてください

secretが見つかったら、ファイルから消すだけで終わらせず、発行元で無効にして作り直します。その後、OSのキーチェーンやパスワード管理ツールに移します。

## 分からないことと限界

- 検出は形と文字のばらつきに基づくので、ダミーの値を拾う誤検知も、独自の形のキーの見落としもあります
- `node_modules`、`.git`、`Library`、`.cache`など、量が多く自分で書かないフォルダは、skillの設定で除外しています
- `--max-target-megabytes`を超えるファイルと、既定では圧縮ファイルの中を調べません
- 0件は、secretがないことの証明にはなりません

作者は公式のREADMEで、gitleaksへの機能の追加を終え、今後のリリースはセキュリティの修正だけにすると告知しています。作者は、開発の重心を[Betterleaks](https://github.com/betterleaks/betterleaks)に移すとも書いています。このskill集は、2026年12月24日時点でgitleaksを使っています。

## ライセンスと公式の情報

gitleaksはMITライセンスです。動きを確かめた版は8.30.1で、2026年12月24日時点の最新です。古い版には`gitleaks dir`やテンプレートの出力がないことがあります。

- [GitHubのgitleaks/gitleaks](https://github.com/gitleaks/gitleaks)
- [公式のリリースのページ](https://github.com/gitleaks/gitleaks/releases)
