# Capabilities, limitations and open decisions

As of 28 December 2026.

The test and deployment statements below describe the previous architecture. The AWS starter is retired and does not deploy the React/FastAPI/SQLite application; see [ARCHITECTURE-AWS.md](ARCHITECTURE-AWS.md). The new local backend has no sign-in and must not be exposed as a shared or production service.

## What works

| Area | Status |
|---|---|
| Dashboard, tracker, opportunities (board and table), weekly review, intelligence brief | Working |
| Add, edit, search, filter, classify, archive and restore records | Working |
| Institution and opportunity detail with change history and an interaction log | Working |
| CSV export, brief export, full JSON backup and restore | Working |
| Shared saved data in the private app | Working |
| Viewer and contributor permissions | Working. A viewer's write was refused and a contributor's was accepted by the live database. |
| AI intake: paste the text of a public page and review the suggested records | Local LangGraph/Ollama path tested; Claude-hosted path tested with simulated AI answers only. |
| Local LangGraph agents and SQLite | Local development only. Dashboard, tracker, weekly review, brief and intake workflows are available. |
| Manual online refresh | Local tracker can fetch one linked public HTML source at a time, subject to robots.txt and review. No automatic discovery or schedule. |
| AI governance | Local service/model status, measured token usage and agent activity. Total cost is unavailable without compute cost and billing data. |
| AI-written summary of the brief | Built. Tested with simulated AI answers only. |
| AWS version | Retired legacy starter code; it does not deploy the current architecture. |
| Weekly automated research | Not running. Designed in [REFRESH-WORKFLOW.md](REFRESH-WORKFLOW.md). |

## How it was tested

- 25 JavaScript tests and 6 agent tests cover validation, filtering, history, deduplication, SQLite persistence, agent workflows and usage measurement.
- 43 checks in a real browser cover the full flow on desktop and phone sizes, using a simulated database.
- The page was opened in a copy of Claude's viewer with a simulated database. A record was saved and was still there after a reload.
- The AWS API code ran behind the app with a simulated DynamoDB table. A record was added, edited and read back.
- The live database holds all 49 starting records.

Not tested: the live page opened by a signed-in person, live AI answers, a real download from the live page, and any AWS deployment.

## Starting data

There are 40 developments across 39 institutions and organizations: 36 confirmed and 4 potential leads. Each was read at its source on 28 December 2026.

- **Most sources are Ellucian's own newsroom and customer stories.** They confirm that a project exists. They say little about gaps, budgets or partner needs.
- **No RFPs, RFIs or procurement notices were found.** The search tool is turned off for this account, so sites were opened one by one. Procurement portals were not covered systematically, and no board documents were checked. The absence of RFPs here says nothing about the market.
- **Canada is thin,** with three records. Several Canadian sites gave nothing usable, and one showed a bot check that was not bypassed.
- **Some older selections have no later status.** These include Houston Christian, Montgomery, Indian River, Kansas City Kansas, Quinnipiac, Northern New Mexico and Pima. Some may already be live.
- **The Parkland College story shows no publication date,** so that field is blank.
- **The nine opportunities are ideas for internal review.** No institution has been contacted. All are at "Identified", with no owner, value, probability or follow-up date.

## Known limitations

- Everyone who can open the app can read everything, including pipeline values. There is no field-level privacy.
- In the Claude-hosted app, any contributor can archive a record. The AWS version limits this to administrators.
- History in the Claude-hosted app is written by the page. A technically skilled contributor could alter it. The AWS version writes history on the server.
- The app sends no email or chat reminders. Overdue items appear when someone opens it.
- Estimates in US and Canadian dollars are shown separately and are not converted.
- The app has no CRM connection.
- The AWS version refreshes its data every 15 seconds. It needs its own AI endpoint, because the AI features use Claude hosting today.

## Decisions that need approval

1. **Who gets access,** and whether viewers may see pipeline values.
2. **Whether to start weekly research,** and who reviews the queue each week.
3. **Whether to turn on web search.** An organization admin can do this in Organization settings. Without it, RFP and Canadian coverage will stay weak.
4. **Which nine ideas to pursue,** with an owner and follow-up date for each.
5. **AWS account, region, domain and identity provider.** Decide whether data must stay in Canada or the US.
6. **Whether to connect a CRM,** and which system holds the official pipeline.
