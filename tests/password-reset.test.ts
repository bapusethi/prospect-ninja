/** Spec 005: password reset by email. Emails print to the console (no SMTP). */
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { checkResetToken, hashResetToken, requestPasswordReset, resetPassword, ResetTokenError } from "@/modules/auth/passwordReset";
import { createUser, deleteCreatedUsers, hasDatabase, testEmail } from "./support/db";

/** Requests a reset, runs the send, and returns the token from the printed email. */
async function requestToken(email: string) {
  const printed: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...args) => void printed.push(args.join(" ")));
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const send = await requestPasswordReset(email, "vitest");
    await send?.();
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
  const text = printed.join("\n");
  return { sent: text.length > 0, token: /reset-password\?token=([A-Za-z0-9_-]+)/.exec(text)?.[1], text };
}

describe.skipIf(!hasDatabase)("password reset", () => {
  let user: { id: string; email: string };

  beforeAll(async () => {
    process.env.AUTH_URL = "https://app.example.test";
    user = await createUser("reset");
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash("old-password-1", 4) } });
  });
  afterAll(deleteCreatedUsers);

  it("emails a link to a registered address and stores only the token's hash", async () => {
    const { token, text } = await requestToken(user.email.toUpperCase());

    expect(token).toBeDefined();
    expect(text).toContain(`To: ${user.email}`);
    expect(text).toContain(`https://app.example.test/reset-password?token=${token}`);
    const row = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.tokenHash).toBe(hashResetToken(token!));
    expect(row.tokenHash).not.toBe(token);
  });

  it("sends nothing for an unknown address", async () => {
    const { token } = await requestToken(testEmail("nobody"));

    expect(token).toBeUndefined();
  });

  it("changes the password once, then the link stops working", async () => {
    const { token } = await requestToken(user.email);

    await resetPassword({ token: token!, password: "new-password-2" });

    const saved = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await bcrypt.compare("new-password-2", saved.passwordHash)).toBe(true);
    await expect(checkResetToken(token!)).rejects.toBeInstanceOf(ResetTokenError);
  });

  it("rejects a password under 8 characters", async () => {
    const { token } = await requestToken(user.email);

    await expect(resetPassword({ token: token!, password: "short" })).rejects.toThrow();
    await expect(checkResetToken(token!)).resolves.toBeUndefined();
  });
});
