import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/** Made here for the browser tests; no Typeform account exists. */
export const TYPEFORM_TEST_SECRET = "e2e-typeform-secret-000000000000"; // secrets-check: fake

// The tests read the database the web server writes to. CI sets DATABASE_URL itself and has no .env.
try {
  process.loadEnvFile(path.resolve(import.meta.dirname, "../../.env"));
} catch {
  // No .env file.
}

// Don't run Playwright while self-hosted Sim is up: together they exceed the Mac's memory (PLAN.md section 4).
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  // Each test loads Cloudflare's widget; a few at a time is plenty.
  workers: 3,
  expect: { timeout: 15_000 },
  timeout: 60_000,
  use: { baseURL: "http://localhost:3100", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm start",
    url: "http://localhost:3100/api/health",
    // Never a server someone else started: it could hold real keys.
    reuseExistingServer: false,
    env: {
      // Cloudflare's official dummy keys: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
      TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      LEAD_DAILY_CAP: "10000",
      // Every test submits from one address.
      RATE_LIMIT_SCALE: "100",
      // The tests' own, so a console page can be opened and a developer's passcode is never used.
      ADMIN_PASSCODE: "e2e-passcode-000000000000",
      // Empty, so a developer's .env can't make a browser test write to HubSpot.
      HUBSPOT_FORM_PORTAL_ID: "",
      BOOKING_BASE_URL: "http://127.0.0.1:3100",
      // The tests sign their own deliveries from the Typeform stand-in.
      TYPEFORM_WEBHOOK_SECRET: TYPEFORM_TEST_SECRET,
      TYPEFORM_FORMS: JSON.stringify({ FixtureScenario: { site: "saas" } }),
    },
  },
});
