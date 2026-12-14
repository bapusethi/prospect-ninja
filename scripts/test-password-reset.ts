/**
 * Spec 005 — password reset (PWR-1 … PWR-8) against the database in .env.local,
 * using the console email transport (SMTP_HOST unset) unless a check sets it.
 * Run with: npm run test:password-reset
 */
import bcrypt from "bcryptjs";
import { prisma } from "../src/lib/db";
import { consumeRateLimit } from "../src/lib/rateLimit";
import {
  allowResetRequestFromIp,
  checkResetToken,
  clientIp,
  hashResetToken,
  RESET_REQUESTS_PER_USER_PER_HOUR,
  requestPasswordReset,
  resetPassword,
  ResetTokenError,
  type ResetTokenErrorCode,
} from "../src/modules/auth/passwordReset";

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${label}`);
  }
  console.log(`  ok  ${label}`);
}

/** Runs fn with console.log/error captured; returns what was printed. */
async function capture(fn: () => Promise<unknown>) {
  const logs: string[] = [];
  const errors: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
    console.error = error;
  }
  return { logs: logs.join("\n"), errors: errors.join("\n") };
}

/** Requests a reset and runs the deferred send; returns the token from the logged email. */
async function requestAndCaptureToken(email: string, ip = "test") {
  let sent = false;
  const out = await capture(async () => {
    const send = await requestPasswordReset(email, ip);
    if (send) {
      sent = true;
      await send();
    }
  });
  const match = /reset-password\?token=([A-Za-z0-9_-]+)/.exec(out.logs);
  return { sent, token: match?.[1], logs: out.logs, errors: out.errors };
}

async function expectTokenError(
  run: () => Promise<unknown>,
  code: ResetTokenErrorCode,
  label: string,
) {
  try {
    await run();
  } catch (error) {
    check(error instanceof ResetTokenError && error.code === code, `${label} (${code})`);
    return;
  }
  throw new Error(`FAILED: ${label} (no error thrown)`);
}

async function main() {
  delete process.env.SMTP_HOST;
  delete process.env.VERCEL_ENV;
  process.env.AUTH_URL = "https://app.example.test";

  const suffix = Date.now().toString(36);
  const email = `pwr-${suffix}@example.com`;
  const oldPassword = "old-password-1";
  const user = await prisma.user.create({
    data: {
      email,
      name: "PWR test",
      passwordHash: await bcrypt.hash(oldPassword, 4),
    },
  });
  const tokenRows = () =>
    prisma.passwordResetToken.findMany({ where: { userId: user.id } });

  try {
    console.log("PWR-1/2/5 request + email");
    const first = await requestAndCaptureToken(`  ${email.toUpperCase()} `);
    check(first.sent && first.token, "registered email in any case sends one email");
    check((await tokenRows()).length === 1, "one PasswordResetToken row created");
    check(first.logs.includes(`To: ${email}`), "email goes to the stored address");
    check(
      first.logs.includes("Subject: Reset your Prospect Ninja password"),
      "subject line",
    );
    check(
      first.logs.includes(`https://app.example.test/reset-password?token=${first.token}`),
      "link built from AUTH_URL",
    );
    check(/expires in 60 minutes/.test(first.logs), "60-minute note");
    check(/ignore this email/.test(first.logs), "ignore-this note");

    const nobody = await requestAndCaptureToken(`nobody-${suffix}@example.com`);
    check(!nobody.sent && !nobody.token, "unregistered email: nothing sent");

    console.log("PWR-4 token storage");
    const [row] = await tokenRows();
    check(row.tokenHash === hashResetToken(first.token!), "DB holds SHA-256 hash");
    check(row.tokenHash !== first.token, "DB does not hold the plaintext token");
    check(first.token!.length === 43, "token is 43 base64url chars");
    const ttl = row.expiresAt.getTime() - row.createdAt.getTime();
    check(Math.abs(ttl - 60 * 60 * 1000) < 5_000, "expiresAt is 60 minutes ahead");
    await checkResetToken(first.token!);
    check(true, "fresh token passes checkResetToken");
    await expectTokenError(() => checkResetToken("not-a-real-token"), "invalid_token", "unknown token");

    console.log("PWR-6 validation keeps the token usable");
    let rejected = false;
    try {
      await resetPassword({ token: first.token!, password: "short" });
    } catch {
      rejected = true;
    }
    check(rejected, "password under 8 chars rejected");
    rejected = false;
    try {
      await resetPassword({ token: first.token!, password: "x".repeat(73) });
    } catch {
      rejected = true;
    }
    check(rejected, "password over 72 chars rejected");
    await checkResetToken(first.token!);
    check(true, "token still usable after validation errors");

    console.log("PWR-4/6/7 reset, single use, other tokens revoked");
    const second = await requestAndCaptureToken(email);
    check(second.token && second.token !== first.token, "second token issued");
    await checkResetToken(first.token!);
    check(true, "new token did not invalidate the first");

    // Two concurrent submits of the same token: exactly one wins.
    const newPassword = "new-password-2";
    const results = await Promise.allSettled([
      resetPassword({ token: first.token!, password: newPassword }),
      resetPassword({ token: first.token!, password: newPassword }),
    ]);
    const wins = results.filter((r) => r.status === "fulfilled").length;
    check(wins === 1, "concurrent submits: exactly one succeeds");

    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    check(await bcrypt.compare(newPassword, after.passwordHash), "new password works");
    check(!(await bcrypt.compare(oldPassword, after.passwordHash)), "old password no longer works");
    check(after.sessionVersion === user.sessionVersion + 1, "sessionVersion incremented");

    await expectTokenError(
      () => resetPassword({ token: first.token!, password: "another-pass-3" }),
      "used_token",
      "reusing a token",
    );
    await expectTokenError(
      () => resetPassword({ token: second.token!, password: "another-pass-3" }),
      "used_token",
      "other outstanding token revoked",
    );
    check(
      (await tokenRows()).every((t) => t.usedAt !== null),
      "all of the user's tokens are marked used",
    );

    console.log("PWR-4 expiry");
    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
    const expiredToken = `expired-${suffix}`;
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashResetToken(expiredToken),
        createdAt: new Date(Date.now() - 61 * 60 * 1000),
        expiresAt: new Date(Date.now() - 60 * 1000),
      },
    });
    await expectTokenError(() => checkResetToken(expiredToken), "expired_token", "expired token on load");
    await expectTokenError(
      () => resetPassword({ token: expiredToken, password: "expired-pass-4" }),
      "expired_token",
      "expired token on submit",
    );
    const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    check(unchanged.passwordHash === after.passwordHash, "password unchanged by expired token");

    console.log("PWR-8 rate limits");
    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
    for (let i = 0; i < RESET_REQUESTS_PER_USER_PER_HOUR; i += 1) {
      const r = await requestAndCaptureToken(email);
      check(r.sent, `request ${i + 1} within the hour sends`);
    }
    const capped = await requestAndCaptureToken(email);
    check(!capped.sent, "4th request in an hour: no email");
    check(
      (await tokenRows()).length === RESET_REQUESTS_PER_USER_PER_HOUR,
      "4th request in an hour: no token row",
    );

    const ip = `ip-${suffix}`;
    let allowed = 0;
    for (let i = 0; i < 11; i += 1) {
      if (allowResetRequestFromIp(ip)) allowed += 1;
    }
    check(allowed === 10, "11th request from one IP is limited");
    check(
      clientIp(new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" })) === "203.0.113.9",
      "IP is the first x-forwarded-for entry",
    );
    check(clientIp(new Headers()) === "local", "IP falls back to local");

    console.log("PWR-1/3 delivery failures stay silent to the user");
    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
    process.env.VERCEL_ENV = "production";
    const prod = await requestAndCaptureToken(email);
    check(prod.sent && !prod.token, "production without SMTP_HOST: no link logged");
    check(/SMTP_HOST is not set/.test(prod.errors), "production without SMTP_HOST: error logged");
    delete process.env.VERCEL_ENV;

    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = "1";
    const down = await requestAndCaptureToken(email);
    check(down.sent, "SMTP down: request still completes");
    check(
      down.errors.includes(`email send failed for user ${user.id}`) &&
        !down.errors.includes(email),
      "SMTP down: failure logged with user ID, not the address",
    );
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;

    console.log("PWR-8 successful reset clears the login bucket");
    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
    for (let i = 0; i < 8; i += 1) consumeRateLimit(`login:${email}`, 8, 15 * 60 * 1000);
    check(!consumeRateLimit(`login:${email}`, 8, 15 * 60 * 1000), "login bucket is exhausted");
    const last = await requestAndCaptureToken(email);
    await resetPassword({ token: last.token!, password: "final-pass-5" });
    check(consumeRateLimit(`login:${email}`, 8, 15 * 60 * 1000), "login bucket cleared after reset");

    console.log("\nAll password reset checks passed.");
  } finally {
    await prisma.user.delete({ where: { id: user.id } }).catch(() => undefined);
    await prisma.$disconnect();
  }
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
