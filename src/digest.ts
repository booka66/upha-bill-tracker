// The Markdown summary of one run, written to out/digest.md and posted to the webhook.
import { type Bill, CHANGE_TYPES, type Change } from "./models.ts";

export type RunSummary = {
  when: string;
  mode: string;
  reason: string;
  fetchedBills: boolean;
  fetchedCalendar: boolean;
  billsInList: number;
  detailsFetched: number;
  included: number;
  review: number;
  newInReview: string[];
  draftsMade: number;
  draftsReused: number;
  notAssessed: number;
  notAssessedReason: string;
  errors: string[];
};

export function renderDigest(s: RunSummary, changes: Change[], bills: Map<string, Bill>): string {
  const lines = [
    `# UPHA bill tracker: ${s.when}`,
    "",
    `Mode: ${s.mode}. ${s.reason}. Bills fetched: ${s.fetchedBills ? "yes" : "no"}. Committee calendars fetched: ${s.fetchedCalendar ? "yes" : "no"}.`,
    "",
    `${s.billsInList} bills in the session list, ${s.detailsFetched} re-fetched because they changed. ${s.included} on the Tracker, ${s.review} in the Review Queue.`,
    "",
    `## Changes (${changes.length})`,
    "",
  ];
  if (!changes.length) lines.push("No changes to tracked bills since the last run.", "");
  for (const type of Object.values(CHANGE_TYPES)) {
    const ofType = changes.filter((c) => c.type === type);
    if (!ofType.length) continue;
    lines.push(`### ${type[0]?.toUpperCase()}${type.slice(1)} (${ofType.length})`, "");
    for (const c of ofType) {
      const title = bills.get(c.bill)?.title ?? "";
      const detail = c.old ? `${c.field}: ${c.old} → ${c.new}` : c.summary;
      lines.push(`- **${c.bill}** ${title}: ${detail}`);
    }
    lines.push("");
  }
  lines.push(`## Needs a person`, "");
  lines.push(
    s.newInReview.length
      ? `${s.newInReview.length} new bill(s) in the Review Queue: ${s.newInReview.join(", ")}. Set Override to Include or Exclude.`
      : "No new bills in the Review Queue.",
    "",
  );
  lines.push(
    "## AI drafts (need review)",
    "",
    `${s.draftsMade} new, ${s.draftsReused} unchanged, ${s.notAssessed} not assessed${s.notAssessed ? ` (${s.notAssessedReason})` : ""}.`,
    "",
  );
  if (s.errors.length) {
    lines.push(`## Problems (${s.errors.length})`, "", ...s.errors.map((e) => `- ${e}`), "");
  }
  return lines.join("\n");
}
