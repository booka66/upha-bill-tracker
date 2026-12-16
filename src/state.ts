// What the tracker remembers between runs, saved as JSON so git shows what changed.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { BillSchema, ImpactDraftSchema } from "./models.ts";

const StateSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  lastBillFetch: z.string().nullable().default(null),
  lastCalendarFetch: z.string().nullable().default(null),
  /** Every bill seen, keyed by number. Also our cache: details are re-fetched only when the list's stamp moves. */
  bills: z.record(z.string(), BillSchema).default({}),
  /** Next hearing text per bill, from the last calendar fetch. */
  hearings: z.record(z.string(), z.string()).default({}),
  /** Latest Claude draft per bill, valid while `versionKey` matches the bill's current version. */
  impact: z
    .record(z.string(), z.object({ versionKey: z.string(), draft: ImpactDraftSchema }))
    .default({}),
});
export type State = z.infer<typeof StateSchema>;

export function emptyState(): State {
  return StateSchema.parse({});
}

export function loadState(path: string): State {
  return existsSync(path)
    ? StateSchema.parse(JSON.parse(readFileSync(path, "utf8")))
    : emptyState();
}

/** Writes to a temp file and renames it, so a crash never leaves half a state file. */
export function saveState(path: string, state: State): void {
  mkdirSync(dirname(path), { recursive: true });
  const sorted = {
    ...state,
    bills: sortKeys(state.bills),
    hearings: sortKeys(state.hearings),
    impact: sortKeys(state.impact),
  };
  writeFileSync(`${path}.tmp`, `${JSON.stringify(sorted, null, 1)}\n`);
  renameSync(`${path}.tmp`, path);
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}
