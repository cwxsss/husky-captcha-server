"""SQLite backup and retention maintenance helpers."""

from __future__ import annotations

import re
import sqlite3
from pathlib import Path

_BACKUP_NAME = re.compile(r"(?:backup-)?\d{10,20}\.db\Z", re.IGNORECASE)


def backup_database(source: sqlite3.Connection, destination: str | Path) -> Path:
    """Create a consistent SQLite copy using the online backup API."""
    target = Path(destination)
    target.parent.mkdir(parents=True, exist_ok=True)
    dest = sqlite3.connect(str(target))
    try:
        source.backup(dest)
        dest.commit()
    finally:
        dest.close()
    return target


def _valid_backup(path: Path) -> bool:
    if path.is_symlink() or not path.is_file():
        return False
    conn = None
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            return False
        return (
            conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='recognition_log'"
            ).fetchone()
            is not None
        )
    except (OSError, sqlite3.Error):
        return False
    finally:
        if conn is not None:
            conn.close()


def prune_backups(directory: str | Path, keep: int = 7) -> dict[str, int]:
    """Keep the newest valid timestamped service backups.

    Only files named ``<timestamp>.db`` or ``backup-<timestamp>.db`` are
    considered. Symlinks and all other files are left untouched.
    """
    if isinstance(keep, bool) or keep < 1:
        raise ValueError("keep must be at least 1")
    root = Path(directory)
    if root.is_symlink() or not root.exists() or not root.is_dir():
        return {"scanned": 0, "valid": 0, "kept": 0, "removed": 0}
    candidates = [item for item in root.iterdir() if _BACKUP_NAME.fullmatch(item.name)]
    valid = [item for item in candidates if _valid_backup(item)]
    valid.sort(key=lambda item: (item.stat().st_mtime_ns, item.name), reverse=True)
    retained = valid[:keep]
    removed = 0
    for item in valid[keep:]:
        if item.is_symlink():
            continue
        item.unlink()
        removed += 1
    return {
        "scanned": len(candidates),
        "valid": len(valid),
        "kept": len(retained),
        "removed": removed,
    }
