import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from app import settings, store


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "captcha.db"
        store.close()
        self.patch = patch.object(
            settings,
            "get",
            return_value={
                "storage": {
                    "enabled": True,
                    "sqlite_path": str(self.db),
                    "store_samples": True,
                    "store_events": True,
                    "retention_days": 30,
                }
            },
        )
        self.patch.start()
        store.init()

    def tearDown(self):
        store.close()
        self.patch.stop()
        self.tmp.cleanup()

    def test_schema_is_versioned_and_close_reopens(self):
        self.assertEqual(store.stats()["schema_version"], store.SCHEMA_VERSION)
        schema_conn = sqlite3.connect(self.db)
        try:
            columns = {
                row[1]
                for row in schema_conn.execute("PRAGMA table_info(recognition_log)")
            }
        finally:
            schema_conn.close()
        self.assertTrue({"mode", "engine", "engine_version", "queue_ms"} <= columns)
        store.close()
        self.assertTrue(store.stats()["enabled"])

    def test_request_lookup_and_dimension_statistics(self):
        store.log_recognition(
            request_id="ok-1",
            kind="normal",
            mode="numeric",
            result="123",
            ok=True,
            engine="ddddocr",
            engine_version="1",
            duration_ms=100,
            queue_ms=4,
        )
        store.log_recognition(
            request_id="failed-1",
            kind="normal",
            mode="numeric",
            result="",
            ok=False,
            engine="ddddocr",
            engine_version="1",
            duration_ms=300,
        )
        store.log_feedback("1.2.3.4", "", {"requestId": "ok-1", "accepted": True})
        self.assertTrue(store.has_request("ok-1"))
        self.assertTrue(store.has_request("failed-1"))
        self.assertTrue(store.has_recognition("ok-1"))
        self.assertFalse(store.has_recognition("failed-1"))
        metrics = store.stats()
        self.assertEqual(metrics["by_kind"]["normal"]["total"], 2)
        self.assertEqual(metrics["by_engine"]["ddddocr"]["ok"], 1)
        self.assertEqual(metrics["normal_p95_duration_ms"], 300.0)
        self.assertEqual(metrics["feedback_coverage"], 1.0)
        self.assertEqual(metrics["by_mode"]["numeric"]["feedback_coverage"], 1.0)
        self.assertEqual(metrics["successful_requests"], 1)
        self.assertIn("numeric", metrics["by_mode"])

    def test_retention_keeps_success_with_live_feedback_then_removes_both(self):
        settings.get.return_value["storage"]["retention_days"] = 14
        settings.get.return_value["storage"]["feedback_retention_days"] = 30
        store.log_recognition(
            request_id="retain-1", kind="normal", result="ok", ok=True
        )
        store.log_feedback("1.2.3.4", "", {"requestId": "retain-1", "accepted": True})
        conn = sqlite3.connect(self.db)
        try:
            conn.execute(
                "UPDATE recognition_log SET ts=datetime('now','-20 day') WHERE request_id='retain-1'"
            )
            conn.execute(
                "UPDATE feedback SET ts=datetime('now','-20 day') WHERE request_id='retain-1'"
            )
            conn.commit()
        finally:
            conn.close()
        store.cleanup_old_data()
        self.assertTrue(store.has_recognition("retain-1"))

        conn = sqlite3.connect(self.db)
        try:
            conn.execute(
                "UPDATE feedback SET ts=datetime('now','-40 day') WHERE request_id='retain-1'"
            )
            conn.commit()
        finally:
            conn.close()
        store.cleanup_old_data()
        self.assertFalse(store.has_request("retain-1"))

    def test_quota_reserve_is_atomic_and_release(self):
        self.assertEqual(store.quota_reserve("1.2.3.4", 1), (True, 1))
        self.assertEqual(store.quota_reserve("1.2.3.4", 1), (False, 1))
        self.assertTrue(store.quota_release("1.2.3.4"))
        self.assertEqual(store.quota_peek("1.2.3.4"), 0)

    def test_batch_events_and_sensitive_payload_redaction(self):
        self.assertEqual(
            store.log_events(
                "1.2.3.4", [{"event": "x", "image": "secret", "token": "abc"}]
            ),
            1,
        )
        conn = sqlite3.connect(str(self.db))
        text = conn.execute("SELECT payload_json FROM event").fetchone()[0]
        conn.close()
        self.assertNotIn("secret", text)
        self.assertNotIn("abc", text)

    def test_schema_downgrade_is_rejected(self):
        store.close()
        db = sqlite3.connect(self.db)
        db.execute("PRAGMA user_version=999")
        db.close()
        self.assertFalse(store.init())

    def test_backup_and_cleanup(self):
        store.log_recognition(ip="1.2.3.4", kind="normal", result="ok", ok=True)
        backup = Path(self.tmp.name) / "backup.db"
        self.assertEqual(store.backup_database(backup), backup)
        self.assertTrue(backup.exists())
        self.assertIsInstance(store.cleanup_old_data(1), dict)

    def test_prune_backups_keeps_valid_timestamped_files_only(self):
        backup_dir = Path(self.tmp.name) / "backups"
        backup_dir.mkdir()
        for index in range(8):
            target = backup_dir / f"{2_000_000_000 + index}.db"
            self.assertEqual(store.backup_database(target), target)
            os.utime(target, (index + 1, index + 1))
        ignored = backup_dir / "keep-me.db"
        ignored.write_text("leave this file alone", encoding="utf-8")
        result = store.prune_backups(backup_dir, keep=7)
        self.assertEqual(result["valid"], 8)
        self.assertEqual(result["removed"], 1)
        self.assertTrue(ignored.exists())
        self.assertEqual(len(list(backup_dir.glob("[0-9]*.db"))), 7)

    def test_prune_backups_rejects_symlink_directory_and_wrong_schema(self):
        backup_dir = Path(self.tmp.name) / "backups"
        backup_dir.mkdir()
        foreign = backup_dir / "2000000000.db"
        with closing(sqlite3.connect(foreign)) as conn:
            conn.execute("CREATE TABLE other(id INTEGER)")
            conn.commit()
        self.assertEqual(
            store.prune_backups(backup_dir),
            {"scanned": 1, "valid": 0, "kept": 0, "removed": 0},
        )
        linked_dir = Path(self.tmp.name) / "backup-link"
        try:
            linked_dir.symlink_to(backup_dir, target_is_directory=True)
        except OSError:
            # Windows without symlink privileges still exercises the refusal path.
            with patch.object(Path, "is_symlink", return_value=True):
                self.assertEqual(store.prune_backups(backup_dir)["scanned"], 0)
            return
        self.assertEqual(
            store.prune_backups(linked_dir),
            {"scanned": 0, "valid": 0, "kept": 0, "removed": 0},
        )


if __name__ == "__main__":
    unittest.main()
