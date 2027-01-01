"""SQLite storage. Disabled writes are explicit, failed writes raise StorageError."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

from . import settings
from .storage.maintenance import backup_database as _backup_database
from .storage.maintenance import prune_backups as _prune_backups
from .storage.statistics import collect_stats

_LOCK = threading.RLock()
_CONN: sqlite3.Connection | None = None
_CONN_PATH: Path | None = None
SCHEMA_VERSION = "3"
_SENSITIVE_KEYS = {
    "quota_code",
    "quotacode",
    "image",
    "image_data",
    "background_image",
    "target_image",
    "href",
    "deviceid",
    "visitid",
    "sessionid",
    "backgroundimage",
    "targetimage",
    "payload",
    "base64",
    "token",
    "access_token",
    "refresh_token",
    "cookie",
    "set_cookie",
    "password",
    "api_key",
    "apikey",
    "authorization",
    "secret",
}


class StorageError(RuntimeError):
    """数据库不可用或一次写入失败。"""


SCHEMA = """
CREATE TABLE IF NOT EXISTS recognition_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT    NOT NULL,
    ip            TEXT,
    kind          TEXT,              -- normal | slide
    host          TEXT,
    href          TEXT,
    route_path    TEXT,
    device_id     TEXT,
    visit_id      TEXT,
    request_id    TEXT,
    image_sha256  TEXT,
    result        TEXT,
    mode          TEXT,
    engine        TEXT,
    engine_version TEXT,
    confidence    REAL,
    raw_distance  REAL,
    distance      REAL,
    ok            INTEGER,
    error_code    TEXT,
    duration_ms   INTEGER,
    queue_ms      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_recog_ts   ON recognition_log(ts);
CREATE INDEX IF NOT EXISTS idx_recog_host ON recognition_log(host);

CREATE TABLE IF NOT EXISTS feedback (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    ts              TEXT,
    ip              TEXT,
    host            TEXT,
    request_id      TEXT,
    recognized      TEXT,
    corrected       TEXT,
    accepted        INTEGER,
    payload_json    TEXT
);

CREATE INDEX IF NOT EXISTS idx_feedback_req ON feedback(request_id);
CREATE INDEX IF NOT EXISTS idx_recog_req ON recognition_log(request_id);
CREATE TABLE IF NOT EXISTS slide_sample (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT,
    ip            TEXT,
    subtype       TEXT,              -- trajectory | human | solve
    host          TEXT,
    href          TEXT,
    outcome       TEXT,
    distance      REAL,
    payload_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_slide_sub ON slide_sample(subtype);

CREATE TABLE IF NOT EXISTS event (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT,
    ip            TEXT,
    host          TEXT,
    event_name    TEXT,
    payload_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_event_ts ON event(ts);

CREATE TABLE IF NOT EXISTS binding (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT,
    ip            TEXT,
    kind          TEXT,              -- normal | slide
    subtype       TEXT,              -- report | event
    host          TEXT,
    route_path    TEXT,
    device_id     TEXT,
    payload_json  TEXT
);

CREATE TABLE IF NOT EXISTS identity (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT,
    ip            TEXT,
    device_id     TEXT,
    payload_json  TEXT
);

CREATE TABLE IF NOT EXISTS quota_usage (
    ip     TEXT NOT NULL,
    day    TEXT NOT NULL,
    kind   TEXT NOT NULL DEFAULT 'recognition',
    count  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (ip, day, kind)
);

CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
);
"""


def _connect() -> sqlite3.Connection | None:
    global _CONN, _CONN_PATH
    if not settings.get()["storage"].get("enabled", True):
        return None
    with _LOCK:
        path: Path = settings.db_path()
        if _CONN is not None and _CONN_PATH == path:
            return _CONN
        if _CONN is not None:
            _CONN.close()
            _CONN = None
        conn = None
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(path), check_same_thread=False, timeout=2)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version > int(SCHEMA_VERSION):
                raise sqlite3.DatabaseError("newer database schema")
            conn.executescript(SCHEMA)
            _migrate_schema(conn)
            conn.execute(f"PRAGMA user_version={int(SCHEMA_VERSION)}")
            conn.execute(
                "INSERT INTO meta(key,value) VALUES('schema_version',?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (SCHEMA_VERSION,),
            )
            conn.commit()
            _CONN = conn
            _CONN_PATH = path
            return _CONN
        except (OSError, sqlite3.Error) as exc:
            if conn is not None:
                conn.close()
            print(f"[store] 初始化 SQLite 失败，落库功能已禁用: {exc}")
            return None


def _migrate_schema(conn: sqlite3.Connection) -> None:
    """Add compatible columns to databases created before schema v3."""
    columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(recognition_log)")
    }
    additions = {
        "mode": "TEXT",
        "engine": "TEXT",
        "engine_version": "TEXT",
        "queue_ms": "INTEGER",
    }
    for name, definition in additions.items():
        if name not in columns:
            conn.execute(f"ALTER TABLE recognition_log ADD COLUMN {name} {definition}")


def init() -> bool:
    return _connect() is not None


def healthy() -> bool:
    conn = _connect()
    if conn is None:
        return False
    try:
        with _LOCK, conn:
            conn.execute("SELECT 1").fetchone()
            conn.execute(
                "CREATE TABLE IF NOT EXISTS _health_check (id INTEGER PRIMARY KEY, ts TEXT)"
            )
            conn.execute(
                "INSERT INTO _health_check(id, ts) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET ts=excluded.ts",
                (now_iso(),),
            )
            conn.commit()
        return True
    except sqlite3.Error:
        return False


def reset_connection() -> None:
    global _CONN, _CONN_PATH
    with _LOCK:
        if _CONN is not None:
            _CONN.close()
        _CONN = None
        _CONN_PATH = None


def close() -> None:
    """关闭数据库连接，供应用 shutdown 和测试清理调用。"""
    reset_connection()


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime())


def sha256_hex(data: bytes | None) -> str:
    if not data:
        return ""
    return hashlib.sha256(data).hexdigest()


def _exec(sql: str, params: tuple) -> bool:
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return False
    try:
        with _LOCK:
            try:
                conn.execute(sql, params)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
    except Exception as exc:
        print(f"[store] 写入失败: {exc}")
        raise StorageError(str(exc)) from exc
    return True


def _json(value: Any, limit: int = 200_000) -> str:
    value = _sanitize(value)
    try:
        text = json.dumps(value, ensure_ascii=False, default=str)
    except (TypeError, ValueError, RecursionError):
        text = json.dumps({"_unserializable": True})
    if len(text) <= limit:
        return text
    # Keep valid JSON even for hostile or unexpectedly large telemetry.
    return json.dumps({"_truncated": True, "length": len(text)})


def _sanitize(value: Any, key: str = "") -> Any:
    """Remove image/credential material before it reaches the audit database."""
    if key.lower().replace("-", "_") in _SENSITIVE_KEYS:
        return "[redacted]"
    if isinstance(value, dict):
        return {str(k): _sanitize(v, str(k)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize(v, key) for v in value]
    if isinstance(value, str):
        # Query strings often contain credentials or long opaque tokens.
        value = re.sub(
            r"([?&](?:token|api_key|key|password|code)=)[^&#\s]+",
            r"\1[redacted]",
            value,
            flags=re.IGNORECASE,
        )
        return value
    return value


def _stored_ip(ip: Any) -> str:
    """Store a one-way IP identifier in logs while keeping quota keys internal."""
    raw = str(ip or "")
    return sha256_hex(raw.encode("utf-8")) if raw else ""


def _stored_href(value: Any) -> str:
    raw = str(value or "")
    return raw.split("#", 1)[0].split("?", 1)[0][:2000]


def log_recognition(**kw) -> bool:
    return _exec(
        """INSERT INTO recognition_log
           (ts, ip, kind, host, href, route_path, device_id, visit_id, request_id,
            image_sha256, result, mode, engine, engine_version, confidence,
            raw_distance, distance, ok, error_code, duration_ms, queue_ms)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            now_iso(),
            _stored_ip(kw.get("ip", "")),
            kw.get("kind", ""),
            kw.get("host", ""),
            _stored_href(kw.get("href", "")),
            str(kw.get("route_path", "") or "")[:500],
            sha256_hex(str(kw.get("device_id", "") or "").encode())
            if kw.get("device_id")
            else "",
            sha256_hex(str(kw.get("visit_id", "") or "").encode())
            if kw.get("visit_id")
            else "",
            kw.get("request_id", ""),
            kw.get("image_sha256", ""),
            (kw.get("result", "") or "")[:500],
            str(kw.get("mode") or kw.get("kind") or "")[:40],
            str(kw.get("engine") or "")[:120],
            str(kw.get("engine_version") or "")[:80],
            kw.get("confidence"),
            kw.get("raw_distance"),
            kw.get("distance"),
            1 if kw.get("ok") else 0,
            str(kw.get("error_code", "") or "")[:120],
            int(kw.get("duration_ms") or 0),
            int(kw.get("queue_ms") or 0),
        ),
    )


def has_request(request_id: str) -> bool:
    """Return whether a request identifier has already been recorded."""
    request_id = str(request_id or "").strip()
    if not request_id:
        return False
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return False
    try:
        with _LOCK:
            row = conn.execute(
                "SELECT 1 FROM recognition_log WHERE request_id=? LIMIT 1",
                (request_id,),
            ).fetchone()
        return row is not None
    except sqlite3.Error as exc:
        raise StorageError("request lookup failed") from exc


def has_recognition(request_id: str) -> bool:
    """Return whether a request identifier has a successful recognition record."""
    request_id = str(request_id or "").strip()
    if not request_id:
        return False
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return False
    try:
        with _LOCK:
            row = conn.execute(
                "SELECT 1 FROM recognition_log WHERE request_id=? AND ok=1 LIMIT 1",
                (request_id,),
            ).fetchone()
        return row is not None
    except sqlite3.Error as exc:
        raise StorageError("recognition lookup failed") from exc


def log_feedback(ip: str, host: str, payload: dict) -> bool:
    return _exec(
        """INSERT INTO feedback (ts, ip, host, request_id, recognized, corrected, accepted, payload_json)
           VALUES (?,?,?,?,?,?,?,?)""",
        (
            now_iso(),
            _stored_ip(ip),
            host,
            str(payload.get("requestId") or payload.get("request_id") or ""),
            str(
                payload.get("recognizedValue")
                or payload.get("recognized_value")
                or payload.get("value")
                or payload.get("originalValue")
                or ""
            )[:200],
            str(
                payload.get("correctedValue")
                or payload.get("corrected_value")
                or payload.get("filledValue")
                or payload.get("corrected")
                or ""
            )[:200],
            1
            if payload.get("accepted") and not payload.get("correctedSubmitted")
            else 0,
            _json(payload),
        ),
    )


def log_slide_sample(ip: str, subtype: str, payload: dict) -> bool:
    if not settings.get()["storage"].get("store_samples", True):
        return False
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
    distance = payload.get("distance", payload.get("actualDistance"))
    if distance is None and isinstance(payload.get("trajectory"), dict):
        distance = payload["trajectory"].get("distance")
    return _exec(
        """INSERT INTO slide_sample (ts, ip, subtype, host, href, outcome, distance, payload_json)
           VALUES (?,?,?,?,?,?,?,?)""",
        (
            now_iso(),
            _stored_ip(ip),
            subtype,
            str(meta.get("host") or payload.get("host") or ""),
            _stored_href(meta.get("href") or ""),
            str(payload.get("outcome") or payload.get("result") or "")[:80],
            float(distance) if isinstance(distance, (int, float)) else None,
            _json(payload),
        ),
    )


def log_event(ip: str, host: str, event_name: str, payload: dict) -> bool:
    if not settings.get()["storage"].get("store_events", True):
        return False
    return _exec(
        "INSERT INTO event (ts, ip, host, event_name, payload_json) VALUES (?,?,?,?,?)",
        (
            now_iso(),
            _stored_ip(ip),
            str(host or "")[:255],
            str(event_name or "")[:120],
            _json(payload, 60_000),
        ),
    )


def log_events(ip: str, events: list[dict]) -> int:
    """批量写入事件，单事务提交，返回实际写入数量。"""
    if not settings.get()["storage"].get("store_events", True) or not events:
        return 0
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return 0
    rows = []
    for item in events:
        if not isinstance(item, dict):
            continue
        meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
        rows.append(
            (
                now_iso(),
                _stored_ip(ip),
                str(meta.get("host") or item.get("host") or "")[:255],
                str(item.get("event") or item.get("eventName") or "")[:120],
                _json(item, 60_000),
            )
        )
    if not rows:
        return 0
    try:
        with _LOCK, conn:
            conn.executemany(
                "INSERT INTO event (ts, ip, host, event_name, payload_json) VALUES (?,?,?,?,?)",
                rows,
            )
            conn.commit()
        return len(rows)
    except Exception as exc:
        print(f"[store] 批量事件写入失败: {exc}")
        raise StorageError(str(exc)) from exc


def log_binding(ip: str, kind: str, subtype: str, payload: dict) -> bool:
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
    return _exec(
        """INSERT INTO binding (ts, ip, kind, subtype, host, route_path, device_id, payload_json)
           VALUES (?,?,?,?,?,?,?,?)""",
        (
            now_iso(),
            _stored_ip(ip),
            str(kind or "")[:40],
            str(subtype or "")[:40],
            str(meta.get("host") or payload.get("host") or "")[:255],
            str(meta.get("pathname") or payload.get("pathname") or "")[:500],
            sha256_hex(
                str(
                    meta.get("deviceId")
                    or payload.get("deviceId")
                    or payload.get("device_id")
                    or ""
                ).encode()
            )
            if (
                meta.get("deviceId")
                or payload.get("deviceId")
                or payload.get("device_id")
            )
            else "",
            _json(payload, 60_000),
        ),
    )


def log_identity(ip: str, payload: dict) -> bool:
    return _exec(
        "INSERT INTO identity (ts, ip, device_id, payload_json) VALUES (?,?,?,?)",
        (
            now_iso(),
            _stored_ip(ip),
            sha256_hex(
                str(payload.get("deviceId") or payload.get("device_id") or "").encode()
            )
            if (payload.get("deviceId") or payload.get("device_id"))
            else "",
            _json(payload, 60_000),
        ),
    )


# ---------------------------------------------------------------------------
# 每日配额
# ---------------------------------------------------------------------------
def today() -> str:
    return time.strftime("%Y-%m-%d", time.localtime())


def quota_peek(ip: str, kind: str = "recognition", day: str | None = None) -> int:
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return 0
    try:
        with _LOCK:
            row = conn.execute(
                "SELECT count FROM quota_usage WHERE ip=? AND day=? AND kind=?",
                (ip, day or today(), kind),
            ).fetchone()
        return int(row["count"]) if row else 0
    except Exception as exc:
        raise StorageError("quota unavailable") from exc


def quota_consume(ip: str, kind: str = "recognition", day: str | None = None) -> int:
    """计数 +1 并返回当日累计值。"""
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return 0
    day = day or today()
    try:
        with _LOCK, conn:
            conn.execute(
                """INSERT INTO quota_usage (ip, day, kind, count) VALUES (?,?,?,1)
                   ON CONFLICT(ip, day, kind) DO UPDATE SET count = count + 1""",
                (ip, day, kind),
            )
            conn.commit()
            row = conn.execute(
                "SELECT count FROM quota_usage WHERE ip=? AND day=? AND kind=?",
                (ip, day, kind),
            ).fetchone()
        return int(row["count"]) if row else 1
    except Exception as exc:
        raise StorageError(str(exc)) from exc


def quota_reserve(
    ip: str, limit: int, kind: str = "recognition", day: str | None = None
) -> tuple[bool, int]:
    """原子检查并占用一个配额，返回 (是否成功, 当前计数)。limit<=0 表示不限。"""
    if limit <= 0:
        return True, quota_consume(ip, kind, day=day)
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return False, 0
    day = day or today()
    try:
        with _LOCK, conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT count FROM quota_usage WHERE ip=? AND day=? AND kind=?",
                (ip, day, kind),
            ).fetchone()
            current = int(row["count"]) if row else 0
            if current >= limit:
                conn.rollback()
                return False, current
            conn.execute(
                "INSERT INTO quota_usage(ip,day,kind,count) VALUES(?,?,?,1) "
                "ON CONFLICT(ip,day,kind) DO UPDATE SET count=count+1",
                (ip, day, kind),
            )
            conn.commit()
            return True, current + 1
    except Exception as exc:
        print(f"[store] 配额预留失败: {exc}")
        raise StorageError(str(exc)) from exc


def quota_release(ip: str, kind: str = "recognition", day: str | None = None) -> bool:
    """回滚此前成功预留但最终请求失败的一次配额。"""
    conn = _connect()
    if conn is None:
        if settings.get()["storage"].get("enabled", True):
            raise StorageError("数据库连接不可用")
        return False
    try:
        with _LOCK, conn:
            conn.execute(
                "UPDATE quota_usage SET count=CASE WHEN count>0 THEN count-1 ELSE 0 END WHERE ip=? AND day=? AND kind=?",
                (ip, day or today(), kind),
            )
            conn.commit()
        return True
    except Exception as exc:
        raise StorageError(str(exc)) from exc


def cleanup_old_data(retention_days: int | None = None) -> dict[str, int]:
    """删除过期运行日志，并以较长周期保留人工反馈关联。"""
    storage_cfg = settings.get()["storage"]
    log_days = int(
        retention_days
        if retention_days is not None
        else storage_cfg.get("retention_days", 14) or 14
    )
    feedback_days = int(
        retention_days
        if retention_days is not None
        else storage_cfg.get("feedback_retention_days", 30) or 30
    )
    log_days = max(1, log_days)
    feedback_days = max(1, feedback_days)
    log_cutoff = time.strftime(
        "%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - log_days * 86400)
    )
    feedback_cutoff = time.strftime(
        "%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - feedback_days * 86400)
    )
    conn = _connect()
    if conn is None:
        return {}
    log_tables = (
        "slide_sample",
        "event",
        "binding",
        "identity",
    )
    result: dict[str, int] = {}
    try:
        with _LOCK, conn:
            conn.execute("BEGIN IMMEDIATE")
            # Feedback is kept longer than operational logs. Delete it first so
            # an expired feedback row cannot keep an old recognition forever.
            cur = conn.execute("DELETE FROM feedback WHERE ts < ?", (feedback_cutoff,))
            result["feedback"] = max(cur.rowcount, 0)
            cur = conn.execute(
                """DELETE FROM recognition_log
                   WHERE ts < ?
                     AND NOT (
                       ok=1 AND request_id <> '' AND EXISTS (
                         SELECT 1 FROM feedback f
                         WHERE f.request_id=recognition_log.request_id
                       )
                     )""",
                (log_cutoff,),
            )
            result["recognition_log"] = max(cur.rowcount, 0)
            for table in log_tables:
                cur = conn.execute(f"DELETE FROM {table} WHERE ts < ?", (log_cutoff,))
                result[table] = max(cur.rowcount, 0)
            cur = conn.execute(
                "DELETE FROM quota_usage WHERE day < ?", (log_cutoff[:10],)
            )
            result["quota_usage"] = max(cur.rowcount, 0)
            conn.commit()
        return result
    except Exception as exc:
        raise StorageError("cleanup failed") from exc


def backup_database(destination: str | Path) -> Path | None:
    """使用 SQLite 在线备份 API 生成一致性副本。"""
    source = _connect()
    if source is None:
        return None
    target = Path(destination)
    if target.resolve() == settings.db_path().resolve():
        raise ValueError("备份目标不能是当前数据库")
    with _LOCK:
        return _backup_database(source, target)


def prune_backups(directory: str | Path, keep: int = 7) -> dict[str, int]:
    """Remove old valid timestamped backups from a service backup directory."""
    return _prune_backups(directory, keep=keep)


def stats() -> dict:
    conn = _connect()
    if conn is None:
        return {"enabled": False}
    try:
        with _LOCK:
            return collect_stats(conn, settings.db_path(), SCHEMA_VERSION)
    except Exception as exc:
        raise StorageError("statistics unavailable") from exc
