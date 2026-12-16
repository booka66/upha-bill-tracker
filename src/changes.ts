// Compares a bill with its saved copy and names what changed.
import { type Bill, CHANGE_TYPES, type Change, type ChangeType } from "./models.ts";

function change(
  bill: string,
  type: ChangeType,
  field: string,
  old: string,
  now: string,
  summary: string,
): Change {
  return { bill, type, field, old, new: now, summary };
}

/**
 * Field-level changes between `before` (null for a bill never seen) and `after`.
 * Hearings come from committee agendas, not the bill, so they are passed separately.
 */
export function diff(
  before: Bill | null,
  after: Bill,
  hearingBefore: string,
  hearingAfter: string,
): Change[] {
  const n = after.number;
  if (!before) {
    const out = [change(n, CHANGE_TYPES.newBill, "bill", "", after.title, "New bill")];
    if (hearingAfter)
      out.push(
        change(
          n,
          CHANGE_TYPES.hearing,
          "next hearing",
          "",
          hearingAfter,
          `Hearing ${hearingAfter}`,
        ),
      );
    return out;
  }
  const out: Change[] = [];
  if (before.status !== after.status) {
    out.push(
      change(
        n,
        CHANGE_TYPES.status,
        "status",
        before.status,
        after.status,
        `Status: ${after.status}`,
      ),
    );
  }
  if (before.lastAction !== after.lastAction) {
    out.push(
      change(
        n,
        CHANGE_TYPES.status,
        "last action",
        before.lastAction,
        after.lastAction,
        `Action: ${after.lastAction}`,
      ),
    );
  }
  if (before.version !== after.version) {
    out.push(
      change(
        n,
        CHANGE_TYPES.version,
        "version",
        before.version,
        after.version,
        `New version: ${after.version}`,
      ),
    );
  }
  if (before.committee !== after.committee && after.committee) {
    out.push(
      change(
        n,
        CHANGE_TYPES.committee,
        "committee",
        before.committee,
        after.committee,
        `Referred to ${after.committee}`,
      ),
    );
  }
  if (hearingBefore !== hearingAfter && hearingAfter) {
    out.push(
      change(
        n,
        CHANGE_TYPES.hearing,
        "next hearing",
        hearingBefore,
        hearingAfter,
        `Hearing ${hearingAfter}`,
      ),
    );
  }
  for (const [field, chamber] of [
    ["passedHouse", "House"],
    ["passedSenate", "Senate"],
  ] as const) {
    if (!before[field] && after[field]) {
      out.push(
        change(
          n,
          CHANGE_TYPES.passedChamber,
          `passed ${chamber}`,
          "no",
          "yes",
          `Passed the ${chamber}`,
        ),
      );
    }
  }
  if (before.outcome !== after.outcome && after.outcome) {
    const type = after.outcome === "failed" ? CHANGE_TYPES.failed : CHANGE_TYPES.finalAction;
    const summary = after.outcome === "failed" ? "Failed" : `Final action: ${after.outcome}`;
    out.push(change(n, type, "outcome", before.outcome ?? "", after.outcome, summary));
  }
  return out;
}

/** One line for the bill's "Change Summary" cell. */
export function summarize(changes: Change[]): string {
  return changes.map((c) => c.summary).join("; ");
}
