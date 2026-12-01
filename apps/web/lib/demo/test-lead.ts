/**
 * The made-up person behind "Generate a test lead": a reserved email domain and a reserved fictional phone
 * number, so the details belong to no one. `/api/lead` checks both again.
 */
const FIRST = ["Avery", "Blake", "Casey", "Devon", "Emery", "Harper", "Jules", "Rowan"];
const LAST = ["Sample", "Example", "Testcase", "Placeholder", "Specimen"];

/** `random` returns a number in [0, 1). */
export function testLead(random: () => number = Math.random): Record<string, string> {
  const whole = (below: number) => Math.floor(random() * below);
  const pick = (list: string[]) => list[whole(list.length)] as string;
  // New each time, so one press is one new lead and not a repeat of the last.
  const tag = `${Date.now().toString(36)}${whole(36 ** 6).toString(36)}`;
  return {
    first_name: pick(FIRST),
    last_name: pick(LAST),
    email: `test.lead.${tag}@example.com`,
    phone: `+1 201-555-01${String(whole(100)).padStart(2, "0")}`,
    company: `${pick(LAST)} Company (test)`,
    message: "A generated test lead. Please send a walkthrough for a team of 12.",
  };
}
