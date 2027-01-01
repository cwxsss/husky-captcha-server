"""Decode local image data once and check dimensions before processing."""

import base64
import binascii
from io import BytesIO

from PIL import Image

from . import settings


class ImageDecodeError(ValueError):
    pass


def to_bytes(value: str) -> bytes:
    raw = value.strip()
    if raw.lower().startswith("data:"):
        header, _, raw = raw.partition(",")
        if not header.lower().endswith(";base64"):
            raise ImageDecodeError("Expected base64 data")
    if not raw or "://" in raw:
        raise ImageDecodeError("Local image data required")
    try:
        raw = "".join(raw.split())
        data = base64.b64decode(
            raw + "=" * (-len(raw) % 4), altchars=b"-_", validate=True
        )
        with Image.open(
            BytesIO(data), formats=["PNG", "JPEG", "WEBP", "GIF", "BMP"]
        ) as image:
            if image.width * image.height > settings.get()["server"]["max_pixels"]:
                raise ImageDecodeError("Image too large")
            image.verify()
        return data
    except ImageDecodeError:
        raise
    except (
        binascii.Error,
        ValueError,
        OSError,
        SyntaxError,
        Image.DecompressionBombError,
    ) as exc:
        raise ImageDecodeError("Invalid image") from exc
