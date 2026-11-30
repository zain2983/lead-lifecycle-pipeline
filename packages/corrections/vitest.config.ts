import { loadRootEnvFile } from "@repo/core/dotenv";
import { defineConfig } from "vitest/config";

// Real Postgres (the repo-root .env, or CI's service container) with fake destinations.
loadRootEnvFile(import.meta.dirname);

export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 30_000 } });
