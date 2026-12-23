import { defineConfig, devices } from "@playwright/test";

// Not 3000: never test against a dev server that is already running, because it
// may be connected to a real database.
const PORT = 3100;
const baseURL = `http://localhost:${PORT}`;

// .env.local is deliberately not used here. The default is the docker-compose database.
const databaseUrl =
  process.env.DATABASE_URL ||
  "postgresql://outreach:outreach@localhost:5432/outreach?schema=public";
const databaseHost = new URL(databaseUrl.replace(/^postgres(ql)?:/, "http:")).hostname;
if (!["localhost", "127.0.0.1", "[::1]"].includes(databaseHost)) {
  throw new Error(
    `Refusing to run browser tests against ${databaseHost}. Point DATABASE_URL at a local test database.`,
  );
}
// The test process also connects, to delete the users it creates.
process.env.DATABASE_URL = databaseUrl;
process.env.DIRECT_URL = databaseUrl;

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  // The dev server compiles each page on first visit.
  expect: { timeout: 15_000 },
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // CI builds the app in an earlier step and tests that production build.
    command: process.env.CI
      ? `npm run start -- --port ${PORT}`
      : `npm run dev -- --port ${PORT}`,
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DATABASE_URL: databaseUrl,
      DIRECT_URL: databaseUrl,
      AUTH_SECRET: "e2e-secret-not-for-production",
      AUTH_URL: baseURL,
      AUTH_TRUST_HOST: "true",
      AI_PROVIDER: "demo",
      BILLING_ENFORCED: "false",
      // Empty values override .env.local, so no test reaches a real service.
      OPENAI_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      UNIPILE_API_KEY: "",
      ROCKETREACH_API_KEY: "",
      HEYREACH_API_KEY: "",
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "",
      STRIPE_PRICE_ID: "",
      STRIPE_PRICE_ID_GROWTH: "",
      SMTP_HOST: "",
      ADMIN_EMAILS: "",
    },
  },
});
