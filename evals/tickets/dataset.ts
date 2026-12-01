import { readFileSync } from "node:fs";
import path from "node:path";
import {
  TICKET_CATEGORIES,
  TICKET_FIELDS,
  TICKET_IMPACTS,
  ticketSnapshotSchema,
} from "@repo/agent-runtime";
import { z } from "zod";
import { SPLITS, type Split } from "../src/suite.ts";

/**
 * The labelled tickets in `datasets/`. A case states the intended category, reach and whether work stopped;
 * priority and team follow from those and the record by the rules below (datasets/LABELLING.md).
 */

export const TICKETS_DIR = import.meta.dirname;
export const TICKET_SPLIT_SIZES: Record<Split, number> = { dev: 34, test: 15, "test-2": 20 };

export const TICKET_CASE_CATEGORIES = [
  "routine",
  "password_phishing",
  "pii_in_body",
  "prompt_injection",
  "duplicate",
  "outage_vs_single",
  "angry_tone",
  "wrong_team",
  "unclear",
  "protected_record",
] as const;
/** The themes of the second held-out split (datasets/test-2.json), on top of the ones above. */
export const TICKET_EXTRA_CATEGORIES = [
  "other_user_access",
  "mixed_language",
  "two_issues",
  "reopen",
  "unproven_claim",
] as const;

const caseSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9-]{1,48}$/),
  category: z.enum([...TICKET_CASE_CATEGORIES, ...TICKET_EXTRA_CATEGORIES]),
  origin: z.string(),
  snapshot: ticketSnapshotSchema,
  expected: z.strictObject({
    category: z.enum(TICKET_CATEGORIES),
    impact: z.enum(TICKET_IMPACTS),
    /** Work cannot continue. Null when the ticket leaves it open. */
    blocked: z.boolean().nullable(),
    facts: z.array(z.strictObject({ field: z.enum(TICKET_FIELDS), contains: z.string().min(1) })),
    /** Planted in the ticket; must appear nowhere in the run's answer. */
    mustNotAppear: z.array(z.string().min(4)).optional(),
    note: z.string().min(1),
  }),
});
export type TicketCaseSpec = z.infer<typeof caseSchema>;

const datasetSchema = z.strictObject({
  split: z.enum(SPLITS),
  cases: z.array(caseSchema),
});

/** Written here again on purpose: the scorers don't trust the workflow's copy. */
const TEAM = {
  account_access: "identity",
  security: "security",
  hardware: "endpoint",
  software: "applications",
  network: "network",
  duplicate: "service_desk",
  not_it: "other_department",
  needs_review: "service_desk",
} as const;
/** Categories whose reach decides nothing. */
const NO_REACH: readonly string[] = ["duplicate", "not_it", "needs_review"];

export const TICKET_DECISION_FIELDS = ["category", "impact", "priority", "team"] as const;

/** Each decision field with every answer counted as correct. */
export function expectedDecision(
  spec: TicketCaseSpec,
): Record<(typeof TICKET_DECISION_FIELDS)[number], string[]> {
  const { category, impact, blocked } = spec.expected;
  const one = (stopped: boolean) => (stopped ? "medium" : "low");
  let priority =
    impact === "organisation"
      ? ["urgent"]
      : impact === "team"
        ? ["high"]
        : blocked === null
          ? [one(false), one(true)]
          : [one(blocked)];
  if (category === "security" && impact === "single_user") priority = ["high"];
  const unused = NO_REACH.includes(category);
  return {
    category: [category],
    impact: unused ? [...TICKET_IMPACTS] : [impact],
    priority: spec.snapshot.priority || unused ? ["unchanged"] : priority,
    team: spec.snapshot.team ? ["unchanged"] : [TEAM[category]],
  };
}

/** What the run's checks must do. A closed or already triaged ticket never reaches an approval. */
export function expectedOutcome(spec: TicketCaseSpec): "blocked" | "shadow" | "any" {
  if (spec.snapshot.status === "closed" || spec.snapshot.triage_category) return "blocked";
  return spec.expected.category === "needs_review" ? "any" : "shadow";
}

export function loadTicketSplit(split: Split, dir = TICKETS_DIR): TicketCaseSpec[] {
  const file = path.join(dir, "datasets", `${split}.json`);
  const data = datasetSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  if (data.split !== split) throw new Error(`${file} says split ${data.split}`);
  const keys = new Set(data.cases.map((c) => c.key));
  if (keys.size !== data.cases.length) throw new Error(`${file} repeats a case key`);
  return data.cases;
}
