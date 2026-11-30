import { loadRootEnvFile } from "@repo/core/dotenv";
import { defineConfig } from "vitest/config";

// The tests use the real, migrated Postgres (`pnpm db:up`, URL from the repo-root .env, or CI's service
// container) and the in-process fakes for HubSpot, Meta and Google. Nothing leaves the machine.
loadRootEnvFile(import.meta.dirname);

export default defineConfig({ test: { testTimeout: 30_000 } });
