import { describe, expect, it } from "vitest";
import { makeBill } from "../src/models.ts";
import { decide, score } from "../src/relevance.ts";
import { cfg, fixtureSource } from "./helpers.ts";

describe("health filter", () => {
  it("labels 14 fixture bills as expected", async () => {
    const source = fixtureSource("day1");
    const bills = [
      ...(await Promise.all([...(await source.listBills())].map(([n, s]) => source.getBill(n, s)))),
      ...(await source.listUnnumbered()),
    ];
    const labels = Object.fromEntries(
      bills.map((b) => [b.number, score(b, cfg.relevance).relevance]),
    );
    expect(labels).toEqual({
      HB0012: "include", // HHS committee, Title 26B, "medicaid"
      SB0045: "include", // HHS committee, Title 26B, "tobacco"
      HB0101: "include", // Title 58-17b pharmacy
      HB0200: "include", // Social Services Appropriations, Title 26B
      HB0033: "include", // "vaccination" in title, "immunization" in description
      SB0099: "include", // "nicotine" in title and description
      HB0150: "review", // Title 31A and "insurance", but "motor vehicle"
      SB0120: "review", // "hospital" in title only
      HB0300: "review", // "health" in description only
      "Unnumbered 0123": "review", // "opioid" in title
      SB0078: "exclude", // water rights
      HB0250: "exclude", // Title 58-11a cosmetology is not a health profession
      SB0010: "exclude", // income tax
      "Unnumbered 0456": "exclude", // hunting fees
    });
  });

  it("gives reasons for each point", () => {
    const s = score(
      makeBill({
        number: "HB1",
        title: "Vaccine Access",
        committee: "House Health and Human Services Committee",
      }),
      cfg.relevance,
    );
    expect(s.reasons).toEqual([
      "committee: House Health and Human Services Committee",
      "title keyword: vaccin*",
    ]);
    expect(s.points).toBe(5);
  });

  it("matches code prefixes on whole segments", () => {
    const one = { ...cfg.relevance, code: [{ prefix: "58-1", points: 3, label: "x" }] };
    expect(score(makeBill({ number: "A", codeSections: ["58-17b-102"] }), one).points).toBe(0);
    expect(score(makeBill({ number: "B", codeSections: ["58-1-301"] }), one).points).toBe(3);
  });

  it("matches whole words unless the term ends in *", () => {
    expect(
      score(makeBill({ number: "A", title: "Chipotle Permits" }), cfg.relevance).relevance,
    ).toBe("exclude");
    expect(score(makeBill({ number: "B", title: "Hospitals Act" }), cfg.relevance).relevance).toBe(
      "review",
    );
  });

  it("lets a manual override win over the score", () => {
    const water = makeBill({ number: "SB0078", title: "Water Rights Amendments" });
    expect(decide(water, cfg.relevance, "include").relevance).toBe("include");
    const medicaid = makeBill({ number: "HB0012", title: "Medicaid", codeSections: ["26B-3-108"] });
    expect(decide(medicaid, cfg.relevance, "exclude").relevance).toBe("exclude");
  });
});
