# curl_cffiでWebサイトのセキュリティヘッダを確かめる

curl_cffiは、Chromeなどのブラウザと同じ形のHTTPSの通信を送れるPythonのライブラリで、このskill集では[web-tls-audit](../../skills/web-tls-audit/SKILL.md)が、自社サイトのセキュリティヘッダ、Cookieの属性、HTTPからHTTPSへの転送を確かめるために使います。

## なぜcurl_cffiを使うのか

利用者のブラウザが受け取るものに近い応答を確かめるためです。CDNやWAF（Webアプリケーションへの攻撃を止める仕組み）を通すサイトでは、通信の相手がブラウザかどうかで応答が変わることがあります。普通のHTTPクライアントで見ると、エラー画面のヘッダを、サイト本体のヘッダと取り違えるおそれがあります。

curl_cffiは、TLSの接続の始め方、HTTP/2の使い方、ヘッダの組み合わせを、ブラウザに合わせて送ります。ブラウザの本体を入れる必要はありません。

証明書の期限とTLSの版は、curl_cffiではなく、Node.jsの標準の機能で別に接続して確かめます。

curl_cffiで確かめるのは応答のヘッダだけで、次のことは範囲に入れていません。

- JavaScriptを動かした後の画面や通信の確認
- 古いTLSの版や弱い暗号を1つずつ試す診断
- 他社のサイトの調査や、アクセス制限の回避

## どう入れるのか

ほかのPythonの環境と混ざらないように、専用の仮想環境を作って入れます。skillの`scripts/web-tls-requirements.txt`に、依存も含めた版とハッシュが書いてあります。

```bash
python3 -m venv "$HOME/.local/share/web-tls-audit/venv"

"$HOME/.local/share/web-tls-audit/venv/bin/python3" -I -m pip install \
  --require-hashes --only-binary :all: --no-deps --no-input \
  -r '<skillのフォルダ>/scripts/web-tls-requirements.txt'
```

| 引数 | 意味 |
|---|---|
| `--require-hashes` | 記録したハッシュと違うファイルなら、入れずに止まる |
| `--only-binary :all:` | ソースからのビルドを禁じ、導入のときにコードを動かさない |
| `--no-deps` | 一覧にないパッケージを、依存として勝手に入れない |
| `-I` | Pythonの環境変数と、ユーザー用のフォルダにあるパッケージを読まない |

この一覧のハッシュは、macOS用のCPython 3.11から3.15に限ります。ほかの環境では、`--require-hashes`が止めます。

作った仮想環境をskillに使わせる方法は、[web-tls-auditの説明](../../skills/web-tls-audit/SKILL.md)に従ってください。

## どう使うのか

skillのscriptの中心にある呼び出しを、要点だけに縮めると次の形になります。

```python
from curl_cffi.requests import Session

with Session(trust_env=False) as session:
    response = session.get(
        "https://www.example.com/",
        impersonate="chrome",
        allow_redirects=False,
        timeout=10,
    )
    print(response.status_code)
```

| 指定 | 意味 |
|---|---|
| `impersonate="chrome"` | Chromeと同じ形で通信する。版を書かないと、入れたcurl_cffiが持つChromeの設定を使う |
| `allow_redirects=False` | 転送を自動で追わない。skillは行き先を確かめ、同じホストのときだけ次へ進む |
| `trust_env=False` | プロキシなどの環境変数を使わない |

実際のscriptは、ヘッダを読み終えた時点で通信を止め、本文を受け取りません。確かめるのはヘッダだけなので、サイトの内容を取得する必要がないためです。

実際のscriptでは、証明書の検証を無効にする`verify=False`も使います。証明書は別の接続で検証済みで、証明書に問題があるサイトでもヘッダを確かめたいからです。データをやり取りする普通のプログラムには、この指定を写さないでください。

## AIエージェントに使わせるときの注意

- 自社が管理するサイトだけを調べさせます。URLが自社のものか分からなければ、skillは接続の前に確認します
- 自社のサーバーの担当者に、先に知らせます。アクセスログでは、普通のChromeのアクセスと見分けられません
- WAFに止められたら、そこで終わりにします。skillは応答から、WAFの確認画面や拒否を見分けて、未確認と報告します。形を変えて再試行はしません
- Cookieの値、本文、URLの`?`より後ろをAIに渡しません。Cookieは、名前と`Secure`や`HttpOnly`などの属性だけを扱います
- 転送先を、新しい点検の対象にさせません。別のホストへの転送は、行き先を記録して止まります
- 1つのURLに使う接続は10回まで、時間は30秒までです。1回の依頼で調べるURLは5つまでにします

## 分からないことと限界

- curl_cffiがない環境では、証明書とTLSだけを確かめ、ヘッダ・Cookie・転送は未確認になります
- Chromeの形は、入れたcurl_cffiの版で決まります。最新のChromeとは違うことがあります
- WAFやログイン画面が返した応答は、サイト本体の設定を表しません。一覧にないWAFは見分けられません
- 確かめるのは指定したURLの応答だけです。ほかのページやAPIのヘッダは、違うことがあります
- 証明書が失効していないかは調べません

## ライセンスと公式の情報

curl_cffiはMITライセンスです。このskill集が固定している版は0.17.1です。公式のREADMEは、Webから大量にデータを集める用途には、curl_cffiを土台にした別のライブラリのwebuseを勧めています。

- [curl_cffiの公式の文書](https://curl-cffi.readthedocs.io/en/latest/)
- [GitHubのlexiforest/curl_cffi](https://github.com/lexiforest/curl_cffi)
- [PyPIのcurl-cffi](https://pypi.org/project/curl-cffi/)
