# LynisでMacとLinuxのOSの設定を点検する

LynisはCISOfyが公開している、UnixやLinux、macOSの設定を点検するツールで、このskill集では[host-audit](../../skills/host-audit/SKILL.md)が、認証・ネットワーク・ファイルの権限などOS全体の弱い設定を見つけるために使います。

## なぜLynisを使うのか

macOSとLinuxの両方を、同じコマンドと同じ形の結果で点検できるからです。Lynisの設定を書かなくてもすぐ動き、弱い設定を警告と改善案に分けて出します。

次の点検には、別の道具を使います。

- マルウェアの検査には、[ClamAV](clamav-yara.md)を使います
- 鍵やAPIキーの置き場所の点検には、[local-env-audit](../../skills/local-env-audit/SKILL.md)を使います
- 開いているポートの一覧は、Lynisではなく、host-auditに同梱のscriptが出します。macOSは`netstat`、Linuxは`ss`でPCの中の情報を読むだけで、パケットは送りません

## どう入れるのか

```bash
# macOS
brew install lynis

# DebianとUbuntu
sudo apt install lynis

# Fedora
sudo dnf install lynis
```

Linuxのディストリビューションの版は古いことがあります。Lynisの公式は、その場合に[CISOfyのパッケージ](https://packages.cisofy.com/)か、公式サイトやGitHubの最新版を使うよう案内しています。

## どう使うのか

skillは、実行するコマンドを先に見せ、ユーザーが同意してから次の形で動かします。

```bash
env HOME=<一時フォルダ> lynis audit system --no-colors --quick \
  --profile <一時フォルダ>/<同梱のprofile> \
  --log-file <一時フォルダ>/lynis.log \
  --report-file <一時フォルダ>/lynis-report.dat
```

| 引数 | 意味 |
|---|---|
| `audit system` | このPCの全体を点検する |
| `--quick` | 途中でキーの入力を待たずに進める |
| `--no-colors` | 色の制御文字を出さない |
| `--profile` | 動かすテストを決める設定ファイルを指定する |
| `--log-file`と`--report-file` | ログと結果を一時フォルダに置く |

`HOME`を一時フォルダに変えるのは、管理者権限なしで動かすと、Lynisがホームフォルダにログと結果を書くためです。点検は1分ほどで終わり、skillは一時フォルダを最後に消します。

同梱のprofileは、Lynisの新しい版の確認、パッケージの一覧の更新、ネットワークを使うテストを止めます。DNSサーバーに問い合わせるテストの`NETW-2704`と、その結果を使う`NETW-2705`は、組にして止めます。`NETW-2704`だけを止めると、`NETW-2705`が誤った警告を出すためです。

## AIエージェントに使わせるときの注意

- 生のログと`lynis-report.dat`をAIに読ませません。ホスト名、IPアドレス、MACアドレスなど、PCを特定する情報が入るためです。skillのscriptは、警告、改善案、点数、テストの件数だけを抜き出して渡します
- 結果のアップロードが有効なら止まります。Lynisの既存のprofileに`upload=yes`があると、結果がサーバーへ送られます。別のprofileを足しても打ち消せないので、skillは点検を始めず、ユーザーに確認を求めます
- 管理者権限をAIに渡しません。host-auditが動かすのは一般ユーザーの権限の点検だけです。管理者権限の結果が要るときは、scriptが示すコマンドをユーザーが自分のターミナルで実行し、できたレポートをscriptが読みます。パスワードはチャットに入力しません
- Homebrewで入れたLynisのファイルは、一般ユーザーが書き換えられます。それを`sudo`で動かすと、書き換えられたコードが管理者権限で動くおそれがあるため、Lynisも所有者について警告します。必要なときだけ使ってください

## 分からないことと限界

- 管理者権限なしでは、読めない設定のテストが飛びます。Lynis 3.1.7をUbuntu 24.04で比べると、飛ばしたテストのうち11件は管理者権限のときだけ動きました。認証、起動、ファイアウォール、暗号化の一部が未確認になります
- 点数のhardening indexは目安です。同じUbuntu 24.04でも、管理者権限なしでは54、ありでは58でした。権限や版が違う結果どうしは比べないでください
- 警告が0件でも、侵入されていないことの証明にはなりません
- profileで止めるのは、Lynis 3.1.7で分かっている通信です。別の版でも通信しないとは保証できません

## ライセンスと公式の情報

LynisはGPLv3で公開されています。このskill集はLynisを同梱せず、PCに入っているものを別のプロセスとして呼び出します。動きを確かめた版は3.1.7で、2026年12月24日時点の最新です。

- [Lynisの公式サイト](https://cisofy.com/lynis/)
- [はじめ方の公式の文書](https://cisofy.com/documentation/lynis/get-started/)
- [GitHubのCISOfy/lynis](https://github.com/CISOfy/lynis)
