// The only file that knows the Utah Legislature's API.
//
// The Legislature does not publish its JSON field names, so every field below lists the names
// we guess it might use, most likely first. `tracker verify-schema` fetches real data and
// reports each field none of whose names appear. Fix a field by adding the real name to its
// list. See ASSUMPTIONS.md for why each guess was made.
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
    status: ["status", "billStatus", "currentStatus"],
    lastAction: ["lastAction", "lastActionDescription"],
    lastActionDate: ["lastActionDate", "lastActionTime"],
    lastActionOwner: ["lastActionOwner", "lastActionLocation"],
    committee: ["assignedCommittee", "committee", "currentCommittee"],
    actions: ["actionHistoryList", "actionHistory", "actions"],
    versions: ["billVersionList", "versions", "billVersions"],
    fiscalNoteUrl: ["fiscalNoteUrl", "fiscalNote", "fnUrl"],
  },
  action: {
    date: ["actionDate", "date"],
    description: ["description", "action", "actionDescription"],
    owner: ["owner", "location", "actionOwner"],
  },
  version: {
    label: ["subNumber", "substitute", "versionLabel", "version", "billVersion"],
    sections: ["sectionAffected", "sectionsAffected", "codeSections"],
    docs: ["billDocs", "documents", "docs"],
  },
  section: { code: ["secNo", "section", "sectionNumber"] },
  doc: { url: ["url", "docUrl", "link"], type: ["fileType", "type", "format"] },
  fileList: {
    container: ["files", "fileList", "list"],
    id: ["fileName", "requestNumber", "file", "id"],
    number: ["billNumber", "number"],
    title: ["shortTitle", "title", "description"],
    sponsor: ["sponsor", "primeSponsor", "primeSponsorName", "requestor"],
    updateTime: ["updatetime", "updateTime", "lastUpdate"],
  },
  meeting: {
    container: ["meetings", "meetingList", "calendar"],
    id: ["mtgID", "meetingID", "id"],
    committee: ["committee", "committeeName", "description"],
    date: ["mtgDate", "meetingDate", "date"],
    time: ["mtgTime", "startTime", "time"],
    location: ["location", "room"],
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

/** "HB 12", "H.B. 12" and "HB0012" all become "HB0012". */
export function normalizeNumber(raw: string): string {
  const m = raw
    .replace(/[.\s]/g, "")
    .toUpperCase()
    .match(/^([A-Z]+)0*(\d+)$/);
  return m ? `${m[1]}${m[2]?.padStart(4, "0")}` : raw.trim();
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
  const latest = versions.at(-1) ?? null;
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

  const docs = list(pick(latest, FIELDS.version.docs))
    .map(asObject)
    .filter((d): d is Raw => d !== null);
  const htmlDoc =
    docs.find((d) => /htm/i.test(text(pick(d, FIELDS.doc.type)) + text(pick(d, FIELDS.doc.url)))) ??
    docs[0];

  return makeBill({
    number,
    updateTime,
    title: text(pick(raw, f.title)),
    description: text(pick(raw, f.description)),
    sponsor: text(pick(raw, f.sponsor)),
    floorSponsor: text(pick(raw, f.floorSponsor)),
    version: versionLabel(latest, versions.length),
    committee: text(pick(raw, f.committee)) || committeeFromActions(actions),
    status:
      text(pick(raw, f.status)) ||
      text(pick(raw, f.lastActionOwner)) ||
      (lastActionRecord?.owner ?? ""),
    lastAction: text(pick(raw, f.lastAction)) || (lastActionRecord?.description ?? ""),
    lastActionDate: text(pick(raw, f.lastActionDate)) || (lastActionRecord?.date ?? ""),
    codeSections: sectionCodes(pick(latest, FIELDS.version.sections)),
    passedHouse,
    passedSenate,
    outcome,
    billUrl: `${SITE}/~${year}/bills/static/${number}.html`,
    fiscalNoteUrl:
      absolute(text(pick(raw, f.fiscalNoteUrl))) || `${SITE}/lfa/fnotes/${year}/${number}.fn.pdf`,
    textUrl: absolute(text(pick(htmlDoc ?? null, FIELDS.doc.url))),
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

/** The committee named by the latest referral action, else the latest committee owner. */
function committeeFromActions(actions: { description: string; owner: string }[]): string {
  for (const a of [...actions].reverse()) {
    const m = a.description.match(/referr?ed to (the )?(.+?committee)/i);
    if (m?.[2]) return m[2].trim();
    if (/committee/i.test(a.owner)) return a.owner;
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
      .filter((r) => !text(pick(r, f.number)))
      .map((r) => ({ r, id: text(pick(r, f.id)) }))
      .filter(({ id }) => id)
      .map(({ r, id }) =>
        makeBill({
          number: `Unnumbered ${id}`,
          numbered: false,
          updateTime: text(pick(r, f.updateTime)),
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
      .map((m) => ({ m, day: parseDay(text(pick(m, f.date))) }))
      .filter(
        (x): x is { m: Raw; day: string } => x.day !== null && x.day >= today && x.day <= last,
      )
      .sort((a, b) =>
        (a.day + text(pick(a.m, f.time))).localeCompare(b.day + text(pick(b.m, f.time))),
      );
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
        when: [day, text(pick(m, f.time))].filter(Boolean).join(" "),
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
