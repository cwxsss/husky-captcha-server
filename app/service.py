"""Process uploaded images. No page fetching or browser control."""

import logging
from functools import lru_cache
from hashlib import sha256
from importlib.metadata import PackageNotFoundError, version
from time import monotonic
from uuid import uuid4

from . import ocr_engine, settings, slider_engine, store
from .imageutil import ImageDecodeError, to_bytes
from .protocol import Problem
from .schemas import Normal, Pair

log = logging.getLogger("uvicorn.error")


def _run(body, debug):
    if isinstance(body, Normal):
        result = ocr_engine.recognize(to_bytes(body.image), body.type)
        return {
            "value": result["value"],
            "result": result["value"],
            "engine": result["engine"],
            "confidence": result["confidence"],
            "confidenceKind": result.get("confidenceKind", "heuristic"),
            "rawText": result["raw_text"],
            "captcha_type": body.type,
        }
    if not slider_engine.available():
        raise Problem("SLIDE_UNAVAILABLE", "图片处理组件不可用", 503)
    bg = to_bytes(body.backgroundImage)
    target = to_bytes(body.targetImage)
    result = slider_engine.solve(bg, target, body.backgroundDisplayWidth)
    if debug:
        png = slider_engine.visualize(bg, target, result)
        if not png:
            raise Problem("VISUALIZE_FAILED", "预览生成失败", 422)
        return png, {
            "X-Distance": str(result["distance"]),
            "X-Raw-Distance": str(result["raw_distance"]),
            "X-Confidence": str(result["confidence"]),
        }
    return {
        "distance": result["distance"],
        "rawDistance": result["raw_distance"],
        "modelDistance": result["model_distance"],
        "result": str(result["distance"]),
        "confidence": result["confidence"],
        "confidenceKind": "match_score",
        "solverEngineLabel": result["solver_engine_label"],
        "method": result["debug"]["chosen_method"],
        "target": [result["distance"], result["debug"]["match_point"][1]],
    }


def _record(**values):
    try:
        return store.log_recognition(**values)
    except store.StorageError:
        log.error("Audit write failed for %s", values["request_id"])
        return False


@lru_cache
def engine_version(normal):
    for package in (
        ("ddddocr",) if normal else ("opencv-python-headless", "opencv-python")
    ):
        try:
            return version(package)
        except PackageNotFoundError:
            continue
    return "unknown"


def process(body: Normal | Pair, ip: str, debug=False, replays=None, queued_at=None):
    # The single local inference slot also serializes replay checks and writes.
    rid = body.meta.requestId
    cache = not debug and rid and replays is not None
    if cache:
        digest = sha256(body.model_dump_json().encode()).digest()
        old = replays.get(rid)
        if old and old[0] > monotonic():
            if old[1] != digest:
                raise Problem("REQUEST_CONFLICT", "同一编号已用于其他内容", 409)
            return old[2]
        if settings.get()["storage"]["enabled"] and store.has_request(rid):
            raise Problem("REQUEST_EXPIRED", "该请求已处理，请勿重复提交", 409)
    answer = _process(
        body,
        ip,
        debug,
        max(0, int((monotonic() - queued_at) * 1000)) if queued_at else 0,
    )
    if cache:
        replays[rid] = (monotonic() + 300, digest, answer)
        replays.move_to_end(rid)
        while len(replays) > 128:
            replays.popitem(last=False)
    return answer


def _process(body: Normal | Pair, ip: str, debug, queue_ms):
    start = monotonic()
    cfg = settings.get()
    limit = cfg["auth"]["daily_limit_per_ip"]
    day = store.today()
    rid = body.meta.requestId or uuid4().hex
    kind = "normal" if isinstance(body, Normal) else "slide"
    meta = {
        "mode": body.type if kind == "normal" else "pair",
        "engine_version": engine_version(kind == "normal"),
        "queue_ms": queue_ms,
    }
    reserved = not debug and cfg["storage"]["enabled"]
    used = 0
    if reserved:
        allowed, used = store.quota_reserve(ip, limit, day=day)
        if not allowed:
            raise Problem("DAILY_LIMIT_EXCEEDED", "今日使用量已达上限", 429)
    try:
        result = _run(body, debug)
    except Exception as exc:
        if reserved:
            store.quota_release(ip, day=day)
        if isinstance(exc, Problem):
            problem = exc
        elif isinstance(exc, ImageDecodeError):
            problem = Problem("INVALID_IMAGE", "图片为空、过大或格式无效", 422)
        else:
            problem = Problem(
                "RECOGNIZE_FAILED" if kind == "normal" else "SLIDE_SOLVE_FAILED",
                "无法处理这组图片",
                422,
            )
        if not debug:
            _record(
                ip=ip,
                kind=kind,
                request_id=rid,
                ok=False,
                error_code=problem.code,
                engine="ddddocr" if kind == "normal" else "opencv",
                **meta,
                duration_ms=int((monotonic() - start) * 1000),
            )
        if problem is exc:
            raise
        raise problem from exc
    if debug:
        return result
    duration = int((monotonic() - start) * 1000)
    logged = _record(
        ip=ip,
        kind=kind,
        request_id=rid,
        result=result["result"],
        confidence=result["confidence"],
        engine=result.get("engine") or result.get("solverEngineLabel") or "opencv",
        **meta,
        distance=result.get("distance"),
        raw_distance=result.get("rawDistance"),
        ok=True,
        duration_ms=duration,
    )
    return {
        **result,
        "requestLogId": rid,
        "request_id": rid,
        "durationMs": duration,
        "queueMs": queue_ms,
        "engineVersion": meta["engine_version"],
        "logged": logged,
        "daily_request_used": used,
        "daily_request_limit": limit,
        "daily_request_remaining": max(0, limit - used) if limit else None,
    }
