"""Read-only recognition statistics for the SQLite adapter."""

from __future__ import annotations

import math
import sqlite3
from pathlib import Path
from typing import Any


def _p95(values: list[float]) -> float | None:
    if not values:
        return None
    values.sort()
    rank = max(0, math.ceil(len(values) * 0.95) - 1)
    return round(values[rank], 2)


def _rate(numerator: int, denominator: int) -> float:
    return round(numerator / denominator, 4) if denominator else 0.0


def _group_metrics(
    conn: sqlite3.Connection, group_by: str
) -> dict[str, dict[str, Any]]:
    if group_by not in {"kind", "engine", "mode", "engine_version"}:
        raise ValueError("unsupported metric dimension")
    rows = conn.execute(
        f"""SELECT COALESCE({group_by}, '') AS dimension,
                    COUNT(*) AS total,
                    COALESCE(SUM(ok), 0) AS ok,
                    COALESCE(SUM(CASE WHEN result IS NOT NULL AND result != '' THEN 1 ELSE 0 END), 0) AS non_empty,
                    AVG(CASE WHEN duration_ms >= 0 THEN duration_ms END) AS avg_duration,
                    AVG(queue_ms) AS avg_queue,
                    COUNT(DISTINCT CASE WHEN ok=1 AND request_id!='' THEN request_id END) AS processed,
                    COUNT(DISTINCT CASE WHEN ok=1 AND accepted IS NOT NULL THEN request_id END) AS reviewed,
                    COUNT(DISTINCT CASE WHEN ok=1 AND accepted=1 THEN request_id END) AS confirmed,
                    GROUP_CONCAT(CASE WHEN duration_ms >= 0 THEN duration_ms END) AS durations
             FROM recognition_log LEFT JOIN
                 (SELECT request_id, accepted FROM feedback WHERE id IN
                   (SELECT MAX(id) FROM feedback WHERE request_id!='' GROUP BY request_id))
             USING(request_id)
             GROUP BY COALESCE({group_by}, '')"""
    ).fetchall()
    out: dict[str, dict[str, Any]] = {}
    for row in rows:
        durations = [
            float(item) for item in (row["durations"] or "").split(",") if item
        ]
        total = int(row["total"] or 0)
        out[str(row["dimension"])] = {
            "total": total,
            "ok": int(row["ok"] or 0),
            "ok_rate": _rate(int(row["ok"] or 0), total),
            "non_empty": int(row["non_empty"] or 0),
            "non_empty_rate": _rate(int(row["non_empty"] or 0), total),
            "avg_duration_ms": round(float(row["avg_duration"] or 0), 2),
            "p95_duration_ms": _p95(durations),
            "avg_queue_ms": round(float(row["avg_queue"] or 0), 2),
            "feedback_coverage": _rate(row["reviewed"], row["processed"]),
            "confirmed_rate_among_reviewed": _rate(row["confirmed"], row["reviewed"])
            if row["reviewed"]
            else None,
        }
    return out


def collect_stats(
    conn: sqlite3.Connection, db_path: Path, schema_version: str
) -> dict[str, Any]:
    out: dict[str, Any] = {"enabled": True, "db": str(db_path)}
    for table in (
        "recognition_log",
        "feedback",
        "slide_sample",
        "event",
        "binding",
        "identity",
    ):
        row = conn.execute(f"SELECT COUNT(*) AS c FROM {table}").fetchone()
        out[table] = int(row["c"]) if row else 0

    out["by_kind"] = _group_metrics(conn, "kind")
    normal = out["by_kind"].get(
        "normal",
        {
            "total": 0,
            "ok": 0,
            "ok_rate": 0.0,
            "non_empty": 0,
            "non_empty_rate": 0.0,
            "avg_duration_ms": 0.0,
            "p95_duration_ms": None,
        },
    )
    out.update({f"normal_{key}": value for key, value in normal.items()})
    out["by_engine_version"] = _group_metrics(conn, "engine_version")
    out["by_mode"] = _group_metrics(conn, "mode")
    out["by_engine"] = _group_metrics(conn, "engine")

    feedback = conn.execute(
        "SELECT COUNT(*) AS c, SUM(CASE WHEN accepted=1 THEN 1 ELSE 0 END) AS accepted FROM feedback"
    ).fetchone()
    out["feedback_total"] = int(feedback["c"] or 0) if feedback else 0
    out["feedback_accepted"] = int(feedback["accepted"] or 0) if feedback else 0
    metrics = conn.execute("""
        WITH latest AS (
            SELECT MAX(id) id FROM feedback WHERE request_id <> '' GROUP BY request_id
        )
        SELECT COUNT(*) n, SUM(f.accepted) confirmed
        FROM latest JOIN feedback f ON latest.id=f.id
        WHERE EXISTS (SELECT 1 FROM recognition_log r WHERE r.request_id=f.request_id AND r.ok=1)
    """).fetchone()
    reviewed = int(metrics["n"] or 0) if metrics else 0
    confirmed = int(metrics["confirmed"] or 0) if metrics else 0
    successful = conn.execute(
        "SELECT COUNT(DISTINCT request_id) AS n FROM recognition_log "
        "WHERE ok=1 AND request_id IS NOT NULL AND request_id <> ''"
    ).fetchone()
    successful_requests = int(successful["n"] or 0) if successful else 0
    out["reviewed_requests"] = reviewed
    out["confirmed_rate_among_reviewed"] = (
        round(confirmed / reviewed, 4) if reviewed else None
    )
    out["successful_requests"] = successful_requests
    out["feedback_coverage"] = _rate(reviewed, successful_requests)
    out["schema_version"] = schema_version
    return out
