import { describe, expect, it } from "vitest";
import { diff } from "../src/changes.ts";
import { CHANGE_TYPES, makeBill } from "../src/models.ts";
import { runOnce } from "../src/pipeline.ts";
import { CsvSink } from "../src/sinks.ts";
import { emptyState } from "../src/state.ts";
import { cfg, fixtureNow, fixtureSource, tempDir } from "./helpers.ts";

const base = makeBill({
  number: "HB0001",
  title: "Health Act",
  status: "House Rules Committee",
  lastAction: "introduced",
  version: "Original",
  committee: "",
});
const types = (before: typeof base | null, after: typeof base, h1 = "", h2 = "") =>
  diff(before, after, h1, h2).map((c) => c.type);

describe("change detection", () => {
  it("flags a new bill", () => expect(types(null, base)).toEqual([CHANGE_TYPES.newBill]));
  it("flags status and last action", () =>
    expect(types(base, { ...base, status: "House", lastAction: "2nd reading" })).toEqual([
      CHANGE_TYPES.status,
      CHANGE_TYPES.status,
    ]));
  it("flags a new substitute", () =>
    expect(types(base, { ...base, version: "Substitute 1" })).toEqual([CHANGE_TYPES.version]));
  it("flags a committee referral", () =>
    expect(
      types(base, { ...base, committee: "House Health and Human Services Committee" }),
    ).toEqual([CHANGE_TYPES.committee]));
  it("flags a scheduled hearing but not one that has passed", () => {
    expect(types(base, base, "", "2027-02-04 8:00 AM")).toEqual([CHANGE_TYPES.hearing]);
    expect(types(base, base, "2027-02-04 8:00 AM", "")).toEqual([]);
  });
  it("flags passing each chamber", () => {
    const changes = diff(base, { ...base, passedHouse: true, passedSenate: true }, "", "");
    expect(changes.map((c) => [c.type, c.field])).toEqual([
      [CHANGE_TYPES.passedChamber, "passed House"],
      [CHANGE_TYPES.passedChamber, "passed Senate"],
    ]);
  });
  it.each(["enrolled", "signed", "vetoed", "became law without signature"] as const)(
    "flags %s as a final action",
    (outcome) => expect(types(base, { ...base, outcome })).toEqual([CHANGE_TYPES.finalAction]),
  );
  it("flags enrolled then signed as two final actions", () => {
    expect(types({ ...base, outcome: "enrolled" }, { ...base, outcome: "signed" })).toEqual([
      CHANGE_TYPES.finalAction,
    ]);
  });
  it("flags failure", () =>
    expect(types(base, { ...base, outcome: "failed" })).toEqual([CHANGE_TYPES.failed]));
  it("flags nothing when nothing changed", () => expect(types(base, { ...base })).toEqual([]));
});

describe("two fixture runs", () => {
  it("flag exactly the expected changes on day 2, and none for excluded bills", async () => {
    const sink = new CsvSink(tempDir());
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
    const day1 = await run("day1");
    const day2 = await run("day2", day1.state);
    expect(day2.summary.detailsFetched).toBe(8);
    const got = day2.changes.map((c) => `${c.bill} ${c.field}`).sort();
    expect(got).toEqual(
      [
        "HB0400 bill",
        "HB0012 status",
        "HB0012 last action",
        "HB0033 status",
        "HB0033 last action",
        "HB0033 passed House",
        "HB0101 last action",
        "HB0101 committee",
        "SB0045 status",
        "SB0045 last action",
        "SB0045 version",
        "SB0045 next hearing",
        "SB0099 last action",
        "SB0099 outcome",
        "SB0120 status",
        "SB0120 last action",
        "SB0120 passed House",
        "SB0120 passed Senate",
        "SB0120 outcome",
        "HB0200 next hearing",
      ].sort(),
    );
    const third = await run("day2", day2.state);
    expect(third.changes).toEqual([]);
    expect(third.summary.detailsFetched).toBe(0);
  });
});
