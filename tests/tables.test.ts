import { describe, expect, it } from "vitest";
import { makeBill } from "../src/models.ts";
import { runOnce } from "../src/pipeline.ts";
import { decide } from "../src/relevance.ts";
import { CsvSink, SheetSink, type Sink } from "../src/sinks.ts";
import { emptyState } from "../src/state.ts";
import {
  KEY,
  MANUAL,
  manualByBill,
  placement,
  planTab,
  type Row,
  TABS,
  TRACKER_COLUMNS,
} from "../src/tables.ts";
import { FakeSheet } from "./fakeSheets.ts";
import { cfg, fixtureNow, fixtureSource, tempDir } from "./helpers.ts";

const [POSITION, NOTES, OVERRIDE] = MANUAL;
const row = (bill: string, extra: Row = {}): Row => ({ [KEY]: bill, Title: `t ${bill}`, ...extra });

describe("planTab", () => {
  it("never puts manual columns or Bill in updates", () => {
    const desired = new Map([
      ["HB1", row("HB1", { Title: "new", [NOTES]: "should not be written" })],
    ]);
    const plan = planTab([row("HB1", { [NOTES]: "keep" })], desired, new Set(), new Map());
    expect(plan.updates.get("HB1")).toEqual({ Title: "new" });
  });

  it("keeps rows with manual entries for bills it no longer knows, and removes empty ones", () => {
    const plan = planTab(
      [row("HB1", { [NOTES]: "mine" }), row("HB2")],
      new Map(),
      new Set(),
      new Map(),
    );
    expect(plan.deletes).toEqual(["HB2"]);
  });

  it("carries manual entries when a bill moves to another tab", () => {
    const manual = manualByBill([], [row("HB1", { [OVERRIDE]: "Include", [NOTES]: "n" })]);
    const toTracker = planTab([], new Map([["HB1", row("HB1")]]), new Set(), manual);
    expect(toTracker.appends[0]).toMatchObject({ [OVERRIDE]: "Include", [NOTES]: "n" });
    const fromReview = planTab([row("HB1", { [NOTES]: "n" })], new Map(), new Set(["HB1"]), manual);
    expect(fromReview.deletes).toEqual(["HB1"]);
  });
});

async function runDays(sink: Sink, between: () => Promise<void> | void) {
  const run = (day: "day1" | "day2", state = emptyState()) =>
    runOnce({
      cfg,
      source: fixtureSource(day),
      sink,
      state,
      now: fixtureNow(day),
      mode: "test",
      plan: { fetchBills: true, fetchCalendar: true, reason: "test" },
      claude: null,
      notAssessedReason: "test",
      log: () => {},
    });
  const first = await run("day1");
  await between();
  await run("day2", first.state);
}

const byBill = (rows: Row[]) => new Map(rows.map((r) => [r[KEY], r]));

describe("manual columns survive runs", () => {
  it("in CSV output, after rows are reordered and overrides set", async () => {
    const dir = tempDir();
    const sink = new CsvSink(dir);
    await runDays(sink, async () => {
      const tracker = (await sink.read(TABS.tracker)).reverse();
      for (const r of tracker)
        if (r[KEY] === "HB0012") Object.assign(r, { [POSITION]: "Support", [NOTES]: "Testified" });
      for (const r of tracker) if (r[KEY] === "SB0099") r[NOTES] = "Watch";
      const review = await sink.read(TABS.review);
      for (const r of review)
        if (r[KEY] === "HB0300") Object.assign(r, { [OVERRIDE]: "Include", [NOTES]: "privacy" });
      // Write the edited tables back as a person would, through the same CSV format.
      const { writeFileSync } = await import("node:fs");
      const { toCsv } = await import("../src/csv.ts");
      const save = (file: string, rows: Row[], cols: string[]) =>
        writeFileSync(
          `${dir}/${file}`,
          toCsv([cols, ...rows.map((r) => cols.map((c) => r[c] ?? ""))]),
        );
      save("tracker.csv", tracker, Object.keys(tracker[0] as Row));
      save("review_queue.csv", review, Object.keys(review[0] as Row));
    });
    const tracker = byBill(await sink.read(TABS.tracker));
    expect(tracker.get("HB0012")).toMatchObject({
      [POSITION]: "Support",
      [NOTES]: "Testified",
      Title: "Medicaid Coverage Amendments",
    });
    expect(tracker.get("SB0099")).toMatchObject({ [NOTES]: "Watch", "Changed?": "Yes" });
    expect(tracker.get("HB0300")).toMatchObject({
      [OVERRIDE]: "Include",
      [NOTES]: "privacy",
      Title: "Consumer Data Privacy Amendments",
    });
    expect(byBill(await sink.read(TABS.review)).has("HB0300")).toBe(false);
  });

  it("in Google Sheets: manual cells and the Bill column of existing rows are never written", async () => {
    const fake = new FakeSheet();
    const sink = new SheetSink(fake.api(), "sheet");
    let writesBefore = 0;
    const manualCols = new Set<number>();
    await runDays(sink, () => {
      const g = fake.grid(TABS.tracker);
      const header = g[0] as string[];
      for (const c of MANUAL) manualCols.add(header.indexOf(c));
      // A person sorts the tab (reverse) and writes notes.
      const body = g.slice(1).reverse();
      g.splice(1, body.length, ...body);
      const hb12 = g.find((r) => r[0] === "HB0012") as string[];
      hb12[header.indexOf(NOTES)] = "Testified";
      writesBefore = fake.writes.length;
    });
    const header = fake.grid(TABS.tracker)[0] as string[];
    const existingRows = new Set(
      fake
        .grid(TABS.tracker)
        .slice(1)
        .filter((r) => r[0] !== "HB0400" && r[0] !== "HB0300")
        .map((r) => r[0]),
    );
    const day2Writes = fake.writes.slice(writesBefore).filter((w) => w.tab === TABS.tracker);
    const touchedExisting = day2Writes.filter((w) =>
      existingRows.has(fake.grid(TABS.tracker)[w.row - 1]?.[0] as string),
    );
    expect(
      touchedExisting.some((w) => manualCols.has(w.col) || w.col === header.indexOf(KEY)),
    ).toBe(false);
    const rows = byBill(
      fake
        .grid(TABS.tracker)
        .slice(1)
        .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""]))),
    );
    expect(rows.get("HB0012")).toMatchObject({
      [NOTES]: "Testified",
      Title: "Medicaid Coverage Amendments",
    });
    expect(rows.get("SB0045")).toMatchObject({ Version: "Substitute 1" });
    expect(header.slice(0, TRACKER_COLUMNS.length)).toEqual(TRACKER_COLUMNS);
  });

  it("in Google Sheets: if rows move mid-write, it re-reads instead of writing to the wrong row", async () => {
    const fake = new FakeSheet();
    const sink = new SheetSink(fake.api(), "sheet");
    const desired = new Map([
      ["HB1", row("HB1", { Title: "one" })],
      ["HB2", row("HB2", { Title: "two" })],
    ]);
    await sink.apply(TABS.tracker, [KEY, "Title", NOTES], {
      updates: new Map(),
      appends: [...desired.values()],
      deletes: [],
    });
    (fake.grid(TABS.tracker)[1] as string[])[2] = "note on HB1";
    fake.beforeKeyCheck = () => {
      const g = fake.grid(TABS.tracker);
      [g[1], g[2]] = [g[2] as string[], g[1] as string[]];
    };
    await sink.apply(TABS.tracker, [KEY, "Title", NOTES], {
      updates: new Map([
        ["HB1", { Title: "ONE" }],
        ["HB2", { Title: "TWO" }],
      ]),
      appends: [],
      deletes: [],
    });
    const g = fake.grid(TABS.tracker);
    expect(g.slice(1)).toEqual([
      ["HB2", "TWO", ""],
      ["HB1", "ONE", "note on HB1"],
    ]);
  });

  it("in Google Sheets: deletes a row only after confirming its Bill cell", async () => {
    const fake = new FakeSheet();
    const sink = new SheetSink(fake.api(), "sheet");
    await sink.apply(TABS.review, [KEY, NOTES], {
      updates: new Map(),
      appends: [row("HB1"), row("HB2")],
      deletes: [],
    });
    await sink.apply(TABS.review, [KEY, NOTES], {
      updates: new Map(),
      appends: [],
      deletes: ["HB1"],
    });
    expect(
      fake
        .grid(TABS.review)
        .slice(1)
        .map((r) => r[0]),
    ).toEqual(["HB2"]);
  });

  it("in Google Sheets: links show as short labels, read back as URLs and aren't rewritten", async () => {
    const fake = new FakeSheet();
    const sink = new SheetSink(fake.api(), "sheet");
    const url = "https://le.utah.gov/~2027/bills/static/HB0001.html";
    const plan = (r: Row) => ({ updates: new Map(), appends: [r], deletes: [] });
    await sink.apply(TABS.tracker, [KEY, "Bill Link"], plan(row("HB1", { "Bill Link": url })));
    expect(fake.grid(TABS.tracker)[1]?.[1]).toBe(`=HYPERLINK("${url}","Open bill")`);
    expect((await sink.read(TABS.tracker))[0]?.["Bill Link"]).toBe(url);

    const writes = fake.writes.length;
    await sink.apply(TABS.tracker, [KEY, "Bill Link"], {
      updates: new Map([["HB1", { "Bill Link": url }]]),
      appends: [],
      deletes: [],
    });
    expect(fake.writes.length).toBe(writes);
  });

  it("keeps a bill that a person excluded visible in Review Queue", () => {
    const water = makeBill({ number: "SB0078", title: "Water Rights Amendments" });
    const excluded = placement(decide(water, cfg.relevance, "exclude"), { [OVERRIDE]: "Exclude" });
    expect(excluded.tab).toBe("review");
    const withNotes = placement(decide(water, cfg.relevance, null), {
      [NOTES]: "why is this here",
    });
    expect(withNotes.tab).toBe("review");
    expect(placement(decide(water, cfg.relevance, null), undefined).tab).toBeNull();
  });
});
