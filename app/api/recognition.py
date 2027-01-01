import asyncio
from time import monotonic

from fastapi import APIRouter, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from .. import service, settings
from ..protocol import Problem, ok
from ..schemas import Normal, NormalResult, Pair, PairResult, Success
from .system import check_code

router = APIRouter()


async def execute(request, body, debug=False):
    if not debug:
        check_code(body.quotaCode)
    if isinstance(body, Normal) and not request.app.state.model_ready:
        raise Problem("OCR_UNAVAILABLE", "文字处理组件暂不可用", 503)
    cfg = settings.get()
    if (
        isinstance(body, Normal)
        and body.type == "math"
        and not cfg["ocr"]["arithmetic"]
    ):
        raise Problem("MODE_DISABLED", "算术模式未启用", 422)
    if isinstance(body, Pair) and not cfg["userscript_config"]["features"].get(
        "slideEnabled", True
    ):
        raise Problem("MODE_DISABLED", "双图功能未启用", 422)
    state = request.app.state
    slot = state.slot
    if state.pending >= 1 + cfg["server"]["max_waiting"]:
        raise Problem("BUSY", "处理队列已满，请稍后重试", 503)
    state.pending += 1
    started = monotonic()
    try:
        try:
            await asyncio.wait_for(slot.acquire(), cfg["server"]["queue_timeout"])
        except TimeoutError as exc:
            raise Problem("BUSY", "服务繁忙，请稍后再试", 503) from exc
        try:
            return await run_in_threadpool(
                service.process,
                body,
                request.client.host,
                debug,
                state.replays,
                started,
            )
        finally:
            slot.release()
    finally:
        state.pending -= 1


@router.post("/api/v1/recognize", response_model=Success[NormalResult])
@router.post("/captcha", response_model=Success[NormalResult])
async def normal(request: Request, body: Normal):
    return ok(await execute(request, body))


@router.post("/api/v1/image-pair", response_model=Success[PairResult])
@router.post("/api/slide/solve", response_model=Success[PairResult])
@router.post("/slideCaptcha", response_model=Success[PairResult])
@router.post("/api/test/slide-captcha/solve", response_model=Success[PairResult])
async def pair(request: Request, body: Pair):
    return ok(await execute(request, body))


@router.get("/admin/slider-debug")
def debug_info():
    return ok({"usage": "POST two local images for a PNG preview"})


@router.post("/admin/slider-debug")
async def debug(request: Request, body: Pair):
    content, headers = await execute(request, body, debug=True)
    return Response(content, headers=headers, media_type="image/png")
