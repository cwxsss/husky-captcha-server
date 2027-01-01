import uvicorn

from .settings import get

if __name__ == "__main__":
    cfg = get()["server"]
    uvicorn.run(
        "app.main:app",
        host=cfg["host"],
        port=cfg["port"],
        log_level=cfg["log_level"],
        workers=1,
        proxy_headers=False,
        access_log=False,
        limit_concurrency=24,
        timeout_keep_alive=5,
    )
