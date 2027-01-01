from typing import Generic, Literal, TypeVar

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, model_validator

from . import crypto

T = TypeVar("T")


class Success(BaseModel, Generic[T]):
    ok: Literal[True] = True
    data: T


class Payload(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    @model_validator(mode="before")
    @classmethod
    def envelope(cls, data):
        if isinstance(data, dict) and "protected" in data:
            data = crypto.unwrap_protected(data)
            if not isinstance(data, dict):
                raise ValueError("Invalid envelope")
        return data


class Meta(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    requestId: str = Field(default="", max_length=100)
    host: str = Field(default="", max_length=255)


class Quota(Payload):
    quotaCode: str = Field(
        "", max_length=128, validation_alias=AliasChoices("quotaCode", "quota_code")
    )


class Sample(Quota):
    meta: Meta = Field(default_factory=Meta)


class Normal(Sample):
    image: str = Field(min_length=1)
    type: Literal[
        "general", "numeric", "chinese", "math", "english", "mixed", "alphanumeric"
    ] = "general"


class Pair(Sample):
    backgroundImage: str = Field(
        min_length=1,
        validation_alias=AliasChoices("backgroundImage", "background_image"),
    )
    targetImage: str = Field(
        min_length=1, validation_alias=AliasChoices("targetImage", "target_image")
    )
    backgroundDisplayWidth: float = Field(
        0,
        ge=0,
        le=32000,
        validation_alias=AliasChoices(
            "backgroundDisplayWidth", "background_display_width"
        ),
    )


class Result(BaseModel):
    request_id: str
    requestLogId: str
    durationMs: int
    queueMs: int
    engineVersion: str
    result: str
    confidence: float
    confidenceKind: str
    daily_request_used: int
    daily_request_limit: int
    daily_request_remaining: int | None
    logged: bool


class NormalResult(Result):
    value: str
    rawText: str
    engine: str
    captcha_type: str


class PairResult(Result):
    distance: float
    rawDistance: float
    modelDistance: float
    solverEngineLabel: str
    method: str
    target: list[float]


class Feedback(Payload):
    model_config = ConfigDict(str_strip_whitespace=True)
    requestId: str = Field(
        min_length=1,
        max_length=100,
        validation_alias=AliasChoices("requestId", "request_id"),
    )
    correctedValue: str = Field(
        "",
        max_length=200,
        validation_alias=AliasChoices(
            "correctedValue", "corrected_value", "filledValue", "corrected"
        ),
    )
    recognizedValue: str = Field(
        "",
        max_length=200,
        validation_alias=AliasChoices(
            "recognizedValue", "recognized_value", "value", "originalValue"
        ),
    )
    accepted: bool = False
    correctedSubmitted: bool = False


class Report(Payload):
    model_config = ConfigDict(extra="allow")
    meta: Meta = Field(default_factory=Meta)


class Batch(Payload):
    events: list[dict] = Field(min_length=1, max_length=100)


class Receipt(BaseModel):
    accepted: bool
    saved: bool
    reason: str = ""
