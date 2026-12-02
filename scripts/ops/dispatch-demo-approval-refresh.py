#!/usr/bin/env python3
"""Forward queued Demo approvals to the existing production Pages workflow."""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
import logging
from pathlib import Path
import re
import subprocess
from threading import Event, Thread

REPO = "Shawn-csy/write_project"
WORKFLOW = "content-refresh.yml"
MARKER = re.compile(r"[0-9a-f]{32}\.refresh")


def dispatch(queue: Path, gh: str) -> None:
    markers = [entry for entry in queue.iterdir() if MARKER.fullmatch(entry.name)]
    if not markers:
        return

    subprocess.run([gh, "workflow", "run", WORKFLOW, "--repo", REPO, "--ref", "main"],
                   check=True, timeout=45)
    for marker in markers:
        marker.unlink(missing_ok=True)
    print(f"Dispatched Pages refresh for {len(markers)} Demo approval(s).", flush=True)


def serve(queue: Path, gh: str, port: int) -> None:
    wake = Event()

    class Handler(BaseHTTPRequestHandler):
        timeout = 3

        def do_POST(self):
            prefix = "/approval/"
            marker = self.path.removeprefix(prefix)
            if not self.path.startswith(prefix) or not MARKER.fullmatch(marker) or not (queue / marker).is_file():
                self.send_error(404)
                return
            wake.set()
            self.send_response(202)
            self.end_headers()

    def drain():
        while True:
            wake.wait()
            wake.clear()
            try:
                dispatch(queue, gh)
            except (OSError, subprocess.SubprocessError):
                logging.exception("Pages refresh dispatch failed; pending approvals will retry")
                wake.wait(30)
                wake.set()

    with HTTPServer(("127.0.0.1", port), Handler) as server:
        # Resume anything persisted before a service interruption. In steady
        # state, the worker sleeps until an approval request wakes it.
        wake.set()
        Thread(target=drain, daemon=True).start()
        server.serve_forever()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("queue", type=Path)
    parser.add_argument("--gh", default="gh")
    parser.add_argument("--port", type=int, default=11092)
    args = parser.parse_args()
    serve(args.queue, args.gh, args.port)


if __name__ == "__main__":
    main()
