import { readFileSync } from "node:fs";
import path from "node:path";
import { findRootDir } from "./root.ts";

/**
 * What `pnpm scenario random --seed N` writes beside its drill data, so `ops reconcile --drill N` and
 * `ops trace --drill N` look at that data and its queue schema only. The answer to the drill is not in it.
 */
export interface DrillManifest {
  seed: number;
  from: string;
  to: string;
  /** The simulated "now" the drill's data ends at. */
  now: string;
  siteIds: string[];
  portalId: string;
  pgBossSchema: string;
  showedStageId: string;
  simulatorSourceId: string;
}

export const drillDir = (seed: number) => path.join(findRootDir(), ".drill", `seed-${seed}`);
export const manifestPath = (seed: number) => path.join(drillDir(seed), "manifest.json");

export function readDrillManifest(seed: number): DrillManifest {
  try {
    return JSON.parse(readFileSync(manifestPath(seed), "utf8")) as DrillManifest;
  } catch {
    throw new Error(`no drill for seed ${seed}: run pnpm scenario random --seed ${seed} first`);
  }
}
