// Where the tables go: a Google Sheet, or CSV files in out/ when no Google credentials are set.
// Both apply the same TabPlan from tables.ts, so the manual-column rules are the same in each.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { sheets_v4 } from "googleapis";
import { parseCsv, toCsv } from "./csv.ts";
import { KEY, LINK_LABELS, type Row, TABS, type TabPlan } from "./tables.ts";

export type TabName = (typeof TABS)[keyof typeof TABS];

export interface Sink {
  /** Current rows of a tab, keyed by header. Empty if the tab doesn't exist yet. */
  read(tab: TabName): Promise<Row[]>;
  /** Applies a plan to a tab whose standard columns are `columns`. Unknown columns are kept. */
  apply(tab: TabName, columns: string[], plan: TabPlan): Promise<void>;
  /** Adds rows to the end of a log tab. */
  append(tab: TabName, columns: string[], rows: Row[]): Promise<void>;
}

function rowsFromGrid(grid: string[][]): { header: string[]; rows: Row[] } {
  const [header = [], ...body] = grid;
  return {
    header,
    rows: body.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""]))),
  };
}

function mergedHeader(existing: string[], columns: string[]): string[] {
  return [...existing, ...columns.filter((c) => !existing.includes(c))];
}

const CSV_FILES: Record<TabName, string> = {
  [TABS.tracker]: "tracker.csv",
  [TABS.review]: "review_queue.csv",
  [TABS.changes]: "changes.csv",
  [TABS.runLog]: "run_log.csv",
};

export class CsvSink implements Sink {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private path(tab: TabName): string {
    return join(this.dir, CSV_FILES[tab]);
  }

  private grid(tab: TabName): string[][] {
    const p = this.path(tab);
    return existsSync(p) ? parseCsv(readFileSync(p, "utf8")) : [];
  }

  async read(tab: TabName): Promise<Row[]> {
    return rowsFromGrid(this.grid(tab)).rows;
  }

  async apply(tab: TabName, columns: string[], plan: TabPlan): Promise<void> {
    const { header: old, rows } = rowsFromGrid(this.grid(tab));
    const header = mergedHeader(old, columns);
    const deletes = new Set(plan.deletes);
    const kept = rows
      .filter((r) => !deletes.has((r[KEY] ?? "").trim()))
      .map((r) => ({ ...r, ...(plan.updates.get((r[KEY] ?? "").trim()) ?? {}) }));
    const all = [...kept, ...plan.appends];
    writeFileSync(
      this.path(tab),
      toCsv([header, ...all.map((r) => header.map((h) => r[h] ?? ""))]),
    );
  }

  async append(tab: TabName, columns: string[], rows: Row[]): Promise<void> {
    const { header: old, rows: existing } = rowsFromGrid(this.grid(tab));
    const header = mergedHeader(old, columns);
    const all = [...existing, ...rows];
    writeFileSync(
      this.path(tab),
      toCsv([header, ...all.map((r) => header.map((h) => r[h] ?? ""))]),
    );
  }
}

/** The parts of the Sheets API this sink uses, so tests can pass a fake. */
export type SheetsApi = Pick<sheets_v4.Sheets, "spreadsheets">;

function a1Column(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** A URL in a link column becomes a short clickable label, so no address is cut off. */
function toCell(column: string, value: string): string {
  const label = LINK_LABELS[column];
  if (!label || !/^https?:\/\//.test(value)) return value;
  return `=HYPERLINK("${value.replace(/"/g, '""')}","${label}")`;
}

function fromCell(column: string, cell: string): string {
  if (!LINK_LABELS[column]) return cell;
  const m = cell.match(/^=HYPERLINK\("((?:[^"]|"")*)"/i);
  return m?.[1] ? m[1].replace(/""/g, '"') : cell;
}

const quoteTab = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

/**
 * Writes to a Google Sheet cell by cell. Existing rows only get their automatic cells written,
 * and only where the value changed. The Bill column of an existing row is never written, and
 * before deleting a row we re-read its Bill cell, so a person sorting mid-run can't make us
 * delete or relabel the wrong row. Link columns are written as HYPERLINK formulas (see toCell)
 * and read back as plain URLs.
 */
export class SheetSink implements Sink {
  private sheetIds = new Map<string, number>();

  constructor(
    private readonly api: SheetsApi,
    private readonly spreadsheetId: string,
  ) {}

  private async sheetId(tab: TabName): Promise<number> {
    if (this.sheetIds.size === 0) {
      const meta = await this.api.spreadsheets.get({
        spreadsheetId: this.spreadsheetId,
        fields: "sheets.properties",
      });
      for (const s of meta.data.sheets ?? []) {
        if (s.properties?.title != null && s.properties.sheetId != null)
          this.sheetIds.set(s.properties.title, s.properties.sheetId);
      }
    }
    const known = this.sheetIds.get(tab);
    if (known !== undefined) return known;
    const res = await this.api.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] },
    });
    const id = res.data.replies?.[0]?.addSheet?.properties?.sheetId;
    if (id == null) throw new Error(`could not create tab ${tab}`);
    this.sheetIds.set(tab, id);
    return id;
  }

  /** The tab's cells as shown, except link columns, which hold the cell as written (the formula). */
  private async grid(tab: TabName): Promise<string[][]> {
    await this.sheetId(tab);
    const get = (valueRenderOption: string) =>
      this.api.spreadsheets.values
        .get({ spreadsheetId: this.spreadsheetId, range: quoteTab(tab), valueRenderOption })
        .then((res) => (res.data.values ?? []).map((r) => r.map((c) => String(c ?? ""))));
    const [shown, written] = await Promise.all([get("FORMATTED_VALUE"), get("FORMULA")]);
    const header = shown[0] ?? [];
    return shown.map((cells, r) =>
      r === 0
        ? cells
        : cells.map((c, i) => (LINK_LABELS[header[i] ?? ""] ? (written[r]?.[i] ?? c) : c)),
    );
  }

  async read(tab: TabName): Promise<Row[]> {
    const rows = rowsFromGrid(await this.grid(tab)).rows;
    return rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([h, v]) => [h, fromCell(h, v)])),
    );
  }

  async apply(tab: TabName, columns: string[], plan: TabPlan, retried = false): Promise<void> {
    const grid = await this.grid(tab);
    const oldHeader = grid[0] ?? [];
    const header = mergedHeader(oldHeader, columns);
    const keyCol = header.indexOf(KEY);
    const data: sheets_v4.Schema$ValueRange[] = [];
    const formulas: sheets_v4.Schema$ValueRange[] = [];
    const cell = (c: number, row: number) => `${quoteTab(tab)}!${a1Column(c)}${row}`;
    if (header.length !== oldHeader.length) {
      data.push({ range: `${quoteTab(tab)}!A1`, values: [header] });
    }

    // Automatic cells of existing rows, only where the value changed.
    const rowsOf = new Map<string, number[]>();
    grid.slice(1).forEach((cells, i) => {
      const key = (cells[keyCol] ?? "").trim();
      if (key) rowsOf.set(key, [...(rowsOf.get(key) ?? []), i + 2]);
    });
    for (const [key, cells] of plan.updates) {
      for (const sheetRow of rowsOf.get(key) ?? []) {
        const current = grid[sheetRow - 1] ?? [];
        for (const [col, value] of Object.entries(cells)) {
          const c = header.indexOf(col);
          const written = toCell(col, value);
          if (c < 0 || c === keyCol || (current[c] ?? "") === written) continue;
          (written === value ? data : formulas).push({
            range: cell(c, sheetRow),
            values: [[written]],
          });
        }
      }
    }
    // New rows go right after the last row we read.
    if (plan.appends.length) {
      const first = grid.length + 1 + (grid.length === 0 ? 1 : 0);
      data.push({
        range: `${quoteTab(tab)}!A${first}`,
        values: plan.appends.map((r) => header.map((h) => (LINK_LABELS[h] ? "" : (r[h] ?? "")))),
      });
      plan.appends.forEach((r, i) => {
        header.forEach((h, c) => {
          const written = toCell(h, r[h] ?? "");
          if (LINK_LABELS[h] && written)
            formulas.push({ range: cell(c, first + i), values: [[written]] });
        });
      });
    }

    // If someone sorted or inserted rows since we read, start over rather than write to the wrong rows.
    if (!(await this.keysUnchanged(tab, grid, keyCol))) {
      if (retried) throw new Error(`${tab}: rows kept moving while writing; will try next run`);
      return this.apply(tab, columns, plan, true);
    }
    if (data.length) {
      await this.api.spreadsheets.values.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { valueInputOption: "RAW", data },
      });
    }
    // Only link formulas are written as if typed; everything else stays literal text.
    if (formulas.length) {
      await this.api.spreadsheets.values.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { valueInputOption: "USER_ENTERED", data: formulas },
      });
    }

    const toDelete = plan.deletes.flatMap((k) => (rowsOf.get(k) ?? []).map((r) => ({ k, r })));
    if (toDelete.length) await this.deleteRows(tab, keyCol, toDelete);
  }

  private async keysUnchanged(tab: TabName, grid: string[][], keyCol: number): Promise<boolean> {
    if (keyCol < 0 || grid.length === 0) return true;
    const col = a1Column(keyCol);
    const res = await this.api.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${quoteTab(tab)}!${col}1:${col}${grid.length}`,
    });
    const now = (res.data.values ?? []).map((r) => String(r[0] ?? ""));
    return grid.every((cells, i) => (cells[keyCol] ?? "") === (now[i] ?? ""));
  }

  private async deleteRows(
    tab: TabName,
    keyCol: number,
    rows: { k: string; r: number }[],
  ): Promise<void> {
    const col = a1Column(keyCol);
    const res = await this.api.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${quoteTab(tab)}!${col}:${col}`,
    });
    const keysNow = (res.data.values ?? []).map((r) => String(r[0] ?? "").trim());
    const sheetId = await this.sheetId(tab);
    const requests = rows
      .filter(({ k, r }) => keysNow[r - 1] === k)
      .sort((a, b) => b.r - a.r)
      .map(({ r }) => ({
        deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: r - 1, endIndex: r } },
      }));
    if (requests.length) {
      await this.api.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { requests },
      });
    }
  }

  async append(tab: TabName, columns: string[], rows: Row[]): Promise<void> {
    if (!rows.length) return;
    const grid = await this.grid(tab);
    const header = mergedHeader(grid[0] ?? [], columns);
    if (header.length !== (grid[0] ?? []).length) {
      await this.api.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${quoteTab(tab)}!A1`,
        valueInputOption: "RAW",
        requestBody: { values: [header] },
      });
    }
    await this.api.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: quoteTab(tab),
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: rows.map((r) => header.map((h) => r[h] ?? "")) },
    });
  }
}
