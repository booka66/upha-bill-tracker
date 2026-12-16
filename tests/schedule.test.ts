import { describe, expect, it } from "vitest";
import { decide, inSession } from "../src/schedule.ts";
import { cfg } from "./helpers.ts";

const at = (iso: string) => new Date(iso);
const minutesBefore = (d: Date, m: number) => new Date(d.getTime() - m * 60_000).toISOString();

describe("session window (America/Denver)", () => {
  it("starts and ends on local calendar days", () => {
    expect(inSession(at("2027-01-19T06:59:00Z"), cfg.session)).toBe(false); // Jan 18, 11:59 PM in Denver
    expect(inSession(at("2027-01-19T07:00:00Z"), cfg.session)).toBe(true); // Jan 19, midnight
    expect(inSession(at("2027-03-06T06:30:00Z"), cfg.session)).toBe(true); // Mar 5, 11:30 PM
    expect(inSession(at("2027-03-06T07:30:00Z"), cfg.session)).toBe(false); // Mar 6
  });
});

describe("polling limits", () => {
  const inside = at("2027-02-10T17:00:00Z");
  const outside = at("2027-06-10T17:00:00Z");

  it("fetches bills at most once an hour during the session", () => {
    expect(
      decide(inside, cfg, { bills: minutesBefore(inside, 59), calendar: null }).fetchBills,
    ).toBe(false);
    expect(
      decide(inside, cfg, { bills: minutesBefore(inside, 60), calendar: null }).fetchBills,
    ).toBe(true);
    expect(decide(inside, cfg, { bills: null, calendar: null }).fetchBills).toBe(true);
  });

  it("fetches calendars at most every 8 hours (3 times a day)", () => {
    expect(
      decide(inside, cfg, { bills: null, calendar: minutesBefore(inside, 479) }).fetchCalendar,
    ).toBe(false);
    expect(
      decide(inside, cfg, { bills: null, calendar: minutesBefore(inside, 480) }).fetchCalendar,
    ).toBe(true);
  });

  it("does nothing when both were fetched recently", () => {
    const plan = decide(inside, cfg, {
      bills: minutesBefore(inside, 30),
      calendar: minutesBefore(inside, 30),
    });
    expect(plan).toMatchObject({ fetchBills: false, fetchCalendar: false });
  });

  it("checks once per local day outside the session", () => {
    expect(
      decide(outside, cfg, {
        bills: minutesBefore(outside, 120),
        calendar: minutesBefore(outside, 120),
      }),
    ).toMatchObject({
      fetchBills: false,
      fetchCalendar: false,
      inSession: false,
    });
    // 11 AM Denver; last check 6 PM Denver the day before.
    expect(decide(outside, cfg, { bills: "2027-06-10T00:00:00Z", calendar: null })).toMatchObject({
      fetchBills: true,
      fetchCalendar: true,
    });
  });

  it("refuses a config that polls faster than the Legislature allows", async () => {
    const { ConfigSchema } = await import("../src/config.ts");
    const bad = { ...cfg, polling: { ...cfg.polling, bills_min_minutes: 30 } };
    expect(ConfigSchema.safeParse(bad).success).toBe(false);
  });
});
