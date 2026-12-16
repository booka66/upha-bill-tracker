# UPHA Utah Health Bill Tracker

This keeps UPHA's bill tracker Google Sheet up to date during the Utah Legislature's session. Every half hour GitHub runs it for free. It checks the Legislature's official data, picks out health bills, flags what changed, drafts an impact assessment with Claude for a person to review, and updates the sheet. Notes people type into the sheet are never touched.

The sheet gets four tabs:

- **Tracker** has the health bills. The last three columns (UPHA Position, Notes, Override) belong to people.
- **Review Queue** has bills that might be health bills. A person decides.
- **Changes** is a log of every change: when, which bill, what field, old value and new value.
- **Run Log** has one line per run: what was fetched, how many changes, any problems.

You don't need to be a programmer to set this up. Follow the steps in order. Plan on about an hour.

---

## What runs by itself, and what needs a person

| Automatic | Needs a person |
|---|---|
| Checking for new and changed bills (hourly in session, daily otherwise) | Deciding Review Queue bills: type **Include** or **Exclude** in the Override column |
| Checking committee agendas for hearings (3 times a day in session) | Setting UPHA Position and Notes |
| Sorting bills into Tracker or Review Queue | Reading every "AI draft – needs review" column before relying on it |
| Flagging changes and writing the digest | Clicking the one-time data check (step 5) |
| AI impact drafts for Tracker bills (redone only when a bill gets a new version) | Updating `config.yaml` before each session (step 6) |

To move a bill between tabs, use the Override column. **Include** puts it on the Tracker. **Exclude** keeps it in the Review Queue, marked excluded, so the decision can be undone. Leave Override blank to let the rules decide. You can sort, filter and reorder rows freely, because the tracker finds each row by its bill number.

AI drafts never go in the UPHA Position column. They're starting points for a reviewer and can be wrong.

---

## Step 1. Get a Utah Legislature developer token

1. Go to https://le.utah.gov/data/developer.htm.
2. Click **Get my developer token** and follow the instructions.
3. Copy the token and keep it private, like a password. The Legislature can block tokens that are misused, which is why this tool checks at most as often as they ask.

## Step 2. Create a Google service account and share the sheet with it

A service account is a robot Google user that the tracker signs in as.

1. Go to https://console.cloud.google.com/ and sign in with a UPHA Google account.
2. At the top, click the project picker, then **New Project**. Name it `upha-bill-tracker` and click **Create**.
3. In the search bar, type **Google Sheets API**, open it and click **Enable**.
4. Open the menu (☰), then **IAM & Admin**, then **Service Accounts**, then **Create service account**. Name it `bill-tracker` and click **Create and continue**, then **Done**. You don't need to give it any role.
5. Click the new service account, go to the **Keys** tab, then **Add key**, then **Create new key**, choose **JSON** and click **Create**. A `.json` file downloads. This file is a password, so never email it or put it in the repository.
6. Open the downloaded file in a text editor and find `"client_email"`. It looks like `bill-tracker@upha-bill-tracker.iam.gserviceaccount.com`.
7. Open UPHA's tracker Google Sheet, click **Share**, paste that email, choose **Editor**, uncheck "Notify people" and click **Share**.
8. Copy the sheet ID from its address bar. It's the long part between `/d/` and `/edit`, as in `https://docs.google.com/spreadsheets/d/`**`1AbC...xyz`**`/edit`.

The tracker creates the four tabs if they don't exist. If you already have a "Tracker" tab with your own layout, rename it first (for example to "Tracker (old)") so the tracker can start a clean one.

## Step 3. Get a Claude API key (optional, skip it to start)

Skip this to start. Without a key everything works, the AI columns say "not assessed", and nothing costs money. Add a key later only if UPHA wants AI drafts. Keep in mind the sheet is public on UPHA's website, so the drafts would be too.

1. Go to https://console.anthropic.com/, sign in or create an account, and add a payment method under **Billing**.
2. Go to **API Keys**, then **Create Key**, and copy it.
3. Under **Billing**, set a monthly spend limit (for example $30) so costs can never surprise you. See the cost estimate below.

## Step 4. Put the code on GitHub and add the secrets

1. Use UPHA's shared GitHub account, not a personal one, so the tracker survives people leaving. The code goes into a **Public** repository named `upha-bill-tracker`, because public repositories run for free. Whoever set this tracker up does this part once with git. Don't upload the folder through GitHub's website, because that misses hidden files. No passwords or keys go in the repository. They go in the next step.
2. In the repository, go to **Settings**, then **Secrets and variables**, then **Actions**, then **New repository secret**, and add each of these:

   | Name | Value |
   |---|---|
   | `UTAH_LEG_TOKEN` | the token from step 1 |
   | `GOOGLE_SERVICE_ACCOUNT_JSON` | the **whole contents** of the `.json` file from step 2: open it, select all, copy and paste |
   | `SHEET_ID` | the sheet ID from step 2 |
   | `ANTHROPIC_API_KEY` | the key from step 3 (optional) |
   | `WEBHOOK_URL` | optional: a Slack incoming-webhook URL, or any address that accepts a JSON post of `{"text": "..."}`. Each run's digest is posted there. |

3. Go to **Settings**, then **Actions**, then **General**, and under "Workflow permissions" choose **Read and write permissions**, then **Save**. This lets the tracker save its memory file (see "How state is saved").

## Step 5. Check that the tracker understands the Legislature's data

The Legislature doesn't publish the names of the fields in its data, so the tracker starts with educated guesses. This one-click check tests them against the real data.

1. On GitHub, go to **Actions**, then **Check Utah data fields** on the left, then **Run workflow**, then the green **Run workflow** button.
2. Wait about a minute.
   - A **green check** means you're done.
   - A **red X** means some names need fixing. Send the link to that run to any programmer and ask them to "fix the MISSING fields in src/sources/utah.ts". It's a few minutes of work, and the run's output tells them exactly what to change.

Do this once before the session starts (before January 19).

## Step 6. Edit `config.yaml`

Everything you might want to change is in `config.yaml`, with comments. To edit it on GitHub, open the file, click the pencil icon, make the change and click **Commit changes**. The next run uses it.

- **Session dates.** Update `session.id`, `start` and `end` before each session. Use `2028GS` for the 2028 General Session, or `2027S1` for a special session.
- **Committees.** Add or remove names under `relevance.committees.names`. Part of the name is enough.
- **Utah Code titles.** Each line under `relevance.code` is a code prefix and its points. `"26B"` matches every section in Title 26B, and `"58-17b"` matches only the Pharmacy Practice Act.
- **Keywords.** Add or remove words under `relevance.keywords.terms`. End a word with `*` to match any ending.
- **Words that point away from health** go under `relevance.negative_keywords.terms`.
- **Thresholds.** `include_at` and `review_at` decide how many points a bill needs.
- **Health areas** for the AI drafts are under `impact.health_areas`.
- **AI model** is `impact.model`. Set `impact.enabled: false` to turn drafts off.

Don't lower `bills_min_minutes` below 60 or `calendar_min_minutes` below 480. Those are the Legislature's limits, and the tracker refuses smaller values.

## Step 7. Turn it on

On GitHub, go to **Actions**, then **UPHA bill tracker**, then **Run workflow**, to run it once now. After that it runs by itself every 30 minutes. Most of those runs just check the clock and stop, because the tracker itself holds to the Legislature's limits. Click any run to see its digest.

The first run treats every health bill as new and can take 15–30 minutes, because it reads every bill once with a short pause between requests.

---

## How state is saved, and why a JSON file

Each run needs to remember the last run's results (bills, timestamps, hearings, AI drafts) to know what changed. GitHub Actions starts every run on a blank computer, so that memory has to live somewhere. The tracker keeps it in `state/state.json` and the workflow commits that file back to the repository after each run.

A JSON file beats a SQLite database here for three reasons. GitHub shows line by line what changed in it, so you can see exactly what a run learned. You can open it in any text editor. And at a few thousand bills it stays small. It's also the tracker's cache. A bill's details are only fetched again when the Legislature's list shows its timestamp changed. To start fresh, delete `state/state.json`. The next run rebuilds it and flags every bill as new.

## Rough monthly cost of the AI drafts

This is an estimate. Claude Sonnet 5.5 costs $2 per million input tokens and $10 per million output tokens.

- About 150–250 bills a session end up on the Tracker, and each gets a draft for each new version, about 1.5–2 on average. That's roughly **250–500 drafts per session**.
- Each draft reads the bill text and fiscal note (about 10,000 input tokens on average, much more for large appropriations bills) and writes about 2,000 tokens. That's about **$0.04 per draft**.
- That comes to about **$10–25 for a whole session**, mostly in January to March, and close to $0 the rest of the year. A $30 monthly spend limit in the Claude Console covers it with room to spare.

GitHub Actions is free for public repositories.

## For programmers

```
npm install
npm run lint     # Biome + TypeScript type check
npm test         # vitest; no network needed
npm run tracker -- run --dry-run --fixtures                              # day 1 sample data, offline
npm run tracker -- run --dry-run --fixtures --fixtures-dir fixtures/day2 # day 2; see out/
UTAH_LEG_TOKEN=... npm run tracker -- verify-schema                      # or put it in .env
```

If `verify-schema` lists MISSING fields, add the real name (from its second list) to that field's list in `FIELDS` at the top of `src/sources/utah.ts`, and rerun until nothing is missing.

- `src/sources/utah.ts` is the only file that knows the Utah API. Add another `BillSource` (`src/sources/source.ts`) for LegiScan.
- `src/tables.ts` holds the rules that protect manual columns, and `src/sinks.ts` applies them to the sheet or to CSV.
- `src/pipeline.ts` runs one pass. `PLAN.md` gives the order of steps, and `ASSUMPTIONS.md` lists every guess.
- `npm link` installs a `tracker` command, so `tracker run --dry-run --fixtures` works from the repository folder.
