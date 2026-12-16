// Decides what this run may fetch, from the session window and the Legislature's polling limits.
import type { Config } from "./config.ts";

export type Plan = {
  fetchBills: boolean;
  fetchCalendar: boolean;
  inSession: boolean;
  reason: string;
};

/** The calendar date ("2027-01-19") at `now` in `timeZone`. */
export function localDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function inSession(now: Date, session: Config["session"]): boolean {
  const day = localDay(now, session.timezone);
  return day >= session.start && day <= session.end;
}

function minutesSince(now: Date, then: string | null): number {
  return then ? (now.getTime() - new Date(then).getTime()) / 60_000 : Number.POSITIVE_INFINITY;
}

/**
 * During the session: bills at most every `bills_min_minutes`, calendars at most every
 * `calendar_min_minutes`. Outside it: each at most once per local calendar day.
 * The workflow runs every 30 minutes; this function is what keeps us within the limits.
 */
export function decide(
  now: Date,
  cfg: Config,
  last: { bills: string | null; calendar: string | null },
): Plan {
  const session = inSession(now, cfg.session);
  if (session) {
    const fetchBills = minutesSince(now, last.bills) >= cfg.polling.bills_min_minutes;
    const fetchCalendar = minutesSince(now, last.calendar) >= cfg.polling.calendar_min_minutes;
    return {
      fetchBills,
      fetchCalendar,
      inSession: true,
      reason: fetchBills || fetchCalendar ? "in session" : "in session; fetched too recently",
    };
  }
  const today = localDay(now, cfg.session.timezone);
  const notToday = (t: string | null) =>
    !t || localDay(new Date(t), cfg.session.timezone) !== today;
  const fetchBills = notToday(last.bills);
  const fetchCalendar = notToday(last.calendar);
  return {
    fetchBills,
    fetchCalendar,
    inSession: false,
    reason: fetchBills || fetchCalendar ? "daily check" : "already checked today",
  };
}
