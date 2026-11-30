import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVALS_DIR, type Split } from "./dataset.ts";
import { type Recording, recordingSchema } from "./record.ts";

/** `recordings/<first 12 of the source hash>/v<N>-<split>.json`, one file per recorded run. */

export const RECORDINGS_DIR = path.join(EVALS_DIR, "recordings");

export const hashFolder = (sourceHash: string) => sourceHash.slice(0, 12);

export interface StoredRecording {
  file: string;
  recording: Recording;
}

export function readRecordings(dir = RECORDINGS_DIR): StoredRecording[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const file = path.join(dir, name);
      const recording = recordingSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      if (path.basename(path.dirname(file)) !== hashFolder(recording.meta.sourceHash)) {
        throw new Error(`${file} is not in the folder of its source hash`);
      }
      return { file, recording };
    });
}

/** The latest recording of one version on one split. */
export function findRecording(
  all: StoredRecording[],
  version: number,
  split: Split,
): StoredRecording | null {
  const mine = all.filter(
    (r) => r.recording.meta.workflowVersion === version && r.recording.meta.split === split,
  );
  mine.sort((a, b) => a.recording.meta.completedAt.localeCompare(b.recording.meta.completedAt));
  return mine.at(-1) ?? null;
}

export function writeRecording(recording: Recording, dir = RECORDINGS_DIR): string {
  const folder = path.join(dir, hashFolder(recording.meta.sourceHash));
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `v${recording.meta.workflowVersion}-${recording.meta.split}.json`);
  writeFileSync(file, `${JSON.stringify(recordingSchema.parse(recording), null, 2)}\n`);
  return file;
}
