// Command line: `tracker run` and `tracker verify-schema`. Run `tracker --help` for options.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { Command } from "commander";
import { google } from "googleapis";
import { loadConfig } from "./config.ts";
import { fixtureFetch } from "./fixtures.ts";
import { Fetcher } from "./http.ts";
import { postDigest } from "./notify.ts";
import { runOnce } from "./pipeline.ts";
import { decide } from "./schedule.ts";
import { CsvSink, SheetSink, type Sink } from "./sinks.ts";
import { UtahSource } from "./sources/utah.ts";
import { loadState, saveState } from "./state.ts";

const FIXTURE_TOKEN = "fixture-token";

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

// Local runs read secrets from .env (see .env.example). GitHub Actions passes them as secrets instead.
if (existsSync(".env")) process.loadEnvFile(".env");

const program = new Command("tracker").description("UPHA Utah health bill tracker");

program
  .command("run")
  .description("Fetch bills, flag changes and update the sheet (or out/*.csv)")
  .option(
    "--dry-run",
    "write only to out/ (no sheet, no webhook, no Claude calls); keep state in out/state.json",
  )
  .option("--fixtures", "use saved example data instead of the Legislature's API (works offline)")
  .option("--fixtures-dir <dir>", "which fixture set to use", "fixtures/day1")
  .option("--config <file>", "settings file", "config.yaml")
  .option("--out <dir>", "folder for CSVs and the digest", "out")
  .action(
    async (opts: {
      dryRun?: boolean;
      fixtures?: boolean;
      fixturesDir: string;
      config: string;
      out: string;
    }) => {
      const cfg = loadConfig(opts.config);
      const dryRun = !!opts.dryRun || !!opts.fixtures;
      const statePath = dryRun ? join(opts.out, "state.json") : "state/state.json";
      const state = loadState(statePath);

      let fetcher: Fetcher;
      let now: Date;
      let plan: ReturnType<typeof decide>;
      if (opts.fixtures) {
        const dir = resolve(opts.fixturesDir);
        fetcher = new Fetcher(FIXTURE_TOKEN, {
          fetch: fixtureFetch(dir),
          delaySeconds: 0,
          maxRetries: 0,
        });
        now = new Date(readFileSync(join(dir, "now.txt"), "utf8").trim());
        // Fixtures are local files, so the Legislature's polling limits don't apply.
        plan = {
          fetchBills: true,
          fetchCalendar: true,
          inSession: true,
          reason: `fixtures from ${opts.fixturesDir}`,
        };
      } else {
        const token = env("UTAH_LEG_TOKEN");
        if (!token) {
          console.error(
            "UTAH_LEG_TOKEN is not set. See README, step 1. To try the tracker without it: npm run tracker -- run --dry-run --fixtures",
          );
          process.exit(2);
        }
        fetcher = new Fetcher(token, {
          delaySeconds: cfg.polling.request_delay_seconds,
          maxRetries: cfg.polling.max_retries,
        });
        now = new Date();
        plan = decide(now, cfg, { bills: state.lastBillFetch, calendar: state.lastCalendarFetch });
        if (!plan.fetchBills && !plan.fetchCalendar) {
          console.log(`Nothing to do: ${plan.reason}.`);
          return;
        }
      }

      let sink: Sink;
      const googleJson = env("GOOGLE_SERVICE_ACCOUNT_JSON");
      const sheetId = env("SHEET_ID");
      if (!dryRun && googleJson && sheetId) {
        const auth = new google.auth.GoogleAuth({
          credentials: JSON.parse(googleJson),
          scopes: ["https://www.googleapis.com/auth/spreadsheets"],
        });
        sink = new SheetSink(google.sheets({ version: "v4", auth }), sheetId);
      } else {
        if (!dryRun) console.warn("Google credentials not set; writing CSV files to out/ instead.");
        sink = new CsvSink(opts.out);
      }

      let claude: Anthropic | null = null;
      let notAssessedReason = "";
      if (dryRun) notAssessedReason = "dry run";
      else if (!cfg.impact.enabled) notAssessedReason = "turned off in config.yaml";
      else if (!env("ANTHROPIC_API_KEY")) notAssessedReason = "no ANTHROPIC_API_KEY";
      else claude = new Anthropic();

      const result = await runOnce({
        cfg,
        source: new UtahSource(fetcher, cfg.session.id),
        sink,
        state,
        now,
        mode: opts.fixtures ? "fixtures" : dryRun ? "dry run" : "live",
        plan,
        claude,
        notAssessedReason,
      });

      mkdirSync(opts.out, { recursive: true });
      writeFileSync(join(opts.out, "digest.md"), result.digest);
      saveState(statePath, result.state);
      const webhook = env("WEBHOOK_URL");
      if (webhook && !dryRun) {
        const problem = await postDigest(webhook, result.digest);
        if (problem) console.warn(problem);
      }
      console.log(
        `Done: ${result.changes.length} changes, ${result.summary.included} on Tracker, ${result.summary.review} in Review Queue, ` +
          `${fetcher.requestCount} requests. Digest: ${join(opts.out, "digest.md")}`,
      );
    },
  );

program
  .command("verify-schema")
  .description("Fetch one real bill and report fields the Utah mapping expects but can't find")
  .option("--config <file>", "settings file", "config.yaml")
  .action(async (opts: { config: string }) => {
    const token = env("UTAH_LEG_TOKEN");
    if (!token) {
      console.error(
        "UTAH_LEG_TOKEN is not set, so there is nothing to check yet.\n" +
          "Get a developer token (README, step 1), put it in a file named .env as UTAH_LEG_TOKEN=... (see .env.example), then run:\n  npm run tracker -- verify-schema",
      );
      process.exit(2);
    }
    const cfg = loadConfig(opts.config);
    const source = new UtahSource(
      new Fetcher(token, { delaySeconds: cfg.polling.request_delay_seconds }),
      cfg.session.id,
    );
    const report = await source.verifySchema();
    console.log(`Found ${report.found.length} expected fields.`);
    if (report.missing.length) {
      console.log(
        `\nMISSING (${report.missing.length}): add the real field name to FIELDS in src/sources/utah.ts`,
      );
      for (const m of report.missing) console.log(`  - ${m}`);
    }
    if (report.unmappedKeys.length) {
      console.log(
        "\nFields in the real data that the mapping doesn't use (the real name may be here):",
      );
      for (const k of report.unmappedKeys) console.log(`  - ${k}`);
    }
    process.exit(report.missing.length ? 1 : 0);
  });

program.parseAsync().catch((e: unknown) => {
  // Print the message only: stack traces can include request details.
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
