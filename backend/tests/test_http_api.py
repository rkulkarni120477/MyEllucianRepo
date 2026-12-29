import os
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.auth import password_hash
from backend.main import create_app
from backend.run import main as run_backend


class LocalBackendHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password = password_hash("test-password")

    def setUp(self):
        environment = patch.dict(os.environ, {"RADAR_ADMIN_PASSWORD_HASH": self.password})
        environment.start()
        self.addCleanup(environment.stop)
        self.database = Path(__file__).resolve().parent / f".http-test-{uuid4().hex}.sqlite"
        self.addCleanup(self.remove_database)
        self.client = TestClient(create_app(self.database), base_url="http://127.0.0.1:8000")
        self.client_open = True
        self.client.__enter__()
        self.client.headers["origin"] = "http://127.0.0.1:8000"
        self.assertEqual(self.client.post("/api/auth/login", json={"username": "admin", "password": "test-password"}).status_code, 200)
        self.addCleanup(self.close_client)

    def remove_database(self):
        for suffix in ("", "-wal", "-shm"):
            Path(f"{self.database}{suffix}").unlink(missing_ok=True)

    def close_client(self):
        if self.client_open:
            self.client.__exit__(None, None, None)
            self.client_open = False

    def test_import_is_idempotent_and_preserves_server_history_fields(self):
        original = {
            "id": "imported-dev",
            "version": 12,
            "institution": "Example University",
            "country": "Canada",
            "evidence": "Potential lead",
            "createdAt": "2024-01-02T03:04:05.000Z",
            "createdBy": "previous-user",
            "history": {
                "original-entry": {
                    "at": "2024-01-02T03:04:05.000Z",
                    "by": "previous-user",
                    "action": "created",
                }
            },
        }
        imported = self.client.post("/api/import", json={"developments": [original]})
        self.assertEqual(imported.status_code, 200)
        self.assertEqual(imported.json(), {"added": 1, "skipped": 0})

        duplicate = {**original, "institution": "Must not overwrite"}
        self.assertEqual(
            self.client.post("/api/import", json={"developments": [duplicate]}).json(),
            {"added": 0, "skipped": 1},
        )
        saved = self.client.get("/api/developments/imported-dev")
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["institution"], "Example University")
        self.assertEqual(saved.json()["createdAt"], original["createdAt"])
        self.assertEqual(saved.json()["createdBy"], original["createdBy"])
        self.assertEqual(saved.json()["history"], original["history"])
        self.assertNotIn("version", saved.json())

    def test_crud_validation_and_server_generated_change_history(self):
        created = self.client.put(
            "/api/developments/new-dev",
            json={
                "institution": "New University",
                "country": "United States",
                "evidence": "Potential lead",
                "createdBy": "client-cannot-set",
            },
        )
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json()["createdBy"], "admin")
        original_created_at = created.json()["createdAt"]
        self.assertIn("created", [entry["action"] for entry in created.json()["history"].values()])

        updated = self.client.patch(
            "/api/developments/new-dev",
            json={
                "summary": "Updated from evidence",
                "history": {
                    "client-wording": {
                        "action": "reviewed",
                        "note": "Checked the source",
                        "changes": {"summary": {"from": "ignored", "to": "ignored"}},
                    }
                },
            },
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["createdAt"], original_created_at)
        review = next(entry for entry in updated.json()["history"].values() if entry["action"] == "reviewed")
        self.assertEqual(review["by"], "admin")
        self.assertEqual(review["note"], "Checked the source")
        self.assertEqual(review["changes"]["summary"], {"from": "blank", "to": "Updated from evidence"})

        invalid = self.client.patch(
            "/api/developments/new-dev", json={"evidence": "Confirmed development"}
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertIn("evidence", invalid.json()["fields"])
        persisted = self.client.get("/api/developments/new-dev").json()
        self.assertEqual(persisted["evidence"], "Potential lead")
        self.assertEqual(persisted["summary"], "Updated from evidence")

    def test_invalid_backup_returns_validation_error(self):
        response = self.client.post("/api/import", json={"developments": "not-an-array"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "Invalid developments collection."})

    def test_agent_page_views_and_governance_are_available_over_http(self):
        dashboard = self.client.post("/api/agents/dashboard", json={})
        tracker = self.client.post("/api/agents/tracker", json={"mode": "view"})
        intake = self.client.post("/api/agents/intake", json={"mode": "view"})
        self.assertEqual(dashboard.status_code, 200)
        self.assertEqual(tracker.status_code, 200)
        self.assertEqual(intake.status_code, 200)
        self.assertEqual(dashboard.json()["developments"], 0)
        self.assertEqual(tracker.json()["developments"], 0)
        self.assertEqual(intake.json()["pending"], 0)

        governance = self.client.get("/api/governance")
        self.assertEqual(governance.status_code, 200)
        self.assertEqual(len(governance.json()["agents"]), 5)
        last_runs = {agent["name"]: agent["lastRun"] for agent in governance.json()["agents"]}
        self.assertEqual(last_runs["dashboard"]["status"], "completed")
        self.assertEqual(last_runs["tracker"]["mode"], "view")
        self.assertEqual(last_runs["intake"]["mode"], "view")

    def test_records_survive_backend_restart(self):
        imported = self.client.post(
            "/api/import",
            json={
                "opportunities": [
                    {
                        "id": "persisted-opp",
                        "title": "Persisted",
                        "institution": "Example University",
                        "stage": "Identified",
                    }
                ]
            },
        )
        self.assertEqual(imported.json(), {"added": 1, "skipped": 0})
        self.close_client()

        with TestClient(
            create_app(self.database), base_url="http://127.0.0.1:8000"
        ) as restarted:
            restarted.headers["origin"] = "http://127.0.0.1:8000"
            self.assertEqual(restarted.post("/api/auth/login", json={"username": "admin", "password": "test-password"}).status_code, 200)
            response = restarted.get("/api/opportunities/persisted-opp")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["title"], "Persisted")

    def test_local_host_and_same_origin_are_enforced_and_static_files_are_not_served(self):
        allowed = self.client.get(
            "/api/me", headers={"origin": "http://127.0.0.1:8000"}
        )
        self.assertEqual(allowed.status_code, 200)

        cross_origin = self.client.get(
            "/api/me", headers={"origin": "http://localhost:8000"}
        )
        self.assertEqual(cross_origin.status_code, 403)
        self.assertEqual(cross_origin.json(), {"error": "Cross-origin access is not allowed."})

        remote_host = self.client.get("/api/me", headers={"host": "example.com"})
        self.assertEqual(remote_host.status_code, 403)
        self.assertEqual(remote_host.json(), {"error": "Local access only."})
        self.assertEqual(self.client.get("/").status_code, 404)
        self.assertEqual(self.client.get("/js/config.js").status_code, 404)

    def test_runner_defaults_to_local_port_8500(self):
        with patch.dict(os.environ, {}, clear=True), patch("backend.run.uvicorn.run") as run:
            run_backend()
        run.assert_called_once_with("backend.main:app", host="127.0.0.1", port=8500)

    def test_signin_protects_api_and_logout_revokes_session(self):
        old_cookie = self.client.cookies.get("radar_session")
        self.assertEqual(self.client.post("/api/auth/logout").status_code, 200)
        for path in ("/api/me", "/api/developments", "/api/crawler", "/api/governance"):
            self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.post("/api/agents/dashboard", json={}).status_code, 401)
        self.assertEqual(self.client.post("/api/import", json={}).status_code, 401)
        self.client.cookies.set("radar_session", old_cookie)
        self.assertEqual(self.client.get("/api/me").status_code, 401)
        wrong = self.client.post("/api/auth/login", json={"username": "admin", "password": "wrong"})
        self.assertEqual(wrong.status_code, 401)
        self.assertEqual(self.client.get("/api/me").status_code, 401)

    def test_mutation_requires_same_origin_even_with_session(self):
        response = self.client.post("/api/auth/logout", headers={"origin": ""})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.client.get("/api/me").status_code, 200)

    def test_crawler_status_and_manual_start(self):
        response = self.client.get("/api/crawler")
        self.assertEqual(response.json(), {"intervalHours": 2, "lastRun": None})
        with patch("backend.main.run_crawl", new_callable=AsyncMock) as crawl:
            response = self.client.post("/api/crawler")
            self.assertEqual(response.status_code, 202)
            crawl.assert_called_once()


if __name__ == "__main__":
    unittest.main()
