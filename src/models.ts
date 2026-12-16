// The tracker's own vocabulary. Nothing here knows Utah's JSON field names.
import { z } from "zod";

/** Where a bill ended up. A later event replaces an earlier one (enrolled, then signed). */
export const OUTCOMES = [
  "enrolled",
  "signed",
  "vetoed",
  "became law without signature",
  "failed",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** One bill, or one unnumbered bill file, as of its last fetch. */
export const BillSchema = z.object({
  number: z.string(),
  numbered: z.boolean().default(true),
  updateTime: z.string().default(""),
  title: z.string().default(""),
  description: z.string().default(""),
  sponsor: z.string().default(""),
  floorSponsor: z.string().default(""),
  version: z.string().default(""),
  committee: z.string().default(""),
  status: z.string().default(""),
  lastAction: z.string().default(""),
  lastActionDate: z.string().default(""),
  codeSections: z.array(z.string()).default([]),
  passedHouse: z.boolean().default(false),
  passedSenate: z.boolean().default(false),
  outcome: z.enum(OUTCOMES).nullable().default(null),
  billUrl: z.string().default(""),
  fiscalNoteUrl: z.string().default(""),
  textUrl: z.string().default(""),
});
export type Bill = z.infer<typeof BillSchema>;

/** Builds a Bill from the fields a source knows, defaulting the rest. */
export function makeBill(fields: z.input<typeof BillSchema>): Bill {
  return BillSchema.parse(fields);
}

export type Hearing = { when: string; committee: string; location: string };

export function hearingText(h: Hearing | undefined): string {
  return h ? [h.when, h.committee, h.location].filter(Boolean).join(" | ") : "";
}

export type Relevance = "include" | "review" | "exclude";

export const CHANGE_TYPES = {
  newBill: "new bill",
  status: "status or last action",
  version: "new substitute or version",
  committee: "committee referral",
  hearing: "hearing scheduled",
  passedChamber: "passed a chamber",
  finalAction: "enrolled, signed, vetoed or law without signature",
  failed: "failed",
} as const;
export type ChangeType = (typeof CHANGE_TYPES)[keyof typeof CHANGE_TYPES];

export type Change = {
  bill: string;
  type: ChangeType;
  field: string;
  old: string;
  new: string;
  summary: string;
};

/** Claude's draft assessment. Field names are what Claude is asked to return. */
export const ImpactDraftSchema = z.object({
  health_areas: z.array(z.string()),
  populations: z.array(z.string()),
  direction: z.enum(["positive", "negative", "mixed", "unclear"]),
  magnitude: z.enum(["low", "medium", "high"]),
  confidence: z.enum(["low", "medium", "high"]),
  rationale: z.string(),
  fiscal_note_summary: z.string().nullable(),
});
export type ImpactDraft = z.infer<typeof ImpactDraftSchema>;
