import json
import socket
import sqlite3
import tempfile
import unittest
from io import BytesIO
from datetime import date
from contextlib import closing
from email.message import Message
from pathlib import Path
from unittest.mock import patch

from agents import brief, dashboard, intake, tracker, weekly
from agents.common import extract, load, sources


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = str(Path(self.temp.name) / "radar.sqlite")
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("CREATE TABLE records (coll TEXT, id TEXT, version INTEGER, data TEXT)")
            db.execute("CREATE TABLE research_runs (url TEXT, checked_at TEXT, status TEXT)")
            self.insert(db, "developments", "d", {"institution": "Test", "evidence": "Confirmed development", "createdAt": date.today().isoformat(), "sources": [{"url": "https://example.com/fake"}]})
            self.insert(db, "opportunities", "o", {"stage": "Identified", "nextAction": "Call"})
            self.insert(db, "proposals", "p", {"status": "pending"})
            db.commit()

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def insert(db, coll, record_id, data):
        db.execute("INSERT INTO records VALUES (?, ?, 1, ?)", (coll, record_id, json.dumps(data)))

    def test_database_graphs(self):
        state = {"db": self.db, "input": {}}
        dash = dashboard.graph.invoke(state)["result"]
        self.assertEqual((dash["developments"], dash["openOpportunities"], dash["pendingReview"]), (1, 1, 1))
        self.assertEqual(dash["rows"]["developments"][0]["id"], "d")
        weeks = weekly.graph.invoke(state)["result"]["weeks"]
        self.assertEqual(len(weeks), 5)
        self.assertEqual(weeks[3]["created"], 1)
        result = brief.graph.invoke(state)["result"]
        self.assertEqual((result["confirmed"], result["opportunities"], result["nextActions"]), (1, 1, 1))

    def test_intake_passes_user_text_to_model(self):
        text = "Public source content. " * 8
        with patch("agents.intake.extract", return_value={"findings": [{"institution": "Test"}], "usage": {"inputTokens": 12}}) as model:
            result = intake.graph.invoke({"input": {"text": text, "url": "https://example.edu/a", "published": "2026-01-01"}})["result"]
        model.assert_called_once_with(text, "https://example.edu/a", "2026-01-01")
        self.assertEqual(result["findings"][0]["institution"], "Test")
        with self.assertRaises(ValueError):
            intake.graph.invoke({"input": {"text": "short", "url": "https://example.edu/a"}})

    def test_tracker_only_reads_linked_sources_and_does_not_write_records(self):
        state = {"db": self.db, "input": {}}
        state.update(load(state))
        self.assertNotIn("https://example.com/fake", sources(state))
        url = sources(state)[0]
        state["input"]["url"] = url
        headers = Message()
        headers["Content-Type"] = "text/html; charset=utf-8"
        responses = [(200, headers, b"User-agent: *\nDisallow:\n"), (200, headers, b"<html><body>" + b"Public text. " * 10 + b"</body></html>")]
        with patch("agents.tracker.read_public", side_effect=responses), patch("agents.tracker.extract", return_value={"findings": [{"institution": "Test"}], "usage": {"inputTokens": 12}}):
            result = tracker.graph.invoke(state)["result"]
        self.assertEqual(result["url"], url)
        self.assertEqual(result["findings"][0]["institution"], "Test")
        self.assertEqual(result["usage"]["inputTokens"], 12)
        self.assertEqual(len(load(state)["rows"]["proposals"]), 1)
        state["input"]["url"] = "https://unknown.example/path"
        with self.assertRaises(ValueError):
            tracker.graph.invoke(state)

    def test_private_addresses_are_rejected_before_connection(self):
        with patch("agents.tracker.socket.getaddrinfo", return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))]):
            with self.assertRaisesRegex(ValueError, "non-public"):
                tracker.PublicHTTPSConnection("public.example").connect()

    def test_tracker_and_intake_page_views_only_read_the_database(self):
        state = {"db": self.db, "input": {"mode": "view"}}
        with patch("agents.tracker.read_public") as network, patch("agents.tracker.extract") as model:
            result = tracker.graph.invoke(state)["result"]
        network.assert_not_called()
        model.assert_not_called()
        self.assertEqual(result["developments"], 1)
        self.assertEqual(result["rows"]["developments"][0]["id"], "d")
        with patch("agents.intake.extract") as model:
            result = intake.graph.invoke(state)["result"]
        model.assert_not_called()
        self.assertEqual(result["pending"], 1)

    def test_extract_returns_measured_ollama_usage(self):
        response = {"response": json.dumps({"findings": [{"institution": "Test"}]}),
                    "model": "sample:v1", "prompt_eval_count": 40, "eval_count": 12}
        with patch("agents.common.urllib.request.urlopen", return_value=BytesIO(json.dumps(response).encode())):
            result = extract("Public text", "https://example.edu/source", "")
        self.assertEqual(result["findings"][0]["institution"], "Test")
        self.assertEqual(result["usage"], {"model": "sample:v1", "inputTokens": 40, "outputTokens": 12})

    def test_extract_reports_truncated_model_output(self):
        response = {"response": '{"findings":[', "done_reason": "length"}
        with patch("agents.common.urllib.request.urlopen", return_value=BytesIO(json.dumps(response).encode())):
            with self.assertRaisesRegex(ValueError, "exceeded the output limit"):
                extract("Public text", "https://example.edu/source", "")


if __name__ == "__main__":
    unittest.main()
