"""Docker readiness probe, including response content."""

import json
import os
from urllib.request import ProxyHandler, build_opener

if __name__ == "__main__":
    port = int(os.environ.get("CAPTCHA_SERVER__PORT", "7070"))
    with build_opener(ProxyHandler({})).open(
        f"http://127.0.0.1:{port}/health/ready", timeout=4
    ) as resp:
        raise SystemExit(0 if json.load(resp)["data"]["ok"] is True else 1)
