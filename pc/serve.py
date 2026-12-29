"""Foreground local server with an explicit, graceful UI shutdown hook."""

import argparse
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
import uvicorn
from .server import app


def open_browser_when_ready(server, url, stopped, timeout=30):
    """Open this server's page only after its HTTP lifecycle endpoint is ready."""
    deadline = time.monotonic() + timeout
    while not stopped.is_set() and not server.should_exit and time.monotonic() < deadline:
        if server.started:
            try:
                with urllib.request.urlopen(url + "/api/lifecycle", timeout=1) as response:
                    state = json.load(response)
                if (
                    state.get("application") == "ProbablyConverges"
                    and state.get("pid") == os.getpid()
                    and state.get("state") == "running"
                    and not stopped.is_set()
                    and not server.should_exit
                ):
                    webbrowser.open(url, new=2)
                    return
            except (OSError, ValueError, urllib.error.URLError):
                pass
        if stopped.wait(0.2):
            return
    if not stopped.is_set() and not server.should_exit:
        print("Server readiness timed out; browser was not opened.", file=sys.stderr, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--open-browser", action="store_true")
    args = parser.parse_args()
    # Do not wait forever for a browser connection or response that stops draining.
    # The shutdown endpoint rejects active calculations before requesting exit;
    # this bound only limits the grace period for outstanding HTTP work.
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=args.port, timeout_graceful_shutdown=10)
    )
    app.state.request_shutdown = lambda: setattr(server, "should_exit", True)
    stopped = threading.Event()
    if args.open_browser:
        threading.Thread(
            target=open_browser_when_ready,
            args=(server, f"http://127.0.0.1:{args.port}", stopped),
            daemon=True,
        ).start()
    try:
        server.run()
    finally:
        stopped.set()
    if not server.started:
        raise SystemExit(1)
    print("ProbablyConverges web server stopped.", flush=True)


if __name__ == "__main__":
    main()
