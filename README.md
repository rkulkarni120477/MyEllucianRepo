# Ellucian Migration Radar

Market intelligence and opportunity tracking for Academian's Ellucian practice.

The live app is private to its owner: https://claude.ai/artifact/SD4awc7GNvKQsM6UujAueY

| Read this | For |
|---|---|
| [docs/CAPABILITIES.md](docs/CAPABILITIES.md) | What works, what was tested, what is missing, and decisions that need approval |
| [docs/REFRESH-WORKFLOW.md](docs/REFRESH-WORKFLOW.md) | The proposed weekly research process |
| [docs/ARCHITECTURE-AWS.md](docs/ARCHITECTURE-AWS.md) | Retired AWS architecture and its limitations |

## Run it locally

Install Node.js 20.19+ or 22.12+ (or a newer supported major), Python 3.10 or later, and Ollama. Create a Python environment, install dependencies and, if using AI-powered research and intake, make sure Ollama has a model available:

```
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt
npm --prefix frontend install
ollama pull qwen2.5:7b-instruct
```

Configure at least one sign-in method in the **backend terminal** before starting it:

- For the local `admin` account, run `$env:RADAR_ADMIN_PASSWORD_HASH = python -m backend.auth` and enter the requested password at both hidden prompts. Only its salted hash is kept in the environment. The requested shared development password is weak and should be replaced before any shared use; do not commit it or the hash.
- For Microsoft Entra ID, register a **single-tenant web application** and add `http://localhost:3500/api/auth/callback` as its web redirect URI. In the backend terminal, set `$env:RADAR_ENTRA_TENANT_ID` and `$env:RADAR_ENTRA_CLIENT_ID` to the directory and application IDs. Set the client secret without placing it in shell history using `$env:RADAR_ENTRA_CLIENT_SECRET = [System.Net.NetworkCredential]::new('', (Read-Host 'Entra client secret' -AsSecureString)).Password`. Open the app as `http://localhost:3500` so the redirect URI matches. No Microsoft Graph permissions are required for sign-in.

All authenticated accounts in the configured Entra tenant, including eligible guest accounts, receive administrator access. The local `admin` account also has administrator access. Sessions expire after eight hours, are revoked on sign-out, and are lost on backend restart. Restart the backend after changing configuration; these environment variables must be set again in a new terminal. Do not send secrets in chat or commit them. For production, use stronger credentials, secure secret storage, HTTPS and a separately designed deployment.

For internet discovery, start Docker Desktop and create the local SearXNG instance. In PowerShell, generate its private secret once (do not overwrite an existing file), then start the container:

```
if (-not (Test-Path backend\search\.env)) { python -c "import secrets; from pathlib import Path; Path(r'backend\search\.env').write_text('SEARXNG_SECRET=' + secrets.token_hex(32) + '\n', encoding='utf-8')" }
docker compose --project-name ellucian-search -f backend\search\compose.yml up -d
```

SearXNG listens only on `127.0.0.1:8888`. Fixed public research queries are sent to its configured search engines; saved records are not sent as search queries.

Start the backend and frontend in separate terminals:

```
npm run dev:backend
npm run dev
```

Open http://127.0.0.1:3500. The React frontend proxies API requests to FastAPI on `127.0.0.1:8500`. The local database is `.ellucian_radar.sqlite` in the project directory; it starts empty. Existing SQLite records remain compatible. In **Guide and data**, restore `data/seed.json` for the researched starting records, or select **Import previous browser data** to import missing records stored at the current browser address. Browser data stored on another port is not available at this address; export it from the old address and restore the backup instead. Neither operation overwrites existing records. Back up the database through the app before moving it.

If port 8500 is in use, set `PORT` for the backend and set `RADAR_API_PORT` to the same value when starting the frontend. To choose another frontend port, run `npm --prefix frontend run dev -- --port 3501` and open that address.

If upgrading from `.radar.sqlite`, stop the application and all other processes using the database first. Rename `.radar.sqlite` to `.ellucian_radar.sqlite`, and rename any remaining `.radar.sqlite-wal` and `.radar.sqlite-shm` files to use the new prefix too. Do not overwrite an existing database. The server refuses to create a new default database while only the old one exists. A custom `RADAR_DB` path is unchanged.

The market tracker also offers two clearly labeled fictional examples. Selecting one opens a populated form; it is not saved until you select Save.

```
npm test       # JavaScript rules, FastAPI/SQLite and LangGraph workflows
npm run build  # production frontend build
```

The five local LangGraph workflows and the Scrapy-based discovery crawler are in `backend/agents/`. Every two hours while the backend runs, the crawler searches through local SearXNG, checks linked public sources, and follows relevant links one level within each source's host. Each fetched page is processed by Crawl4AI's HTML extraction strategy before the research agent analyzes it. The existing public-HTTPS transport fetches the page; Crawl4AI does not run a browser or execute JavaScript, so JavaScript-only pages remain unsupported. There is no fixed page-count limit; only public HTTPS HTML pages are fetched, with per-host delays, `robots.txt` checks and size limits. URLs with query strings and redirects are not followed. The market tracker also offers **Run research now** and shows progress and errors. Ollama and SearXNG must be available; failed or partially completed runs are reported. Findings are saved as proposals in **AI intake and review**, never directly to the tracker. Stopping the backend stops scheduled runs; missed runs are not replayed.

Each page's agent reads saved data when the page loads and when its data refreshes; page refreshes do not themselves access the web or invoke Ollama. Intake analyzes pasted text only when submitted. The existing deterministic model builds the detailed dashboard, weekly review and brief from reviewed records. Unsupported or unavailable pages must be reviewed manually. The last source check is shown on the dashboard.

Ollama receives source text locally at `127.0.0.1:11434`; it is not sent to a cloud model. Set `RADAR_OLLAMA_MODEL` to use another installed model. CPU-only inference can take several minutes. Only the first 8,000 characters are analyzed, so review the full source for omitted details. Use `RADAR_DB` to change the database path and `RADAR_PYTHON` to select the Python executable.

**Governance** displays the local Ollama service and model, measured token usage, and the five agents' current and last-run states. Monitoring covers this app only and begins when this version runs; failed or unmetered runs may not have token counts. Total cost is unavailable: Ollama does not provide the app with local compute or energy costs, and no billing integration is configured. Agent telemetry is stored in SQLite and is not included in the app's record-only JSON backup.

The local servers are intended only for development on the same machine, not shared or production deployment. Authentication does not protect the SQLite file from other users or processes with access to it. The old AWS template is retired and is not compatible with this architecture. A replacement production deployment has not been designed.

Weekly review provides shortcuts for the previous three weeks, the current week and the next week. It also retains previous/next navigation for other weeks.

## Layout

| Path | Contents |
|---|---|
| `frontend/` | React/Vite frontend and existing screen logic. The screen rendering is retained as legacy JavaScript during the React migration. |
| `backend/` | FastAPI API, SQLite storage and LangGraph agents. |
| `Legacy/` | Retired UI, Node API and local server, retained for reference and existing rule tests. |
| `infra/` | Retired AWS starter; it does not deploy the current application. |
| `data/` | Starting records and the script that builds them |
| `tests/`, `backend/tests/` | Automated tests, including tests for the retired implementation. |

## Rules the code enforces

- Evidence classification and opportunity stage are separate fields on separate records. Changing one never changes the other.
- A confirmed development needs a source link that starts with `https://`.
- Values, probabilities and bookings stay blank until a person enters them. A booking can only be recorded once the stage is Won.
- AI output goes to a review queue. It cannot write owners, values, notes or any other opportunity field.
- Records are archived, not deleted.
