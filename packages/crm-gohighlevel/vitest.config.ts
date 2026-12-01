import { loadRootEnvFile } from "@repo/core/dotenv";
import { defineConfig } from "vitest/config";

// Signature, parsing, mapping, reader and token refresh are offline. store.test.ts uses the real, migrated
// Postgres: the local one (`pnpm db:up`, URL from the repo-root .env) or CI's service container.
loadRootEnvFile(import.meta.dirname);

export default defineConfig({ test: { testTimeout: 20_000 } });
