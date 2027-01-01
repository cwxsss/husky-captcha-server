from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse

from .. import CLIENT_VERSION, __version__, ocr_engine, settings, slider_engine, store
from ..protocol import Problem, ok, q
from ..schemas import Quota

router = APIRouter()


@router.get("/")
def index():
    return ok(
        {"service": "xiaochucaptcha", "version": __version__, "health": "/health/ready"}
    )


@router.get("/userscript/xiaochucaptcha.user.js")
def script():
    return FileResponse(
        settings.ROOT / "userscript" / "xiaochucaptcha.user.js",
        media_type="application/javascript",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/userscript/xiaochucaptcha.meta.js")
def metadata():
    return FileResponse(
        settings.ROOT / "userscript" / "xiaochucaptcha.meta.js",
        media_type="application/javascript",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/v1/version")
def version():
    return ok(
        {
            "apiVersion": 1,
            "serviceVersion": __version__,
            "clientVersion": CLIENT_VERSION,
            "minClientVersion": "9.1.0",
        }
    )


@router.get("/api/v1/capabilities")
def capabilities(request: Request):
    cfg = settings.get()
    limits = cfg["server"]
    enabled = cfg["ocr"]["provider"] != "none"
    ocr = enabled and request.app.state.model_ready
    pair = slider_engine.available() and cfg["userscript_config"]["features"].get(
        "slideEnabled", True
    )
    modes = sorted(ocr_engine.SUPPORTED_KINDS) if ocr else []
    if not cfg["ocr"]["arithmetic"] and "math" in modes:
        modes.remove("math")
    return ok(
        {
            **version()["data"],
            "features": {
                "ocr": ocr,
                "arithmetic": "math" in modes,
                "imagePair": bool(pair),
                "feedback": cfg["storage"]["enabled"],
                "quotaCode": bool(cfg["quota_codes"]),
            },
            "modelState": "disabled"
            if not enabled
            else "ready"
            if ocr
            else "recovering"
            if request.app.state.recovering
            else "unavailable",
            "modes": modes,
            "formats": ["png", "jpeg", "webp", "gif", "bmp"],
            "limits": {
                "maxBodyBytes": limits["max_body_bytes"],
                "maxPixels": limits["max_pixels"],
                "queueTimeoutMs": int(1000 * limits["queue_timeout"]),
                "maxWaiting": limits["max_waiting"],
                "requestTimeoutMs": int(1000 * (limits["queue_timeout"] + 25)),
                "dailyLimit": cfg["auth"]["daily_limit_per_ip"],
            },
            "configVersion": cfg["userscript_config"]["config_version"],
            "protectedHeader": cfg["auth"]["require_protected_header"],
        }
    )


@router.get("/health/live")
async def live():
    return ok({"status": "up", "version": __version__})


@router.get("/health")
@router.get("/health/ready")
@router.get("/api/userscript/health")
def health(request: Request):
    cfg = settings.get()
    enabled = cfg["ocr"]["provider"] != "none"
    model = request.app.state.model_ready
    db = store.healthy() if cfg["storage"]["enabled"] else None
    slide = slider_engine.available()
    ready = (not enabled or model) and slide and db is not False
    data = {
        "ok": ready,
        "status": "ready" if ready else "degraded",
        "ocr": model,
        "ocrEnabled": enabled,
        "slider": slide,
        "storage": db,
        "version": __version__,
        "time": store.now_iso(),
    }
    return JSONResponse({"ok": ready, "data": data}, status_code=200 if ready else 503)


@router.get("/admin/stats")
def stats():
    return ok(store.stats())


@router.post("/admin/reload")
def reload_client():
    try:
        settings.reload(live=True)
    except RuntimeError as exc:
        raise Problem("RESTART_REQUIRED", "运行配置变更需要重启服务", 409) from exc
    except (TypeError, ValueError, OSError) as exc:
        raise Problem("INVALID_CONFIG", "配置未通过校验，已保留旧配置", 422) from exc
    return ok({"reloaded": True})


@router.get("/api/v1/config")
@router.get("/api/userscript/config")
def client_config():
    cfg = settings.get()["userscript_config"]
    return ok(
        {**cfg, "configVersion": cfg["config_version"], "serviceVersion": __version__}
    )


@router.get("/api/userscript/page-config")
def page_config(request: Request):
    cfg = settings.get()
    return ok(
        {
            **cfg["page_config"],
            "host": q(request, "host"),
            "pathname": q(request, "pathname") or q(request, "route_path"),
            "config_version": cfg["userscript_config"]["config_version"],
        }
    )


@router.get("/api/slide/trajectory/config")
def sample_config():
    cfg = settings.get()["storage"]
    return ok(
        {
            "collect_enabled": cfg["enabled"] and cfg["store_samples"],
            "dispatch_enabled": False,
            "global_dispatch_enabled": False,
            "templates": [],
            "default_template": None,
            "config_version": __version__,
        }
    )


def check_code(value: str):
    codes = settings.get()["quota_codes"]
    if codes and value not in codes:
        raise Problem("QUOTA_CODE_INVALID", "额度码无效或缺失", 403)


@router.post("/api/userscript/quota-code/activate")
def activate(body: Quota):
    check_code(body.quotaCode)
    return ok({"ok": True, "accepted": True, "remaining": None})
