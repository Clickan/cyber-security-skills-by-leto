import json
import math
import os
import re
import sys
from urllib.parse import urlsplit

MAX_HEADER_BYTES = 65536
MAX_TIMEOUT_SECONDS = 30


def failure(error, truncated=False):
    result = {"ok": False, "error": error}
    if truncated:
        result["truncated"] = True
    return result


def fetch_headers(args):
    if len(args) != 2:
        return failure("http-failed")
    url, raw_timeout = args
    try:
        timeout = float(raw_timeout)
        if not math.isfinite(timeout) or not 0 < timeout <= MAX_TIMEOUT_SECONDS:
            return failure("http-failed")
        # urlsplitは制御文字を除くことがあるので、解析する前に元の文字列を検査する。
        if re.search(r"[\x00-\x20\x7f-\x9f\\]", url):
            return failure("http-failed")
        parsed = urlsplit(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or "@" in parsed.netloc:
            return failure("http-failed")
    except (ValueError, TypeError):
        return failure("http-failed")

    try:
        from curl_cffi.requests import Session
        from curl_cffi.const import CurlECode, CurlOpt
        from curl_cffi.requests.exceptions import RequestException
        from curl_cffi.curl import CURL_WRITEFUNC_ERROR, CurlError
    except Exception:
        return failure("helper-unavailable")

    tls_codes = frozenset(
        getattr(CurlECode, name) for name in (
            "SSL_CONNECT_ERROR", "SSL_CERTPROBLEM", "SSL_CIPHER", "PEER_FAILED_VERIFICATION",
            "USE_SSL_FAILED", "SSL_ENGINE_NOTFOUND", "SSL_ENGINE_SETFAILED", "SSL_ENGINE_INITFAILED",
            "SSL_CACERT_BADFILE", "SSL_SHUTDOWN_FAILED", "SSL_CRL_BADFILE", "SSL_ISSUER_ERROR",
            "SSL_PINNEDPUBKEYNOTMATCH", "SSL_INVALIDCERTSTATUS", "SSL_CLIENTCERT",
        ) if hasattr(CurlECode, name)
    )
    # 最終応答のヘッダの終わりで取得を止める。本文は監査に使わず、本文を保留するサーバーでも結果を返したい。
    state = {"status": 0, "headers": [], "size": 0, "done": False, "truncated": False}

    def on_header(line):
        try:
            if line.startswith(b"HTTP/"):
                parts = line.split(None, 2)
                state["status"] = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
                state["headers"] = []
                state["size"] = 0
                return len(line)
            if line in (b"\r\n", b"\n"):
                # 1xxの途中の応答は読み捨て、最終応答のヘッダの終わりで止める。
                if 100 <= state["status"] < 200 and state["status"] != 101:
                    return len(line)
                state["done"] = True
                return CURL_WRITEFUNC_ERROR
            state["size"] += len(line)
            if state["size"] > MAX_HEADER_BYTES:
                state["truncated"] = True
                return CURL_WRITEFUNC_ERROR
            if line[:1] in (b" ", b"\t"):
                if state["headers"]:
                    state["headers"][-1][1] += b" " + line.strip()
                return len(line)
            name, separator, value = line.partition(b":")
            if separator:
                state["headers"].append([name.strip(), value.strip()])
        except Exception:
            return CURL_WRITEFUNC_ERROR
        return len(line)

    try:
        # 通常のrequestsの形で本文まで待つと、本文を保留するサーバーがtimeoutになる。
        # HEADERFUNCTIONで最終応答のヘッダの終わりを見つけて、意図して中断する。
        options = {CurlOpt.TIMEOUT_MS: int(timeout * 1000), CurlOpt.HEADERFUNCTION: on_header}
        with Session(trust_env=False, curl_options=options) as session:
            try:
                session.get(url, impersonate="chrome", allow_redirects=False, verify=False,
                            timeout=timeout, discard_cookies=True)
            except (RequestException, CurlError) as error:
                # 意図した中断（書き込みの中止）だけを成功として扱う。それ以外は下の分類へ進む。
                aborted = error.code == CurlECode.WRITE_ERROR and (state["done"] or state["truncated"])
                if not aborted:
                    raise
            if state["truncated"]:
                return failure("http-failed", truncated=True)
            if not state["done"]:
                return failure("http-failed")
            headers = [[name.decode("latin-1").lower(), value.decode("latin-1")] for name, value in state["headers"]]
            return {"ok": True, "statusCode": state["status"], "headers": headers, "truncated": False}
    except (RequestException, CurlError) as error:
        code = error.code
        if code == CurlECode.COULDNT_RESOLVE_HOST:
            return failure("dns-failed")
        if code == CurlECode.COULDNT_CONNECT:
            return failure("connection-refused")
        if code == CurlECode.OPERATION_TIMEDOUT:
            return failure("timeout")
        if code in tls_codes:
            return failure("tls-failed")
        return failure("http-failed", truncated=code == getattr(CurlECode, "TOO_LARGE", None))


if __name__ == "__main__":
    try:
        # ライブラリが出す診断も結果やstderrへ混ぜない。
        sys.stderr = open(os.devnull, "w")
        os.dup2(sys.stderr.fileno(), 2)
        result = fetch_headers(sys.argv[1:])
    except BaseException:
        result = failure("http-failed")
    try:
        # ヘッダはlatin-1で読むので、ASCIIに逃がすと1バイトが最大6バイトに増える。UTF-8のbytesで書く。
        sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
        sys.stdout.flush()
    finally:
        # curlの背景スレッドの終了待ちで、親が指定した期限を超えないようにする。
        os._exit(0)
