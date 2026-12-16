// Posts the digest to a Slack incoming webhook, or any URL that accepts {"text": "..."}.

export async function postDigest(
  url: string,
  digest: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: digest }),
      signal: AbortSignal.timeout(30_000),
    });
    return res.ok ? null : `webhook returned HTTP ${res.status}`;
  } catch (e) {
    return `webhook failed: ${e instanceof Error ? e.name : "error"}`;
  }
}
