import sqlite3
import unittest
from pathlib import Path
from uuid import uuid4

from backend.main import SQLiteStore, resolve_database_path


class DatabaseMigrationTests(unittest.TestCase):
    def temporary_database(self) -> Path:
        path = Path(__file__).resolve().parent / f".migration-test-{uuid4().hex}.sqlite"

        def remove_database():
            for suffix in ("", "-wal", "-shm"):
                Path(f"{path}{suffix}").unlink(missing_ok=True)

        self.addCleanup(remove_database)
        return path

    def test_default_database_refuses_legacy_rename_without_touching_it(self):
        root = Path(__file__).resolve().parent / f".legacy-test-{uuid4().hex}"
        legacy = root / ".radar.sqlite"
        seen = []

        def exists(path):
            seen.append(path)
            return path == legacy

        with self.assertRaisesRegex(RuntimeError, r"Existing \.radar\.sqlite found"):
            resolve_database_path(root, {}, exists)

        self.assertEqual(seen, [root / ".ellucian_radar.sqlite", legacy])

    def test_radar_db_override_bypasses_legacy_guard(self):
        root = Path(__file__).resolve().parent
        override = self.temporary_database()

        def unexpected_check(_path):
            self.fail("The explicit RADAR_DB override must skip legacy-file checks.")

        self.assertEqual(
            resolve_database_path(root, {"RADAR_DB": str(override)}, unexpected_check),
            override.resolve(),
        )
        store = SQLiteStore(override)
        store.initialize()
        store.close()
        self.assertTrue(override.exists())

    def test_initialization_adds_mode_and_marks_orphaned_runs_interrupted(self):
        database = self.temporary_database()
        connection = sqlite3.connect(database)
        connection.executescript(
            """
            CREATE TABLE records (
              coll TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL,
              PRIMARY KEY (coll, id)
            );
            INSERT INTO records VALUES ('developments', 'keep-me', 4, '{"institution":"Preserved"}');
            CREATE TABLE agent_runs (
              id INTEGER PRIMARY KEY, agent TEXT NOT NULL, started_at TEXT NOT NULL,
              finished_at TEXT, status TEXT NOT NULL, model TEXT,
              input_tokens INTEGER, output_tokens INTEGER
            );
            INSERT INTO agent_runs (agent, started_at, status)
              VALUES ('weekly', '2020-01-01T00:00:00Z', 'running');
            """
        )
        connection.close()

        store = SQLiteStore(database)
        store.initialize()
        try:
            record = store.get("developments", "keep-me")
            run = store.query_one("SELECT status, finished_at, mode FROM agent_runs WHERE agent = 'weekly'")
            self.assertEqual(record, {"institution": "Preserved", "id": "keep-me", "version": 4})
            self.assertEqual(run["status"], "interrupted")
            self.assertTrue(run["finished_at"])
            self.assertEqual(run["mode"], "request")
        finally:
            store.close()


if __name__ == "__main__":
    unittest.main()
