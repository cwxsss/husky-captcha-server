"""Application wiring. Run one process per private instance."""

import asyncio
import logging
from collections import OrderedDict
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from . import __version__, ocr_engine, settings, store
from .api import recognition, reports, system
from .protocol import Problem, RequestBoundary, fail

logger = logging.getLogger("uvicorn.error")


async def housekeeping():
    while True:
        await asyncio.sleep(86400)
        try:
            await run_in_threadpool(store.cleanup_old_data)
        except Exception:
            logger.exception("Retention cleanup failed")


async def recover_model(app):
    while not app.state.model_ready:
        await asyncio.sleep(60)
        app.state.recovering = True
        try:
            app.state.model_ready = await run_in_threadpool(ocr_engine.warmup)
        finally:
            app.state.recovering = False


@asynccontextmanager
async def lifespan(app):
    cfg = settings.reload()
    app.state.slot = asyncio.Semaphore(1)
    app.state.pending = 0
    app.state.replays = OrderedDict()
    app.state.recovering = False
    if cfg["storage"]["enabled"] and store.init():
        store.cleanup_old_data()
    app.state.model_ready = await run_in_threadpool(ocr_engine.warmup)
    tasks = [asyncio.create_task(housekeeping())]
    if not app.state.model_ready and cfg["ocr"]["provider"] != "none":
        tasks.append(asyncio.create_task(recover_model(app)))
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        store.close()


app = FastAPI(
    title="xiaochucaptcha",
    version=__version__,
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    redirect_slashes=False,
)
app.add_middleware(RequestBoundary)
for module in (system, recognition, reports):
    app.include_router(module.router)


@app.exception_handler(Problem)
async def problem(request: Request, exc: Problem):
    return fail(exc.code, exc.message, exc.status)


@app.exception_handler(RequestValidationError)
async def invalid(request: Request, exc):
    return fail("INVALID_REQUEST", "请检查 JSON、必填字段和字段类型", 422)


@app.exception_handler(HTTPException)
async def http_error(request, exc):
    return fail(f"HTTP_{exc.status_code}", "接口或请求方式不正确", exc.status_code)


@app.exception_handler(store.StorageError)
async def storage_error(request, exc):
    logger.error("Database operation failed")
    return fail("STORAGE_ERROR", "存储暂不可用，请稍后重试", 503)


@app.exception_handler(Exception)
async def unexpected(request, exc):
    logger.error("Unhandled server error: %s", type(exc).__name__)
    return fail("INTERNAL_ERROR", "服务内部错误", 500)
