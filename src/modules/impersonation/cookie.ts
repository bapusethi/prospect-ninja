import { createHmac, timingSafeEqual } from "node:crypto";

/** Spec 002 (IMP-5): impersonation lives only in this httpOnly cookie. */
export const IMPERSONATION_COOKIE = "pn_impersonation";

function signingSecret(): string {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("AUTH_SECRET is required to sign impersonation cookies.");
  }
  return secret;
}

function sign(adminId: string, targetUserId: string): string {
  return createHmac("sha256", signingSecret())
    .update(`impersonate:${adminId}.${targetUserId}`)
    .digest("base64url");
}

/** Cookie value `<adminId>.<targetUserId>.<hmac>`. IDs are cuids (no dots). */
export function signImpersonation(adminId: string, targetUserId: string): string {
  return `${adminId}.${targetUserId}.${sign(adminId, targetUserId)}`;
}

/** The admin and target in a cookie value, or null if it is malformed or forged. */
export function readImpersonation(
  value: string | null | undefined,
): { adminId: string; targetUserId: string } | null {
  const parts = (value ?? "").split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [adminId, targetUserId, signature] = parts;
  if (!adminId || !targetUserId || !signature) {
    return null;
  }
  const expected = Buffer.from(sign(adminId, targetUserId));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }
  return { adminId, targetUserId };
}

/** Browser-session cookie: no Max-Age, so it never outlives the browser session. */
export function impersonationCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
  };
}
