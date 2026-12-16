// An in-memory Google Sheet that understands the few A1 ranges SheetSink uses.
import type { SheetsApi } from "../src/sinks.ts";

type Write = { tab: string; row: number; col: number; value: string };

const col = (letters: string) =>
  [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

function parseRange(range: string) {
  const m = range.match(/^'((?:[^']|'')+)'(?:!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?)?$/);
  if (!m) throw new Error(`bad range ${range}`);
  return {
    tab: (m[1] ?? "").replace(/''/g, "'"),
    c1: m[2] ? col(m[2]) : null,
    r1: m[3] ? Number(m[3]) : null,
    c2: m[4] ? col(m[4]) : null,
    r2: m[5] ? Number(m[5]) : null,
  };
}

type FakeRequest = {
  addSheet?: { properties: { title: string } };
  deleteDimension?: { range: { sheetId: number; startIndex: number } };
};

export class FakeSheet {
  tabs = new Map<string, string[][]>();
  ids = new Map<string, number>();
  writes: Write[] = [];
  /** Called once before the next key-column check, to simulate a person editing mid-run. */
  beforeKeyCheck: (() => void) | null = null;

  grid(tab: string): string[][] {
    if (!this.tabs.has(tab)) this.tabs.set(tab, []);
    return this.tabs.get(tab) as string[][];
  }

  private set(tab: string, row: number, c: number, value: string) {
    const g = this.grid(tab);
    while (g.length < row) g.push([]);
    const r = g[row - 1] as string[];
    while (r.length <= c) r.push("");
    r[c] = value;
    this.writes.push({ tab, row, col: c, value });
  }

  private write(range: string, values: unknown[][]) {
    const { tab, c1, r1 } = parseRange(range);
    for (const [i, cells] of values.entries()) {
      for (const [j, v] of cells.entries()) this.set(tab, (r1 ?? 1) + i, (c1 ?? 0) + j, String(v));
    }
  }

  api(): SheetsApi {
    const self = this;
    const values = {
      async get({ range }: { range: string }) {
        const { tab, c1, c2 } = parseRange(range);
        if (c1 !== null && c1 === c2 && self.beforeKeyCheck) {
          const f = self.beforeKeyCheck;
          self.beforeKeyCheck = null;
          f();
        }
        const g = self.grid(tab);
        const rows = c1 === null ? g : g.map((r) => [r[c1] ?? ""]);
        return { data: { values: rows.map((r) => [...r]) } };
      },
      async batchUpdate({
        requestBody,
      }: {
        requestBody: { data: { range: string; values: unknown[][] }[] };
      }) {
        for (const d of requestBody.data) self.write(d.range, d.values);
        return { data: {} };
      },
      async update({
        range,
        requestBody,
      }: {
        range: string;
        requestBody: { values: unknown[][] };
      }) {
        self.write(range, requestBody.values);
        return { data: {} };
      },
      async append({
        range,
        requestBody,
      }: {
        range: string;
        requestBody: { values: unknown[][] };
      }) {
        const { tab } = parseRange(range);
        const start = self.grid(tab).length + 1;
        for (const [i, cells] of requestBody.values.entries()) {
          for (const [j, v] of cells.entries()) self.set(tab, start + i, j, String(v));
        }
        return { data: {} };
      },
    };
    const spreadsheets = {
      values,
      async get() {
        return {
          data: {
            sheets: [...self.ids].map(([title, sheetId]) => ({ properties: { title, sheetId } })),
          },
        };
      },
      async batchUpdate({ requestBody }: { requestBody: { requests: FakeRequest[] } }) {
        const replies: unknown[] = [];
        for (const r of requestBody.requests) {
          if (r.addSheet) {
            const id = self.ids.size + 1;
            self.ids.set(r.addSheet.properties.title, id);
            self.grid(r.addSheet.properties.title);
            replies.push({ addSheet: { properties: { sheetId: id } } });
          } else if (r.deleteDimension) {
            const { sheetId, startIndex } = r.deleteDimension.range;
            const tab = [...self.ids].find(([, id]) => id === sheetId)?.[0] as string;
            self.grid(tab).splice(startIndex, 1);
            replies.push({});
          }
        }
        return { data: { replies } };
      },
    };
    return { spreadsheets } as unknown as SheetsApi;
  }
}
