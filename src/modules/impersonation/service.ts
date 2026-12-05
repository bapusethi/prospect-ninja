import { isAdminEmail } from "@/lib/adminEmails";
import { prisma } from "@/lib/db";
import { readImpersonation, signImpersonation } from "./cookie";

/** Spec 002 — admin impersonation (IMP-1 … IMP-6). */

export type SessionUser = { id: string; email: string; name: string };

const userSelect = { id: true, email: true, name: true } as const;

export class ImpersonationError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 404 | 409,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ImpersonationError";
  }
}

/**
 * The user a request acts as (IMP-2, IMP-4, IMP-5). The target only when the
 * cookie is genuine, was issued to this real user, that user is still an admin,
 * and the target still exists and is not an admin. Otherwise the real user.
 */
export async function resolveEffectiveUser(
  realUser: SessionUser,
  cookieValue: string | null | undefined,
): Promise<{ user: SessionUser; impersonating: SessionUser | null }> {
  const notImpersonating = { user: realUser, impersonating: null };
  if (!cookieValue) {
    return notImpersonating;
  }
  const parsed = readImpersonation(cookieValue);
  if (
    !parsed ||
    parsed.adminId !== realUser.id ||
    parsed.targetUserId === realUser.id ||
    !isAdminEmail(realUser.email)
  ) {
    return notImpersonating;
  }
  const target = await prisma.user.findUnique({
    where: { id: parsed.targetUserId },
    select: userSelect,
  });
  if (!target || isAdminEmail(target.email)) {
    return notImpersonating;
  }
  return { user: target, impersonating: target };
}

/** Why `admin` can't impersonate `target`, or null if they can (IMP-1). */
export function impersonationBlockReason(
  admin: SessionUser,
  target: { id: string; email: string },
): string | null {
  if (target.id === admin.id) {
    return "You can't impersonate yourself.";
  }
  if (isAdminEmail(target.email)) {
    return "Admins can't be impersonated.";
  }
  return null;
}

/**
 * Checks IMP-1 and returns the target plus the cookie value to set.
 * `realUser` / `impersonating` come from the session context.
 */
export async function startImpersonation(
  ctx: { realUser: SessionUser | null; impersonating: SessionUser | null },
  targetUserId: unknown,
): Promise<{ target: SessionUser; cookieValue: string }> {
  const admin = ctx.realUser;
  if (!admin) {
    throw new ImpersonationError("Unauthorized.", 401);
  }
  if (!isAdminEmail(admin.email)) {
    throw new ImpersonationError("Not found.", 404);
  }
  if (ctx.impersonating) {
    throw new ImpersonationError(
      `Stop impersonating ${ctx.impersonating.email} first.`,
      409,
      "impersonation_active",
    );
  }
  if (typeof targetUserId !== "string" || targetUserId.trim() === "") {
    throw new ImpersonationError("userId is required.", 400);
  }
  const target = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: userSelect,
  });
  if (!target) {
    throw new ImpersonationError("User not found.", 400);
  }
  const blocked = impersonationBlockReason(admin, target);
  if (blocked) {
    throw new ImpersonationError(blocked, 400);
  }
  return { target, cookieValue: signImpersonation(admin.id, target.id) };
}
