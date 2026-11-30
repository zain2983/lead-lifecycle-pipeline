import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { VersionDetail } from "@repo/agent-runtime";
import { canonicalJson, EVALS_DIR, sha256 } from "./dataset.ts";

/**
 * The workflow's committed source: `workflow.ts` and `functions/`. Recordings are keyed on a hash of it, and
 * the harness checks that the deployed version it is about to score is that source.
 */

export const WORKFLOW_DIR = path.resolve(EVALS_DIR, "../sim/lead-triage");

export function sourceFiles(dir = WORKFLOW_DIR): { name: string; text: string }[] {
  const names = [
    "workflow.ts",
    ...readdirSync(path.join(dir, "functions"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
      .map((entry) =>
        path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
      ),
  ].sort();
  return names.map((name) => ({
    name,
    text: readFileSync(path.join(dir, name), "utf8").replaceAll("\r\n", "\n"),
  }));
}

/** Never reads `.sim/`, so it is the same on every instance. */
export function sourceHash(dir = WORKFLOW_DIR): string {
  return sha256(canonicalJson(sourceFiles(dir)));
}

export interface AgentSource {
  model: string;
  systemPrompt: string;
  responseFormat: unknown;
  /** Function block name to its file's code, written the way Sim stores it. */
  functions: Record<string, string>;
}

const must = (match: RegExpExecArray | null, what: string): string => {
  if (!match?.[1]) throw new Error(`workflow.ts: no ${what}`);
  return match[1];
};

/** Reads the parts of `workflow.ts` that decide what the model is asked and how its answer is checked. */
export function agentSource(dir = WORKFLOW_DIR): AgentSource {
  const files = new Map(sourceFiles(dir).map((f) => [f.name, f.text]));
  const workflow = files.get("workflow.ts") ?? "";

  const open = workflow.indexOf("responseFormat: {");
  if (open === -1) throw new Error("workflow.ts: no responseFormat");
  const start = open + "responseFormat: ".length;
  let depth = 0;
  let end = start;
  do {
    if (workflow[end] === "{") depth++;
    if (workflow[end] === "}") depth--;
    end++;
  } while (depth > 0 && end < workflow.length);
  // The repo's own object literal, evaluated to compare it with what Sim stored.
  const responseFormat: unknown = new Function(`return (${workflow.slice(start, end)})`)();

  const prompt = must(
    /role: 'system',\s*content: `((?:\\.|[^`\\])*)`/.exec(workflow),
    "system prompt",
  );
  const functions: Record<string, string> = {};
  for (const [, name, file] of workflow.matchAll(
    /fn\('([^']+)', \{ code: codeFile\('\.\/([^']+)'\) \}\)/g,
  )) {
    const code = files.get(file ?? "");
    if (!name || code === undefined) throw new Error(`workflow.ts: missing ${file}`);
    functions[name] = code.replace(/\$ref\.([a-z0-9]+(?:\.[A-Za-z0-9_]+)*)/g, "<$1>").trim();
  }
  return {
    model: must(/\bmodel: '([^']+)'/.exec(workflow), "model"),
    systemPrompt: new Function(`return \`${prompt}\``)() as string,
    responseFormat,
    functions,
  };
}

/** The model a deployed version's Agent block is set to. */
export function deployedModel(version: VersionDetail): string {
  const agent = Object.values(version.state.blocks).find((b) => b.type === "agent");
  return String(agent?.subBlocks.model?.value ?? "");
}

/**
 * Where a deployed version differs from the local source: model, system prompt, response schema and function
 * code. Empty means they match. It does not compare the graph's edges or conditions.
 */
export function sourceDrift(version: VersionDetail, local: AgentSource): string[] {
  const blocks = Object.values(version.state.blocks);
  const drift: string[] = [];
  const agent = blocks.find((b) => b.type === "agent");
  if (!agent) return ["no Agent block"];
  if (deployedModel(version) !== local.model) drift.push("model");

  const messages = agent.subBlocks.messages?.value;
  const system = Array.isArray(messages)
    ? (messages as { role?: string; content?: string }[]).find((m) => m.role === "system")
    : undefined;
  if (system?.content?.trim() !== local.systemPrompt.trim()) drift.push("system prompt");

  const format = agent.subBlocks.responseFormat?.value;
  let stored: unknown = format;
  if (typeof format === "string") {
    try {
      stored = JSON.parse(format);
    } catch {
      stored = null;
    }
  }
  if (canonicalJson(stored) !== canonicalJson(local.responseFormat)) drift.push("response schema");

  for (const [name, code] of Object.entries(local.functions)) {
    const block = blocks.find((b) => b.name === name);
    if (String(block?.subBlocks.code?.value ?? "").trim() !== code) drift.push(`function ${name}`);
  }
  return drift;
}
