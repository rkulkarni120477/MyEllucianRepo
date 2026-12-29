"""Scheduled public-page discovery and review-queue ingestion."""

import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
import urllib.robotparser
import uuid
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from crawl4ai.content_scraping_strategy import LXMLWebScrapingStrategy
from lxml import html
from scrapy.http import HtmlResponse
from scrapy.linkextractors import LinkExtractor

from agents.common import extract, official
from agents.tracker import TextParser, read_public

USER_AGENT = "EllucianRadarLocal/1.0"
SEARCH_URL = "http://127.0.0.1:8888/search"
QUERIES = (
    '"Ellucian" university Banner SaaS migration',
    '"Ellucian" college Colleague modernization',
    '"Ellucian" student information system RFP university Canada',
)
RELEVANT = re.compile(r"ellucian|banner|colleague|student.information|erp|saas|migration|moderni[sz]|rfp", re.I)
AUTO_FIELDS = (
    "product", "areas", "category", "evidence", "currentEnv", "targetEnv", "stage",
    "announced", "timeline", "partner", "summary", "sources", "milestones", "verified",
)
COUNTRIES = {"United States", "Canada", "Not country-specific"}
EVIDENCE = {"Confirmed development", "Potential lead", "Unverified information"}
PRODUCTS = {"Banner", "Colleague", "Banner and Colleague", "Ellucian Student (base not stated)",
            "Anthology SIS/ERP", "Other or not stated"}
CATEGORIES = {"SaaS migration", "New platform selection", "Go-live", "On-premises modernization",
              "RFP or RFI", "Readiness assessment", "Board decision", "Job posting or staffing",
              "Partnership or consortium", "Market development"}
STAGES = {"Exploring or assessing", "RFP or procurement", "Selected, planning",
          "Implementation in progress", "Live", "Status not stated"}


def _stamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _name(value):
    value = unicodedata.normalize("NFKD", value.lower())
    value = re.sub(r"\(.*?\)", " ", value).replace("&", " and ")
    value = re.sub(r"[^a-z0-9 ]", " ", value)
    return " ".join(re.sub(r"\b(the|of|at|and|system|inc)\b", " ", value).split())


def _url(value):
    return re.sub(r"/$", "", re.sub(r"[?#].*$", "", re.sub(r"^https?://(www\.)?", "", value.lower())))


def _squash(value):
    return " ".join(value.lower().translate(str.maketrans("‘’“”", "''\"\"")).split())


def _text(value, length):
    return value.strip()[:length] if isinstance(value, str) else ""


def extract_page_text(url, raw, charset):
    document = html.fromstring(raw.decode(charset or "utf-8", errors="replace"))
    for element in document.xpath("//script|//style|//svg|//noscript|//iframe|//object|//embed|//img|//video|//audio|//link|//meta|//base"):
        element.drop_tree()
    cleaned = LXMLWebScrapingStrategy().scrap(
        url, html.tostring(document, encoding="unicode"), word_count_threshold=1
    )
    if not cleaned.success:
        raise ValueError("Crawl4AI could not extract the page.")
    parser = TextParser()
    parser.feed(cleaned.cleaned_html)
    return " ".join(" ".join(parser.parts).split())[:24000]


def queue_finding(db, finding, text, url):
    if not isinstance(finding, dict):
        return False
    institution = _text(finding.get("institution"), 160)
    if not institution:
        return False
    quote = _text(finding.get("quote"), 400)
    quote_found = len(quote) > 15 and _squash(quote) in _squash(text)
    evidence = finding.get("evidence")
    if not isinstance(evidence, str) or evidence not in EVIDENCE or not quote_found:
        evidence = "Unverified information"
    country = finding.get("country")
    fields = {
        "institution": institution,
        "evidence": evidence,
        "sources": [{"url": url, "title": _text(finding.get("sourceTitle"), 200) or url, "published": ""}],
        "verified": datetime.now().astimezone().date().isoformat(),
    }
    if isinstance(country, str) and country in COUNTRIES:
        fields["country"] = country
    for key, length in (("product", 120), ("category", 120), ("stage", 120),
                        ("currentEnv", 300), ("targetEnv", 300), ("timeline", 300),
                        ("partner", 160), ("summary", 900)):
        value = _text(finding.get(key), length)
        allowed = {"product": PRODUCTS, "category": CATEGORIES, "stage": STAGES}.get(key)
        if value and (allowed is None or value in allowed):
            fields[key] = value
    announced = _text(finding.get("announced"), 10)
    if re.fullmatch(r"\d{4}-\d{2}(-\d{2})?", announced):
        try:
            datetime.strptime(announced, "%Y-%m-%d" if len(announced) == 10 else "%Y-%m")
            fields["announced"] = announced
        except ValueError:
            pass
    proposal = {
        "origin": "scheduled-research", "status": "pending", "institution": institution,
        "rationale": _text(finding.get("rationale"), 500), "quote": quote,
        "quoteFound": quote_found, "serviceFit": [], "nextStep": "",
    }
    db.execute("BEGIN IMMEDIATE")
    try:
        records = [(row[0], json.loads(row[1])) for row in db.execute(
            "SELECT id, data FROM records WHERE coll='developments'"
        )]
        matching = [(record_id, record) for record_id, record in records
                    if not record.get("archived") and _name(record.get("institution", "")) == _name(institution)]
        same_source = next(((record_id, record) for record_id, record in matching
                            if any(_url(source.get("url", "")) == _url(url) for source in record.get("sources", [])
                                   if isinstance(source, dict))), None)
        target = same_source or next(((record_id, record) for record_id, record in matching
                                      if record.get("category") != "Job posting or staffing"
                                      or fields.get("category") == record.get("category")), None)
        if target:
            record_id, existing = target
            changes = {}
            for key in AUTO_FIELDS:
                if key not in fields:
                    continue
                if key == "sources":
                    have = {_url(item.get("url", "")) for item in existing.get("sources", []) if isinstance(item, dict)}
                    additions = [item for item in fields[key] if _url(item["url"]) not in have]
                    if additions:
                        changes[key] = [*existing.get("sources", []), *additions]
                elif existing.get(key) != fields[key]:
                    changes[key] = fields[key]
            if not any(key != "verified" for key in changes):
                db.rollback()
                return False
            proposal.update(kind="change", targetId=record_id, fields=changes)
        else:
            proposal.update(kind="new", targetId="", fields=fields)
        for (raw,) in db.execute("SELECT data FROM records WHERE coll='proposals'"):
            pending = json.loads(raw)
            previous_fields = pending.get("fields")
            comparable = lambda value: {key: item for key, item in value.items() if key != "verified"} if isinstance(value, dict) else {}
            if (pending.get("status") == "pending" and pending.get("institution") == institution
                    and pending.get("kind") == proposal["kind"] and pending.get("targetId") == proposal["targetId"]
                    and comparable(previous_fields) == comparable(proposal["fields"])):
                db.rollback()
                return False
        stamp = _stamp()
        proposal.update(createdAt=stamp, createdBy="scheduled-research", updatedAt=stamp, updatedBy="scheduled-research")
        db.execute("INSERT INTO records (coll,id,version,data) VALUES ('proposals',?,1,?)",
                   (uuid.uuid4().hex, json.dumps(proposal, ensure_ascii=False)))
        db.commit()
        return True
    except Exception:
        db.rollback()
        raise


def discover():
    links = set()
    errors = []
    for query in QUERIES:
        page = 1
        seen = set()
        while True:
            try:
                params = urllib.parse.urlencode({"q": query, "format": "json", "pageno": page})
                with urllib.request.urlopen(f"{SEARCH_URL}?{params}", timeout=30) as response:
                    result = json.load(response)
                if not isinstance(result, dict) or not isinstance(result.get("results"), list):
                    raise ValueError("Search returned an invalid results list.")
                if page == 1 and result.get("unresponsive_engines"):
                    errors.append(f"Some search engines were unavailable: {result['unresponsive_engines']}")
                found = {item["url"] for item in result["results"]
                         if isinstance(item, dict) and isinstance(item.get("url"), str) and official(item["url"])}
                new = found - seen
                if not new:
                    if page > 1 and not result["results"] and result.get("unresponsive_engines"):
                        errors.append(f"Search engines unavailable on page {page}: {result['unresponsive_engines']}")
                    break
                links.update(new)
                seen.update(new)
                page += 1
                time.sleep(2)
            except (OSError, ValueError, json.JSONDecodeError) as error:
                errors.append(f"Search failed on page {page}: {error}")
                break
    return links, errors


def load_seeds(db):
    seed_data = json.loads((Path(__file__).resolve().parents[2] / "data" / "seed.json").read_text(encoding="utf-8"))
    records = seed_data.get("developments", []) + [
        json.loads(row[0]) for row in db.execute("SELECT data FROM records WHERE coll='developments'")
    ]
    return {
        source["url"] for record in records for source in record.get("sources", [])
        if isinstance(source, dict) and isinstance(source.get("url"), str) and official(source["url"])
    }


def analyze(db, text, url, crawl_run_id):
    run_id = db.execute(
        "INSERT INTO agent_runs (agent, started_at, status, mode, crawl_run_id) VALUES ('tracker', ?, 'running', 'research', ?)",
        (_stamp(), crawl_run_id),
    ).lastrowid
    db.commit()
    try:
        result = extract(text, url, "")
        usage = result.get("usage") or {}
        def count(value):
            return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 9007199254740991 else None
        db.execute(
            "UPDATE agent_runs SET status='completed', finished_at=?, model=?, input_tokens=?, output_tokens=? WHERE id=?",
            (_stamp(), usage.get("model") if isinstance(usage.get("model"), str) else None,
             count(usage.get("inputTokens")), count(usage.get("outputTokens")), run_id),
        )
        db.commit()
        return result
    except Exception:
        db.execute("UPDATE agent_runs SET status='failed', finished_at=? WHERE id=?", (_stamp(), run_id))
        db.commit()
        raise


def crawl(database, run_id):
    db = sqlite3.connect(database, timeout=30)
    pending = deque()
    visited = set()
    robots_by_host = {}
    last_request = {}
    host_delays = {}
    errors = deque(maxlen=20)
    checked = queued = 0

    def report():
        db.execute("UPDATE crawl_runs SET pages=?, queued=?, errors=? WHERE id=?",
                   (checked, queued, json.dumps(list(errors)), run_id))
        db.commit()

    def get(host, path, limit):
        delay = host_delays.get(host, 1) - (time.monotonic() - last_request.get(host, 0))
        if delay > 0:
            time.sleep(delay)
        try:
            return read_public(host, path, limit, USER_AGENT)
        finally:
            last_request[host] = time.monotonic()

    def record_check(url, status):
        db.execute(
            "INSERT INTO research_runs (url,checked_at,status) VALUES (?,?,?) "
            "ON CONFLICT(url) DO UPDATE SET checked_at=excluded.checked_at,status=excluded.status",
            (url, _stamp(), status),
        )
        db.commit()

    try:
        model = os.environ.get("RADAR_OLLAMA_MODEL", "qwen2.5:7b-instruct")
        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=4) as response:
            tags = json.load(response)
        if not any(item.get("name") == model or item.get("model") == model for item in tags.get("models", [])):
            raise RuntimeError(f"Ollama model {model} is not installed.")
        seeds = load_seeds(db)
        found, search_errors = discover()
        errors.extend(search_errors)
        for url in sorted(seeds | found):
            pending.append((url, 0))
        report()
        extractor = LinkExtractor()
        while pending:
            url, depth = pending.popleft()
            normalized = _url(url)
            if normalized in visited:
                continue
            visited.add(normalized)
            try:
                origin = urlsplit(url)
                host = origin.hostname
                if host not in robots_by_host:
                    status, _, raw = get(host, "/robots.txt", 500000)
                    if status not in (200, 404):
                        raise ValueError(f"robots.txt returned HTTP {status}")
                    robot = urllib.robotparser.RobotFileParser()
                    robot.parse(raw.decode("utf-8", errors="replace").splitlines())
                    robots_by_host[host] = robot
                    rate = robot.request_rate(USER_AGENT)
                    host_delays[host] = max(1, robot.crawl_delay(USER_AGENT) or 0,
                                            rate.seconds / rate.requests if rate and rate.requests else 0)
                if not robots_by_host[host].can_fetch(USER_AGENT, url):
                    raise ValueError("robots.txt disallows this page")
                status, headers, raw = get(host, origin.path or "/", 2000000)
                if status != 200:
                    raise ValueError(f"page returned HTTP {status}")
                if headers.get_content_type() != "text/html":
                    raise ValueError("page is not HTML")
                text = extract_page_text(url, raw, headers.get_content_charset())
                checked += 1
                if len(text) >= 80 and RELEVANT.search(text[:8000]):
                    result = analyze(db, text, url, run_id)
                    for finding in result["findings"]:
                        queued += int(queue_finding(db, finding, text, url))
                if depth == 0:
                    page = HtmlResponse(url=url, body=raw, encoding=headers.get_content_charset() or "utf-8")
                    for link in extractor.extract_links(page):
                        if official(link.url) and urlsplit(link.url).hostname == host and RELEVANT.search(link.url + " " + link.text):
                            pending.append((link.url, 1))
                record_check(url, "completed")
            except Exception as error:
                errors.append(f"{url}: {type(error).__name__}: {error}")
                record_check(url, "failed")
            report()
        status = "partial" if errors else "completed"
        db.execute("UPDATE crawl_runs SET status=?, finished_at=? WHERE id=?", (status, _stamp(), run_id))
        db.commit()
    except Exception as error:
        db.rollback()
        errors.append(f"{type(error).__name__}: {error}")
        db.execute("UPDATE crawl_runs SET status='failed', finished_at=?, errors=? WHERE id=?",
                   (_stamp(), json.dumps(list(errors)), run_id))
        db.commit()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Expected database path and crawl run ID.")
    crawl(sys.argv[1], int(sys.argv[2]))
