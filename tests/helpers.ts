import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { fixtureFetch } from "../src/fixtures.ts";
import { Fetcher } from "../src/http.ts";
import { UtahSource } from "../src/sources/utah.ts";

export const cfg = loadConfig(join(import.meta.dirname, "..", "config.yaml"));

export function fixtureSource(day: "day1" | "day2"): UtahSource {
  const dir = join(import.meta.dirname, "..", "fixtures", day);
  return new UtahSource(
    new Fetcher("t", { fetch: fixtureFetch(dir), delaySeconds: 0, maxRetries: 0 }),
    cfg.session.id,
    () => {},
  );
}

export function fixtureNow(day: "day1" | "day2"): Date {
  return new Date(day === "day1" ? "2027-01-26T09:00:00-07:00" : "2027-02-03T09:00:00-07:00");
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "tracker-test-"));
}
