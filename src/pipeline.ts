// One run of the tracker, from fetching bills to writing the sheet. See PLAN.md for the steps.
import type Anthropic from "@anthropic-ai/sdk";
import { diff } from "./changes.ts";
import type { Config } from "./config.ts";
import { type RunSummary, renderDigest } from "./digest.ts";
import { assess, ImpactError, versionKey } from "./impact.ts";
import { type Bill, type Change, type Hearing, hearingText } from "./models.ts";
import { decide, type Scored } from "./relevance.ts";
import { localDay } from "./schedule.ts";
import type { Sink } from "./sinks.ts";
import type { BillSource } from "./sources/source.ts";
import type { State } from "./state.ts";
import {
  CHANGES_COLUMNS,
  type ImpactCell,
  manualByBill,
  overrideOf,
  placement,
  planTab,
  REVIEW_COLUMNS,
  type Row,
  RUN_LOG_COLUMNS,
  reviewRow,
  TABS,
  TRACKER_COLUMNS,
  trackerRow,
} from "./tables.ts";

export type RunInput = {
  cfg: Config;
  source: BillSource;
  sink: Sink;
  state: State;
  now: Date;
  mode: string;
  plan: { fetchBills: boolean; fetchCalendar: boolean; reason: string };
  /** Null means skip Claude and mark included bills "not assessed" for `notAssessedReason`. */
  claude: Anthropic | null;
  notAssessedReason: string;
  log?: (message: string) => void;
};

export type RunResult = { state: State; changes: Change[]; digest: string; summary: RunSummary };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "2027-01-26 09:00" in the session's time zone. */
function localTime(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

/** Runs `fn` over `items` with at most `limit` in flight. */
async function eachLimited<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export async function runOnce(input: RunInput): Promise<RunResult> {
  const { cfg, source, sink, state, now, plan } = input;
  const log = input.log ?? ((m: string) => console.log(m));
  const errors: string[] = [];
  const started = Date.now();
  const nowIso = now.toISOString();
  const checkedAt = localTime(now, cfg.session.timezone);

  // People's entries first, so nothing below can lose them.
  const existing = { tracker: await sink.read(TABS.tracker), review: await sink.read(TABS.review) };
  const manual = manualByBill(existing.tracker, existing.review);

  // Bills: only re-fetch details whose stamp in the list moved.
  const bills = new Map<string, Bill>(Object.entries(state.bills));
  let billsInList = [...bills.values()].filter((b) => b.numbered).length;
  let detailsFetched = 0;
  let lastBillFetch = state.lastBillFetch;
  if (plan.fetchBills) {
    lastBillFetch = nowIso;
    try {
      const stamps = await source.listBills();
      billsInList = stamps.size;
      for (const [number, stamp] of stamps) {
        const old = bills.get(number);
        // An empty stamp means the list's timestamp field wasn't found; fetch new bills only.
        if (old && (stamp === "" || old.updateTime === stamp)) continue;
        try {
          bills.set(number, await source.getBill(number, stamp));
          detailsFetched++;
        } catch (e) {
          errors.push(`${number}: ${message(e)}`);
        }
      }
    } catch (e) {
      errors.push(`bill list: ${message(e)}`);
    }
    try {
      const files = await source.listUnnumbered();
      const listed = new Set(files.map((b) => b.number));
      for (const [n, b] of bills) if (!b.numbered && !listed.has(n)) bills.delete(n);
      for (const b of files) bills.set(b.number, b);
    } catch (e) {
      errors.push(`unnumbered file list: ${message(e)}`);
    }
  }

  // Hearings, from committee agendas.
  let hearings = new Map<string, string>(Object.entries(state.hearings));
  const hearingDetail = new Map<string, Hearing>();
  let lastCalendarFetch = state.lastCalendarFetch;
  if (plan.fetchCalendar) {
    lastCalendarFetch = nowIso;
    try {
      const found = await source.upcomingHearings(
        localDay(now, cfg.session.timezone),
        cfg.polling.hearing_lookahead_days,
      );
      hearings = new Map([...found].map(([b, h]) => [b, hearingText(h)]));
      for (const [b, h] of found) hearingDetail.set(b, h);
    } catch (e) {
      errors.push(`committee calendar: ${message(e)}`);
    }
  }
  const hearingOf = (n: string): Hearing | undefined => {
    const h = hearingDetail.get(n);
    if (h) return h;
    const t = hearings.get(n);
    return t ? { when: t, committee: "", location: "" } : undefined;
  };

  // Relevance, placement and changes.
  const decided = new Map<
    string,
    { bill: Bill; scored: Scored; tab: "tracker" | "review"; note?: string }
  >();
  const changes: Change[] = [];
  const changesOf = new Map<string, Change[]>();
  for (const [n, bill] of bills) {
    const scored = decide(bill, cfg.relevance, overrideOf(manual, n));
    const { tab, note } = placement(scored, manual.get(n));
    if (!tab) continue;
    decided.set(n, { bill, scored, tab, note });
    const found = diff(
      state.bills[n] ?? null,
      bill,
      state.hearings[n] ?? "",
      hearings.get(n) ?? "",
    );
    changes.push(...found);
    changesOf.set(n, found);
  }

  // AI drafts for included bills whose version changed since their last draft.
  const impact = { ...state.impact };
  const impactCells = new Map<string, ImpactCell>();
  let draftsMade = 0;
  let draftsReused = 0;
  const toAssess: Bill[] = [];
  for (const { bill, scored, tab } of decided.values()) {
    if (tab !== "tracker" || scored.relevance !== "include") continue;
    const cached = impact[bill.number];
    if (cached && cached.versionKey === versionKey(bill)) {
      impactCells.set(bill.number, { draft: cached.draft });
      draftsReused++;
    } else if (input.claude && cfg.impact.enabled) {
      toAssess.push(bill);
    } else {
      impactCells.set(bill.number, { notAssessed: input.notAssessedReason });
    }
  }
  const claude = input.claude;
  if (claude) {
    await eachLimited(toAssess, 4, async (bill) => {
      try {
        const draft = await assess(claude, cfg.impact, bill, await source.getDocuments(bill));
        impact[bill.number] = { versionKey: versionKey(bill), draft };
        impactCells.set(bill.number, { draft });
        draftsMade++;
      } catch (e) {
        const why = e instanceof ImpactError ? e.message : `API error: ${message(e)}`;
        errors.push(`${bill.number} AI draft: ${why}`);
        impactCells.set(bill.number, { notAssessed: "error; will retry next run" });
      }
    });
  }

  // Rows and plans. Copy rows into their new tab before deleting them from the old one.
  const desired = { tracker: new Map<string, Row>(), review: new Map<string, Row>() };
  for (const [n, d] of decided) {
    const rowInput = {
      bill: d.bill,
      scored: d.scored,
      hearing: hearingOf(n),
      changes: changesOf.get(n) ?? [],
      checkedAt,
      note: d.note,
    };
    if (d.tab === "tracker") {
      desired.tracker.set(
        n,
        trackerRow(rowInput, impactCells.get(n) ?? { notAssessed: "not included" }),
      );
    } else {
      desired.review.set(n, reviewRow(rowInput));
    }
  }
  const trackerPlan = planTab(
    existing.tracker,
    desired.tracker,
    new Set(desired.review.keys()),
    manual,
  );
  const reviewPlan = planTab(
    existing.review,
    desired.review,
    new Set(desired.tracker.keys()),
    manual,
  );
  await sink.apply(TABS.tracker, TRACKER_COLUMNS, { ...trackerPlan, deletes: [] });
  await sink.apply(TABS.review, REVIEW_COLUMNS, { ...reviewPlan, deletes: [] });
  await sink.apply(TABS.tracker, TRACKER_COLUMNS, {
    updates: new Map(),
    appends: [],
    deletes: trackerPlan.deletes,
  });
  await sink.apply(TABS.review, REVIEW_COLUMNS, {
    updates: new Map(),
    appends: [],
    deletes: reviewPlan.deletes,
  });

  await sink.append(
    TABS.changes,
    CHANGES_COLUMNS,
    changes.map((c) => ({
      Timestamp: checkedAt,
      Bill: c.bill,
      Title: bills.get(c.bill)?.title ?? "",
      "Change Type": c.type,
      Field: c.field,
      "Old Value": c.old,
      "New Value": c.new,
    })),
  );

  const notAssessed = [...impactCells.values()].filter((c) => "notAssessed" in c).length;
  const summary: RunSummary = {
    when: `${checkedAt} (${cfg.session.timezone})`,
    mode: input.mode,
    reason: plan.reason,
    fetchedBills: plan.fetchBills,
    fetchedCalendar: plan.fetchCalendar,
    billsInList,
    detailsFetched,
    included: desired.tracker.size,
    review: desired.review.size,
    newInReview: [...desired.review.keys()].filter(
      (n) => !existing.review.some((r) => r.Bill === n),
    ),
    draftsMade,
    draftsReused,
    notAssessed,
    notAssessedReason: input.notAssessedReason,
    errors,
  };
  await sink.append(TABS.runLog, RUN_LOG_COLUMNS, [
    {
      Timestamp: checkedAt,
      Mode: input.mode,
      Plan: plan.reason,
      "Bills in List": String(billsInList),
      "Details Fetched": String(detailsFetched),
      "Calendar Fetched": plan.fetchCalendar ? "yes" : "no",
      Included: String(summary.included),
      Review: String(summary.review),
      Changes: String(changes.length),
      "AI Drafts Made": String(draftsMade),
      "Not Assessed": String(notAssessed),
      Errors: errors.join(" | "),
      Seconds: ((Date.now() - started) / 1000).toFixed(0),
    },
  ]);
  for (const e of errors) log(`problem: ${e}`);

  const nextState: State = {
    ...state,
    lastBillFetch,
    lastCalendarFetch,
    bills: Object.fromEntries(bills),
    hearings: Object.fromEntries(hearings),
    impact,
  };
  return { state: nextState, changes, digest: renderDigest(summary, changes, bills), summary };
}
