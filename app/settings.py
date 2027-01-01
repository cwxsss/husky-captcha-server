"""Configuration is validated as a whole before it replaces the active snapshot."""

from __future__ import annotations

import json
import os
from pathlib import Path
from threading import RLock
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = ROOT / "config.json"
_LOCK = RLock()
_CACHE = None


class Section(BaseModel):
    model_config = ConfigDict(
        extra="forbid", allow_inf_nan=False, hide_input_in_errors=True
    )


class Server(Section):
    host: str = "127.0.0.1"
    port: int = Field(7070, ge=1, le=65535)
    log_level: Literal["debug", "info", "warning", "error"] = "info"
    max_body_bytes: int = Field(8 * 1024 * 1024, ge=1024, le=16777216)
    max_pixels: int = Field(4000000, ge=1, le=16000000)
    queue_timeout: float = Field(3, gt=0, le=30)
    max_waiting: int = Field(4, ge=0, le=16)


class Auth(Section):
    require_api_key: Literal[True] = True
    api_key: str = ""
    admin_key: str = ""
    require_protected_header: bool = False
    trust_localhost: Literal[False] = False
    trust_proxy_headers: Literal[False] = False
    daily_limit_per_ip: int = Field(0, ge=0, le=100000000)


class Storage(Section):
    enabled: bool = True
    sqlite_path: str = Field("data/xiaochucaptcha.db", min_length=1)
    retention_days: int = Field(14, ge=1, le=3650)
    feedback_retention_days: int = Field(30, ge=1, le=3650)
    store_samples: bool = False
    store_events: bool = False


class OCR(Section):
    provider: Literal["ddddocr", "none"] = "ddddocr"
    arithmetic: bool = True
    beta_model: bool = False
    allow_remote_image_url: Literal[False] = False


class Slider(Section):
    method: Literal["auto", "gray", "shape"] = "auto"
    gray_score_gate: float = Field(0.5, ge=0, le=1)
    edge_low: int = Field(100, ge=0, le=255)
    edge_high: int = Field(200, ge=0, le=255)
    blur_ksize: int = Field(5, ge=1, le=31)
    suppress_left_ratio: float | None = Field(None, ge=0, le=5)
    min_distance: int = Field(10, ge=0)
    offset: float = 0
    output_mode: Literal["display", "raw"] = "display"


class Client(Section):
    config_version: str = "3"
    features: dict = {"slideEnabled": True}
    rules: dict = {}
    interactionNotices: dict = {}


class PageConfig(Section):
    cache_ttl_seconds: int = Field(3600, ge=0)
    normal_image_denylist: list[dict] = []


class Config(Section):
    server: Server = Server()
    auth: Auth = Auth()
    storage: Storage = Storage()
    ocr: OCR = OCR()
    slider: Slider = Slider()
    userscript_config: Client = Client()
    page_config: PageConfig = PageConfig()
    quota_codes: list[str] = []

    @model_validator(mode="after")
    def consistency(self):
        if self.auth.daily_limit_per_ip and not self.storage.enabled:
            raise ValueError("Quota requires storage")
        if (
            self.slider.edge_low >= self.slider.edge_high
            or self.slider.blur_ksize % 2 == 0
        ):
            raise ValueError("Invalid slider parameters")
        return self


DEFAULTS = Config().model_dump()


def config_path():
    return Path(os.getenv("CAPTCHA_CONFIG_FILE", DEFAULT_CONFIG_PATH))


def load():
    raw = json.loads(config_path().read_text(encoding="utf-8-sig"))
    if not isinstance(raw, dict):
        raise TypeError("Expected a configuration object")
    for key, value in os.environ.items():
        if not key.startswith("CAPTCHA_") or key == "CAPTCHA_CONFIG_FILE":
            continue
        path = key[8:].lower().split("__")
        if len(path) == 1 and path[0] == "quota_codes":
            raw["quota_codes"] = json.loads(value)
            continue
        if len(path) != 2 or not isinstance(DEFAULTS.get(path[0]), dict):
            raise ValueError(f"Unknown setting {key}")
        section, name = path
        if name not in DEFAULTS[section]:
            raise ValueError(f"Unknown setting {key}")
        if not isinstance(DEFAULTS[section][name], str):
            value = json.loads(
                value.lower() if value.lower() in ("true", "false") else value
            )
        if not isinstance(raw.setdefault(section, {}), dict):
            raise TypeError(f"Expected a configuration object for {section}")
        raw[section][name] = value
    try:
        cfg = Config.model_validate(raw, strict=True).model_dump()
    except ValidationError as exc:
        raise ValueError(
            "Invalid configuration: "
            + ", ".join(
                ".".join(map(str, e["loc"])) or "cross-field constraints"
                for e in exc.errors()
            )
        ) from None
    auth = cfg["auth"]
    if not auth["api_key"].isascii() or len(auth["api_key"].strip()) < 24:
        raise ValueError("Set CAPTCHA_AUTH__API_KEY (at least 24 ASCII characters)")
    if auth["admin_key"] and (
        len(auth["admin_key"]) < 24
        or not auth["admin_key"].isascii()
        or auth["admin_key"] == auth["api_key"]
    ):
        raise ValueError("Use a separate administrator key")
    return cfg


def reload(*, live=False):
    global _CACHE
    with _LOCK:
        candidate = load()
        if live and _CACHE:
            # Only change presentation metadata while requests may be in flight.
            for key in candidate.keys() - {"userscript_config", "page_config"}:
                if candidate[key] != _CACHE[key]:
                    raise RuntimeError("RESTART_REQUIRED")
        _CACHE = candidate
        return _CACHE


def get():
    with _LOCK:
        return _CACHE if _CACHE is not None else reload()


def db_path():
    return ROOT / get()["storage"]["sqlite_path"]
