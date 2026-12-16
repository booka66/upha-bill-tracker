// Offline mode: answers API requests from saved files instead of the Legislature's server.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FetchFn } from "./http.ts";

/** Serves fixture files for API URLs: `bills/2027GS/billlist/<token>` -> `<dir>/bills/2027GS/billlist.json`. */
export function fixtureFetch(dir: string): FetchFn {
  return async (url) => {
    const u = new URL(url);
    if (u.hostname !== "glen.le.utah.gov") return new Response("not in fixtures", { status: 404 });
    const path = u.pathname.replace(/^\/+/, "").split("/").slice(0, -1).join("/");
    const file = join(dir, `${path}.json`);
    return existsSync(file)
      ? new Response(readFileSync(file), { headers: { "content-type": "application/json" } })
      : new Response("not in fixtures", { status: 404 });
  };
}
