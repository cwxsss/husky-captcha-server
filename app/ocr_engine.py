"""普通验证码 OCR 引擎。

默认使用 ddddocr（内置神经网络模型，对数字+字母验证码开箱即用）。
若未安装 ddddocr，服务仍可启动，但 /captcha 会返回 OCR_UNAVAILABLE。
"""

from __future__ import annotations

import ast
import operator
import re
import threading
from typing import Any

from . import settings
from .imageutil import ImageDecodeError

_LOCK = threading.RLock()
_OCR_BASIC: Any = None
_OCR_BETA: Any = None
_IMPORT_ERROR: str | None = None

_OP_MAP = {
    "×": "*",
    "✕": "*",
    "✖": "*",
    "x": "*",
    "X": "*",
    "＊": "*",
    "÷": "/",
    "／": "/",
    "➗": "/",
    "＋": "+",
    "－": "-",
    "−": "-",
    "—": "-",
    "=": "",
    "?": "",
    "？": "",
    "＝": "",
}

# These are output policies applied after the OCR engine has returned text.
# They intentionally do not claim that filtering makes the model more accurate.
SUPPORTED_KINDS = frozenset(
    ("general", "numeric", "english", "alphanumeric", "mixed", "chinese", "math")
)


def _module():
    global _IMPORT_ERROR
    try:
        import ddddocr  # type: ignore

        return ddddocr
    except (ImportError, OSError, RuntimeError) as exc:  # pragma: no cover
        _IMPORT_ERROR = str(exc)
        return None


def available() -> bool:
    return _module() is not None


def unavailable_reason() -> str:
    _module()
    return _IMPORT_ERROR or "ddddocr 未安装"


def _engine(beta: bool):
    global _OCR_BASIC, _OCR_BETA
    mod = _module()
    if mod is None:
        return None
    with _LOCK:
        if beta:
            if _OCR_BETA is None:
                _OCR_BETA = mod.DdddOcr(beta=True, show_ad=False)
            return _OCR_BETA
        if _OCR_BASIC is None:
            _OCR_BASIC = mod.DdddOcr(show_ad=False)
        return _OCR_BASIC


def _normalize_for_eval(text: str) -> str:
    out = text.strip()
    for src, dst in _OP_MAP.items():
        out = out.replace(src, dst)
    out = re.sub(r"\s+", "", out)
    return out


_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}


def _calculate(node):
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        value = node.value
    elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        value = _calculate(node.operand) * (-1 if isinstance(node.op, ast.USub) else 1)
    elif isinstance(node, ast.BinOp) and type(node.op) in _OPS:
        value = _OPS[type(node.op)](_calculate(node.left), _calculate(node.right))
    else:
        raise ValueError("Unsupported expression")
    if abs(value) > 1e9:
        raise ValueError("Result out of range")
    return value


def try_arithmetic(text: str) -> str | None:
    """把 "3+4" / "12-5=?" 这类表达式算成结果。失败返回 None。"""
    expr = _normalize_for_eval(text)
    if not expr or not re.fullmatch(r"[0-9+\-*/().]+", expr):
        return None
    if not re.search(r"\d", expr) or not re.search(r"[+\-*/]", expr):
        return None
    # 只允许**单层**简单算式，避免执行到奇怪的东西
    if expr.count("(") > 2 or len(expr) > 32:
        return None
    try:
        value = _calculate(ast.parse(expr, mode="eval").body)
    except (ArithmeticError, SyntaxError, ValueError):
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float):
        if abs(value) > 1e9:
            return None
        return (
            str(int(value))
            if float(value).is_integer()
            else f"{value:.2f}".rstrip("0").rstrip(".")
        )
    return str(value)


def _clean(text: str) -> str:
    # 去掉常见干扰字符，保留字母数字
    return re.sub(r"[^0-9A-Za-z]", "", text or "")


def _normalize_result(raw: str, kind: str) -> str:
    """Apply a deterministic result policy for a supported recognition kind."""
    if kind not in SUPPORTED_KINDS:
        raise ValueError(f"Unsupported OCR kind: {kind}")
    if kind == "numeric":
        return "".join(c for c in raw if c.isdecimal())
    if kind == "english":
        return re.sub(r"[^A-Za-z]", "", raw)
    if kind == "alphanumeric":
        return _clean(raw)
    if kind == "chinese":
        return "".join(c for c in raw if "\u4e00" <= c <= "\u9fff")
    if kind == "math":
        # Only a successfully parsed expression may produce an arithmetic answer.
        return ""
    if kind in ("general", "mixed"):
        return "".join(
            c
            for c in raw
            if c.isdecimal()
            or ("A" <= c <= "Z")
            or ("a" <= c <= "z")
            or "\u4e00" <= c <= "\u9fff"
        )
    raise ValueError(f"Unsupported OCR kind: {kind}")


def recognize(data: bytes, kind: str = "general") -> dict:
    """识别一张普通验证码图片。

    返回：{"value": 结果字符串, "confidence": 0~1, "raw_text": 模型原始输出, "engine": "ddddocr"}
    """
    cfg = settings.get()["ocr"]
    kind = str(kind or "general").lower()
    if kind not in SUPPORTED_KINDS:
        raise ValueError(f"不支持的识别类型：{kind}")
    if cfg.get("provider") != "ddddocr":
        raise RuntimeError("普通验证码识别已通过配置关闭（ocr.provider != ddddocr）")

    if not data:
        raise ImageDecodeError("图片内容为空")

    engine = _engine(bool(cfg.get("beta_model")))
    if engine is None:
        raise RuntimeError(f"OCR 引擎不可用：{unavailable_reason()}")

    with _LOCK:
        try:
            raw = engine.classification(data)
        except Exception as exc:
            raise RuntimeError(f"OCR 识别失败：{exc}") from exc

    raw = str(raw or "").strip()
    result = raw
    confidence = 0.0

    if cfg.get("arithmetic", True) and kind in ("general", "math"):
        arith = try_arithmetic(raw)
        if arith is not None:
            return {
                "value": arith,
                "confidence": 0.95,
                "raw_text": raw,
                "engine": "ddddocr-arith",
                "confidenceKind": "heuristic_arithmetic",
            }

    result = _normalize_result(raw, kind)
    # ddddocr 不返回置信度。该值是输出形态的启发式参考值，不代表准确率。
    confidence = 0.0 if not result else (0.85 if 3 <= len(result) <= 8 else 0.6)
    engine_name = "ddddocr-empty" if not result else "ddddocr"

    return {
        "value": result,
        "confidence": confidence,
        "raw_text": raw,
        "engine": engine_name,
        "confidenceKind": "heuristic_empty" if not result else "heuristic_shape",
    }


def warmup() -> bool:
    cfg = settings.get()["ocr"]
    if cfg["provider"] == "none":
        return False
    try:
        import onnxruntime

        onnxruntime.disable_telemetry_events()
        return _engine(cfg["beta_model"]) is not None
    except Exception:
        import logging

        logging.getLogger("uvicorn.error").exception("Model initialization failed")
        return False
