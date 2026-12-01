import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EVALS_DIR, type Split } from "./dataset.ts";
import { type Recording, recordingSchema } from "./record.ts";

/**
 * `recordings/<first 12 of the source hash>/v<N>-<split>.json`, one file per recorded run. A run of a series is
 * `v<N>-<split>.s<first 8 of the series ID>.r<run>.json`.
 */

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

/** Every recording of one version on one split, oldest first. */
function recordingsOf(all: StoredRecording[], version: number, split: Split): StoredRecording[] {
  return all
    .filter((r) => r.recording.meta.workflowVersion === version && r.recording.meta.split === split)
    .sort((a, b) => a.recording.meta.completedAt.localeCompare(b.recording.meta.completedAt));
}

/** The latest recording of one version on one split. */
export function findRecording(
  all: StoredRecording[],
  version: number,
  split: Split,
): StoredRecording | null {
  return recordingsOf(all, version, split).at(-1) ?? null;
}

/**
 * The recordings of one version on one split that are read together: the latest recording, or every run of its
 * series, in run order. With `seriesId`, the runs of that series if the version has any.
 */
export function findRuns(
  all: StoredRecording[],
  version: number,
  split: Split,
  seriesId?: string,
): StoredRecording[] {
  const mine = recordingsOf(all, version, split);
  const inSeries = (id: string) =>
    mine
      .filter((r) => r.recording.meta.series?.id === id)
      .sort((a, b) => (a.recording.meta.series?.run ?? 0) - (b.recording.meta.series?.run ?? 0));
  if (seriesId) {
    const found = inSeries(seriesId);
    if (found.length) return found;
  }
  const latest = mine.at(-1);
  if (!latest) return [];
  const id = latest.recording.meta.series?.id;
  return id ? inSeries(id) : [latest];
}

export function writeRecording(recording: Recording, dir = RECORDINGS_DIR): string {
  const folder = path.join(dir, hashFolder(recording.meta.sourceHash));
  mkdirSync(folder, { recursive: true });
  const { series, split, workflowVersion } = recording.meta;
  const suffix = series ? `.s${series.id.slice(0, 8)}.r${series.run}` : "";
  const file = path.join(folder, `v${workflowVersion}-${split}${suffix}.json`);
  writeFileSync(file, `${JSON.stringify(recordingSchema.parse(recording), null, 2)}\n`);
  return file;
}
