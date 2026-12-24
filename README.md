# Cyber Security Skills by Leto

会社のセキュリティを点検するための、AIエージェント用のskill集です。Claude Codeやcodexに入れて、ふだんの言葉で頼むと使えます。

Macのセキュリティ点検アプリ[Leto SafeCrew](https://clickan.click/lp/safeterm)（旧名 SafeTerm）を作っている[株式会社Clickan](https://clickan.click)が、アプリの監査skillの一部を、単体で動く形に書き直して公開しています。

デスクトップ版（Leto SafeCrew）の購入と導入の相談は、[問い合わせフォーム](https://docs.google.com/forms/d/e/1FAIpQLSc7I31wKSG7hJ2by9jtXwn8wI_SEJPXS8Bd3yZq8unmYmqTaw/viewform?usp=send_form)から受け付けています。

[English](#english)

## 入っているskill

### 組織と取引先

| skill | できること | 頼み方の例 |
|---|---|---|
| [governance-check](skills/governance-check/SKILL.md) | SCS評価制度の★3（26項目）と★4（43項目）の基準に、会社の規程・手順書と聞き取りの結果を突き合わせ、足りない項目を出す | 「SCS評価制度の★3の準備ができているか見て」 |
| [checksheet-answer](skills/checksheet-answer/SKILL.md) | 取引先から届いたセキュリティチェックシート（Excel）の回答案を作る | 「このチェックシートの回答案を作って」 |
| [incident-response](skills/incident-response/SKILL.md) | インシデント（セキュリティ事故）が起きたときの対応手順書のたたき台を作る | 「インシデント対応の手順書を作って」 |
| [backup-audit](skills/backup-audit/SKILL.md) | バックアップの取り方と復旧の手順が、ランサムウェアの被害に耐えられるかを確かめる | 「バックアップが十分か見て」 |

### コード

| skill | できること | 頼み方の例 |
|---|---|---|
| [security-code-review](skills/security-code-review/SKILL.md) | コードを読み、悪用できる脆弱性と、平文で置かれたsecretの場所を確度つきで出す | 「このコードの脆弱性を調べて」 |
| [owasp-source-audit](skills/owasp-source-audit/SKILL.md) | OWASP Top 10:2025とOWASP Top 10 for LLM Applications 2026の番号ごとに点検する | 「OWASP Top 10でこのコードを監査して」 |
| [dependency-audit](skills/dependency-audit/SKILL.md) | Trivyで、依存ライブラリの既知の脆弱性・ライセンス・SBOMを確かめる | 「依存ライブラリに脆弱性がないか見て」 |
| [iac-audit](skills/iac-audit/SKILL.md) | Trivyで、Dockerfile・Terraform・Kubernetesなどの設定ミスを見つける | 「Terraformの設定を監査して」 |

### クラウドとSaaS

| skill | できること | 頼み方の例 |
|---|---|---|
| [aws-audit](skills/aws-audit/SKILL.md) | AWSの1アカウントを、読み取りのコマンドで監査する | 「AWSの設定を監査して」 |
| [gcp-audit](skills/gcp-audit/SKILL.md) | Google Cloudの1プロジェクトを、読み取りのコマンドで監査する | 「GCPの設定を監査して」 |
| [azure-audit](skills/azure-audit/SKILL.md) | Azureの1サブスクリプションを、読み取りのコマンドで監査する | 「Azureの設定を監査して」 |
| [cloudflare-audit](skills/cloudflare-audit/SKILL.md) | Cloudflareの設定を、読み取りのAPIで監査する | 「Cloudflareの設定を監査して」 |
| [saas-audit](skills/saas-audit/SKILL.md) | GitHub・Google Workspace・Microsoft 365・Slackの2段階認証、管理者、共有の設定を確かめる | 「GitHubの組織の設定を見て」 |

### 外から見えるところ

| skill | できること | 頼み方の例 |
|---|---|---|
| [web-tls-audit](skills/web-tls-audit/SKILL.md) | 証明書の期限、TLSの設定、セキュリティヘッダを確かめる | 「example.comのSSLとヘッダを見て」 |
| [email-auth-audit](skills/email-auth-audit/SKILL.md) | SPF・DKIM・DMARCの設定をDNSで確かめ、メールのなりすまし対策の次の一歩を示す | 「example.comのなりすまし対策を見て」 |

### PCとAIエージェント

| skill | できること | 頼み方の例 |
|---|---|---|
| [host-audit](skills/host-audit/SKILL.md) | LynisでOSの設定を、同梱のscriptで開いているポートを調べる | 「このPCの設定を監査して」 |
| [pc-watch](skills/pc-watch/SKILL.md) | ClamAVとYARAルールで、マルウェアと、攻撃用AIツールの侵入の痕跡、自動起動の項目を調べる | 「このPCにマルウェアがないか見て」 |
| [local-env-audit](skills/local-env-audit/SKILL.md) | SSH鍵・dotfile・クラウドの資格情報ファイルの権限と、gitleaksで平文のsecretを調べる | 「PCに置いた鍵の管理を見て」 |
| [agent-config-audit](skills/agent-config-audit/SKILL.md) | Claude Code・codex・CursorなどのMCPサーバー、権限、hooks、skill、指示ファイルに危ない設定がないかを調べる | 「AIエージェントの設定を監査して」 |

どのskillも、点検する対象を書き換えません。パスワードやAPIキーなどの値は、レポートに出さないように指示しています。成果物を書くskillは、作業フォルダの`security-deliverables/`に書きます。社内の弱点や回答案が入るので、公開しているリポジトリにはcommitしないでください。

## 使っている外部ツール

Trivy・Lynis・ClamAV・YARA・gitleaks・curl_cffiや、クラウドとSaaSのCLIを使っています。どのツールを、なぜ、どう使うかを[docs/tools](docs/tools/README.md)にまとめました。skillを使わず、ツールだけを自分で動かすときにも役立ちます。

## 入れ方

Claude Code・codex・Gemini CLIに対応しています。中身は同じ`skills/`です。[APM](https://github.com/microsoft/apm)でも入れられます。

### Claude Code

```
/plugin marketplace add Clickan/cyber-security-skills-by-leto
/plugin install cyber-security-skills-by-leto@leto
```

### codex（ChatGPT）

```bash
codex plugin marketplace add Clickan/cyber-security-skills-by-leto
codex plugin add cyber-security-skills-by-leto@leto
```

### Gemini CLI

```bash
gemini extensions install https://github.com/Clickan/cyber-security-skills-by-leto
```

### APM（Agent Package Manager）

[APM](https://github.com/microsoft/apm)は、AIエージェントのskillを`apm.yml`で管理するツールです。チームで同じ版をそろえるときに向いています。使いたいskillを選んで入れます。

```bash
apm install Clickan/cyber-security-skills-by-leto --skill iac-audit --skill dependency-audit --target claude
```

codexとGemini CLIで使うときは、`--target claude`を`--target agent-skills`に替えます。全部を入れるときは、`apm.yml`に次のように書いて`apm install`を実行します。

```yaml
targets: [claude, agent-skills]
dependencies:
  apm:
    - git: https://github.com/Clickan/cyber-security-skills-by-leto
      skills: ["*"]
```

`skills`を書かずに入れると、Claude Codeではpluginとして入り、git worktreeや`claude -p`では読み込まれません。APM 1.0.0で確かめています。

### 使いたいskillだけを入れる

`skills/`の下のフォルダを、Claude Codeは`~/.claude/skills/`へ、codexとGemini CLIは`~/.agents/skills/`へコピーします。このrepoをcloneして中で開いたときは、3つとも設定なしでskillが見つかります（WindowsではGitのsymlinkを有効にしてください）。

### 必要なもの

同梱のscriptは、macOSとLinuxのshellとNode.jsで動きます。外部ツールは、使うskillのときだけ要ります。無いときは、skillが入れ方を示します。

- `web-tls-audit`のHTTPヘッダの点検だけは、Python（curl_cffi）も使います。入れなくても、証明書とTLSの点検は動きます。
- `host-audit`は`sudo`を実行しません。管理者権限が要る点検は、自分のターミナルで動かすコマンドを示します。
- クラウドとSaaSの点検は、自分で済ませたCLIのログインか、環境変数のtokenを使います。閲覧だけの権限で用意してください。
- 通信を止めているsandboxの中では、クラウド・SaaS・DNS・Webの点検は動きません。

## SCS評価制度のチェックについて

SCS評価制度は、経済産業省とIPAの「サプライチェーン強化に向けたセキュリティ対策評価制度」です。`governance-check`は、公開されている★3・★4の基準に沿って、自社の状況を点検し、準備を進めるために使います。

- このskillで評価や★を取ることはできません
- 株式会社ClickanとLeto SafeCrewは、評価機関でもSCSセキュリティ専門家でもありません
- 判定に迷うときは、[IPAの原文](https://www.ipa.go.jp/security/scs/requirements-criteria.html)を確かめてください

## 使う前に

- 結果はAIの判断を含みます。見落としも誤検知もあるので、大事な判断の前に人が確かめてください
- 自分の会社か、点検の許可を得た対象にだけ使ってください
- AIエージェントに渡した内容は、お使いのAIサービスに送られます

## アプリとの違い

[Leto SafeCrew](https://clickan.click/lp/safeterm)は、これらの点検を、1つのMacアプリの画面から選んで行えるようにしたものです。定期的な診断、Webサイトのペネトレーションテスト、指摘の一覧と修正も行えます。

### デスクトップ版の問い合わせ先

- 問い合わせフォーム（購入と導入の相談）: https://docs.google.com/forms/d/e/1FAIpQLSc7I31wKSG7hJ2by9jtXwn8wI_SEJPXS8Bd3yZq8unmYmqTaw/viewform?usp=send_form
- 製品ページ: https://clickan.click/leto-safecrew （公開準備中です。公開までは https://clickan.click/lp/safeterm をご覧ください）

## ライセンス

[Apache License 2.0](LICENSE)です。第三者の資料とファイルは、それぞれの条件のままです。詳しくは[NOTICE](NOTICE)を見てください。

再配布や改変をするときは、LICENSEとNOTICEを一緒に残してください。

## English

Security audit skills for AI agents such as Claude Code and codex, written for companies in Japan. They are standalone versions of skills used in [Leto SafeCrew](https://clickan.click/lp/safeterm), a security audit app for macOS made by [Clickan Inc.](https://clickan.click)

- **Organization**: self-check against the ★3 and ★4 criteria of Japan's SCS evaluation scheme (METI / IPA), security questionnaires, incident response procedures, backups
- **Code**: vulnerability review, OWASP Top 10:2025 and LLM Top 10 2026, dependencies and IaC with Trivy
- **Cloud and SaaS**: AWS, Google Cloud, Azure, Cloudflare, GitHub, Google Workspace, Microsoft 365, Slack
- **External**: TLS and security headers, SPF / DKIM / DMARC
- **PC and AI agents**: OS settings with Lynis, malware with ClamAV and YARA, plaintext secrets with gitleaks, MCP servers and permissions of AI coding agents

They work with Claude Code, codex and Gemini CLI, and can be installed with [APM](https://github.com/microsoft/apm). [docs/tools](docs/tools/README.md) explains which external tools are used, why and how (in Japanese).

The skills reply in Japanese. Licensed under the [Apache License 2.0](LICENSE). Third-party material keeps its own terms, listed in [NOTICE](NOTICE).

To ask about buying or deploying the desktop app, use the [contact form](https://docs.google.com/forms/d/e/1FAIpQLSc7I31wKSG7hJ2by9jtXwn8wI_SEJPXS8Bd3yZq8unmYmqTaw/viewform?usp=send_form) (in Japanese).
