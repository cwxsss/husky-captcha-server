import unittest
from unittest.mock import patch

from app import ocr_engine


class FakeEngine:
    def __init__(self, text):
        self.text = text

    def classification(self, data):
        return self.text


class OcrModeTests(unittest.TestCase):
    def recognize(self, text, kind):
        cfg = {"ocr": {"provider": "ddddocr", "arithmetic": True, "beta_model": False}}
        with (
            patch.object(ocr_engine.settings, "get", return_value=cfg),
            patch.object(ocr_engine, "_engine", return_value=FakeEngine(text)),
        ):
            return ocr_engine.recognize(b"image", kind)

    def test_supported_modes_filter_deterministically(self):
        self.assertEqual(self.recognize(" A-7! ", "numeric")["value"], "7")
        self.assertEqual(self.recognize(" A-7! ", "english")["value"], "A")
        self.assertEqual(self.recognize(" A-7!中 ", "alphanumeric")["value"], "A7")
        self.assertEqual(self.recognize(" A-7!中 ", "mixed")["value"], "A7中")
        self.assertEqual(self.recognize("!中? ", "chinese")["value"], "中")
        self.assertEqual(self.recognize("A7中", "general")["value"], "A7中")
        self.assertEqual(self.recognize("3?x", "math")["value"], "")

    def test_arithmetic_keeps_original_and_calculated_values(self):
        result = self.recognize("3+5=?", "math")
        self.assertEqual(result["value"], "8")
        self.assertEqual(result["raw_text"], "3+5=?")
        self.assertEqual(result["engine"], "ddddocr-arith")
        self.assertEqual(result["confidenceKind"], "heuristic_arithmetic")

    def test_empty_result_is_explicit(self):
        result = self.recognize("!!!", "general")
        self.assertEqual(result["value"], "")
        self.assertEqual(result["confidence"], 0.0)
        self.assertEqual(result["engine"], "ddddocr-empty")
        self.assertEqual(result["confidenceKind"], "heuristic_empty")

    def test_unknown_kind_is_rejected(self):
        with self.assertRaises(ValueError):
            self.recognize("ABC", "unsupported")


if __name__ == "__main__":
    unittest.main()
