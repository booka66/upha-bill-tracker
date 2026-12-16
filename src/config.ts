// Loads config.yaml into typed settings. Every setting the README mentions lives here.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const isoDate = z.union([z.string(), z.date()]).transform((v, ctx) => {
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : v;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    ctx.addIssue({ code: "custom", message: "use YYYY-MM-DD" });
  }
  return s;
});

export const ConfigSchema = z.object({
  session: z.object({
    id: z.string(),
    start: isoDate,
    end: isoDate,
    timezone: z.string().default("America/Denver"),
  }),
  polling: z
    .object({
      // The Legislature's guidance is the floor: bills hourly, calendars 3 times a day.
      bills_min_minutes: z.number().min(60).default(60),
      calendar_min_minutes: z.number().min(480).default(480),
      request_delay_seconds: z.number().min(0).default(0.5),
      max_retries: z.number().int().min(0).default(4),
      hearing_lookahead_days: z.number().int().min(1).default(14),
    })
    .prefault({}),
  relevance: z.object({
    include_at: z.number().default(3),
    review_at: z.number().default(1),
    committees: z.object({ points: z.number(), names: z.array(z.string()) }),
    code: z.array(z.object({ prefix: z.string(), points: z.number(), label: z.string() })),
    keywords: z.object({
      title_points: z.number(),
      description_points: z.number(),
      terms: z.array(z.string()),
    }),
    negative_keywords: z
      .object({ points: z.number(), terms: z.array(z.string()) })
      .prefault({ points: 0, terms: [] }),
  }),
  impact: z.object({
    enabled: z.boolean().default(true),
    model: z.string().default("claude-sonnet-5-5"),
    effort: z.enum(["low", "medium", "high"]).default("medium"),
    max_tokens: z.number().int().default(16000),
    health_areas: z.array(z.string()).min(1),
  }),
});
export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(path: string): Config {
  return ConfigSchema.parse(parse(readFileSync(path, "utf8")));
}
