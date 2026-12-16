// Draft public health impact assessments from Claude. Drafts are for human reviewers only.
import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Config } from "./config.ts";
import { type Bill, type ImpactDraft, ImpactDraftSchema } from "./models.ts";
import type { BillDocuments } from "./sources/source.ts";

export class ImpactError extends Error {
  override name = "ImpactError";
}

/** Identifies the bill version a draft was made from. A new version means a new draft. */
export function versionKey(bill: Bill): string {
  return createHash("sha256")
    .update(`${bill.number}|${bill.version}|${bill.textUrl}`)
    .digest("hex")
    .slice(0, 16);
}

function systemPrompt(areas: string[]): string {
  return `You draft public health impact assessments of Utah bills for the Utah Public Health Association. Human reviewers check every draft before anyone relies on it.

Write in neutral, nonpartisan language. Describe likely effects on population health. Do not advocate for or against the bill, and do not characterize legislators or parties.

Fields:
- health_areas: one or more, chosen only from this list, spelled exactly as written: ${areas.join("; ")}.
- populations: the groups most directly affected, in plain words.
- direction: the likely net effect on public health: positive, negative, mixed or unclear.
- magnitude: how large the effect is likely to be across Utah's population: low, medium or high.
- confidence: how far the bill text supports your assessment: low, medium or high. Use low when the text is missing or vague.
- rationale: 2 to 3 sentences that cite specific provisions of the bill by section number or short quotation.
- fiscal_note_summary: 1 to 2 sentences summarizing the attached fiscal note, or null if none is attached.`;
}

function userContent(bill: Bill, docs: BillDocuments): Anthropic.Beta.BetaContentBlockParam[] {
  const header = [
    `Bill: ${bill.number} (${bill.version})`,
    `Title: ${bill.title}`,
    `Sponsor: ${bill.sponsor}`,
    `Description: ${bill.description}`,
    `Utah Code sections affected: ${bill.codeSections.join(", ") || "not listed"}`,
  ].join("\n");
  const body = docs.text
    ? `${header}\n\nBill text:\n${docs.text}`
    : `${header}\n\nThe bill text could not be retrieved. Assess from the description and set confidence to low.`;
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (docs.fiscalNote?.kind === "pdf") {
    blocks.push({
      type: "document",
      title: "Fiscal note",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: docs.fiscalNote.data.toString("base64"),
      },
    });
  }
  const fiscalText =
    docs.fiscalNote?.kind === "text" ? `\n\nFiscal note:\n${docs.fiscalNote.text}` : "";
  blocks.push({ type: "text", text: body + fiscalText });
  return blocks;
}

/** Checks Claude's answer against the schema and the configured health-area list. */
export function validateDraft(raw: unknown, areas: string[]): ImpactDraft {
  const parsed = ImpactDraftSchema.safeParse(raw);
  if (!parsed.success)
    throw new ImpactError(`response failed schema check: ${parsed.error.message}`);
  const canonical = new Map(areas.map((a) => [a.toLowerCase(), a]));
  const unknown = parsed.data.health_areas.filter((a) => !canonical.has(a.toLowerCase()));
  if (unknown.length)
    throw new ImpactError(`health areas not in the taxonomy: ${unknown.join(", ")}`);
  if (parsed.data.health_areas.length === 0) throw new ImpactError("no health areas given");
  return {
    ...parsed.data,
    health_areas: parsed.data.health_areas.map((a) => canonical.get(a.toLowerCase()) ?? a),
  };
}

/** One Claude call for one bill version. Throws ImpactError when no valid draft comes back. */
export async function assess(
  client: Anthropic,
  cfg: Config["impact"],
  bill: Bill,
  docs: BillDocuments,
): Promise<ImpactDraft> {
  const response = await client.beta.messages.parse({
    model: cfg.model,
    max_tokens: cfg.max_tokens,
    output_config: { effort: cfg.effort, format: betaZodOutputFormat(ImpactDraftSchema) },
    // If a safety classifier declines, the API retries on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: systemPrompt(cfg.health_areas),
    messages: [{ role: "user", content: userContent(bill, docs) }],
  });
  if (response.stop_reason === "refusal")
    throw new ImpactError("Claude declined to assess this bill");
  if (response.stop_reason === "max_tokens")
    throw new ImpactError("response was cut off (max_tokens)");
  if (!response.parsed_output) throw new ImpactError("no structured output in the response");
  return validateDraft(response.parsed_output, cfg.health_areas);
}
