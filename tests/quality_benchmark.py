"""Repeatable, local OCR quality smoke benchmark.

This deliberately uses generated, clean text images. Its accuracy is a small
regression signal for the installed engine, not a claim about real-world
captcha accuracy. No image is uploaded or written outside the optional output.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import statistics
import time
from importlib.metadata import version
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from app import ocr_engine, settings

ROOT = Path(__file__).resolve().parents[1]


def _font() -> tuple[ImageFont.ImageFont, str, bool]:
    candidates = (
        Path(r"C:\Windows\Fonts\msyh.ttc"),
        Path(r"C:\Windows\Fonts\simsun.ttc"),
        Path(r"C:\Windows\Fonts\simhei.ttf"),
        Path(r"C:\Windows\Fonts\arial.ttf"),
        Path(r"C:\Windows\Fonts\segoeui.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    )
    for path in candidates:
        if path.is_file():
            data = path.read_bytes()
            supports_chinese = path.name.lower() in {
                "msyh.ttc",
                "simsun.ttc",
                "simhei.ttf",
            }
            return (
                ImageFont.truetype(str(path), 38),
                f"{path} sha256={hashlib.sha256(data).hexdigest()}",
                supports_chinese,
            )
    return ImageFont.load_default(), "Pillow default bitmap font", False


def _image(text: str, font: ImageFont.ImageFont) -> bytes:
    image = Image.new("RGB", (260, 72), "white")
    draw = ImageDraw.Draw(image)
    draw.text((12, 12), text, fill="black", font=font)
    stream = io.BytesIO()
    image.save(stream, format="PNG", optimize=False)
    return stream.getvalue()


def _samples(
    font: ImageFont.ImageFont, supports_chinese: bool
) -> list[dict[str, object]]:
    samples = [
        {
            "name": "general_ascii",
            "kind": "general",
            "text": "TEST",
            "expected": "TEST",
        },
        {"name": "numeric", "kind": "numeric", "text": "1234", "expected": "1234"},
        {"name": "english", "kind": "english", "text": "ABCD", "expected": "ABCD"},
        {
            "name": "alphanumeric",
            "kind": "alphanumeric",
            "text": "A7K9",
            "expected": "A7K9",
        },
        {"name": "mixed", "kind": "mixed", "text": "A7K9", "expected": "A7K9"},
        {"name": "math", "kind": "math", "text": "3+5=?", "expected": "8"},
    ]
    # The fallback font does not contain Chinese glyphs. Keep this case visible
    # in the report while avoiding a false failure caused by a missing font.
    if supports_chinese:
        samples.append(
            {"name": "chinese", "kind": "chinese", "text": "中文", "expected": "中文"}
        )
    else:
        samples.append(
            {
                "name": "chinese",
                "kind": "chinese",
                "text": "中文",
                "expected": "中文",
                "skipped": "font has no Chinese glyphs",
            }
        )
    return samples


def _percentile(values: list[float], percentile: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, round((len(ordered) - 1) * percentile))
    return round(ordered[index], 3)


def run() -> dict:
    font, font_info, supports_chinese = _font()
    report: dict[str, object] = {
        "benchmark": "xiaochucaptcha-local-ocr-smoke",
        "platform": platform.platform(),
        "python": platform.python_version(),
        "engine": "ddddocr",
        "engine_version": version("ddddocr"),
        "font": font_info,
        "samples": [],
    }
    if not ocr_engine.available():
        report["status"] = "skipped"
        report["reason"] = ocr_engine.unavailable_reason()
        return report

    settings_cache = settings._CACHE
    settings._CACHE = {
        **settings.DEFAULTS,
        "ocr": {**settings.DEFAULTS["ocr"], "provider": "ddddocr", "arithmetic": True},
    }
    try:
        for sample in _samples(font, supports_chinese):
            item = {key: sample[key] for key in ("name", "kind", "text", "expected")}
            if sample.get("skipped"):
                item["status"] = "skipped"
                item["reason"] = sample["skipped"]
                report["samples"].append(item)
                continue
            payload = _image(str(sample["text"]), font)
            timings: list[float] = []
            values: list[str] = []
            for _ in range(21):
                start = time.perf_counter()
                result = ocr_engine.recognize(payload, str(sample["kind"]))
                timings.append((time.perf_counter() - start) * 1000)
                values.append(str(result["value"]))
            exact = values[-1] == sample["expected"]
            item.update(
                {
                    "status": "ok" if exact else "mismatch",
                    "expected": sample["expected"],
                    "observed": values[-1],
                    "stable": len(set(values)) == 1,
                    "exact_match": exact,
                    "engine": result["engine"],
                    "confidence": result["confidence"],
                    "confidenceKind": result.get("confidenceKind", "unspecified"),
                    "first_ms": round(timings[0], 3),
                    "warm_ms": round(statistics.mean(timings[1:]), 3),
                    "p95_ms": _percentile(timings[1:], 0.95),
                }
            )
            report["samples"].append(item)
    finally:
        settings._CACHE = settings_cache
    tested = [x for x in report["samples"] if x.get("status") != "skipped"]
    report["cold_start_ms"] = tested[0]["first_ms"] if tested else None
    report["warm_runs_per_sample"] = 20
    report["by_mode"] = {
        x["kind"]: {"exact": x["exact_match"], "p95_ms": x["p95_ms"]} for x in tested
    }
    report["status"] = (
        "ok" if tested and all(x["exact_match"] for x in tested) else "mismatch"
    )
    report["tested"] = len(tested)
    report["exact"] = sum(1 for x in tested if x["exact_match"])
    report["accuracy"] = (
        round(report["exact"] / report["tested"], 4) if tested else None
    )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="write JSON report to this path")
    args = parser.parse_args()
    report = run()
    encoded = json.dumps(report, ensure_ascii=False, indent=2)
    print(encoded)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
