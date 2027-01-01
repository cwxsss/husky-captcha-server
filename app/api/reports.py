"""Receipt flags always reflect the outcome of the write."""

from fastapi import APIRouter, Request

from .. import settings, store
from ..protocol import Problem, ok
from ..schemas import Batch, Feedback, Receipt, Report, Success

router = APIRouter()


def receipt(saved):
    return ok(Receipt(accepted=saved, saved=saved, reason="" if saved else "disabled"))


@router.post("/api/v1/feedback", response_model=Success[Receipt])
@router.post("/captcha-feedback", response_model=Success[Receipt])
def feedback(request: Request, body: Feedback):
    if not settings.get()["storage"]["enabled"]:
        return receipt(False)
    if not store.has_recognition(body.requestId):
        raise Problem("UNKNOWN_REQUEST", "原识别记录不存在或已过期", 404)
    data = body.model_dump()
    if body.correctedSubmitted or (
        body.recognizedValue
        and body.correctedValue
        and body.recognizedValue != body.correctedValue
    ):
        data["accepted"] = False
    return receipt(store.log_feedback(request.client.host, "", data))


@router.post("/api/userscript/events")
def events(request: Request, body: Batch):
    count = store.log_events(request.client.host, body.events)
    return ok(
        {
            "accepted": count > 0,
            "accepted_count": count,
            "saved": count > 0,
            "responses": [{"accepted": i < count} for i in range(len(body.events))],
            "stop_event_upload_today": not count,
            "reason": "" if count else "disabled",
        }
    )


@router.post("/api/slide/trajectory/report", response_model=Success[Receipt])
@router.post("/api/slide/human-sample/report", response_model=Success[Receipt])
def sample(request: Request, body: Report):
    kind = "human" if "/human-sample/" in request.url.path else "trajectory"
    return receipt(store.log_slide_sample(request.client.host, kind, body.model_dump()))


@router.post("/api/normal/shared-binding/report", response_model=Success[Receipt])
@router.post("/api/normal/shared-binding/event", response_model=Success[Receipt])
@router.post("/api/slide/shared-binding/report", response_model=Success[Receipt])
@router.post("/api/slide/shared-binding/event", response_model=Success[Receipt])
@router.post("/api/userscript/event", response_model=Success[Receipt])
@router.post("/api/userscript/identity-sync", response_model=Success[Receipt])
@router.post("/api/userscript/trace-upload", response_model=Success[Receipt])
@router.post("/api/userscript/suppression-summary", response_model=Success[Receipt])
def report(request: Request, body: Report):
    if not settings.get()["storage"]["store_events"]:
        return receipt(False)
    parts = request.url.path.split("/")
    ip = request.client.host
    data = body.model_dump()
    if parts[-2] == "shared-binding":
        saved = store.log_binding(ip, parts[2], parts[-1], data)
    elif parts[-1] == "identity-sync":
        saved = store.log_identity(ip, data)
    else:
        saved = store.log_event(
            ip, body.meta.host, data.get("event") or parts[-1], data
        )
    return receipt(saved)
