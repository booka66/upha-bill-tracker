import { describe, expect, it } from "vitest";
import { Fetcher } from "../src/http.ts";

const TOKEN = "secret-token-123";

function server(responses: (Response | Error)[]) {
  const urls: string[] = [];
  const sleeps: number[] = [];
  const fetchFn = async (url: string) => {
    urls.push(url);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? new Response("{}", { status: 200 });
  };
  return { urls, sleeps, sleep: async (ms: number) => void sleeps.push(ms), fetchFn };
}

describe("Fetcher", () => {
  it("puts the token at the end of the path and decodes JSON", async () => {
    const s = server([new Response('{"bills":[]}')]);
    const f = new Fetcher(TOKEN, { fetch: s.fetchFn, sleep: s.sleep, delaySeconds: 0 });
    expect(await f.apiJson("bills/2027GS/billlist")).toEqual({ bills: [] });
    expect(s.urls).toEqual([`https://glen.le.utah.gov/bills/2027GS/billlist/${TOKEN}`]);
  });

  it("retries 503 and 429 with backoff, honoring Retry-After", async () => {
    const s = server([
      new Response("", { status: 503 }),
      new Response("", { status: 429, headers: { "retry-after": "7" } }),
      new Response("{}"),
    ]);
    const f = new Fetcher(TOKEN, {
      fetch: s.fetchFn,
      sleep: s.sleep,
      delaySeconds: 0,
      log: () => {},
    });
    await f.apiJson("legcal");
    expect(s.urls).toHaveLength(3);
    expect(s.sleeps[0]).toBeGreaterThanOrEqual(1000);
    expect(s.sleeps[0]).toBeLessThan(2000);
    expect(s.sleeps[1]).toBe(7000);
  });

  it("gives up after max retries and never puts the token in the error", async () => {
    const s = server([
      new Error(`connect failed for /legcal/${TOKEN}`),
      new Error(`again ${TOKEN}`),
    ]);
    const logs: string[] = [];
    const f = new Fetcher(TOKEN, {
      fetch: s.fetchFn,
      sleep: s.sleep,
      delaySeconds: 0,
      maxRetries: 1,
      log: (m) => logs.push(m),
    });
    const err = await f.apiJson("legcal").catch((e: Error) => e);
    expect(String(err)).toMatch(/gave up after 2 tries/);
    expect(String(err)).not.toContain(TOKEN);
    expect(logs.join()).not.toContain(TOKEN);
  });

  it("does not retry a bad token", async () => {
    const s = server([new Response("", { status: 401 })]);
    const f = new Fetcher(TOKEN, { fetch: s.fetchFn, sleep: s.sleep, delaySeconds: 0 });
    await expect(f.apiJson("legcal")).rejects.toThrow(/check UTAH_LEG_TOKEN/);
    expect(s.urls).toHaveLength(1);
  });

  it("pauses between requests", async () => {
    const s = server([]);
    const f = new Fetcher(TOKEN, { fetch: s.fetchFn, sleep: s.sleep, delaySeconds: 0.5 });
    await f.apiJson("a");
    await f.apiJson("b");
    expect(s.sleeps).toEqual([500]);
  });
});
