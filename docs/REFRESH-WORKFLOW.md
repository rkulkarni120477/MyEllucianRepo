# Weekly intelligence refresh

**Status: local scheduled research is available.** While the backend runs, every two hours the crawler searches through local SearXNG, crawls known public sources and relevant same-host links one level deep, and sends findings to the review queue. The crawler uses Scrapy's link extractor, checks robots.txt, limits fetches by host and does not follow redirects. It analyzes only the first 8,000 characters of each page. Start Docker/SearXNG and Ollama as described in the README. No run occurs while the backend is stopped.

## Weekly cycle

| Step | What happens | Who or what | Exists today |
|---|---|---|---|
| 1. Collect | Search public sources and follow relevant same-host links | Scheduled local crawler | Yes |
| 2. Extract | Turn each page into candidate records, with one exact supporting quote | Local AI | Yes |
| 3. Check the quote | If the quote is not in the page text, mark the finding "Unverified information" | Code | Yes |
| 4. Match | Compare the institution and link with existing records. Result: new, change or duplicate | Code | Yes |
| 5. Classify | Suggest evidence class, stage, service fit and next step | AI | Yes |
| 6. Queue | Save as a pending proposal. The tracker does not change | Code | Yes |
| 7. Review | A person accepts all, some or none of the fields | Person | Yes |
| 8. Update | Write accepted fields and record the change in history | Code | Yes |
| 9. Brief | Rebuild the brief from saved records | Code | Yes, when opened |

## What automation may never change

The refresh may propose only these tracker fields: product, functional area, category, evidence, current and target environment, stage, announcement date, timeline, partner, summary, sources, milestones and verification date. The list is `AUTO_FIELDS` in `frontend/src/legacy/model.js`.

It never proposes a change to an existing record's internal notes, or to any field on an opportunity. That covers owners, values, probability, bookings, stakeholders and follow-up dates. When a person has edited a tracker field, the reviewer sees the suggestion unticked.

## Sources, in order

1. Ellucian newsroom and customer stories.
2. The institution's IT project pages, news and career pages. Start with those already in the tracker.
3. State, provincial and system procurement portals: for example MERX, BC Bid and state eProcurement sites. Many need a free supplier account, which Academian would register.
4. Board agendas and minutes for tracked institutions.
5. Career portals, searched for Banner, Colleague and Ellucian roles.

Respect each site's terms and access controls. Do not bypass bot checks. If a site refuses access, list it for a person to check.

## Starting it on Claude hosting

A weekly scheduled Claude task can do steps 1 to 6 and write to the queue. It needs:

- your approval, because it runs without anyone present
- web search turned on, or the computer's Claude desktop app open at run time
- a named reviewer

Run it by hand for two weeks first. Count accepted, edited and rejected findings. Schedule it once most findings are accepted with little change.

## Running it on AWS

The following is a historical proposal for the retired DynamoDB-based architecture, not a deployment plan for the current SQLite application.

```
EventBridge Scheduler (weekly)
  -> Step Functions
       fetch pages -> S3 (raw copy, date, hash)
       skip pages whose hash has not changed
       extract with Claude (Amazon Bedrock or the Claude API)
       check quotes, match records (Legacy/app/js/model.js)
       write proposals -> DynamoDB
       notify the reviewer
```

- Give this process its own role that can write only `proposals`. It then cannot change the tracker, even through a fault.
- Keep any API key in Secrets Manager.
- Treat page text as data. The extraction prompt already tells the model to ignore instructions inside it, and the reviewer is the final check.
- Alert when a run fails, or when it returns nothing two weeks in a row.
