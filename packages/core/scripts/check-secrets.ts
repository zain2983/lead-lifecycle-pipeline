// `pnpm secrets:check`: fails when a tracked file holds a credential, or is a file that holds them. Run by CI.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { findSecrets, isForbiddenFile } from "../src/secret-scan.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

const problems: string[] = [];
for (const file of files) {
  if (isForbiddenFile(file)) problems.push(`${file}: this kind of file must not be tracked`);
  const full = path.join(root, file);
  // Deleted but still in the index, or a link to a directory.
  if (!statSync(full, { throwIfNoEntry: false })?.isFile()) continue;
  for (const { line, rule } of findSecrets(readFileSync(full, "utf8"))) {
    problems.push(`${file}:${line}: ${rule}`);
  }
}

if (problems.length > 0) {
  console.error(`secrets check: ${problems.length} problem(s)\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`secrets check: ${files.length} tracked files, nothing found`);
