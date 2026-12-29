from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sqlite3
import sys
import threading
import urllib.error
import urllib.request
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import unquote

import jwt
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse

from backend.auth import Auth, FLOW_COOKIE, FLOW_SECONDS, SESSION_COOKIE, SESSION_SECONDS

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
BACKEND_ROOT = Path(__file__).resolve().parent
COLLECTIONS = ("developments", "opportunities", "proposals", "reviews", "briefs")
AGENT_NAMES = ("dashboard", "tracker", "weekly", "brief", "intake")
AGENT_ENDPOINTS = (*AGENT_NAMES, "sources")
RANK = {"viewer": 1, "contributor": 2, "administrator": 3}
ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,99}$", re.IGNORECASE)
LOCAL_HOST_PATTERN = re.compile(r"^(127\.0\.0\.1|localhost)(:\d+)?$", re.IGNORECASE)
COUNTRIES = ("United States", "Canada", "Not country-specific")
EVIDENCE = ("Confirmed development", "Potential lead", "Unverified information")
OPP_STAGES = (
    "Identified",
    "Qualification in progress",
    "Qualified opportunity",
    "Relationship development",
    "Proposal or RFP stage",
    "Won",
    "Lost",
    "On hold",
)
CURRENCIES = ("USD", "CAD")
DEV_LABELS = {
    "institution": "Institution", "country": "Country", "region": "State or province",
    "type": "Institution type", "product": "Ellucian product", "areas": "Functional area",
    "category": "Development category", "evidence": "Evidence classification",
    "currentEnv": "Current technology environment", "targetEnv": "Target SaaS environment",
    "stage": "Migration and implementation stage", "announced": "Announcement date",
    "timeline": "Implementation and go-live timeline", "partner": "Implementation partner",
    "sources": "Sources", "milestones": "Milestones and deadlines", "verified": "Last verified",
    "summary": "Evidence summary", "serviceFit": "Possible Academian services",
    "notes": "Internal notes", "archived": "Archived",
}
OPP_LABELS = {
    "title": "Opportunity", "devId": "Linked development", "institution": "Institution",
    "country": "Country", "product": "Ellucian product", "services": "Academian service offerings",
    "requirements": "Implementation requirements", "staffing": "Staffing requirements",
    "owner": "Opportunity owner", "relOwner": "Relationship owner", "stakeholders": "Key stakeholders",
    "stage": "Lifecycle stage", "value": "Estimated value", "currency": "Currency",
    "probability": "Probability of conversion (%)", "booking": "Confirmed booking value",
    "nextAction": "Next action", "followUp": "Follow-up date", "notes": "Qualification notes",
    "leadership": "Needs leadership attention", "archived": "Archived",
}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(stamp: datetime) -> str:
    return stamp.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def resolve_database_path(
    project_root: Path,
    env: dict[str, str] | None = None,
    exists: Callable[[Path], bool] | None = None,
) -> Path:
    environment = os.environ if env is None else env
    override = environment.get("RADAR_DB")
    if override:
        return Path(override).expanduser().resolve()
    path = project_root / ".ellucian_radar.sqlite"
    legacy = project_root / ".radar.sqlite"
    path_exists = exists or (lambda candidate: candidate.exists())
    if not path_exists(path) and path_exists(legacy):
        raise RuntimeError(
            "Existing .radar.sqlite found. Stop all database users and rename it and any "
            "-wal/-shm files to .ellucian_radar.sqlite before starting; see README."
        )
    return path


class SQLiteStore:
    def __init__(self, path: Path):
        self.path = path
        self.connection: sqlite3.Connection | None = None
        self.lock = threading.RLock()

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=30, check_same_thread=False)
        db.row_factory = sqlite3.Row
        with self.lock:
            try:
                db.execute("PRAGMA journal_mode=WAL")
                db.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS records (
                      coll TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL,
                      PRIMARY KEY (coll, id)
                    );
                    CREATE TABLE IF NOT EXISTS research_runs (
                      url TEXT PRIMARY KEY, checked_at TEXT NOT NULL, status TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS agent_runs (
                      id INTEGER PRIMARY KEY, agent TEXT NOT NULL, started_at TEXT NOT NULL,
                      finished_at TEXT, status TEXT NOT NULL, model TEXT,
                      input_tokens INTEGER, output_tokens INTEGER,
                      mode TEXT NOT NULL DEFAULT 'request'
                    );
                    CREATE TABLE IF NOT EXISTS crawl_runs (
                      id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT,
                      status TEXT NOT NULL, pages INTEGER NOT NULL DEFAULT 0,
                      queued INTEGER NOT NULL DEFAULT 0, errors TEXT NOT NULL DEFAULT '[]'
                    );
                    CREATE UNIQUE INDEX IF NOT EXISTS one_running_crawl ON crawl_runs(status)
                      WHERE status = 'running';
                    """
                )
                columns = {row["name"] for row in db.execute("PRAGMA table_info(agent_runs)")}
                if "mode" not in columns:
                    db.execute("ALTER TABLE agent_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'request'")
                if "crawl_run_id" not in columns:
                    db.execute("ALTER TABLE agent_runs ADD COLUMN crawl_run_id INTEGER")
                db.execute(
                    "UPDATE agent_runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'",
                    (_iso(_now()),),
                )
                db.execute(
                    "UPDATE crawl_runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'",
                    (_iso(_now()),),
                )
                db.commit()
            except Exception:
                db.close()
                raise
        self.connection = db

    def close(self) -> None:
        with self.lock:
            if self.connection is not None:
                self.connection.close()
                self.connection = None

    def _db(self) -> sqlite3.Connection:
        if self.connection is None:
            raise RuntimeError("Database is not initialized.")
        return self.connection

    def list(self, coll: str) -> list[dict[str, Any]]:
        with self.lock:
            return [
                {**json.loads(row["data"]), "id": row["id"], "version": row["version"]}
                for row in self._db().execute(
                    "SELECT id, version, data FROM records WHERE coll = ?", (coll,)
                )
            ]

    def get(self, coll: str, record_id: str) -> dict[str, Any] | None:
        with self.lock:
            row = self._db().execute(
                "SELECT version, data FROM records WHERE coll = ? AND id = ?", (coll, record_id)
            ).fetchone()
            return {**json.loads(row["data"]), "id": record_id, "version": row["version"]} if row else None

    def put(self, coll: str, record_id: str, record: dict[str, Any], version: int) -> None:
        data = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
        with self.lock:
            db = self._db()
            if version:
                result = db.execute(
                    "UPDATE records SET data = ?, version = version + 1 "
                    "WHERE coll = ? AND id = ? AND version = ?",
                    (data, coll, record_id, version),
                )
            else:
                result = db.execute(
                    "INSERT OR IGNORE INTO records (coll, id, version, data) VALUES (?, ?, 1, ?)",
                    (coll, record_id, data),
                )
            db.commit()
            if not result.rowcount:
                raise ConflictError()

    def insert_missing(self, records: list[dict[str, Any]]) -> tuple[int, int]:
        with self.lock:
            db = self._db()
            try:
                db.execute("BEGIN IMMEDIATE")
                added = 0
                for record in records:
                    cursor = db.execute(
                        "INSERT OR IGNORE INTO records (coll, id, version, data) VALUES (?, ?, 1, ?)",
                        (
                            record["coll"],
                            record["id"],
                            json.dumps(record["body"], ensure_ascii=False, separators=(",", ":")),
                        ),
                    )
                    added += cursor.rowcount
                db.commit()
                return added, len(records) - added
            except Exception:
                db.rollback()
                raise

    def query_all(self, query: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        with self.lock:
            return [dict(row) for row in self._db().execute(query, params)]

    def query_one(self, query: str, params: tuple[Any, ...] = ()) -> dict[str, Any]:
        with self.lock:
            row = self._db().execute(query, params).fetchone()
            return dict(row) if row else {}

    def execute(self, query: str, params: tuple[Any, ...] = ()) -> sqlite3.Cursor:
        with self.lock:
            db = self._db()
            cursor = db.execute(query, params)
            db.commit()
            return cursor


class ConflictError(Exception):
    conflict = True


def clean(value: Any) -> Any:
    if isinstance(value, list):
        return [clean(item) for item in value]
    if isinstance(value, dict):
        return {
            key: clean(item)
            for key, item in value.items()
            if key not in {"__proto__", "constructor", "prototype"}
        }
    return value


def merge(before: dict[str, Any], changes: dict[str, Any]) -> dict[str, Any]:
    result = dict(before)
    for key, value in changes.items():
        result[key] = merge(result[key], value) if isinstance(value, dict) and isinstance(result.get(key), dict) else value
    return result


def _valid_day(value: Any) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?", value):
        return False
    if len(value) == 7:
        return True
    try:
        date.fromisoformat(value)
        return True
    except ValueError:
        return False


def validate_dev(record: dict[str, Any]) -> dict[str, str]:
    errors: dict[str, str] = {}
    institution = record.get("institution")
    if not isinstance(institution, str) or not institution.strip():
        errors["institution"] = "Enter the institution name."
    if record.get("country") not in COUNTRIES:
        errors["country"] = "Choose a country."
    if record.get("evidence") not in EVIDENCE:
        errors["evidence"] = "Choose an evidence classification."
    if record.get("announced") and not _valid_day(record["announced"]):
        errors["announced"] = "Use YYYY-MM-DD or YYYY-MM."
    if record.get("verified") and not _valid_day(record["verified"]):
        errors["verified"] = "Use YYYY-MM-DD."
    sources = record.get("sources") or []
    milestones = record.get("milestones") or []
    if isinstance(sources, list):
        for source in sources:
            url = source.get("url") if isinstance(source, dict) else None
            if not isinstance(url, str) or not re.match(r'^https://[^\s"\'<>]+$', url, re.IGNORECASE):
                errors["sources"] = "Each source needs a link that starts with https://."
        for source in sources:
            published = source.get("published") if isinstance(source, dict) else None
            if published and not _valid_day(published):
                errors["sources"] = "Source dates use YYYY-MM-DD or YYYY-MM."
    elif sources:
        errors["sources"] = "Each source needs a link that starts with https://."
    if isinstance(milestones, list):
        for milestone in milestones:
            if (
                not isinstance(milestone, dict)
                or not _valid_day(milestone.get("date") or "")
                or not milestone.get("label")
            ):
                errors["milestones"] = "Each milestone needs a label and a date (YYYY-MM-DD or YYYY-MM)."
    elif milestones:
        errors["milestones"] = "Each milestone needs a label and a date (YYYY-MM-DD or YYYY-MM)."
    if record.get("evidence") == "Confirmed development" and not sources:
        errors["evidence"] = "A confirmed development needs at least one source link."
    return errors


def validate_opp(record: dict[str, Any]) -> dict[str, str]:
    errors: dict[str, str] = {}
    for field, message in (
        ("title", "Enter a name for the opportunity."),
        ("institution", "Enter the institution."),
    ):
        value = record.get(field)
        if not isinstance(value, str) or not value.strip():
            errors[field] = message
    if record.get("stage") not in OPP_STAGES:
        errors["stage"] = "Choose a lifecycle stage."
    for field in ("value", "booking"):
        value = record.get(field)
        if value is not None and (
            isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0
        ):
            errors[field] = "Enter a number of zero or more, or leave it blank."
    if (record.get("value") is not None or record.get("booking") is not None) and record.get("currency") not in CURRENCIES:
        errors["currency"] = "Choose a currency for the value."
    probability = record.get("probability")
    if probability is not None and (
        isinstance(probability, bool) or not isinstance(probability, (int, float)) or not 0 <= probability <= 100
    ):
        errors["probability"] = "Enter 0 to 100, or leave it blank."
    if record.get("booking") is not None and record.get("stage") != "Won":
        errors["booking"] = "A booking can only be recorded once the stage is Won."
    follow_up = record.get("followUp")
    if follow_up and (not _valid_day(follow_up) or len(follow_up) != 10):
        errors["followUp"] = "Use a full date."
    return errors


def _brief(value: Any) -> str:
    if value is None or value == "":
        return "blank"
    if isinstance(value, list):
        if not value:
            return "blank"
        pieces = []
        for item in value:
            if isinstance(item, dict):
                pieces.append(str(item.get("title") or item.get("label") or item.get("url") or ""))
            else:
                pieces.append(str(item))
        return "; ".join(pieces)
    if value is True:
        return "yes"
    if value is False:
        return "no"
    return str(value)


def _same(left: Any, right: Any) -> bool:
    if left == right:
        return True

    def empty(value: Any) -> bool:
        return value is None or value is False or value == "" or value == []

    return empty(left) and empty(right)


def _history_entry(
    action: str,
    by: str,
    changes: dict[str, Any] | None = None,
    before: dict[str, Any] | None = None,
    note: str = "",
    at: datetime | None = None,
) -> dict[str, dict[str, Any]]:
    stamp = at or _now()
    key = f"{int(stamp.timestamp() * 1000)}-{os.urandom(3).hex()}"
    entry: dict[str, Any] = {"at": _iso(stamp), "by": by or "", "action": action}
    if note:
        entry["note"] = note
    if changes:
        entry["changes"] = {
            key: {
                "from": _brief((before or {}).get(key))[:240],
                "to": _brief(value)[:240],
            }
            for key, value in changes.items()
        }
    return {key: entry}


def _error(status: int, message: str, fields: dict[str, str] | None = None) -> tuple[int, dict[str, Any]]:
    return status, {"error": message, **({"fields": fields} if fields else {})}


async def handle_api(
    method: str, parts: list[str], body: Any, store: SQLiteStore, request: Request
) -> tuple[int, Any]:
    coll = parts[1] if len(parts) > 1 else None
    record_id = parts[2] if len(parts) > 2 else None
    user = request.state.user
    rank = RANK[user["role"]]
    if coll == "me" and method == "GET":
        return 200, {"id": user["id"], "name": user["name"], "canWrite": True, "isAdmin": True}
    if coll == "governance" and len(parts) == 2 and method == "GET":
        return 200, await governance(store)
    if coll == "crawler" and len(parts) == 2:
        if method == "GET":
            latest = store.query_one(
                "SELECT id, started_at, finished_at, status, pages, queued, errors "
                "FROM crawl_runs ORDER BY id DESC LIMIT 1"
            )
            if latest:
                latest["errors"] = json.loads(latest["errors"])
            return 200, {"intervalHours": 2, "lastRun": latest or None}
        if method == "POST":
            if request.app.state.crawl_task and not request.app.state.crawl_task.done():
                return _error(409, "Research is already running.")
            request.app.state.crawl_task = asyncio.create_task(run_crawl(store))
            return 202, {"message": "Research started."}
        return _error(405, "Method not allowed.")
    if coll == "import" and len(parts) == 2 and method == "POST":
        try:
            return 200, import_missing(body, store)
        except ValueError as error:
            return _error(400, str(error))
    if coll == "agents":
        if method != "POST" or len(parts) != 3 or parts[2] not in AGENT_ENDPOINTS:
            return _error(404, "Not found.")
        return await agent_endpoint(parts[2], body, store, request)
    if coll not in COLLECTIONS:
        return _error(404, "Not found.")
    if method == "GET":
        if not record_id:
            return 200, [
                {key: value for key, value in record.items() if key != "version"}
                for record in store.list(coll)
            ]
        record = store.get(coll, record_id)
        if record is None:
            return _error(404, "Not found.")
        return 200, {key: value for key, value in record.items() if key != "version"}
    if method not in ("PUT", "PATCH"):
        return _error(405, "Records are archived, not deleted.")
    if rank < 2:
        return _error(403, "Your role can view records but not change them.")
    if not record_id or not ID_PATTERN.fullmatch(record_id):
        return _error(400, "The record id is not valid.")
    if not isinstance(body, dict):
        return _error(400, "Send one JSON object.")
    incoming = clean(body)
    incoming.pop("id", None)
    incoming.pop("version", None)
    for _ in range(4):
        old = store.get(coll, record_id)
        if method == "PUT" and old and coll not in ("reviews", "briefs"):
            return _error(409, "A record with this id already exists.")
        if method == "PATCH" and not old:
            return _error(404, "Not found.")
        sent_history = incoming.get("history")
        changes = {
            key: value
            for key, value in incoming.items()
            if key not in ("history", "createdAt", "createdBy", "updatedAt", "updatedBy")
        }
        before = {key: value for key, value in (old or {}).items() if key not in ("version", "id")}
        history = (old or {}).get("history") or {}
        if old and not isinstance(history, dict):
            history = {}
        if "archived" in changes and bool(changes["archived"]) != bool(before.get("archived")) and rank < 3:
            return _error(403, "Only an administrator can archive or restore a record.")
        next_record = merge(before, changes) if method == "PATCH" else dict(changes)
        errors = validate_dev(next_record) if coll == "developments" else validate_opp(next_record) if coll == "opportunities" else {}
        if errors:
            return _error(400, "Some fields need attention.", errors)
        stamp = _now()
        next_record.update(
            {
                "createdAt": before.get("createdAt", _iso(stamp)),
                "createdBy": before.get("createdBy", user["id"]),
                "updatedAt": _iso(stamp),
                "updatedBy": user["id"],
            }
        )
        added: dict[str, Any] = {}
        wording: dict[str, str] = {}
        if isinstance(sent_history, dict):
            for key, entry in sent_history.items():
                if not isinstance(entry, dict) or key in history:
                    continue
                if entry.get("changes"):
                    wording = {
                        "action": str(entry.get("action") or "")[:60],
                        "note": str(entry.get("note") or "")[:500],
                    }
                else:
                    added[key] = {**entry, "at": _iso(stamp), "by": user["id"]}
        log = {**history, **added}
        labels = DEV_LABELS if coll == "developments" else OPP_LABELS if coll == "opportunities" else None
        if labels:
            if old:
                differences = {
                    key: next_record.get(key)
                    for key in (*labels.keys(), "archived")
                    if not _same(before.get(key), next_record.get(key))
                }
            else:
                differences = None
            if not old and not any(item.get("action") == "created" for item in added.values()):
                log.update(_history_entry("created", user["id"], at=stamp))
            if differences:
                log.update(
                    _history_entry(
                        wording.get("action") or "updated",
                        user["id"],
                        differences,
                        before,
                        wording.get("note") or "",
                        stamp,
                    )
                )
        if log:
            next_record["history"] = log
        try:
            store.put(coll, record_id, next_record, (old or {}).get("version", 0))
            return (200 if old else 201), {"id": record_id, **next_record}
        except ConflictError:
            if method == "PUT":
                return _error(409, "Someone else saved this record. Reload and try again.")
    return _error(409, "Someone else is saving this record. Try again.")


def import_missing(input_data: Any, store: SQLiteStore) -> dict[str, int]:
    if not isinstance(input_data, dict):
        raise ValueError("Invalid backup.")
    records: list[dict[str, Any]] = []
    for coll in COLLECTIONS:
        collection = input_data.get(coll)
        if collection is None:
            continue
        if not isinstance(collection, list):
            raise ValueError(f"Invalid {coll} collection.")
        for record in collection:
            if (
                not isinstance(record, dict)
                or not isinstance(record.get("id"), str)
                or not ID_PATTERN.fullmatch(record.get("id", ""))
            ):
                raise ValueError(f"Invalid record in {coll}.")
            sanitized = clean(record)
            record_id = sanitized.pop("id")
            sanitized.pop("version", None)
            errors = validate_dev(sanitized) if coll == "developments" else validate_opp(sanitized) if coll == "opportunities" else {}
            if errors:
                raise ValueError(f"Invalid {coll} record {record_id}: {' '.join(errors.values())}")
            records.append({"coll": coll, "id": record_id, "body": sanitized})
    added, skipped = store.insert_missing(records)
    return {"added": added, "skipped": skipped}


async def _json_url(path: str) -> dict[str, Any]:
    def fetch() -> dict[str, Any]:
        with urllib.request.urlopen(f"http://127.0.0.1:11434{path}", timeout=4) as response:
            if response.status < 200 or response.status >= 300:
                raise RuntimeError(f"Ollama returned HTTP {response.status}.")
            return json.load(response)

    try:
        return await asyncio.to_thread(fetch)
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"Ollama returned HTTP {error.code}.") from error


async def governance(store: SQLiteStore) -> dict[str, Any]:
    configured_model = os.environ.get("RADAR_OLLAMA_MODEL") or "qwen2.5:7b-instruct"
    try:
        tags = await _json_url("/api/tags")
        runtime_version = None
        try:
            runtime_version = (await _json_url("/api/version")).get("version")
        except Exception as error:
            logger.error("Ollama version unavailable: %s", error)
        installed = next(
            (
                model for model in tags.get("models", [])
                if model.get("name") == configured_model or model.get("model") == configured_model
            ),
            None,
        )
        service = {
            "name": "Ollama", "available": True, "model": configured_model,
            "installed": installed is not None, "digest": installed.get("digest") if installed else None,
            "runtimeVersion": runtime_version or None,
        }
    except Exception as error:
        service = {
            "name": "Ollama", "available": False, "model": configured_model,
            "installed": False, "digest": None, "runtimeVersion": None, "error": str(error),
        }
    latest = store.query_all(
        "SELECT r.agent, r.status, r.started_at, r.finished_at, r.mode FROM agent_runs r "
        "JOIN (SELECT agent, MAX(id) AS id FROM agent_runs GROUP BY agent) l ON r.id = l.id"
    )
    agents = [
        {"name": name, "running": _agent_running(name), "lastRun": next((row for row in latest if row["agent"] == name), None)}
        for name in AGENT_NAMES
    ]
    usage = store.query_one(
        "SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS inputTokens, "
        "COALESCE(SUM(output_tokens), 0) AS outputTokens, MIN(started_at) AS since "
        "FROM agent_runs WHERE input_tokens IS NOT NULL AND output_tokens IS NOT NULL"
    )
    unmetered = store.query_one(
        "SELECT COUNT(*) AS n FROM agent_runs WHERE agent IN ('tracker', 'intake') "
        "AND mode != 'view' AND status != 'running' AND (input_tokens IS NULL OR output_tokens IS NULL)"
    ).get("n", 0)
    models = store.query_all(
        "SELECT model, COUNT(*) AS calls, SUM(input_tokens) AS inputTokens, "
        "SUM(output_tokens) AS outputTokens FROM agent_runs WHERE model IS NOT NULL "
        "AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL GROUP BY model"
    )
    return {"service": service, "agents": agents, "usage": {**usage, "unmeteredRuns": unmetered, "models": models}}


_running = dict.fromkeys(AGENT_NAMES, 0)
_running_lock = threading.Lock()


def _agent_running(name: str) -> int:
    with _running_lock:
        return _running[name]


def _record_run(name: str, body: Any, status: str, store: SQLiteStore) -> None:
    if not isinstance(body, dict):
        return
    url = body.get("url")
    if name == "tracker" and isinstance(url, str) and len(url) <= 2048:
        now = _iso(_now())
        # This has the same insert-or-update semantics as the original local server.
        store.execute(
            "INSERT INTO research_runs (url, checked_at, status) VALUES (?, ?, ?) "
            "ON CONFLICT(url) DO UPDATE SET checked_at = excluded.checked_at, status = excluded.status",
            (url, now, status),
        )


async def run_agent(name: str, body: Any, request: Request, store: SQLiteStore) -> dict[str, Any]:
    python = os.environ.get("RADAR_PYTHON") or sys.executable
    process = await asyncio.create_subprocess_exec(
        python,
        "-m",
        "agents.run",
        str(store.path),
        name,
        cwd=BACKEND_ROOT,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    communicate = asyncio.create_task(process.communicate(json.dumps(body, ensure_ascii=False).encode("utf-8")))
    disconnect = asyncio.create_task(_wait_for_disconnect(request))
    try:
        done, _ = await asyncio.wait(
            (communicate, disconnect), timeout=1200, return_when=asyncio.FIRST_COMPLETED
        )
        if not done:
            process.kill()
            await process.wait()
            communicate.cancel()
            raise RuntimeError("Agent timed out.")
        if disconnect in done and disconnect.result():
            process.kill()
            await process.wait()
            communicate.cancel()
            raise ConnectionError("Client disconnected.")
        disconnect.cancel()
        stdout, stderr = await communicate
        if process.returncode != 0:
            raise RuntimeError(stderr.decode("utf-8", errors="replace").strip() or f"Agent exited with code {process.returncode}.")
        try:
            return json.loads(stdout.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise RuntimeError("Agent returned invalid JSON.") from error
    finally:
        if not disconnect.done():
            disconnect.cancel()
        if process.returncode is None:
            process.kill()
            await process.wait()


async def _wait_for_disconnect(request: Request) -> bool:
    while not await request.is_disconnected():
        await asyncio.sleep(0.2)
    return True


async def agent_endpoint(
    name: str, body: Any, store: SQLiteStore, request: Request
) -> tuple[int, Any]:
    if body is None:
        raise TypeError("Cannot read properties of null (reading 'mode')")
    tracked = name in AGENT_NAMES
    body_mode = body.get("mode") if isinstance(body, dict) else None
    mode = "view" if body_mode == "view" or name not in ("tracker", "intake") else "research" if name == "tracker" else "extraction"
    run_id = None
    if tracked:
        now = _iso(_now())
        cursor = store.execute(
            "INSERT INTO agent_runs (agent, started_at, status, mode) VALUES (?, ?, 'running', ?)",
            (name, now, mode),
        )
        run_id = cursor.lastrowid
        with _running_lock:
            _running[name] += 1
    def finish(status: str, usage: dict[str, Any] | None = None) -> None:
        if not tracked:
            return
        usage = usage or {}

        def count(value: Any) -> int | None:
            return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 9007199254740991 else None

        store.execute(
            "UPDATE agent_runs SET finished_at = ?, status = ?, model = ?, input_tokens = ?, "
            "output_tokens = ? WHERE id = ?",
            (
                _iso(_now()), status, usage.get("model") if isinstance(usage.get("model"), str) else None,
                count(usage.get("inputTokens")), count(usage.get("outputTokens")), run_id,
            ),
        )

    try:
        try:
            result = await run_agent(name, body, request, store)
            finish("completed", result.get("usage") if isinstance(result, dict) else None)
            _record_run(name, body, "completed", store)
            return 200, result
        except ConnectionError:
            finish("interrupted")
            raise
        except Exception as error:
            finish("failed")
            _record_run(name, body, "failed", store)
            logger.exception("Local agent failed")
            return _error(503, str(error))
    finally:
        if tracked:
            with _running_lock:
                _running[name] -= 1


def _parse_constant(value: str) -> None:
    raise json.JSONDecodeError("Invalid JSON constant", value, 0)


async def _read_body(request: Request, limit: int = 200_000) -> Any:
    chunks = bytearray()
    async for chunk in request.stream():
        chunks.extend(chunk)
        if len(chunks) > limit:
            raise ValueError("Request is too large.")
    return json.loads(chunks.decode("utf-8"), parse_constant=_parse_constant) if chunks else {}


async def run_crawl(store: SQLiteStore) -> None:
    try:
        run_id = store.execute(
            "INSERT INTO crawl_runs (started_at, status) VALUES (?, 'running')", (_iso(_now()),)
        ).lastrowid
    except sqlite3.IntegrityError:
        logger.warning("Scheduled research skipped: another crawl is already running")
        return
    process = None
    try:
        process = await asyncio.create_subprocess_exec(
            os.environ.get("RADAR_PYTHON") or sys.executable, "-m", "agents.crawler",
            str(store.path), str(run_id), cwd=BACKEND_ROOT,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
        )
        _, stderr = await process.communicate()
        if process.returncode:
            message = stderr.decode("utf-8", errors="replace").strip()[-2000:] or f"Crawler exited with code {process.returncode}."
            logger.error("Crawler failed: %s", message)
            store.execute(
                "UPDATE crawl_runs SET status='failed', finished_at=?, errors=? WHERE id=? AND status='running'",
                (_iso(_now()), json.dumps([message]), run_id),
            )
    except asyncio.CancelledError:
        if process and process.returncode is None:
            process.kill()
            await process.wait()
        store.execute(
            "UPDATE crawl_runs SET status='interrupted', finished_at=? WHERE id=? AND status='running'",
            (_iso(_now()), run_id),
        )
        raise
    except Exception as error:
        logger.exception("Could not start crawler")
        store.execute(
            "UPDATE crawl_runs SET status='failed', finished_at=?, errors=? WHERE id=? AND status='running'",
            (_iso(_now()), json.dumps([str(error)]), run_id),
        )
    finally:
        store.execute(
            "UPDATE agent_runs SET status='interrupted', finished_at=? WHERE crawl_run_id=? AND status='running'",
            (_iso(_now()), run_id),
        )


async def schedule_crawls(application: FastAPI) -> None:
    while True:
        await asyncio.sleep(2 * 60 * 60)
        task = application.state.crawl_task
        if task is None or task.done():
            application.state.crawl_task = asyncio.create_task(run_crawl(application.state.store))


def create_app(database_path: Path | str | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI):
        path = Path(database_path).expanduser().resolve() if database_path is not None else resolve_database_path(PROJECT_ROOT)
        store = SQLiteStore(path)
        store.initialize()
        application.state.store = store
        application.state.auth = Auth()
        application.state.crawl_task = None
        scheduler = asyncio.create_task(schedule_crawls(application))
        try:
            yield
        finally:
            scheduler.cancel()
            await asyncio.gather(scheduler, return_exceptions=True)
            if application.state.crawl_task and not application.state.crawl_task.done():
                application.state.crawl_task.cancel()
                await asyncio.gather(application.state.crawl_task, return_exceptions=True)
            store.close()

    application = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @application.middleware("http")
    async def local_only(request: Request, call_next):
        host = request.headers.get("host", "")
        if not LOCAL_HOST_PATTERN.fullmatch(host):
            return JSONResponse({"error": "Local access only."}, status_code=403)
        origin = request.headers.get("origin")
        if origin and origin != f"http://{host}":
            return JSONResponse({"error": "Cross-origin access is not allowed."}, status_code=403)
        if request.method not in ("GET", "HEAD", "OPTIONS") and origin != f"http://{host}":
            return JSONResponse({"error": "A same-origin request is required."}, status_code=403)
        try:
            return await call_next(request)
        except FileNotFoundError:
            return JSONResponse({"error": "Not found."}, status_code=404)
        except (json.JSONDecodeError, UnicodeDecodeError) as error:
            return JSONResponse({"error": str(error)}, status_code=400)
        except ValueError as error:
            if str(error) == "Request is too large.":
                return JSONResponse({"error": str(error)}, status_code=400)
            logger.exception("Local server error")
            return JSONResponse({"error": "Local server error."}, status_code=500)
        except Exception:
            logger.exception("Local server error")
            return JSONResponse({"error": "Local server error."}, status_code=500)

    @application.get("/api/auth/config")
    async def auth_config(request: Request):
        auth = request.app.state.auth
        return JSONResponse({"sso": auth.sso_enabled, "manual": bool(auth.password)}, headers={"cache-control": "no-store"})

    @application.post("/api/auth/login")
    async def auth_login(request: Request):
        body = await _read_body(request, 4096)
        if not isinstance(body, dict):
            return JSONResponse({"error": "Invalid sign-in request."}, status_code=400)
        auth = request.app.state.auth
        try:
            user = await asyncio.to_thread(auth.manual_login, body.get("username"), body.get("password"))
        except PermissionError as error:
            return JSONResponse({"error": str(error)}, status_code=429)
        if not user:
            return JSONResponse({"error": "Invalid username or password."}, status_code=401)
        response = JSONResponse({"ok": True}, headers={"cache-control": "no-store"})
        response.set_cookie(SESSION_COOKIE, auth.create_session(user), max_age=SESSION_SECONDS,
                            httponly=True, samesite="strict", path="/")
        return response

    @application.post("/api/auth/logout")
    async def auth_logout(request: Request):
        request.app.state.auth.logout(request.cookies.get(SESSION_COOKIE))
        response = JSONResponse({"ok": True}, headers={"cache-control": "no-store"})
        response.delete_cookie(SESSION_COOKIE, path="/", httponly=True, samesite="strict")
        return response

    @application.get("/api/auth/sso")
    async def auth_sso(request: Request):
        auth = request.app.state.auth
        if not auth.sso_enabled:
            return JSONResponse({"error": "Microsoft Entra sign-in is not configured."}, status_code=503)
        uri = f"http://{request.headers['host']}/api/auth/callback"
        token, location = await asyncio.to_thread(auth.begin_sso, uri)
        response = RedirectResponse(location, status_code=303, headers={"cache-control": "no-store"})
        response.set_cookie(FLOW_COOKIE, token, max_age=FLOW_SECONDS, httponly=True, samesite="lax", path="/api/auth")
        return response

    @application.get("/api/auth/callback")
    async def auth_callback(request: Request):
        auth = request.app.state.auth
        try:
            user = await asyncio.to_thread(auth.finish_sso, request.cookies.get(FLOW_COOKIE), dict(request.query_params))
        except (ValueError, jwt.PyJWTError):
            logger.warning("Microsoft Entra sign-in failed.", exc_info=True)
            response = RedirectResponse("/?signin=failed", status_code=303)
        else:
            response = RedirectResponse("/", status_code=303)
            response.set_cookie(SESSION_COOKIE, auth.create_session(user), max_age=SESSION_SECONDS,
                                httponly=True, samesite="strict", path="/")
        response.delete_cookie(FLOW_COOKIE, path="/api/auth", httponly=True, samesite="lax")
        response.headers["cache-control"] = "no-store"
        return response

    @application.api_route("/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"])
    async def dispatch(request: Request, path: str):
        if path == "api" or path.startswith("api/"):
            request.state.user = request.app.state.auth.user(request.cookies.get(SESSION_COOKIE))
            if not request.state.user:
                return JSONResponse({"error": "Sign-in required."}, status_code=401, headers={"cache-control": "no-store"})
            parts = [unquote(part) for part in path.split("/") if part]
            if len(parts) > 3:
                return JSONResponse({"error": "Not found."}, status_code=404, headers={"cache-control": "no-store"})
            method = request.method
            body = None
            if method in ("PUT", "PATCH") or (len(parts) > 1 and parts[1] in ("import", "agents") and method == "POST"):
                limit = 5_000_000 if len(parts) > 1 and parts[1] == "import" else 200_000
                body = await _read_body(request, limit)
            store = request.app.state.store
            status, result = await handle_api(method, parts, body, store, request)
            return JSONResponse(result, status_code=status, headers={"cache-control": "no-store"})

        return JSONResponse({"error": "Not found."}, status_code=404, headers={"cache-control": "no-store"})

    return application


app = create_app()
