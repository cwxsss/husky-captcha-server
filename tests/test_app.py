import base64
import io
import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app import crypto, ocr_engine, settings, store
from app.main import app


def fixture():
    image = Image.new("RGB", (150, 48), "white")
    ImageDraw.Draw(image).text((10, 10), "TEST", fill="black", font_size=24)
    stream = io.BytesIO()
    image.save(stream, format="PNG")
    return base64.b64encode(stream.getvalue()).decode()


class AppTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "test.db"
        self.key = "k" * 32
        self.admin = "a" * 32
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "CAPTCHA_STORAGE__SQLITE_PATH": str(self.db),
                    "CAPTCHA_AUTH__API_KEY": self.key,
                    "CAPTCHA_AUTH__ADMIN_KEY": self.admin,
                    "CAPTCHA_AUTH__DAILY_LIMIT_PER_IP": "2",
                },
            )
        )
        self.enterContext(patch.object(settings, "_CACHE", None))
        self.enterContext(patch.object(ocr_engine, "warmup", return_value=True))
        self.client = self.enterContext(TestClient(app))
        self.client.headers["X-Api-Key"] = self.key

    def test_all_report_paths_and_config(self):
        paths = app.openapi()["paths"]
        for path, methods in paths.items():
            if "get" in methods and not path.startswith("/admin/"):
                self.assertEqual(self.client.get(path).status_code, 200, path)
            if "post" in methods and (
                path.endswith(
                    (
                        "/event",
                        "/report",
                        "/identity-sync",
                        "/trace-upload",
                        "/suppression-summary",
                    )
                )
            ):
                data = self.client.post(path, json={"event": "qa"}).json()["data"]
                self.assertFalse(data["saved"], path)
                with patch.dict(
                    settings.get()["storage"],
                    {"store_events": True, "store_samples": True},
                ):
                    self.assertTrue(
                        self.client.post(path, json={"event": "qa"}).json()["data"][
                            "saved"
                        ],
                        path,
                    )
        self.assertEqual(
            self.client.post(
                "/api/userscript/quota-code/activate", json={}
            ).status_code,
            200,
        )
        self.client.headers["X-Api-Key"] = self.admin
        self.assertTrue(self.client.get("/admin/stats").json()["data"]["enabled"])
        self.assertEqual(self.client.get("/admin/slider-debug").status_code, 200)
        self.assertEqual(
            self.client.post("/admin/slider-debug", json={}).status_code, 422
        )

    def test_feedback_counts_only_reviewed_and_deduplicates(self):
        store.log_recognition(
            ip="local", kind="normal", ok=True, request_id="one", result="TEST"
        )
        self.assertIsNone(store.stats()["confirmed_rate_among_reviewed"])
        self.client.post(
            "/captcha-feedback", json={"requestId": "one", "accepted": True}
        )
        self.assertEqual(store.stats()["confirmed_rate_among_reviewed"], 1)
        self.client.post(
            "/captcha-feedback",
            json={
                "requestId": "one",
                "correctedValue": "two",
                "correctedSubmitted": True,
            },
        )
        self.assertEqual(store.stats()["confirmed_rate_among_reviewed"], 0)
        self.assertEqual(store.stats()["reviewed_requests"], 1)

    def test_v1_limits_and_replay(self):
        self.assertEqual(
            self.client.get("/api/v1/version").json()["data"]["apiVersion"], 1
        )
        caps = self.client.get("/api/v1/capabilities").json()["data"]
        self.assertIn("english", caps["modes"])
        self.assertIn("mixed", caps["modes"])
        self.assertEqual(caps["limits"]["maxBodyBytes"], 8 * 1024 * 1024)
        self.assertEqual(
            self.client.post(
                "/api/v1/feedback", json={"requestId": "missing"}
            ).status_code,
            404,
        )
        with patch.object(app.state, "pending", 5):
            self.assertEqual(
                self.client.post(
                    "/api/v1/recognize", json={"image": fixture()}
                ).status_code,
                503,
            )
        with patch.object(app.state, "model_ready", False):
            self.assertFalse(
                self.client.get("/api/v1/capabilities").json()["data"]["features"][
                    "ocr"
                ]
            )
        store.log_recognition(
            ip="local", kind="normal", ok=True, request_id="previous", result="TEST"
        )
        self.assertEqual(
            self.client.post(
                "/api/v1/recognize",
                json={"image": fixture(), "meta": {"requestId": "previous"}},
            ).status_code,
            409,
        )
        self.assertTrue(
            self.client.post(
                "/api/v1/feedback", json={"requestId": "previous", "accepted": True}
            ).json()["data"]["saved"]
        )

    def test_private_routes(self):
        for path in ("/docs", "/redoc", "/openapi.json", "/static/index.html"):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(
            self.client.get("/").json()["data"]["service"], "xiaochucaptcha"
        )
        self.assertEqual(self.client.get("/admin/stats").status_code, 401)
        self.client.headers.clear()
        self.assertEqual(self.client.get("/api/userscript/health").status_code, 401)
        self.assertEqual(
            self.client.post("/captcha-feedback", json={}).status_code, 401
        )
        self.assertEqual(
            self.client.get("/userscript/xiaochucaptcha.user.js").content,
            (settings.ROOT / "userscript" / "xiaochucaptcha.user.js").read_bytes(),
        )

    def test_readiness_is_not_liveness(self):
        self.assertTrue(self.client.get("/api/userscript/health").json()["data"]["ok"])
        with patch.object(store, "healthy", return_value=False):
            self.assertEqual(self.client.get("/health/live").status_code, 200)
            self.assertEqual(self.client.get("/health/ready").status_code, 503)
        app.state.model_ready = False
        self.assertEqual(self.client.get("/health").status_code, 503)

    def test_reload_retains_last_good_configuration(self):
        self.client.headers["X-Api-Key"] = self.admin
        self.assertEqual(self.client.post("/admin/reload").status_code, 200)
        with patch.dict(os.environ, {"CAPTCHA_SERVER__PORT": "8008"}):
            self.assertEqual(self.client.post("/admin/reload").status_code, 409)
        with patch.dict(os.environ, {"CAPTCHA_SERVER__PORT": "-1"}):
            self.assertEqual(self.client.post("/admin/reload").status_code, 422)
        self.assertEqual(settings.get()["server"]["port"], 7070)

    def test_invalid_input_and_quota_refund(self):
        for data in (
            {"image": "bad"},
            {"image": "https://example.invalid"},
            {"image": "#@$"},
        ):
            self.assertEqual(self.client.post("/captcha", json=data).status_code, 422)
        self.assertEqual(store.quota_peek("testclient"), 0)
        self.assertEqual(self.client.post("/captcha", content=b"{").status_code, 422)
        self.assertEqual(
            self.client.post("/captcha", json={"protected": {}}).status_code, 422
        )
        with patch.dict(settings.get()["server"], {"max_body_bytes": 80}):
            self.assertEqual(
                self.client.post("/captcha", json={"image": fixture()}).status_code, 413
            )

    def test_request_contract_and_feedback(self):
        body = {"image": fixture(), "meta": {"requestId": "fixture-1"}}
        with patch.object(
            ocr_engine,
            "recognize",
            return_value={
                "value": "TEST",
                "raw_text": "TEST",
                "engine": "mock",
                "confidence": 0.85,
            },
        ):
            result = self.client.post("/captcha", json=body).json()["data"]
            self.assertEqual(result["requestLogId"], "fixture-1")
            self.assertEqual(result["daily_request_remaining"], 1)
            self.assertEqual(result["confidenceKind"], "heuristic")
            self.assertTrue(
                self.client.post("/captcha", json=crypto.wrap_protected(body)).json()[
                    "ok"
                ]
            )
            self.assertEqual(
                self.client.post("/api/v1/recognize", json=body).json()["data"], result
            )
            self.assertEqual(store.quota_peek("testclient"), 1)
            self.assertEqual(store.stats()["normal_total"], 1)
            self.assertEqual(
                self.client.post(
                    "/captcha", json={**body, "type": "numeric"}
                ).status_code,
                409,
            )
            self.assertEqual(
                self.client.post("/captcha", json={"image": fixture()}).status_code, 200
            )
            self.assertEqual(
                self.client.post("/captcha", json={"image": fixture()}).status_code, 429
            )
        res = self.client.post(
            "/captcha-feedback", json={"requestId": "fixture-1", "accepted": True}
        )
        self.assertTrue(res.json()["data"]["saved"])
        self.assertEqual(store.stats()["feedback_accepted"], 1)

    def test_aliases_and_batch_receipts(self):
        for path in [
            "/api/slide/solve",
            "/slideCaptcha",
            "/api/test/slide-captcha/solve",
        ]:
            self.assertEqual(
                self.client.post(path, json={"backgroundImage": "test"}).status_code,
                422,
            )
        post = self.client.post
        body = {"events": [{"event": "x"}, {"event": "y"}]}
        self.assertEqual(
            post("/api/userscript/events", json=body).json()["data"]["accepted_count"],
            0,
        )
        self.assertFalse(
            post("/api/slide/human-sample/report", json={}).json()["data"]["saved"]
        )
        with patch.dict(settings.get()["storage"], {"store_events": True}):
            self.assertEqual(
                post("/api/userscript/events", json=body).json()["data"][
                    "accepted_count"
                ],
                2,
            )
            self.assertEqual(store.stats()["event"], 2)
        with patch.object(
            store, "log_feedback", side_effect=store.StorageError("internal detail")
        ):
            store.log_recognition(
                ip="local", kind="normal", ok=True, request_id="x", result="TEST"
            )
            res = post("/captcha-feedback", json={"requestId": "x"})
            self.assertEqual(res.status_code, 503)
            self.assertNotIn("internal detail", res.text)
        with patch.dict(settings.get()["storage"], {"enabled": False}):
            self.assertFalse(
                post("/captcha-feedback", json={"requestId": "x"}).json()["data"][
                    "saved"
                ]
            )

    def test_parallel_reservations_and_day_boundary(self):
        with ThreadPoolExecutor(max_workers=8) as pool:
            outcomes = list(
                pool.map(
                    lambda _: store.quota_reserve("local", 3, day="2000-01-01"),
                    range(30),
                )
            )
        self.assertEqual(sum(allowed for allowed, _ in outcomes), 3)
        store.quota_release("local", day="2000-01-01")
        self.assertEqual(store.quota_peek("local", day="2000-01-01"), 2)
        self.assertEqual(store.cleanup_old_data(1)["quota_usage"], 1)

    def test_transaction_rollback(self):
        with patch.dict(settings.get()["storage"], {"store_events": True}):
            conn = sqlite3.connect(self.db)
            conn.execute(
                "CREATE TRIGGER stop BEFORE INSERT ON event WHEN NEW.event_name='bad' BEGIN SELECT RAISE(ABORT,'rejected'); END"
            )
            conn.close()
            with self.assertRaises(store.StorageError):
                store.log_events("local", [{"event": "first"}, {"event": "bad"}])
            self.assertEqual(store.stats()["event"], 0)

    def test_config_and_arithmetic(self):
        for k, v in [
            ("CAPTCHA_OCR__UNKNOWN", "true"),
            ("CAPTCHA_AUTH__API_KEY", ""),
            ("CAPTCHA_STORAGE__ENABLED", "false"),
        ]:
            with patch.dict(os.environ, {k: v}), self.assertRaises(ValueError):
                settings.load()
        self.assertEqual(ocr_engine.try_arithmetic("(3+5)*2"), "16")
        self.assertIsNone(ocr_engine.try_arithmetic("1/0"))
        self.assertIsNone(ocr_engine.try_arithmetic("9**9"))


class IntegrationTests(unittest.TestCase):
    def test_local_pair_and_debug(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(settings, "_CACHE", None),
            patch.dict(
                os.environ,
                {
                    "CAPTCHA_AUTH__API_KEY": "x" * 32,
                    "CAPTCHA_AUTH__ADMIN_KEY": "a" * 32,
                    "CAPTCHA_STORAGE__SQLITE_PATH": str(Path(tmp) / "store.db"),
                },
            ),
            TestClient(app) as client,
        ):
            import random

            image = Image.frombytes(
                "RGB", (80, 60), random.Random(123).randbytes(80 * 60 * 3)
            )

            def encode_fixture(part):
                stream = io.BytesIO()
                part.save(stream, format="PNG")
                return base64.b64encode(stream.getvalue()).decode()

            pair = {
                "backgroundImage": encode_fixture(image),
                "targetImage": encode_fixture(image.crop((29, 12, 48, 36))),
            }
            response = client.post(
                "/api/slide/solve", json=pair, headers={"X-Api-Key": "x" * 32}
            )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["data"]["distance"], 29)
            preview = client.post(
                "/admin/slider-debug", json=pair, headers={"X-Api-Key": "a" * 32}
            )
            self.assertEqual(preview.headers["content-type"], "image/png")

    def test_real_engine_lifecycle(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(settings, "_CACHE", None),
            patch.dict(
                os.environ,
                {
                    "CAPTCHA_AUTH__API_KEY": "x" * 32,
                    "CAPTCHA_STORAGE__SQLITE_PATH": str(Path(tmp) / "store.db"),
                },
            ),
        ):
            with TestClient(app) as client:
                self.assertEqual(client.get("/health/ready").status_code, 200)
                response = client.post(
                    "/captcha",
                    json={"image": fixture()},
                    headers={"X-Api-Key": "x" * 32},
                )
                self.assertEqual(response.status_code, 200, response.text)
                self.assertTrue(response.json()["data"]["logged"])
                with io.BytesIO() as buf:
                    Image.new("RGB", (140, 44), "white").save(buf, "PNG")
                    blank = client.post(
                        "/api/v1/recognize",
                        json={"image": base64.b64encode(buf.getvalue()).decode()},
                        headers={"X-Api-Key": "x" * 32},
                    )
                    self.assertEqual(blank.status_code, 200)
                    self.assertEqual(blank.json()["data"]["value"], "")
            with TestClient(app) as client:
                self.assertEqual(store.stats()["normal_total"], 2)
