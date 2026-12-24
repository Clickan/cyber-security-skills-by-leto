# ClamAVとYARAルールでマルウェアと侵入の痕跡を調べる

ClamAVはCisco Talosが公開しているオープンソースのウイルス対策エンジンで、このskill集では[pc-watch](../../skills/pc-watch/SKILL.md)がPCのマルウェアの検査に、[agent-config-audit](../../skills/agent-config-audit/SKILL.md)がAIエージェントの設定に残った攻撃用ツールの痕跡の検査に使います。

YARAは、文字列とその条件の組み合わせで、ファイルの特徴を書くためのルールの形式です。

## なぜClamAVとYARAを組み合わせるのか

ClamAVは、公開されているウイルス定義で、既知のマルウェアを広く検査できます。YARAルールは、特定の攻撃ツールが残す設定やscriptを、狙って探せます。

ClamAVはYARAルールをそのまま読めるので、YARAのコマンドを別に入れる必要がありません。ClamAVを1つ入れれば、両方の検査ができます。

同梱しているのは、ThreatDefenceが公開しているagentic-attack-detections 2.11.1の10件です。AIを使った攻撃ツールの部品、設定、自動起動の項目などを対象にしています。

pc-watchの範囲に入らないものもあります。

- 常に見張って実行を止める用途には使えません。pc-watchは頼まれたときに検査するもので、常駐するウイルス対策ソフトやEDR（端末の監視と対応の製品）の代わりにはなりません
- 検出したファイルの隔離や削除はしません

## どう入れるのか

```bash
# macOS
brew install clamav

# DebianとUbuntu
sudo apt install clamav
```

RHEL系のLinuxは、EPELを有効にしてから入れます。手順は[ClamAVの公式の文書](https://docs.clamav.net/manual/Installing/Packages.html)にあります。Linuxでは、検査の前に`sudo freshclam`を実行し、ウイルス定義を取ってください。

## どう使うのか

### ウイルス定義の更新

`freshclam`が`database.clamav.net`から定義を取ります。macOSでは、skillが専用のフォルダに置き、定義がないか24時間より古いときだけ更新します。初回は数百MBを取得します。

### 検査

```bash
clamscan --recursive --infected --stdout \
  --database=<ウイルス定義のフォルダ> \
  --database=<YARAルールのフォルダ> \
  --tempdir=<一時フォルダ> \
  --follow-dir-symlinks=0 --follow-file-symlinks=0 --cross-fs=no \
  --max-filesize=100M --max-scansize=400M \
  -- '<検査するフォルダ>'
```

| 引数 | 意味 |
|---|---|
| `--infected` | 検出したファイルだけを出す。問題のないファイル名で出力があふれない |
| `--database` | 定義の場所。2回書くと、ウイルス定義とYARAルールを一度に使える |
| `--follow-dir-symlinks=0`と`--follow-file-symlinks=0` | シンボリックリンクをたどらず、頼まれた範囲の外へ出ない |
| `--cross-fs=no` | 外付けディスクなど、別のファイルシステムへ進まない |
| `--max-filesize`と`--max-scansize` | 調べる大きさの上限 |

既定の範囲は、ダウンロードのフォルダとアプリケーションのフォルダに、自動起動の項目とシェルの初期化ファイルなどを足したものです。1つのファイルやフォルダだけを調べることもできます。

YARAルールに一致したファイルは、同梱のルールだけを使ってもう一度検査します。`clamscan`の結果は1行ずつの文字列なので、改行を含むファイル名で、検出の行に見せかけることができるためです。

### AIエージェントの設定に残った痕跡の検査

agent-config-auditは、同梱のYARAルールだけを使います。ウイルス定義は使わず、更新も通信もしません。調べるのは、MCPサーバーの設定ファイルと、AIエージェントのHermesの設定とskillです。一致したファイルには、AIへの指示が仕込まれているおそれがあるため、AIには開かせません。

## AIエージェントに使わせるときの注意

- 計画を見せて、同意を取ってから検査します。範囲が広いと時間がかかり、macOSがフォルダへのアクセスの許可を求めることもあります
- 消す引数を使わせません。`clamscan`には`--remove`や`--move`があります。誤検知で必要なファイルを失わないよう、skillは場所と検出名だけを報告します
- 一致したファイルの中身を出しません。シェルの履歴や初期化ファイルには、secretが入っていることがあるためです
- 終了コード1を失敗として扱わせません。`clamscan`の1は、検出があったという正常な結果です
- 管理者権限では動かしません。読めなかった場所は未確認として残します
- 1回の処理に9分、出力に16MBの上限を付けています

## 分からないことと限界

- 検出が0件でも、感染していないことの証明にはなりません。新しいマルウェアや、作り変えられたものは見逃すことがあります
- OSの深い所に隠れるルートキットは調べられません。100MBを超えるファイルも調べません
- 同梱のYARAルールが見るのは、特定のツールの既知の特徴だけです。配布元も、自分のデータで動かすまでは試験的なものとして扱うよう求めています
- ルールへの一致は、侵入の確定ではありません。セキュリティの研究や学習で置いたファイルにも一致します
- ClamAVは、YARAのすべての書き方には対応していません。moduleの`import`やglobalのルールは使えません

## ライセンスと公式の情報

ClamAVはGPLv2です。このskill集はClamAVを同梱せず、PCに入っているものを別のプロセスとして呼び出します。同梱のYARAルールはMITライセンスで、LICENSEをルールと同じフォルダに置いています。YARAの本体はBSD 3-Clauseですが、ここでは使いません。

2026年12月24日時点の最新は、ClamAVが1.5.5、agentic-attack-detectionsが2.16.0です。同梱の2.11.1より新しいルールは、配布元で確かめてください。

- [ClamAVの公式の文書](https://docs.clamav.net/)と[その原稿のリポジトリ](https://github.com/Cisco-Talos/clamav-documentation)
- [ClamAVでYARAルールを使うときの制限](https://docs.clamav.net/manual/Signatures/YaraRules.html)
- [GitHubのCisco-Talos/clamav](https://github.com/Cisco-Talos/clamav)
- [GitHubのThreatDefence/agentic-attack-detections](https://github.com/ThreatDefence/agentic-attack-detections)
- [YARAの公式の文書](https://virustotal.github.io/yara/)
