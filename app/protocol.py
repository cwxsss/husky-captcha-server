"""HTTP boundary and shared error format for private clients."""

import asyncio
import secrets

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers

from . import crypto, settings


class Problem(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        self.code, self.message, self.status = code, message, status
        super().__init__(code)


def ok(data):
    return {"ok": True, "data": data}


def fail(code, message, status):
    return JSONResponse(
        {"ok": False, "error": {"code": code, "message": message}}, status_code=status
    )


def q(request: Request, name: str):
    params = request.query_params
    decoded = crypto.decrypt_query(params["enc"]) if "enc" in params else {}
    return str(params.get(name, (decoded or {}).get(name, "")))[:256]


class RequestBoundary:
    """Reject unauthorized or oversized requests before JSON decoding."""

    public = (
        "/",
        "/health",
        "/health/live",
        "/health/ready",
        "/userscript/xiaochucaptcha.user.js",
        "/userscript/xiaochucaptcha.meta.js",
    )

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        cfg = settings.get()
        headers = Headers(scope=scope)
        path = scope["path"]
        if path not in self.public:
            admin = path.startswith("/admin/")
            key = cfg["auth"]["admin_key" if admin else "api_key"]
            given = headers.get("x-api-key", "")
            if not key or not given.isascii() or not secrets.compare_digest(key, given):
                return await fail("API_KEY_INVALID", "访问密钥无效或缺失", 401)(
                    scope, receive, send
                )
            if (
                not admin
                and cfg["auth"]["require_protected_header"]
                and headers.get("x-captcha-protected") != "1"
            ):
                return await fail("PROTECTED_HEADER_REQUIRED", "缺少兼容请求头", 403)(
                    scope, receive, send
                )
        if scope["method"] != "POST":
            return await self.app(scope, receive, send)
        limit = cfg["server"]["max_body_bytes"]
        body = bytearray()
        request = Request(scope, receive)
        try:
            async with asyncio.timeout(15):
                async for part in request.stream():
                    if len(body) + len(part) > limit:
                        return await fail("BODY_TOO_LARGE", "请求体过大", 413)(
                            scope, receive, send
                        )
                    body.extend(part)
        except TimeoutError:
            return await fail("READ_TIMEOUT", "请求超时", 408)(scope, receive, send)

        delivered = False

        async def replay():
            nonlocal delivered
            if delivered:
                return await receive()
            delivered = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}

        await self.app(scope, replay, send)
