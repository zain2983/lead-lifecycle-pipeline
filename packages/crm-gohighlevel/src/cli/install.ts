// Store a sub-account's first refresh token, from the code HighLevel put on the redirect URL
// (docs/gohighlevel.md). The code is read from stdin so that it doesn't land in the shell history:
//   pnpm --filter @repo/crm-gohighlevel run install-app --redirect-uri <url>
import { parseArgs } from "node:util";
import { errorText, loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { parseEncryptionKey } from "@repo/crm-hubspot";
import { createPrismaClient } from "@repo/db";
import { gohighlevelConfig } from "../mapping.ts";
import { installGoHighLevel } from "../oauth.ts";
import { prismaGoHighLevelTokenStore } from "../token-store.ts";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: { "redirect-uri": { type: "string" } },
  strict: true,
});
const redirectUri = values["redirect-uri"];

loadRootEnvFile();
const env = loadEnv(["database", "gohighlevelInstall", "gohighlevelOAuth", "gohighlevelMapping"]);

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) console.error("Paste the code, then press Ctrl-D:");
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text.trim();
}

const prisma = createPrismaClient(env.DATABASE_URL);
try {
  if (!redirectUri) throw new Error("--redirect-uri is required: the one registered on the app");
  if (!env.GHL_CLIENT_ID || !env.GHL_CLIENT_SECRET) {
    throw new Error("set GHL_CLIENT_ID and GHL_CLIENT_SECRET");
  }
  const { locationIds } = gohighlevelConfig({ locationIds: env.GHL_LOCATION_IDS });
  const code = await readStdin();
  if (!code) throw new Error("no code on stdin");
  const installed = await installGoHighLevel(
    {
      clientId: env.GHL_CLIENT_ID,
      clientSecret: env.GHL_CLIENT_SECRET,
      tokenUrl: env.GHL_TOKEN_URL,
      encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY),
      store: prismaGoHighLevelTokenStore(prisma),
    },
    { code, redirectUri, locationIds },
  );
  console.info(logLine({ msg: "gohighlevel installed", ...installed }));
} catch (error) {
  console.error(errorText(error));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
