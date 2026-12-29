# Ellucian Migration Radar

Market intelligence and opportunity tracking for Academian's Ellucian practice.

The live app is private to its owner: https://claude.ai/artifact/SD4awc7GNvKQsM6UujAueY

| Read this | For |
|---|---|
| [docs/CAPABILITIES.md](docs/CAPABILITIES.md) | What works, what was tested, what is missing, and decisions that need approval |
| [docs/REFRESH-WORKFLOW.md](docs/REFRESH-WORKFLOW.md) | The proposed weekly research process |
| [docs/ARCHITECTURE-AWS.md](docs/ARCHITECTURE-AWS.md) | Retired AWS architecture and its limitations |

## Run it locally

Install Node.js 20.19+ or 22.12+ (or a newer supported major), Python 3.10 or later, and Ollama. Install dependencies and, if using AI-powered research and intake, make sure Ollama has a model available:

```
python -m pip install -r backend\requirements.txt
npm --prefix frontend install
ollama pull qwen2.5:7b-instruct
```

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

The five local LangGraph workflows are in `backend/agents/`. Each page's agent reads saved data when the page loads and when its data refreshes. The market tracker fetches a linked source only on request, and intake analyzes text only when submitted. Page refreshes do not access the web or invoke Ollama. The existing deterministic model builds the detailed dashboard, weekly review and brief from the saved records. The tracker checks `robots.txt` and does not follow redirects; unsupported or unavailable pages must be reviewed manually. Online findings go to the review queue, not directly to the tracker. Nothing is scheduled, and the dashboard reflects reviewed data rather than unreviewed web findings. The last source check is shown on the dashboard.

Ollama receives source text locally at `127.0.0.1:11434`; it is not sent to a cloud model. Set `RADAR_OLLAMA_MODEL` to use another installed model. CPU-only inference can take several minutes. Only the first 8,000 characters are analyzed, so review the full source for omitted details. Use `RADAR_DB` to change the database path and `RADAR_PYTHON` to select the Python executable.

**Governance** displays the local Ollama service and model, measured token usage, and the five agents' current and last-run states. Monitoring covers this app only and begins when this version runs; failed or unmetered runs may not have token counts. Total cost is unavailable: Ollama does not provide the app with local compute or energy costs, and no billing integration is configured. Agent telemetry is stored in SQLite and is not included in the app's record-only JSON backup.

The local servers have no sign-in and are intended only for development on the same machine, not shared or production deployment. The old AWS template is retired and is not compatible with this architecture. A replacement production deployment has not been designed.

Weekly review provides shortcuts for the previous three weeks, the current week and the next week. It also retains previous/next navigation for other weeks.

## Layout

| Path | Contents |
|---|---|
| `frontend/` | React/Vite frontend and existing screen logic. The screen rendering is retained as legacy JavaScript during the React migration. |
| `backend/` | FastAPI API, SQLite storage and LangGraph agents. |
| `app/`, `api/`, `infra/` | Retired legacy implementation and AWS starter, retained for reference and existing rule tests. Do not deploy them as the new application. |
| `data/` | Starting records and the script that builds them |
| `tests/`, `backend/tests/` | Automated tests; the old Node local server is retained for reference only. |

## Rules the code enforces

- Evidence classification and opportunity stage are separate fields on separate records. Changing one never changes the other.
- A confirmed development needs a source link that starts with `https://`.
- Values, probabilities and bookings stay blank until a person enters them. A booking can only be recorded once the stage is Won.
- AI output goes to a review queue. It cannot write owners, values, notes or any other opportunity field.
- Records are archived, not deleted.
