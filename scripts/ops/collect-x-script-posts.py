#!/usr/bin/env python3
"""Save a completed X browser search batch as local UTF-8 text."""

import argparse
import json
import re
import secrets
from datetime import datetime, timezone
from html import escape
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import mkdtemp
from time import monotonic
from urllib.parse import parse_qs, urlsplit


QUERIES = [
    "(#免費台本 OR #公開台本) -filter:retweets",
    "(#音聲台本 OR #配音台本 OR #聲劇台本 OR #台本分享 OR #朗讀台本) -filter:retweets",
    '(#音聲 OR #配音 OR #配音練習 OR #劇情向音聲) (台本 OR 文本) lang:zh -filter:retweets',
    '("免費台本" OR "公開台本" OR "台本釋出" OR "台本發布") lang:zh -filter:retweets',
]
POST_PATH = re.compile(r"/([A-Za-z0-9_]{1,15})/status/([0-9]+)")
MAX_FORM_BYTES = 2_000_000


def save_batch(batch, output):
    searches = batch["searches"]
    if [search["query"] for search in searches] != QUERIES:
        raise ValueError("回報必須包含本輪的全部搜尋")
    posts = {}
    results = []
    for search in searches:
        query = search["query"]
        status = search["status"]
        records = search["posts"]
        if not isinstance(records, list) or len(records) > 25:
            raise ValueError("每組搜尋最多 25 則貼文")
        if (status not in {"ok", "empty", "error"} or (status == "ok" and not records)
                or (status == "empty" and records)):
            raise ValueError("搜尋狀態與貼文資料不一致")
        search_ids = set()
        for record in records:
            url = urlsplit(record["url"])
            match = POST_PATH.fullmatch(url.path)
            if url.scheme != "https" or url.netloc != "x.com" or not match:
                raise ValueError("貼文必須有 X 的公開貼文網址")
            author, post_id = match.groups()
            search_ids.add(post_id)
            text = record["text"].strip()
            if not text:
                raise ValueError("貼文文字為空")
            post = posts.setdefault(post_id, {
                "id": post_id,
                "author": author,
                "url": f"https://x.com/{author}/status/{post_id}",
                "createdAt": record["createdAt"],
                "text": text,
                "links": [],
                "queries": [],
            })
            if len(text) > len(post["text"]):
                post["text"] = text
            post["links"] = list(dict.fromkeys([*post["links"], *record["links"]]))
            if query not in post["queries"]:
                post["queries"].append(query)
        results.append({"query": query, "status": status, "posts": len(search_ids),
                        **({"error": search["error"]} if status == "error" else {})})

    now = datetime.now(timezone.utc)
    output.mkdir(parents=True, exist_ok=True)
    run_dir = Path(mkdtemp(prefix=now.strftime("%Y-%m-%d_%H%M%SZ_"), dir=output))
    sorted_posts = sorted(posts.values(), key=lambda post: post["createdAt"], reverse=True)
    lines = [f"X 台本貼文｜{now.isoformat(timespec='seconds')}", f"去重後 {len(sorted_posts)} 則", ""]
    for result in results:
        lines.append(f"{result['status']} | {result['posts']} 則 | {result['query']}")
        if result["status"] == "error":
            lines.append(f"  {result['error']}")
    for post in sorted_posts:
        lines.extend(["", "-" * 52, f"{post['createdAt']}  @{post['author']}", post["url"], "",
                      post["text"], *post["links"]])
    (run_dir / "posts.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (run_dir / "posts.jsonl").write_text(
        "".join(json.dumps(post, ensure_ascii=False) + "\n" for post in sorted_posts), encoding="utf-8"
    )
    summary = {"output": str(run_dir), "posts": len(posts), "searches": results}
    (run_dir / "manifest.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
                                          encoding="utf-8")
    return summary


def serve(output, timeout):
    path = "/" + secrets.token_urlsafe(24)
    summary = None

    class Receiver(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def page(self, code, content):
            self.send_response(code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", "default-src 'none'; form-action 'self'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(f"<!doctype html><html lang='zh-Hant'><head><meta charset='utf-8'>"
                             f"<title>X 台本貼文收集</title></head><body>{content}</body></html>".encode("utf-8"))

        def do_GET(self):
            if self.path != path:
                self.send_error(404)
                return
            self.page(200, "<h1>X 台本貼文收集</h1>"
                           f"<script type='application/json' id='queries'>{json.dumps(QUERIES)}</script>"
                           "<form method='post'>"
                           "<label for='batch'>貼文批次</label>"
                           "<textarea id='batch' name='batch' required></textarea>"
                           "<button type='submit'>儲存本批貼文</button></form>")

        def do_POST(self):
            nonlocal summary
            if self.path != path:
                self.send_error(404)
                return
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= MAX_FORM_BYTES:
                    raise ValueError("貼文批次的大小超過限制或內容為空")
                form = parse_qs(self.rfile.read(size).decode("utf-8"), max_num_fields=1)
                summary = save_batch(json.loads(form["batch"][0]), output)
            except (ValueError, KeyError, TypeError, AttributeError, OSError) as error:
                self.page(400, f"<h1>儲存失敗</h1><p>{escape(str(error))}</p>")
                return
            self.page(200, f"<h1>批次已儲存</h1><p>共 {summary['posts']} 則貼文。</p>")
            print(json.dumps(summary, ensure_ascii=False), flush=True)

    with HTTPServer(("127.0.0.1", 0), Receiver) as server:
        server.timeout = 1
        print(f"http://127.0.0.1:{server.server_port}{path}", flush=True)
        deadline = monotonic() + timeout
        while summary is None and monotonic() < deadline:
            server.handle_request()
    if summary is None:
        raise SystemExit("本機接收器逾時，沒有收到批次。")
    if any(result["status"] == "error" for result in summary["searches"]):
        raise SystemExit("已存檔，部分 X 搜尋失敗，詳見 manifest.json。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path.home() / "Downloads" / "open-scripts-x")
    parser.add_argument("--timeout", type=int, default=240, help="seconds to wait for the browser batch")
    args = parser.parse_args()
    if args.timeout <= 0:
        parser.error("--timeout must be positive")
    serve(args.output.expanduser().resolve(), args.timeout)


if __name__ == "__main__":
    main()
