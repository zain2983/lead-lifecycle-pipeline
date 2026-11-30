import { existsSync } from "node:fs";
import path from "node:path";

/** The repository root: the closest folder above this file with a pnpm workspace file. */
export function findRootDir(from: string = import.meta.dirname): string {
  let dir = from;
  while (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("not inside the repository");
    dir = parent;
  }
  return dir;
}
