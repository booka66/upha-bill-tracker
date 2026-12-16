import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { assess, ImpactError, validateDraft } from "../src/impact.ts";
import { type ImpactDraft, makeBill } from "../src/models.ts";
import { runOnce } from "../src/pipeline.ts";
import { CsvSink } from "../src/sinks.ts";
import { emptyState } from "../src/state.ts";
import { TABS } from "../src/tables.ts";
import { cfg, fixtureNow, fixtureSource, tempDir } from "./helpers.ts";

const good: ImpactDraft = {
  health_areas: ["Medicaid and CHIP"],
  populations: ["children enrolled in Medicaid"],
  direction: "positive",
  magnitude: "medium",
  confidence: "medium",
  rationale: "Section 26B-3-108 extends continuous eligibility. This reduces coverage gaps.",
  fiscal_note_summary: null,
};

function fakeClient(reply: (n: number) => { parsed_output: unknown; stop_reason: string }) {
  const parse = vi.fn(async () => reply(parse.mock.calls.length));
  return { client: { beta: { messages: { parse } } } as unknown as Anthropic, parse };
}

const bill = makeBill({
  number: "HB0012",
  title: "Medicaid Coverage Amendments",
  version: "Original",
});
const noDocs = { text: null, fiscalNote: null };

describe("impact drafts", () => {
  it("returns a draft that passes the schema and taxonomy", async () => {
    const { client, parse } = fakeClient(() => ({
      parsed_output: { ...good, health_areas: ["medicaid and chip"] },
      stop_reason: "end_turn",
    }));
    const draft = await assess(client, cfg.impact, bill, noDocs);
    expect(draft.health_areas).toEqual(["Medicaid and CHIP"]);
    expect(parse).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-sonnet-5-5", fallbacks: "default" }),
    );
  });

  it("rejects areas outside the taxonomy and malformed answers", () => {
    expect(() =>
      validateDraft({ ...good, health_areas: ["Astrology"] }, cfg.impact.health_areas),
    ).toThrow(ImpactError);
    expect(() => validateDraft({ ...good, direction: "great" }, cfg.impact.health_areas)).toThrow(
      ImpactError,
    );
    expect(() => validateDraft({ ...good, rationale: undefined }, cfg.impact.health_areas)).toThrow(
      ImpactError,
    );
  });

  it("treats a refusal or missing output as not assessed", async () => {
    const refused = fakeClient(() => ({ parsed_output: null, stop_reason: "refusal" }));
    await expect(assess(refused.client, cfg.impact, bill, noDocs)).rejects.toThrow(/declined/);
    const empty = fakeClient(() => ({ parsed_output: null, stop_reason: "end_turn" }));
    await expect(assess(empty.client, cfg.impact, bill, noDocs)).rejects.toThrow(ImpactError);
  });

  const run = (
    sink: CsvSink,
    claude: Anthropic | null,
    day: "day1" | "day2",
    state = emptyState(),
  ) =>
    runOnce({
      cfg,
      source: fixtureSource(day),
      sink,
      state,
      now: fixtureNow(day),
      mode: "test",
      plan: { fetchBills: true, fetchCalendar: true, reason: "test" },
      claude,
      notAssessedReason: claude ? "" : "no ANTHROPIC_API_KEY",
      log: () => {},
    });

  it("calls Claude once per bill version and reuses the cached draft afterwards", async () => {
    const { client, parse } = fakeClient(() => ({ parsed_output: good, stop_reason: "end_turn" }));
    const sink = new CsvSink(tempDir());
    const day1 = await run(sink, client, "day1");
    expect(parse).toHaveBeenCalledTimes(6);
    // Day 2: SB0045 has a new substitute and HB0400 is new; everything else is a cache hit.
    const day2 = await run(sink, client, "day2", day1.state);
    expect(parse).toHaveBeenCalledTimes(8);
    expect(day2.summary).toMatchObject({ draftsMade: 2, draftsReused: 5 });
    const tracker = await sink.read(TABS.tracker);
    const hb12 = tracker.find((r) => r.Bill === "HB0012");
    expect(hb12?.["Impact Direction (AI draft – needs review)"]).toBe("positive");
    expect(Object.keys(hb12 ?? {})).not.toContain("UPHA Position");
    expect(hb12?.["UPHA Position (manual)"]).toBe("");
  });

  it("an error on one bill doesn't stop the run and isn't cached", async () => {
    const { client } = fakeClient((n) =>
      n === 1
        ? { parsed_output: null, stop_reason: "refusal" }
        : { parsed_output: good, stop_reason: "end_turn" },
    );
    const result = await run(new CsvSink(tempDir()), client, "day1");
    expect(result.summary.draftsMade).toBe(5);
    expect(Object.keys(result.state.impact)).toHaveLength(5);
    expect(result.summary.errors.join()).toMatch(/AI draft: Claude declined/);
  });

  it("without an API key, the run succeeds and bills are marked not assessed", async () => {
    const sink = new CsvSink(tempDir());
    const result = await run(sink, null, "day1");
    expect(result.summary.notAssessed).toBe(6);
    const tracker = await sink.read(TABS.tracker);
    expect(
      tracker.every(
        (r) => r["Health Area (AI draft – needs review)"] === "not assessed (no ANTHROPIC_API_KEY)",
      ),
    ).toBe(true);
  });
});
