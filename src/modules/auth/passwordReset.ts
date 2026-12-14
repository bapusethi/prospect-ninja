import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { resolveAuthUrl } from "@/lib/auth-env";
import { prisma, runInteractiveTransaction } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { clearRateLimit, consumeRateLimit } from "@/lib/rateLimit";

/** Spec 005 — password reset by email (PWR-2 … PWR-8). */

const HOUR_MS = 60 * 60 * 1000;
export const RESET_TOKEN_TTL_MINUTES = 60;
const RESET_TOKEN_TTL_MS = RESET_TOKEN_TTL_MINUTES * 60 * 1000;
const CLEANUP_AFTER_MS = 24 * HOUR_MS;
/** Tokens per user per hour, counted in the database so it holds across instances (PWR-8). */
export const RESET_REQUESTS_PER_USER_PER_HOUR = 3;
const REQUESTS_PER_IP_PER_HOUR = 10;
const SUBMITS_PER_IP_PER_HOUR = 20;

export const RESET_REQUEST_MESSAGE = `If an account exists for that email, we've sent a link to reset your password. It expires in ${RESET_TOKEN_TTL_MINUTES} minutes.`;
export const RESET_SUCCESS_MESSAGE =
  "Your password has been changed. Sign in with your new password.";

export const resetRequestSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.string().email("Enter a valid email address.")),
});

/** Same rules as registration (AUTH-1). */
export const newPasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .max(72, "Password must be at most 72 characters.");

export const resetConfirmSchema = z.object({
  token: z.string().min(1),
  password: newPasswordSchema,
});

export type ResetTokenErrorCode = "invalid_token" | "expired_token" | "used_token";

const tokenErrorMessages: Record<ResetTokenErrorCode, string> = {
  invalid_token: "This link is invalid.",
  expired_token: "This link has expired.",
  used_token: "This link has already been used.",
};

export class ResetTokenError extends Error {
  constructor(readonly code: ResetTokenErrorCode) {
    super(tokenErrorMessages[code]);
    this.name = "ResetTokenError";
  }
}

export function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** First `x-forwarded-for` entry (Vercel sets it), else "local" (PWR-8). */
export function clientIp(headers: Headers): string {
  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || "local";
}

/** Per-IP limit on reset requests (in-memory, per instance). */
export function allowResetRequestFromIp(ip: string): boolean {
  return consumeRateLimit(`pwreset:ip:${ip}`, REQUESTS_PER_IP_PER_HOUR, HOUR_MS);
}

/** Per-IP limit on new-password submits (in-memory, per instance). */
export function allowResetSubmitFromIp(ip: string): boolean {
  return consumeRateLimit(`pwreset-submit:ip:${ip}`, SUBMITS_PER_IP_PER_HOUR, HOUR_MS);
}

export function buildResetEmail(to: string, token: string) {
  const link = `${resolveAuthUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  const subject = "Reset your Prospect Ninja password";
  const text = [
    "Someone asked to reset the password for your Prospect Ninja account.",
    "",
    "Open this link to choose a new password:",
    link,
    "",
    `The link expires in ${RESET_TOKEN_TTL_MINUTES} minutes and works once.`,
    "If you didn't ask for this, you can ignore this email. Your password won't change.",
  ].join("\n");
  const html = `<!doctype html>
<html>
  <body style="font-family: -apple-system, Segoe UI, Helvetica, Arial, sans-serif; color: #0b1220; line-height: 1.5;">
    <p>Someone asked to reset the password for your Prospect Ninja account.</p>
    <p><a href="${link}">Choose a new password</a></p>
    <p style="color: #64748b; font-size: 14px;">Or paste this link into your browser:<br>${link}</p>
    <p>The link expires in ${RESET_TOKEN_TTL_MINUTES} minutes and works once.</p>
    <p>If you didn't ask for this, you can ignore this email. Your password won't change.</p>
  </body>
</html>`;
  return { to, subject, text, html };
}

/**
 * PWR-2, PWR-4, PWR-8. Creates a token when the email has an account and the
 * per-user limit allows it. Returns the email send to run after the response
 * (Next.js `after()`, PWR-3), or null when nothing should be sent. The caller
 * always shows the same message either way.
 */
export async function requestPasswordReset(
  rawEmail: string,
  ip: string,
): Promise<(() => Promise<void>) | null> {
  const { email } = resetRequestSchema.parse({ email: rawEmail });
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true },
  });
  if (!user) {
    return null;
  }

  const now = Date.now();
  const recent = await prisma.passwordResetToken.count({
    where: { userId: user.id, createdAt: { gt: new Date(now - HOUR_MS) } },
  });
  if (recent >= RESET_REQUESTS_PER_USER_PER_HOUR) {
    return null;
  }

  // Lazy cleanup of rows used or expired more than 24 hours ago (PWR-4).
  const cutoff = new Date(now - CLEANUP_AFTER_MS);
  await prisma.passwordResetToken.deleteMany({
    where: {
      userId: user.id,
      OR: [{ usedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }],
    },
  });

  const token = randomBytes(32).toString("base64url");
  await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: hashResetToken(token),
      expiresAt: new Date(now + RESET_TOKEN_TTL_MS),
      ip,
    },
  });

  // The stored address, not the typed one (PWR-5).
  const message = buildResetEmail(user.email, token);
  return async () => {
    try {
      await sendEmail(message);
    } catch (error) {
      // User ID only: never the address or the link (spec 005 §7).
      console.error(
        `[password-reset] email send failed for user ${user.id}:`,
        error instanceof Error ? error.message : error,
      );
    }
  };
}

function classifyToken(
  row: { expiresAt: Date; usedAt: Date | null } | null,
): ResetTokenErrorCode | null {
  if (!row) {
    return "invalid_token";
  }
  if (row.usedAt) {
    return "used_token";
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    return "expired_token";
  }
  return null;
}

/** PWR-6: throws ResetTokenError when the token is unknown, used or expired. */
export async function checkResetToken(token: string): Promise<void> {
  const row = token
    ? await prisma.passwordResetToken.findUnique({
        where: { tokenHash: hashResetToken(token) },
        select: { expiresAt: true, usedAt: true },
      })
    : null;
  const problem = classifyToken(row);
  if (problem) {
    throw new ResetTokenError(problem);
  }
}

/**
 * PWR-6, PWR-7. In one transaction: consume the token, set the new password,
 * bump sessionVersion (signs out every session) and use up the user's other
 * tokens. The user is not signed in.
 */
export async function resetPassword(input: { token: string; password: string }) {
  const { token, password } = resetConfirmSchema.parse(input);
  const tokenHash = hashResetToken(token);
  // Before the transaction: bcrypt is slow and needs no lock.
  const passwordHash = await bcrypt.hash(password, 12);

  const user = await runInteractiveTransaction(async (tx) => {
    const now = new Date();
    const { count } = await tx.passwordResetToken.updateMany({
      where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (count !== 1) {
      const row = await tx.passwordResetToken.findUnique({
        where: { tokenHash },
        select: { expiresAt: true, usedAt: true },
      });
      throw new ResetTokenError(classifyToken(row) ?? "used_token");
    }
    const { userId } = await tx.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash },
      select: { userId: true },
    });
    const updated = await tx.user.update({
      where: { id: userId },
      data: { passwordHash, sessionVersion: { increment: 1 } },
      select: { id: true, email: true },
    });
    await tx.passwordResetToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    });
    return updated;
  });

  clearRateLimit(`login:${user.email}`);
  return { userId: user.id };
}
