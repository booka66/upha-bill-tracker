import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeNumber, parseBill, parseDay } from "../src/sources/utah.ts";
import { fixtureSource } from "./helpers.ts";

const raw = (day: string, n: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "..", "fixtures", day, "bills", "2027GS", `${n}.json`),
      "utf8",
    ),
  );

describe("Utah bill parsing", () => {
  it("maps a bill's fields from fixture JSON", () => {
    const b = parseBill(raw("day1", "HB0012"), "HB0012", "stamp", "2027GS");
    expect(b).toMatchObject({
      number: "HB0012",
      title: "Medicaid Coverage Amendments",
      sponsor: "Rep. Lisa Harmon",
      version: "Original",
      committee: "House Health and Human Services Committee",
      lastActionDate: "01/21/2027",
      codeSections: ["26B-3-108", "26B-3-113"],
      passedHouse: false,
      outcome: null,
      billUrl: "https://le.utah.gov/~2027/bills/static/HB0012.html",
      textUrl: "https://le.utah.gov/~2027/bills/static/HB0012.html",
    });
  });

  it("reads milestones, the latest version and its code sections", () => {
    const signed = parseBill(raw("day2", "SB0120"), "SB0120", "", "2027GS");
    expect(signed).toMatchObject({ passedHouse: true, passedSenate: true, outcome: "signed" });
    const sub = parseBill(raw("day2", "SB0045"), "SB0045", "", "2027GS");
    expect(sub.version).toBe("Substitute 1");
    expect(sub.codeSections).toContain("26B-7-516");
    expect(parseBill(raw("day2", "SB0099"), "SB0099", "", "2027GS").outcome).toBe("failed");
  });

  it.each([
    ["Governor Vetoed", "vetoed"],
    ["Became law w/o Governor's signature", "became law without signature"],
    ["Draft of Enrolled Bill Prepared", "enrolled"],
    ["House/ filed", "failed"],
    ["Senate/ strike enacting clause", "failed"],
  ])("recognizes %s as %s", (description, outcome) => {
    const json = {
      shortTitle: "X",
      actionHistoryList: [{ actionDate: "03/01/2027", description, owner: "x" }],
    };
    expect(parseBill(json, "HB0001", "", "2027GS").outcome).toBe(outcome);
  });

  it("accepts alternate field names and missing fields without failing", () => {
    const b = parseBill(
      { title: "Alt Title", description: "Alt", sponsor: { fullName: "Rep. A" } },
      "HB0002",
      "",
      "2027GS",
    );
    expect(b).toMatchObject({
      title: "Alt Title",
      description: "Alt",
      sponsor: "Rep. A",
      version: "Original",
      committee: "",
    });
  });

  it("normalizes bill numbers and dates", () => {
    expect(normalizeNumber("H.B. 12")).toBe("HB0012");
    expect(normalizeNumber("SJR 3")).toBe("SJR0003");
    expect(parseDay("02/04/2027")).toBe("2027-02-04");
    expect(parseDay("2027-02-04T08:00:00")).toBe("2027-02-04");
    expect(parseDay("next week")).toBeNull();
  });

  it("lists bills with their stamps and skips numbered files in the file list", async () => {
    const source = fixtureSource("day1");
    const stamps = await source.listBills();
    expect(stamps.size).toBe(12);
    expect(stamps.get("HB0012")).toBe("2027-01-25T17:00:00");
    const files = await source.listUnnumbered();
    expect(files.map((f) => f.number)).toEqual(["Unnumbered 0123", "Unnumbered 0456"]);
  });

  it("finds upcoming hearings in agendas and meeting text, ignoring past meetings", async () => {
    const hearings = await fixtureSource("day2").upcomingHearings("2027-02-03", 14);
    expect([...hearings.keys()].sort()).toEqual(["HB0200", "SB0045"]);
    expect(hearings.get("SB0045")).toMatchObject({
      when: "2027-02-05 1:30 PM",
      committee: "Senate Health and Human Services Committee",
    });
  });
});
