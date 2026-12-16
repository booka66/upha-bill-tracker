# Plan: UPHA Utah Health Bill Tracker

## Flow of one run

1. `decide` in `src/schedule.ts` looks at the clock, the session window and the saved fetch times, and says whether bills and/or committee calendars may be fetched now. If neither may be, the run stops without writing anything.
2. The sink (Google Sheet, or `out/*.csv` without credentials) is read first, so the manual columns (UPHA Position, Notes, Override) are known by bill number before anything is written.
3. `src/sources/utah.ts` fetches the bill list, re-fetches only bills whose timestamp changed, reads the unnumbered file list, and (at most 3 times a day) the committee meeting calendar and agendas. All Utah field names live in this one file.
4. `src/relevance.ts` scores every bill from `config.yaml` (committee, Utah Code title, keywords). A manual Override beats the score.
5. `src/changes.ts` compares each non-excluded bill with the saved copy and lists field-level changes.
6. `src/impact.ts` asks Claude for a draft impact assessment of included bills whose version changed since their last assessment. No key means "not assessed".
7. `src/tables.ts` decides which tab each bill belongs on and plans row updates so that only automatic columns are written. Rows are matched by bill number, never by position.
8. The sink applies the plan, appends to Changes and Run Log, `src/digest.ts` writes `out/digest.md`, `src/notify.ts` posts it if `WEBHOOK_URL` is set, and the state file is saved.

## Modules (TypeScript, Node 22)

- `src/config.ts` loads `config.yaml`. `src/models.ts` holds `Bill`, `Change` and `ImpactDraft`.
- `src/sources/source.ts` defines `BillSource`. `src/sources/utah.ts` is the only Utah-specific code.
- `src/http.ts` does GET with retry, backoff, pacing and token redaction.
- `src/state.ts` reads and writes `state/state.json`.
- `src/tables.ts` holds columns, tab placement and the row plan. `src/sinks.ts` has `CsvSink` and `SheetSink`, both applying that plan.
- `src/pipeline.ts` runs one pass. `src/cli.ts` has `run` and `verify-schema`. `src/fixtures.ts` serves saved JSON for offline runs.

## State

A JSON file committed back to the repo by the workflow. It holds normalized bills, last fetch times, hearings and the impact cache. JSON was chosen over SQLite because git can show what changed in it and a non-programmer can open it.

## Tests and fixtures

`fixtures/day1` and `fixtures/day2` hold Utah-shaped JSON for 15 bills. The fixture run goes through the real Utah parsing code with a fake HTTP transport. Tests cover parsing, scoring (10+ bills with known answers), every change type, manual-column safety, impact with a fake Claude client, schedule and polling limits.

## Docs

README for a non-programmer, ASSUMPTIONS for every guess, `.env.example`, and `.github/workflows/tracker.yml`.
