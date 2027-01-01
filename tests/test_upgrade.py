import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from app import settings, store, upgrade


class UpgradeTests(unittest.TestCase):
    def test_asset_versions(self):
        upgrade.verify_assets()

    def test_upgrade_and_rollback_rehearsal(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(settings, "_CACHE", None),
        ):
            original = Path(folder) / "live.db"
            scratch = Path(folder) / "scratch.db"
            with patch.dict(
                os.environ,
                {
                    "CAPTCHA_AUTH__API_KEY": "a" * 32,
                    "CAPTCHA_STORAGE__SQLITE_PATH": str(scratch),
                },
            ):
                with closing(sqlite3.connect(original)) as db:
                    db.executescript("""
                    PRAGMA user_version=2;
                    CREATE TABLE recognition_log(id INTEGER PRIMARY KEY,ts TEXT,kind TEXT,host TEXT,request_id TEXT,result TEXT,ok INTEGER,duration_ms INTEGER);
                    INSERT INTO recognition_log VALUES(1,'2026-12-01','normal','','retained','hello',1,15);
                    """)
                self.assertEqual(upgrade.snapshot(original), 2)
                try:
                    self.assertTrue(store.has_recognition("retained"))
                    self.assertEqual(store.stats()["schema_version"], "3")
                finally:
                    store.close()
                upgrade.restore_marker(scratch)
                for p in (original, scratch):
                    with closing(sqlite3.connect(p)) as db:
                        self.assertEqual(
                            db.execute("PRAGMA user_version").fetchone()[0], 2
                        )
                        self.assertEqual(
                            db.execute("SELECT result FROM recognition_log").fetchone()[
                                0
                            ],
                            "hello",
                        )
                        upgrade.verify_db(db)
