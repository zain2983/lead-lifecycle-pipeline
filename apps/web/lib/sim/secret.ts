import { createHash, timingSafeEqual } from "node:crypto";

/** Compare a presented secret with ours without leaking where they differ, or how long ours is. */
export function secretMatches(presented: string | null | undefined, expected: string): boolean {
  if (!presented || !expected) return false;
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(presented), digest(expected));
}
