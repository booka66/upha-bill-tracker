// Decides whether a bill is a health bill, from the rules in config.yaml.
import type { Config } from "./config.ts";
import type { Bill, Relevance } from "./models.ts";

export type Scored = { relevance: Relevance; points: number; reasons: string[] };
export type Override = "include" | "exclude" | null;

/** Reads the sheet's Override cell. Anything other than include or exclude means no override. */
export function parseOverride(cell: string | undefined): Override {
  const v = (cell ?? "").trim().toLowerCase();
  return v === "include" || v === "exclude" ? v : null;
}

/** "vaccin*" matches vaccine and vaccination; other terms match whole words only. */
function termPattern(term: string): RegExp {
  const t = term.trim().toLowerCase();
  const wildcard = t.endsWith("*");
  const body = (wildcard ? t.slice(0, -1) : t)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  return new RegExp(`\\b${body}${wildcard ? "\\w*" : "\\b"}`, "i");
}

function matches(terms: string[], text: string): string[] {
  return terms.filter((t) => termPattern(t).test(text));
}

function codeMatches(prefix: string, section: string): boolean {
  const p = prefix.toLowerCase();
  const s = section.toLowerCase();
  return s === p || s.startsWith(`${p}-`);
}

/**
 * Adds up points from four rules: committee, Utah Code title (best match only), keywords in
 * the title and in the description, and negative keywords. Each rule counts once.
 */
export function score(bill: Bill, rules: Config["relevance"]): Scored {
  const reasons: string[] = [];
  let points = 0;

  const committee = rules.committees.names.find((n) =>
    bill.committee.toLowerCase().includes(n.toLowerCase()),
  );
  if (committee) {
    points += rules.committees.points;
    reasons.push(`committee: ${bill.committee}`);
  }

  const codeHits = rules.code
    .flatMap((rule) =>
      bill.codeSections.filter((s) => codeMatches(rule.prefix, s)).map((s) => ({ rule, s })),
    )
    .sort((a, b) => b.rule.points - a.rule.points);
  const best = codeHits[0];
  if (best) {
    points += best.rule.points;
    const sections = [...new Set(codeHits.filter((h) => h.rule === best.rule).map((h) => h.s))];
    reasons.push(
      `code: ${best.rule.label || best.rule.prefix} (${sections.slice(0, 3).join(", ")})`,
    );
  }

  const inTitle = matches(rules.keywords.terms, bill.title);
  if (inTitle.length) {
    points += rules.keywords.title_points;
    reasons.push(`title keyword: ${inTitle.join(", ")}`);
  }
  const inDescription = matches(rules.keywords.terms, bill.description);
  if (inDescription.length) {
    points += rules.keywords.description_points;
    reasons.push(`description keyword: ${inDescription.join(", ")}`);
  }

  const negative = matches(rules.negative_keywords.terms, `${bill.title}\n${bill.description}`);
  if (negative.length) {
    points += rules.negative_keywords.points;
    reasons.push(`less likely: ${negative.join(", ")}`);
  }

  const relevance: Relevance =
    points >= rules.include_at ? "include" : points >= rules.review_at ? "review" : "exclude";
  return { relevance, points, reasons };
}

/** The score, unless a person set Override in the sheet. */
export function decide(bill: Bill, rules: Config["relevance"], override: Override): Scored {
  const scored = score(bill, rules);
  if (!override) return scored;
  return {
    ...scored,
    relevance: override,
    reasons: [`manual override: ${override}`, ...scored.reasons],
  };
}

export function describe(s: Scored): string {
  return `${s.relevance} (${s.points} pts)${s.reasons.length ? `: ${s.reasons.join("; ")}` : ""}`;
}
