# Assumptions

Every guess made while building the tracker. The first section matters most. Run `npm run tracker -- verify-schema` as soon as you have a token, and fix what it reports.

## 1. Utah API field names (must be confirmed by `verify-schema`)

The Legislature's developer page (https://le.utah.gov/data/developer.htm) lists the endpoints and polling limits but shows no field names or sample responses. Every name below is a guess. Each field in `src/sources/utah.ts` (`FIELDS`) lists a few names, tried in order. `verify-schema` fetches a real bill list, one real bill, the file list and the meeting calendar. It then lists each field where none of the guessed names appear, plus the real keys the mapping doesn't use, which is where the right name usually is.

| What | Names tried |
|---|---|
| Bill list wrapper | `bills`, `billList`, `list` (or a bare array) |
| Bill number in the list | `number`, `billNumber`, `bill` |
| Update stamp in the list | `updatetime`, `updateTime`, `lastUpdate`, `updated` |
| Title | `shortTitle`, `title` |
| Description | `generalProvisions`, `description`, `generalProvision` |
| Sponsor | `primeSponsorName`, `sponsor`, `primeSponsor` |
| Floor sponsor | `floorSponsorName`, `floorSponsor` |
| Status | `status`, `billStatus`, `currentStatus`, then `lastActionOwner` |
| Last action | `lastAction`, `lastActionDescription`, then the newest action in the history |
| Last action date | `lastActionDate`, `lastActionTime`, then the newest action's date |
| Committee | `assignedCommittee`, `committee`, `currentCommittee`, then worked out from the action history |
| Action history | `actionHistoryList`, `actionHistory`, `actions`, each with `actionDate`, `description`, `owner` |
| Versions | `billVersionList`, `versions`, `billVersions`, each with `subNumber`, `sectionAffected` (items with `secNo`), `billDocs` (items with `url`, `fileType`) |
| Fiscal note link | `fiscalNoteUrl`, `fiscalNote`, `fnUrl` |
| Unnumbered file list | `files`, `fileList`, `list`; each with `fileName`, `billNumber`, `shortTitle`, `sponsor`, `updatetime` |
| Meeting calendar (`legcal`) | `meetings`, `meetingList`, `calendar`; each with `mtgID`, `committee`, `mtgDate`, `mtgTime`, `location` |
| Agenda (`agencal/<id>`) | No field names assumed. Bill numbers are found by scanning every text value for patterns like `HB0012`, `H.B. 12` or `SJR 3`. |

Related guesses:

- If the update stamp field is never found, the tracker fetches details only for bills it has never seen, so it can't flood the API. It would then miss changes to known bills, so fix this field first.
- **Milestones come from action wording.** "passed 3rd reading" with a House/Senate prefix means a chamber passed it. "Governor Signed", "Governor Vetoed" and "without signature" are final actions. "Enrolled" means enrolled. "3rd reading ... failed", "House/ filed", "Senate/ filed", "strike enacting clause" and "not passed" mean failed. These patterns are in `MILESTONES` in `src/sources/utah.ts`. A veto override isn't recognized yet.
- A version label of `0` means the original. `1`, `2` and so on mean the 1st or 2nd substitute.
- Bill link: `https://le.utah.gov/~<year>/bills/static/<bill>.html`.
- Fiscal note link, when the API gives none: `https://le.utah.gov/lfa/fnotes/<year>/<bill>.fn.pdf`.
- Relative document URLs are relative to `https://le.utah.gov`.
- Agenda IDs fetched with `agencal/<mtgID>` are the same IDs as in `legcal`.
- Dates come as `MM/DD/YYYY` or ISO `YYYY-MM-DD`.
- An unnumbered file shows as "Unnumbered <file name>". When it gets a number it appears as a new bill and the unnumbered row is removed, unless someone wrote notes on it. The two can't be linked automatically because we don't know a shared field.

## 2. Health filter

- Points add up. Include is 3 or more, review is 1–2, and exclude is 0 or less. One committee match is worth 3, and so is a core code title, so either one alone includes a bill. That's the "qualifies by any of these" rule in the request.
- Title 31A (Insurance) is worth 2, not 3. It covers auto, home and title insurance, so on its own it sends a bill to review.
- Negative keywords such as "motor vehicle" and "title insurance" subtract 3. Without them, an auto-insurance bill that says "insurance" twice would be included. This rule wasn't in the request but keeps the Tracker focused, and you can empty the list.
- Title 58 health professions are listed by chapter (58-17b Pharmacy, 58-31b Nurse Practice and so on, in `config.yaml`). The chapter list comes from Utah Code chapter names as I recall them. A person should check it against https://le.utah.gov/xcode/Title58/58.html.
- Title 62A is included because older bills and code cite it for human services.
- Keywords match whole words, case-insensitive. A trailing `*` matches any ending. "health" is a keyword, so it sends many bills to review. That's on purpose, because a person can clear the queue quickly.
- An Override of Exclude keeps the bill in the Review Queue, labeled as excluded, instead of hiding it. That way the override can be undone and nobody's notes vanish.
- A bill that no longer scores as relevant but has anything in a manual column stays in the Review Queue with a note saying why.

## 3. Schedule and polling

- "At most once an hour" is enforced as at least 60 minutes since the last bill-list request. "At most 3 times a day" for calendars is enforced as at least 8 hours. The config refuses smaller numbers.
- The workflow runs every 30 minutes. Most runs exit at once. GitHub often starts scheduled jobs a few minutes late, so a 60-minute cron with a 60-minute limit would skip about every other hour. Running every 30 minutes keeps bills about hourly without ever going faster.
- A failed request still counts as a request for the polling clock.
- The session window is in America/Denver and includes both end dates. Outside it, bills and calendars are each checked once per Denver calendar day. The Governor's signing period after March 5 falls in the daily window.
- Fixture runs ignore the polling limits because they read local files.

## 4. Changes

- Changes are logged for bills on the Tracker or in the Review Queue, never for excluded bills.
- Status and last action are logged as separate fields. A move that changes both shows two lines, both with the type "status or last action".
- A hearing is flagged when a bill's next hearing (the earliest upcoming agenda it's on, today through 14 days ahead) changes to a new date, time or committee. A hearing that passes or is removed isn't flagged.
- The first run flags every relevant bill as new. That's the baseline.

## 5. AI impact drafts

- Model `claude-sonnet-5-5` as requested, effort `medium`. The request turns on server-side refusal fallback (`fallbacks: "default"`), so if a safety filter declines a bill, the API retries on a fallback model in the same call. Delete those two lines in `src/impact.ts` to turn it off.
- Two columns were added that the request didn't list, so that all requested fields are visible. They are "Populations Affected (AI draft – needs review)" and "Fiscal Note Summary (AI draft – needs review)".
- Bill text is read from the version's HTML document. The fiscal note is sent as a PDF when it is one. If the text can't be fetched, Claude is told and asked to set confidence to low.
- A draft is cached per bill and version (bill number, version label and text URL). It's redone only when the version changes. Failed drafts aren't cached, so they retry next run.
- At most 4 Claude calls run at once.
- Health areas outside the taxonomy cause a draft to be rejected rather than silently dropped.

## 6. Sheet and state

- **Rows are matched by the Bill column.** Existing rows only get their automatic cells written, and only cells whose value changed. The Bill cell of an existing row and every manual cell are never written. Manual cells are written once, when a row is first created on a tab, to carry a person's entries when a bill moves between tabs.
- Before writing, the tracker re-reads the Bill column. If rows moved in the seconds since it read them (someone sorting), it starts over. Before deleting a row it re-reads that row's Bill cell.
- Columns are found by header name, so people can add columns or reorder them. Don't rename the standard headers, or the tracker will add a fresh column with the original name.
- Values are written as plain text (`RAW`), so nothing a bill title says can become a formula.
- State is a JSON file (`state/state.json`) committed back to the repo. The README explains why it's JSON and not SQLite. It holds the normalized bills, which serve as the response cache, plus hearings, fetch times and AI drafts. Raw API responses aren't stored, so the repo doesn't grow by megabytes each session.
- The CSV fallback has the same columns and the same matching rules as the sheet.

## 7. Stack

- The request named a Python stack. The owner then asked for TypeScript. The equivalents used are Node 22, TypeScript, zod (for pydantic), commander (for typer), googleapis (for gspread and google-auth), `@anthropic-ai/sdk`, vitest (for pytest), and Biome plus `tsc` (for ruff). `npm run lint` is the `ruff check .` equivalent and `npm test` is the `pytest` equivalent.
- The Utah models are zod-validated objects with every field optional. The "optional pydantic models" become a list of candidate names per field, so one wrong guess never fails a whole bill.
- No build step. `tsx` runs the TypeScript directly.
