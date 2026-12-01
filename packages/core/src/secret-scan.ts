/** What `pnpm secrets:check` looks for in tracked files. It names the rule and the line, never the value. */

const RULES: readonly { name: string; pattern: RegExp }[] = [
  {
    name: "HubSpot key",
    pattern: /\bpat-[a-z]{2}\d-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  },
  { name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}/ },
  { name: "Google OAuth secret or token", pattern: /\b(GOCSPX-[\w-]{20,}|ya29\.[\w-]{30,})/ },
  { name: "Meta access token", pattern: /\bEAA[A-Za-z0-9]{60,}/ },
  { name: "Sim API key", pattern: /\bsk-sim-[\w-]{20,}/ },
  { name: "private key", pattern: /-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY( BLOCK)?-----/ },
  // Tool output pasted into evidence can carry the author's machine paths (folder names say more than they should).
  // A CI runner's home is not personal, so it is allowed.
  { name: "local home path", pattern: /(?:\/Users|\/home)\/(?!runner\/)[A-Za-z0-9._-]+\// },
];

const POSTGRES_URL = /\bpostgres(?:ql)?:\/\/[^\s:/@"'`]*:([^\s"'`/]+)@([^\s/:?"'`,)]+)/gi;

/** Hosts that only exist on the machine or network running the code, and the reserved example domains. */
const LOCAL_HOST =
  /^(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal|postgres|pgbouncer|db)$/i;
const RESERVED_HOST = /(^|\.)(example\.(com|net|org)|example|test|invalid)$/i;
/** `<password>`, `${VAR}`, `$VAR`, `[redacted]`, `***`: a placeholder, not a password. */
const PLACEHOLDER = /^(<.*>|\$.*|\[redacted\]|\*+|…|\.\.\.)$/i;

/** On a line, says a person checked that the value there is made up. For test fixtures. */
export const ALLOW_MARKER = "secrets-check: fake";

export interface Finding {
  line: number;
  rule: string;
}

export function findSecrets(text: string): Finding[] {
  const findings: Finding[] = [];
  text.split("\n").forEach((content, index) => {
    if (content.includes(ALLOW_MARKER)) return;
    const line = index + 1;
    for (const { name, pattern } of RULES) {
      if (pattern.test(content)) findings.push({ line, rule: name });
    }
    for (const [, password = "", host = ""] of content.matchAll(POSTGRES_URL)) {
      if (PLACEHOLDER.test(password) || LOCAL_HOST.test(host) || RESERVED_HOST.test(host)) continue;
      findings.push({ line, rule: "Postgres URL with a password" });
    }
  });
  return findings;
}

/** Files that must never be tracked, whatever is in them. */
export function isForbiddenFile(file: string): boolean {
  const name = file.split("/").at(-1) ?? "";
  if (name === ".env.example") return false;
  return /^\.env(\..*)?$/.test(name) || /\.(pem|key|p12|pfx)$/i.test(name);
}
