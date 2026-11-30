import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");

describe("log calls", () => {
  // Dev-only spikes print their own probes; nothing in them comes from a person.
  it("never print a raw JSON.stringify or error message outside logLine and errorText", () => {
    const pattern =
      "console\\.(log|info|warn|error)\\(.*(JSON\\.stringify|error\\.message|String\\(error\\))";
    let found = "";
    try {
      found = execFileSync(
        "git",
        [
          "grep",
          "-nE",
          pattern,
          "--",
          "apps/*/src/*",
          "apps/web/lib/*",
          "apps/web/app/*",
          "packages/*/src/*",
        ],
        { cwd: root, encoding: "utf8" },
      );
    } catch (error) {
      // git grep exits 1 when nothing matches.
      if ((error as { status?: number }).status !== 1) throw error;
    }
    const allowed =
      /\/spikes\/|packages\/synthetic\/src\/cli\/|apps\/worker\/src\/ops\/(queues|corrections)\.ts/;
    expect(found.split("\n").filter((line) => line && !allowed.test(line))).toEqual([]);
  });
});
