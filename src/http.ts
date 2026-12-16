// GET with pacing, retry and backoff that never lets the developer token reach a log or error.

export class FetchError extends Error {
  override name = "FetchError";
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
export type SleepFn = (ms: number) => Promise<void>;

export const realSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export type FetcherOptions = {
  base?: string;
  maxRetries?: number;
  delaySeconds?: number;
  fetch?: FetchFn;
  sleep?: SleepFn;
  log?: (message: string) => void;
};

/**
 * Fetches the Legislature's `{base}/{path}/{token}` URLs politely: a pause between requests,
 * retries with exponential backoff on 429, 5xx and network errors, and Retry-After honored.
 * Every error message has the token replaced by `***`.
 */
export class Fetcher {
  requestCount = 0;
  private readonly base: string;
  private readonly maxRetries: number;
  private readonly delayMs: number;
  private readonly fetchFn: FetchFn;
  private readonly sleep: SleepFn;
  private readonly log: (message: string) => void;

  constructor(
    private readonly token: string,
    options: FetcherOptions = {},
  ) {
    this.base = (options.base ?? "https://glen.le.utah.gov").replace(/\/+$/, "");
    this.maxRetries = options.maxRetries ?? 4;
    this.delayMs = (options.delaySeconds ?? 0.5) * 1000;
    this.fetchFn = options.fetch ?? fetch;
    this.sleep = options.sleep ?? realSleep;
    this.log = options.log ?? ((m) => console.warn(m));
  }

  redact(text: string): string {
    return this.token ? text.split(this.token).join("***") : text;
  }

  /** GET an API path such as `bills/2027GS/billlist` and decode its JSON. */
  async apiJson(path: string): Promise<unknown> {
    const clean = path.replace(/^\/+|\/+$/g, "");
    const response = await this.get(`${this.base}/${clean}/${this.token}`, clean);
    try {
      return await response.json();
    } catch {
      throw new FetchError(`${clean}: response was not JSON`);
    }
  }

  /** GET a public document such as bill text or a fiscal note. */
  async document(url: string): Promise<{ contentType: string; body: Buffer }> {
    const response = await this.get(url, url);
    return {
      contentType: response.headers.get("content-type") ?? "",
      body: Buffer.from(await response.arrayBuffer()),
    };
  }

  private async get(url: string, label: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (this.requestCount > 0 && this.delayMs > 0) await this.sleep(this.delayMs);
      this.requestCount++;
      let problem: string;
      let waitMs: number | undefined;
      try {
        const response = await this.fetchFn(url, { signal: AbortSignal.timeout(60_000) });
        if (response.ok) return response;
        if (response.status === 401 || response.status === 403) {
          throw new FetchError(`${label}: HTTP ${response.status}; check UTAH_LEG_TOKEN`);
        }
        if (!RETRY_STATUS.has(response.status)) {
          throw new FetchError(`${label}: HTTP ${response.status}`);
        }
        problem = `HTTP ${response.status}`;
        waitMs = retryAfterMs(response);
      } catch (e) {
        if (e instanceof FetchError) throw e;
        problem = this.redact(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
      }
      if (attempt >= this.maxRetries) {
        throw new FetchError(`${label}: gave up after ${attempt + 1} tries (${problem})`);
      }
      const backoff = waitMs ?? 2 ** attempt * 1000 + Math.random() * 1000;
      this.log(`${label}: ${problem}, retrying in ${(backoff / 1000).toFixed(1)}s`);
      await this.sleep(backoff);
    }
  }
}

function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) * 1000 : undefined;
}
