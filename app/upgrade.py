"""Offline release checks for the additive v2 -> v3 SQLite migration."""

import os
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

from . import CLIENT_VERSION, __version__, settings, store


def verify_assets():
    folder = settings.ROOT / "userscript"
    meta = (folder / "xiaochucaptcha.meta.js").read_bytes()
    script = (folder / "xiaochucaptcha.user.js").read_bytes()
    if (
        not script.startswith(meta)
        or f"// @version      {CLIENT_VERSION}\n".encode() not in meta
    ):
        raise RuntimeError("Userscript version mismatch")
    if os.getenv("EXPECTED_VERSION", __version__) != __version__:
        raise RuntimeError("Image version mismatch")


def verify_db(conn):
    if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
        raise RuntimeError("Database integrity check failed")


def snapshot(path: Path) -> int:
    """Back up without initializing or writing schema changes to the live DB."""
    if not path.is_file():
        return 0
    dest = path.parent / "backups" / f"{time.time_ns()}.db"
    with closing(
        sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    ) as src:
        previous = src.execute("PRAGMA user_version").fetchone()[0]
        if previous not in (2, 3):
            raise RuntimeError("Unexpected source schema")
        dest.parent.mkdir(mode=0o700, exist_ok=True)
        with closing(sqlite3.connect(dest)) as target:
            src.backup(target)
            verify_db(target)
            with closing(sqlite3.connect(settings.db_path())) as scratch:
                target.backup(scratch)
    print("Verified backup", dest, file=sys.stderr)
    return previous


def restore_marker(path: Path):
    # v3 only adds nullable columns. Keep all rows and columns for v2 readers.
    with closing(
        sqlite3.connect(path.resolve().as_uri() + "?mode=rw", uri=True)
    ) as conn:
        verify_db(conn)
        if conn.execute("PRAGMA user_version").fetchone()[0] not in (2, 3):
            raise RuntimeError("Unsupported rollback")
        with conn:
            conn.execute("UPDATE meta SET value='2' WHERE key='schema_version'")
            conn.execute("PRAGMA user_version=2")


def main():
    live = Path("/app/data/xiaochucaptcha.db")
    if sys.argv[1:] == ["restore-v2"]:
        restore_marker(live)
        return
    if settings.db_path() != Path("/tmp/check.db"):
        raise RuntimeError("Preflight requires isolated scratch storage")
    verify_assets()
    previous = snapshot(live)
    if settings.get()["storage"]["enabled"]:
        if (
            not store.healthy()
            or store.stats()["schema_version"] != store.SCHEMA_VERSION
        ):
            raise RuntimeError("Upgrade preflight failed")
        store.close()
    print(previous)


if __name__ == "__main__":
    main()
