// The only file that knows the Utah Legislature's API.
//
// The Legislature does not publish its JSON field names. Each field below lists the name seen in
// real responses (checked 2026-12-16) first, then older guesses. `tracker verify-schema` fetches
// real data and reports each field none of whose names appear; fix one by adding the new name.
import { z } from "zod";
import type { Fetcher } from "../http.ts";
import { type Bill, type Hearing, makeBill, type Outcome } from "../models.ts";
import type { BillDocuments, BillSource } from "./source.ts";

export const FIELDS = {
  billList: {
    container: ["bills", "billList", "list"],
    number: ["number", "billNumber", "bill"],
    updateTime: ["updatetime", "updateTime", "lastUpdate", "updated"],
  },
  bill: {
    number: ["billNumber", "number", "bill"],
    title: ["shortTitle", "title"],
    description: ["generalProvisions", "description", "generalProvision"],
    sponsor: ["primeSponsorName", "sponsor", "primeSponsor"],
    floorSponsor: ["floorSponsorName", "floorSponsor"],
    // The API has no status field; where the bill sits now is the closest thing.
    status: ["lastActionOwner", "status"],
    lastAction: ["lastAction", "lastActionDescription"],
    lastActionDate: ["lastActionDate", "lastActionTime"],
    actions: ["actionHistoryList", "actionHistory", "actions"],
    versions: ["billVersionList", "versions", "billVersions"],
  },
  action: {
    date: ["actionDate", "date"],
    description: ["description", "action", "actionDescription"],
    owner: ["owner", "location", "actionOwner"],
  },
  version: {
    label: ["subVersion", "subNumber", "substitute", "versionLabel", "version"],
    sections: ["sectionAffectedList", "sectionAffected", "codeSections"],
    docs: ["billDocs", "documents", "docs"],
  },
  section: { code: ["secNo", "section", "sectionNumber"] },
  doc: { url: ["url", "docUrl", "link"], type: ["fileType", "type", "format"] },
  // The file list holds only bills not yet numbered; a numbered bill leaves it for the bill list.
  fileList: {
    container: ["files", "fileList", "list"],
    id: ["trackingID", "fileName", "id"],
    title: ["shortTitle", "title"],
    sponsor: ["sponsor", "primeSponsorName"],
  },
  // mtgTime is one value such as "2027-01-28T14:00:00.000Z" holding both the day and the time.
  meeting: {
    container: ["items", "meetings"],
    id: ["mtgID", "meetingID", "id"],
    committee: ["committee", "committeeName"],
    time: ["mtgTime", "startTime", "time"],
    location: ["mtgPlace", "location", "room"],
  },
} as const;

/** Action wording that marks a milestone, checked in this order. Later actions win. */
const MILESTONES: { pattern: RegExp; event: "passed" | Outcome }[] = [
  { pattern: /governor signed/i, event: "signed" },
  { pattern: /governor vetoed/i, event: "vetoed" },
  {
    pattern: /without (the )?(governor'?s )?signature|w\/o (governor'?s )?signature/i,
    event: "became law without signature",
  },
  { pattern: /enrolled/i, event: "enrolled" },
  { pattern: /passed (3rd|third) reading/i, event: "passed" },
  {
    pattern:
      /(3rd|third) reading.*\bfailed\b|^(house|senate)\s*\/\s*(failed|filed)\b|strike enacting clause|not passed/i,
    event: "failed",
  },
];

const SITE = "https://le.utah.gov";

type Raw = Record<string, unknown>;
const RawObject = z.record(z.string(), z.unknown());

function asObject(v: unknown): Raw | null {
  const parsed = RawObject.safeParse(v);
  return parsed.success && !Array.isArray(v) ? parsed.data : null;
}

/** The value of the first listed key present on `obj`. */
export function pick(obj: Raw | null, keys: readonly string[]): unknown {
  if (!obj) return undefined;
  for (const k of keys) if (k in obj && obj[k] !== null && obj[k] !== undefined) return obj[k];
  return undefined;
}

/** Turns a string, number, name object or list into display text. */
function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(", ");
  const o = asObject(v);
  return o ? text(pick(o, ["fullName", "name", "displayName", "description"])) : "";
}

function list(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  const o = asObject(v);
  return o ? [o] : [];
}

/** The array of records in a list response, whether bare or wrapped in an object. */
function records(json: unknown, container: readonly string[]): Raw[] {
  const rows = Array.isArray(json) ? json : list(pick(asObject(json), container));
  return rows.map(asObject).filter((r): r is Raw => r !== null);
}

/** "H.B. 12" becomes "HB0012" and "H.J.R. 1" becomes "HJR001": the API pads every number to 6 characters. */
export function normalizeNumber(raw: string): string {
  const m = raw
    .replace(/[.\s]/g, "")
    .toUpperCase()
    .match(/^([A-Z]+)0*(\d+)$/);
  if (!m?.[1] || !m[2]) return raw.trim();
  return `${m[1]}${m[2].padStart(Math.max(1, 6 - m[1].length), "0")}`;
}

const BILL_IN_TEXT = /\b([HS])\.?\s?(B|JR|CR|R)\.?\s?(\d{1,4})\b/gi;

function billsMentioned(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof v === "string") {
    for (const m of v.matchAll(BILL_IN_TEXT)) out.add(normalizeNumber(`${m[1]}${m[2]}${m[3]}`));
  } else if (Array.isArray(v)) {
    for (const x of v) billsMentioned(x, out);
  } else {
    const o = asObject(v);
    if (o) for (const x of Object.values(o)) billsMentioned(x, out);
  }
  return out;
}

/** "2027-01-28", "01/28/2027" or an ISO time become "2027-01-28"; anything else, null. */
export function parseDay(raw: string): string | null {
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (us) return `${us[3]}-${us[1]?.padStart(2, "0")}-${us[2]?.padStart(2, "0")}`;
  return null;
}

/**
 * "2027-01-28T14:00:00.000Z" becomes "2:00 PM". The trailing Z is ignored: the calendar's
 * times read as Utah wall-clock times (a guess, see ASSUMPTIONS.md).
 */
export function clockTime(raw: string): string {
  const m = raw.match(/T(\d{1,2}):(\d{2})/);
  if (!m) return "";
  const h = Number(m[1]);
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** mtgTime with the hour padded, since the API writes "T9:00" as well as "T13:30". */
function sortKey(meeting: Raw): string {
  return text(pick(meeting, FIELDS.meeting.time)).replace(/T(\d):/, "T0$1:");
}

function absolute(url: string): string {
  if (!url) return "";
  return url.startsWith("http") ? url : `${SITE}/${url.replace(/^\/+/, "")}`;
}

function sectionCodes(v: unknown): string[] {
  if (typeof v === "string") return v.split(/[,;\s]+/).filter(Boolean);
  return list(v)
    .flatMap((s) =>
      typeof s === "string" ? [s.trim()] : [text(pick(asObject(s), FIELDS.section.code))],
    )
    .filter(Boolean);
}

/** Maps one bill-detail response to a Bill. Pure, so tests can feed it fixture JSON. */
export function parseBill(
  json: unknown,
  number: string,
  updateTime: string,
  session: string,
): Bill {
  const raw = asObject(json) ?? {};
  const f = FIELDS.bill;
  const year = session.slice(0, 4);
  const actions = list(pick(raw, f.actions))
    .map(asObject)
    .filter((a): a is Raw => a !== null)
    .map((a) => ({
      date: text(pick(a, FIELDS.action.date)),
      description: text(pick(a, FIELDS.action.description)),
      owner: text(pick(a, FIELDS.action.owner)),
    }));
  const versions = list(pick(raw, f.versions))
    .map(asObject)
    .filter((v): v is Raw => v !== null);
  const latest = versions.find((v) => v.activeVersion === true) ?? versions.at(-1) ?? null;
  const lastActionRecord = actions.at(-1);

  let passedHouse = false;
  let passedSenate = false;
  let outcome: Outcome | null = null;
  for (const a of actions) {
    const event = MILESTONES.find((m) => m.pattern.test(a.description))?.event;
    if (event === "passed") {
      const chamber = chamberOf(a.description) ?? chamberOf(a.owner);
      if (chamber === "house") passedHouse = true;
      if (chamber === "senate") passedSenate = true;
    } else if (event) {
      outcome = event;
    }
  }

  const docsOf = (v: Raw | null) =>
    list(pick(v, FIELDS.version.docs))
      .map(asObject)
      .filter((d): d is Raw => d !== null)
      .map((d) => ({ type: text(pick(d, FIELDS.doc.type)), url: text(pick(d, FIELDS.doc.url)) }));
  const docs = versions.flatMap(docsOf);
  const isBillText = (d: { url: string }) => /\/bills\//i.test(d.url) && /\.xml$/i.test(d.url);
  // Bill text is the enrolled copy once there is one, else the current version's XML.
  const textDoc =
    docs.find((d) => isBillText(d) && /enrolled/i.test(d.type)) ??
    docsOf(latest).find(isBillText) ??
    docs.filter(isBillText).at(-1);
  const fiscalNotes = docs.filter((d) => /^PubFN$/i.test(d.type));
  const fiscalNote = fiscalNotes.find((d) => /\.html?$/i.test(d.url)) ?? fiscalNotes[0];

  return makeBill({
    number,
    updateTime,
    title: text(pick(raw, f.title)),
    description: text(pick(raw, f.description)),
    sponsor: text(pick(raw, f.sponsor)),
    floorSponsor: text(pick(raw, f.floorSponsor)),
    version: versionLabel(latest, versions.length),
    committee: committeeFromActions(actions),
    status: text(pick(raw, f.status)) || (lastActionRecord?.owner ?? ""),
    lastAction: text(pick(raw, f.lastAction)) || (lastActionRecord?.description ?? ""),
    lastActionDate: text(pick(raw, f.lastActionDate)) || (lastActionRecord?.date ?? ""),
    codeSections: sectionCodes(pick(latest, FIELDS.version.sections)),
    passedHouse,
    passedSenate,
    outcome,
    billUrl: `${SITE}/~${year}/bills/static/${number}.html`,
    fiscalNoteUrl: absolute(fiscalNote?.url ?? ""),
    textUrl: absolute(textDoc?.url ?? ""),
  });
}

function chamberOf(text: string): "house" | "senate" | null {
  const m = text.match(/^\s*(house|senate)\b/i);
  return m ? (m[1]?.toLowerCase() as "house" | "senate") : null;
}

function versionLabel(latest: Raw | null, count: number): string {
  const label = text(pick(latest, FIELDS.version.label));
  if (/^\d+$/.test(label)) return Number(label) === 0 ? "Original" : `Substitute ${Number(label)}`;
  if (label) return label;
  return count > 1 ? `Version ${count}` : "Original";
}

/** The standing committee the bill was last sent to. Rules committees only schedule bills. */
function committeeFromActions(actions: { description: string; owner: string }[]): string {
  for (const a of [...actions].reverse()) {
    if (/to standing committee/i.test(a.description)) return a.owner;
    const m = a.description.match(/referr?ed to (the )?(.+?committee)/i);
    if (m?.[2]) return m[2].trim();
  }
  return "";
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

export class UtahSource implements BillSource {
  constructor(
    private readonly fetcher: Fetcher,
    private readonly session: string,
    private readonly log: (message: string) => void = (m) => console.warn(m),
  ) {}

  async listBills(): Promise<Map<string, string>> {
    const json = await this.fetcher.apiJson(`bills/${this.session}/billlist`);
    const out = new Map<string, string>();
    for (const r of records(json, FIELDS.billList.container)) {
      const number = text(pick(r, FIELDS.billList.number));
      if (number) out.set(normalizeNumber(number), text(pick(r, FIELDS.billList.updateTime)));
    }
    return out;
  }

  async getBill(number: string, updateTime: string): Promise<Bill> {
    const json = await this.fetcher.apiJson(`bills/${this.session}/${number}`);
    return parseBill(json, number, updateTime, this.session);
  }

  async listUnnumbered(): Promise<Bill[]> {
    const json = await this.fetcher.apiJson(`bills/${this.session}/filelist`);
    const f = FIELDS.fileList;
    return records(json, f.container)
      .map((r) => ({ r, id: text(pick(r, f.id)) }))
      .filter(({ id }) => id)
      .map(({ r, id }) =>
        makeBill({
          number: `Unnumbered ${id}`,
          numbered: false,
          title: text(pick(r, f.title)),
          sponsor: text(pick(r, f.sponsor)),
          status: "Not yet numbered",
        }),
      );
  }

  async upcomingHearings(today: string, days: number): Promise<Map<string, Hearing>> {
    const last = addDays(today, days);
    const meetings = records(await this.fetcher.apiJson("legcal"), FIELDS.meeting.container);
    const out = new Map<string, Hearing>();
    const f = FIELDS.meeting;
    const upcoming = meetings
      .filter((m) => text(pick(m, f.committee)))
      .map((m) => ({ m, day: parseDay(text(pick(m, f.time))) }))
      .filter(
        (x): x is { m: Raw; day: string } => x.day !== null && x.day >= today && x.day <= last,
      )
      .sort((a, b) => sortKey(a.m).localeCompare(sortKey(b.m)));
    for (const { m, day } of upcoming) {
      const bills = billsMentioned(m);
      const id = text(pick(m, f.id));
      if (id) {
        try {
          billsMentioned(await this.fetcher.apiJson(`agencal/${id}`), bills);
        } catch (e) {
          this.log(`agenda ${id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      const hearing: Hearing = {
        when: [day, clockTime(text(pick(m, f.time)))].filter(Boolean).join(" "),
        committee: text(pick(m, f.committee)),
        location: text(pick(m, f.location)),
      };
      for (const b of bills) if (!out.has(b)) out.set(b, hearing);
    }
    return out;
  }

  async getDocuments(bill: Bill): Promise<BillDocuments> {
    const docs: BillDocuments = { text: null, fiscalNote: null };
    if (bill.textUrl) {
      try {
        const { body } = await this.fetcher.document(bill.textUrl);
        docs.text = htmlToText(body.toString("utf8"));
      } catch (e) {
        this.log(`${bill.number} text: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (bill.fiscalNoteUrl) {
      try {
        const { contentType, body } = await this.fetcher.document(bill.fiscalNoteUrl);
        docs.fiscalNote =
          /pdf/i.test(contentType) || body.subarray(0, 4).toString() === "%PDF"
            ? { kind: "pdf", data: body }
            : { kind: "text", text: htmlToText(body.toString("utf8")) };
      } catch {
        // Many bills have no fiscal note yet; that is normal, not an error.
      }
    }
    return docs;
  }

  /** Fetches one real example of each response and lists the fields the mapping can't find. */
  async verifySchema(): Promise<{ found: string[]; missing: string[]; unmappedKeys: string[] }> {
    const found: string[] = [];
    const missing: string[] = [];
    const unmappedKeys: string[] = [];
    const check = (what: string, obj: Raw | null, fields: Record<string, readonly string[]>) => {
      for (const [name, keys] of Object.entries(fields)) {
        if (name === "container") continue;
        (pick(obj, keys) === undefined ? missing : found).push(`${what}.${name}`);
      }
      if (obj) {
        const known = new Set(Object.values(fields).flat());
        for (const k of Object.keys(obj)) if (!known.has(k)) unmappedKeys.push(`${what}: ${k}`);
      }
    };

    const listJson = await this.fetcher.apiJson(`bills/${this.session}/billlist`);
    const rows = records(listJson, FIELDS.billList.container);
    if (rows.length === 0) missing.push("billList (no bills found in the response)");
    check("billList", rows[0] ?? null, FIELDS.billList);

    const first = text(pick(rows[0] ?? null, FIELDS.billList.number));
    if (first) {
      const bill = asObject(
        await this.fetcher.apiJson(`bills/${this.session}/${normalizeNumber(first)}`),
      );
      check("bill", bill, FIELDS.bill);
      check("action", asObject(list(pick(bill, FIELDS.bill.actions))[0]), FIELDS.action);
      const version = asObject(list(pick(bill, FIELDS.bill.versions)).at(-1));
      check("version", version, FIELDS.version);
      const section = list(pick(version, FIELDS.version.sections))[0];
      if (typeof section !== "string") check("section", asObject(section), FIELDS.section);
      check("doc", asObject(list(pick(version, FIELDS.version.docs))[0]), FIELDS.doc);
    }

    const files = records(
      await this.fetcher.apiJson(`bills/${this.session}/filelist`),
      FIELDS.fileList.container,
    );
    check("fileList", files[0] ?? null, FIELDS.fileList);
    const meetings = records(await this.fetcher.apiJson("legcal"), FIELDS.meeting.container);
    check("meeting", meetings[0] ?? null, FIELDS.meeting);
    return { found, missing, unmappedKeys };
  }
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
