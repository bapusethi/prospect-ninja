/**
 * Runs before every test file, before the app's modules are imported.
 * Vitest does not read .env.local, and these values make sure no test can
 * reach a real AI provider, Unipile, Stripe, RocketReach or an email server.
 */
const remove = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "UNIPILE_API_KEY",
  "ROCKETREACH_API_KEY",
  "HEYREACH_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PRICE_ID",
  "STRIPE_PRICE_ID_GROWTH",
  "SMTP_HOST",
  "VERCEL_ENV",
  "ADMIN_EMAILS",
];
for (const name of remove) {
  delete process.env[name];
}

process.env.AI_PROVIDER = "demo";
process.env.BILLING_ENFORCED = "false";
process.env.AUTH_SECRET ||= "vitest-secret-not-for-production";
process.env.AUTH_URL ||= "http://localhost:3000";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  // Database tests skip (see support/db.ts). The Prisma client is still built
  // when its module is imported, so give it an address it never connects to.
  process.env.VITEST_NO_DATABASE = "1";
  process.env.DATABASE_URL = "postgresql://unset@localhost:1/unset";
  process.env.DIRECT_URL = process.env.DATABASE_URL;
} else {
  process.env.DIRECT_URL ||= databaseUrl;
  // Database tests create and delete rows: refuse anything but a local database.
  const host = new URL(databaseUrl.replace(/^postgres(ql)?:/, "http:")).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host) && process.env.ALLOW_REMOTE_TEST_DB !== "1") {
    throw new Error(
      `Refusing to run tests against ${host}. Point DATABASE_URL at a local test database, or set ALLOW_REMOTE_TEST_DB=1.`,
    );
  }
}
