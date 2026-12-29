import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from email.message import Message
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from agents.crawler import crawl, discover, extract_page_text, queue_finding


class CrawlerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "test.sqlite"
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript("""
                CREATE TABLE records (coll TEXT, id TEXT, version INTEGER, data TEXT, PRIMARY KEY(coll,id));
                CREATE TABLE research_runs (url TEXT PRIMARY KEY, checked_at TEXT, status TEXT);
                CREATE TABLE agent_runs (id INTEGER PRIMARY KEY, agent TEXT, started_at TEXT, finished_at TEXT,
                    status TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER, mode TEXT, crawl_run_id INTEGER);
                CREATE TABLE crawl_runs (id INTEGER PRIMARY KEY, started_at TEXT, finished_at TEXT,
                    status TEXT, pages INTEGER DEFAULT 0, queued INTEGER DEFAULT 0, errors TEXT DEFAULT '[]');
                INSERT INTO crawl_runs (id, started_at, status) VALUES (1, '2026-01-01', 'running');
            """)
            db.commit()

    def test_findings_are_review_only_sanitized_and_deduplicated(self):
        candidate = {"institution": "Test University", "country": "Canada",
                     "evidence": "Confirmed development", "quote": "A quote not on the page.",
                     "owner": "forbidden", "summary": "A proposed change."}
        with closing(sqlite3.connect(self.path)) as db:
            self.assertTrue(queue_finding(db, candidate, "Actual page contents.", "https://test.edu/news"))
            self.assertFalse(queue_finding(db, candidate, "Actual page contents.", "https://test.edu/news"))
            coll, raw = db.execute("SELECT coll, data FROM records").fetchone()
            proposal = json.loads(raw)
            self.assertEqual(coll, "proposals")
            self.assertEqual(proposal["status"], "pending")
            self.assertEqual(proposal["fields"]["evidence"], "Unverified information")
            self.assertFalse(proposal["quoteFound"])
            self.assertNotIn("owner", proposal["fields"])

    def test_crawl4ai_processes_html_without_network_or_active_content(self):
        page = (b"<html><body><p>Ellucian Banner migration for Test University.</p>"
                b"<script>secret script content</script><iframe src='http://127.0.0.1/'></iframe>"
                b"<img src='http://127.0.0.1/private'></body></html>")
        with patch("socket.socket.connect", side_effect=AssertionError("unexpected network request")):
            text = extract_page_text("https://test.edu/banner", page, "utf-8")
        self.assertIn("Ellucian Banner migration", text)
        self.assertNotIn("secret script content", text)

    def test_crawl_respects_robots_and_queues_scrapy_discovered_page(self):
        headers = Message()
        headers["Content-Type"] = "text/html; charset=utf-8"
        text = "Test University selected Ellucian Banner for modernization."
        page = (f"<html><body>{text * 3}</body></html>").encode()
        responses = [(200, headers, b"User-agent: *\nDisallow:\n"), (200, headers, page)]
        tags = BytesIO(json.dumps({"models": [{"name": "qwen2.5:7b-instruct"}]}).encode())
        finding = {"institution": "Test University", "country": "Canada",
                   "evidence": "Confirmed development", "quote": text}
        with patch("agents.crawler.urllib.request.urlopen", return_value=tags), \
             patch("agents.crawler.load_seeds", return_value=set()), \
             patch("agents.crawler.discover", return_value=({"https://test.edu/banner"}, [])), \
             patch("agents.crawler.read_public", side_effect=responses) as fetch, \
             patch("agents.crawler.time.sleep"), \
             patch("agents.crawler.extract", return_value={"findings": [finding], "usage": {}}):
            crawl(str(self.path), 1)
        self.assertEqual(fetch.call_args_list[0].args[1], "/robots.txt")
        with closing(sqlite3.connect(self.path)) as db:
            status, pages, queued = db.execute("SELECT status,pages,queued FROM crawl_runs").fetchone()
            self.assertEqual((status, pages, queued), ("completed", 1, 1))
            proposal = json.loads(db.execute("SELECT data FROM records WHERE coll='proposals'").fetchone()[0])
            self.assertTrue(proposal["quoteFound"])
            self.assertEqual(proposal["fields"]["evidence"], "Confirmed development")
            self.assertEqual(db.execute("SELECT COUNT(*) FROM records WHERE coll='developments'").fetchone()[0], 0)

    def test_disallowed_page_is_not_fetched(self):
        headers = Message()
        tags = BytesIO(json.dumps({"models": [{"name": "qwen2.5:7b-instruct"}]}).encode())
        with patch("agents.crawler.urllib.request.urlopen", return_value=tags), \
             patch("agents.crawler.load_seeds", return_value=set()), \
             patch("agents.crawler.discover", return_value=({"https://test.edu/banner"}, [])), \
             patch("agents.crawler.read_public", return_value=(200, headers, b"User-agent: *\nDisallow: /banner\n")) as fetch, \
             patch("agents.crawler.extract") as model:
            crawl(str(self.path), 1)
        self.assertEqual(fetch.call_count, 1)
        model.assert_not_called()
        with closing(sqlite3.connect(self.path)) as db:
            status, errors = db.execute("SELECT status,errors FROM crawl_runs").fetchone()
            self.assertEqual(status, "partial")
            self.assertIn("disallows", json.loads(errors)[0])

    def test_scrapy_follows_relevant_links_only_on_the_source_host(self):
        headers = Message()
        headers["Content-Type"] = "text/html; charset=utf-8"
        page = (b"<html><body>Ellucian Banner modernization. "
                b"<a href='/banner-next'>Banner update</a>"
                b"<a href='https://127.0.0.1/banner'>Banner private</a>"
                b"<a href='https://elsewhere.edu/banner'>Banner external</a>"
                + b"Public page. " * 10 + b"</body></html>")
        tags = BytesIO(json.dumps({"models": [{"name": "qwen2.5:7b-instruct"}]}).encode())
        with patch("agents.crawler.urllib.request.urlopen", return_value=tags), \
             patch("agents.crawler.load_seeds", return_value={"https://test.edu/banner"}), \
             patch("agents.crawler.discover", return_value=(set(), [])), \
             patch("agents.crawler.read_public", side_effect=[
                 (200, headers, b"User-agent: *\nDisallow:\n"),
                 (200, headers, page), (200, headers, page),
             ]) as fetch, patch("agents.crawler.time.sleep"), \
             patch("agents.crawler.extract", return_value={"findings": [], "usage": {}}):
            crawl(str(self.path), 1)
        self.assertEqual([call.args[1] for call in fetch.call_args_list], ["/robots.txt", "/banner", "/banner-next"])

    def test_search_paginates_until_no_new_public_results(self):
        pages = [
            {"results": [{"url": "https://test.edu/banner"}]},
            {"results": [{"url": "https://test.edu/colleague"}]},
            {"results": [{"url": "https://test.edu/colleague"}]},
        ]
        responses = [BytesIO(json.dumps(page).encode()) for page in pages]
        with patch("agents.crawler.QUERIES", ("public query",)), \
             patch("agents.crawler.urllib.request.urlopen", side_effect=responses) as search, \
             patch("agents.crawler.time.sleep"):
            links, errors = discover()
        self.assertEqual(links, {"https://test.edu/banner", "https://test.edu/colleague"})
        self.assertEqual(errors, [])
        self.assertEqual(search.call_count, 3)
        self.assertIn("pageno=2", search.call_args_list[1].args[0])


if __name__ == "__main__":
    unittest.main()
