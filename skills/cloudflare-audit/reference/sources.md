# 公式のコマンドとAPIの出典

2026-11-14更新。コマンドの引数とJSONのfieldは次の公式資料に基づく。

- [auth token](https://developers.cloudflare.com/workers/wrangler/commands/general/)
- [API tokenの作成](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
- [account所有のtoken](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/)
- [認証情報の取り出し](https://developers.cloudflare.com/changelog/post/2025-12-18-wrangler-auth-token/)
- [account ID（32文字）](https://developers.cloudflare.com/api/resources/accounts/methods/list/)
- [accountと2FA enforcement](https://developers.cloudflare.com/api/resources/accounts/methods/get/)
- [zone一覧のaccount.idフィルタ](https://developers.cloudflare.com/api/resources/zones/methods/list/)
- [SSL・HSTS・HTTPS設定](https://developers.cloudflare.com/api/resources/zones/subresources/settings/methods/get/)
- [WAFのentrypoint](https://developers.cloudflare.com/api/resources/rulesets/subresources/phases/methods/get/)
- [DNSのproxyフラグ](https://developers.cloudflare.com/api/resources/dns/subresources/records/methods/list/)
- [accountメンバーのstatusとroles](https://developers.cloudflare.com/api/resources/accounts/subresources/members/methods/list/)
- [user tokenのpolicies](https://developers.cloudflare.com/api/resources/user/subresources/tokens/methods/list/)
- [API tokenの権限](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)

同梱のreaderはaccount IDを小文字の16進数32桁に限定する。

`auth token --json`は`type`と`token`を返し、OAuthでは期限切れのtokenを更新する。API key/emailの形式は使わない。readerが探すwranglerは`/opt/homebrew/bin`・`/usr/local/bin`・`/usr/bin`だけで、npxやnvmなどほかの場所にあるときは`CLOUDFLARE_API_TOKEN`を使う。同梱readerだけがtokenをメモリ内で使い、設定を投影して返す。OAuthのWorkers向け権限だけでDNS・WAFなどの全観点を読めるとは限らない。

[account-owned token template](https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/)を使う場合も、対象のaccountとzoneだけに絞る。書き込み権限は付けない。必要な読み取り権限はAccount Settings Read、Zone Read、Zone Settings Read、DNS Read、Firewall Services Read、SSL and Certificates Read、Zone WAF Read（ゾーンの「WAF」の「読み取り」）。各APIページのAccepted Permissionsを確認する。user token一覧を調べるときだけAPI Tokens Readが要る。user全体に及ぶため別の明示的同意を取る。account tokenでは読めない場合があり、未確認として残す。API tokenで読めない項目をGlobal API Keyに切り替えない。

APIの応答は`success`・`result`・`result_info`。一覧のpage/per_pageとtotal_count/total_pagesを確認し、上限に当たったものは未確認として残す。zoneは`account.id`も照合する。DNSのcontent・memberのemail・tokenのidは出力しない。404/403を保護機能無しと判定しない。APIのエラー本文とリダイレクト先は読まない。

managed WAF entrypointの読み取りには`Zone WAF Read`が必要で、`Firewall Services Read`だけでは補えない。権限があるのにentrypointのAPIが404を返すのは、そのゾーンのphaseにentrypointのrulesetが無い（マネージドルールを有効にしていないか、プランで使えない）ときで、権限の不足ではない。

readerのJSONのトップレベル`auth`は、環境変数`CLOUDFLARE_API_TOKEN`を使った場合は`env-token`、環境変数がなくWranglerから取得した場合は`wrangler-oauth`になる。「監査範囲」の認証元はこの値だけを根拠にし、CLIのログイン状態から推測しない。tokenの生値や一部は出力しない。
