// Where bills come from.
//
// A BillSource hides one provider's API (field names, URLs, quirks). Everything else in the
// tracker sees only Bill and Hearing. To add LegiScan later, write a second class with these
// methods; nothing outside src/sources/ should change.
import type { Bill, Hearing } from "../models.ts";

/** Bill text as plain text, and the fiscal note as text or as a PDF. Missing parts are null. */
export type BillDocuments = {
  text: string | null;
  fiscalNote: { kind: "text"; text: string } | { kind: "pdf"; data: Buffer } | null;
};

export interface BillSource {
  /** Every numbered bill in the session, mapped to its last-update stamp. */
  listBills(): Promise<Map<string, string>>;
  /** Full details of one numbered bill. */
  getBill(number: string, updateTime: string): Promise<Bill>;
  /** Bill files that have no number yet, with whatever details the list carries. */
  listUnnumbered(): Promise<Bill[]>;
  /** Each bill's next hearing on a committee agenda from `today` through `today + days`. */
  upcomingHearings(today: string, days: number): Promise<Map<string, Hearing>>;
  /** Text and fiscal note of the bill's current version. */
  getDocuments(bill: Bill): Promise<BillDocuments>;
}
