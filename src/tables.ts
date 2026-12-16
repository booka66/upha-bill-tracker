// Builds the sheet's rows and plans how to change each tab without touching manual columns.
//
// Rows are matched by the Bill column, never by position, so a person can sort, filter or
// move rows freely. A plan only ever writes automatic columns of existing rows; manual
// columns are written only when a row is first created (carrying a person's entries over
// when a bill moves between tabs).
import { summarize } from "./changes.ts";
import { type Bill, type Change, type Hearing, hearingText, type ImpactDraft } from "./models.ts";
import { describe, parseOverride, type Scored } from "./relevance.ts";

export type Row = Record<string, string>;

const AI = "(AI draft – needs review)";
export const KEY = "Bill";
export const MANUAL = ["UPHA Position (manual)", "Notes (manual)", "Override (manual)"] as const;
const OVERRIDE = MANUAL[2];

export const TABS = {
  tracker: "Tracker",
  review: "Review Queue",
  changes: "Changes",
  runLog: "Run Log",
} as const;

/** Link columns, with the short label a Google Sheet shows in place of the address. */
export const LINK_LABELS: Record<string, string> = {
  "Bill Link": "Open bill",
  "Fiscal Note Link": "Fiscal note",
};

export const TRACKER_COLUMNS = [
  KEY,
  "Title",
  "Sponsor",
  "Floor Sponsor",
  "Version",
  "Committee",
  "Status",
  "Last Action Date",
  "Next Hearing",
  "Relevance + Reasons",
  `Health Area ${AI}`,
  `Populations Affected ${AI}`,
  `Impact Direction ${AI}`,
  `Magnitude ${AI}`,
  `Confidence ${AI}`,
  `Impact Rationale ${AI}`,
  `Fiscal Note Summary ${AI}`,
  "Changed?",
  "Change Summary",
  "Last Checked",
  "Bill Link",
  "Fiscal Note Link",
  ...MANUAL,
];

export const REVIEW_COLUMNS = [
  KEY,
  "Title",
  "Sponsor",
  "Committee",
  "Status",
  "Last Action Date",
  "Next Hearing",
  "Relevance + Reasons",
  "Changed?",
  "Change Summary",
  "Last Checked",
  "Bill Link",
  ...MANUAL,
];

export const CHANGES_COLUMNS = [
  "Timestamp",
  "Bill",
  "Title",
  "Change Type",
  "Field",
  "Old Value",
  "New Value",
];

export const RUN_LOG_COLUMNS = [
  "Timestamp",
  "Mode",
  "Plan",
  "Bills in List",
  "Details Fetched",
  "Calendar Fetched",
  "Included",
  "Review",
  "Changes",
  "AI Drafts Made",
  "Not Assessed",
  "Errors",
  "Seconds",
];

export type ImpactCell = { draft: ImpactDraft } | { notAssessed: string };

function statusText(bill: Bill): string {
  if (bill.lastAction && bill.status && !bill.lastAction.includes(bill.status)) {
    return `${bill.lastAction} (${bill.status})`;
  }
  return bill.lastAction || bill.status;
}

type RowInput = {
  bill: Bill;
  scored: Scored;
  hearing: Hearing | undefined;
  changes: Change[];
  checkedAt: string;
  note?: string;
};

function commonCells({ bill, scored, hearing, changes, checkedAt, note }: RowInput): Row {
  return {
    [KEY]: bill.number,
    Title: bill.title,
    Sponsor: bill.sponsor,
    Committee: bill.committee,
    Status: statusText(bill),
    "Last Action Date": bill.lastActionDate,
    "Next Hearing": hearingText(hearing),
    "Relevance + Reasons": describe(scored) + (note ? ` [${note}]` : ""),
    "Changed?": changes.length ? "Yes" : "",
    "Change Summary": summarize(changes),
    "Last Checked": checkedAt,
    "Bill Link": bill.numbered ? bill.billUrl : "",
  };
}

export function trackerRow(input: RowInput, impact: ImpactCell): Row {
  const { bill } = input;
  const d = "draft" in impact ? impact.draft : null;
  return {
    ...commonCells(input),
    "Floor Sponsor": bill.floorSponsor,
    Version: bill.version,
    [`Health Area ${AI}`]: d
      ? d.health_areas.join(", ")
      : `not assessed (${"notAssessed" in impact ? impact.notAssessed : ""})`,
    [`Populations Affected ${AI}`]: d ? d.populations.join(", ") : "",
    [`Impact Direction ${AI}`]: d?.direction ?? "",
    [`Magnitude ${AI}`]: d?.magnitude ?? "",
    [`Confidence ${AI}`]: d?.confidence ?? "",
    [`Impact Rationale ${AI}`]: d?.rationale ?? "",
    [`Fiscal Note Summary ${AI}`]: d?.fiscal_note_summary ?? "",
    "Fiscal Note Link": bill.numbered ? bill.fiscalNoteUrl : "",
  };
}

export function reviewRow(input: RowInput): Row {
  return commonCells(input);
}

function hasManual(row: Row | undefined): boolean {
  return !!row && MANUAL.some((c) => (row[c] ?? "").trim() !== "");
}

/** People's entries per bill, from both tabs. The Tracker copy wins if a bill is on both. */
export function manualByBill(tracker: Row[], review: Row[]): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const row of [...tracker, ...review]) {
    const key = (row[KEY] ?? "").trim();
    if (!key || out.has(key) || !hasManual(row)) continue;
    out.set(key, Object.fromEntries(MANUAL.map((c) => [c, row[c] ?? ""])));
  }
  return out;
}

export function overrideOf(manual: Map<string, Row>, bill: string) {
  return parseOverride(manual.get(bill)?.[OVERRIDE]);
}

export type Placement = "tracker" | "review" | null;

/**
 * Which tab a bill belongs on. Included bills go to Tracker and review bills to Review Queue.
 * An excluded bill is dropped unless a person wrote something on it; then it stays visible in
 * Review Queue so the entry is never lost and an Exclude override can be undone.
 */
export function placement(
  scored: Scored,
  manual: Row | undefined,
): { tab: Placement; note?: string } {
  if (scored.relevance === "include") return { tab: "tracker" };
  if (scored.relevance === "review") return { tab: "review" };
  if (parseOverride(manual?.[OVERRIDE]) === "exclude")
    return { tab: "review", note: "excluded by override; clear Override to undo" };
  if (hasManual(manual))
    return { tab: "review", note: "scores exclude; kept because it has manual entries" };
  return { tab: null };
}

export type TabPlan = {
  /** Automatic cells to write on rows already in the tab, by bill. Never includes manual columns or Bill. */
  updates: Map<string, Row>;
  /** New rows, with automatic cells and any manual entries carried from another tab. */
  appends: Row[];
  /** Bills whose rows should be removed. Rows with manual entries are only removed when the bill moved tabs. */
  deletes: string[];
};

/**
 * Plans one tab. `desired` is every bill that belongs here with its automatic cells.
 * `elsewhere` is every bill that belongs on another tab. Rows for bills in neither stay
 * untouched if they hold manual entries, and are removed otherwise.
 */
export function planTab(
  existing: Row[],
  desired: Map<string, Row>,
  elsewhere: Set<string>,
  carry: Map<string, Row>,
): TabPlan {
  const plan: TabPlan = { updates: new Map(), appends: [], deletes: [] };
  const seen = new Set<string>();
  for (const row of existing) {
    const key = (row[KEY] ?? "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const want = desired.get(key);
    if (want) {
      const auto = Object.fromEntries(
        Object.entries(want).filter(
          ([c]) => c !== KEY && !(MANUAL as readonly string[]).includes(c),
        ),
      );
      plan.updates.set(key, auto);
    } else if (elsewhere.has(key) || !hasManual(row)) {
      plan.deletes.push(key);
    }
  }
  for (const [key, row] of desired) {
    if (!seen.has(key)) plan.appends.push({ ...row, ...(carry.get(key) ?? {}) });
  }
  return plan;
}
