import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "@/auth";
import { isPrismaUnavailable, prisma } from "@/lib/db";
import { IMPERSONATION_COOKIE } from "@/modules/impersonation/cookie";
import {
  resolveEffectiveUser,
  type SessionUser,
} from "@/modules/impersonation/service";

function sessionUserId(
  session: { user?: { id?: string | null } } | null,
): string | null {
  const id = session?.user?.id;
  if (typeof id !== "string" || id.trim().length === 0) {
    return null;
  }
  return id;
}

export type SessionContext = {
  /** False when there is no Auth.js session at all. */
  hasSession: boolean;
  /** The signed-in user (an admin, when impersonating). */
  realUser: SessionUser | null;
  /** The user the request acts as: the impersonated user, or realUser. */
  user: SessionUser | null;
  /** The impersonated user, when an admin is impersonating (spec 002). */
  impersonating: SessionUser | null;
};

/**
 * Who the request is from and who it acts as. Resolved once per render.
 * Impersonation is honoured only after the database confirms it (IMP-5); if
 * the database is down, the request acts as the real user.
 */
export const getSessionContext = cache(async (): Promise<SessionContext> => {
  const session = await auth();
  const id = sessionUserId(session);
  if (!id) {
    return { hasSession: false, realUser: null, user: null, impersonating: null };
  }

  let realUser: SessionUser | null;
  try {
    const row = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, name: true, sessionVersion: true },
    });
    // A password reset bumps sessionVersion; older JWTs are treated like a
    // deleted user (spec 005, PWR-7). Pre-PWR-7 tokens count as version 0.
    const tokenVersion = session?.user?.sessionVersion ?? 0;
    realUser =
      row && row.sessionVersion === tokenVersion
        ? { id: row.id, email: row.email, name: row.name }
        : null;
  } catch (error) {
    if (isPrismaUnavailable(error)) {
      const fallback = {
        id,
        email: session?.user?.email ?? "",
        name: session?.user?.name ?? "",
      };
      return { hasSession: true, realUser: fallback, user: fallback, impersonating: null };
    }
    throw error;
  }
  if (!realUser) {
    // JWT still present but the account was removed or its sessions revoked.
    return { hasSession: true, realUser: null, user: null, impersonating: null };
  }

  const cookieValue = (await cookies()).get(IMPERSONATION_COOKIE)?.value;
  try {
    const { user, impersonating } = await resolveEffectiveUser(realUser, cookieValue);
    return { hasSession: true, realUser, user, impersonating };
  } catch (error) {
    if (isPrismaUnavailable(error)) {
      return { hasSession: true, realUser, user: realUser, impersonating: null };
    }
    throw error;
  }
});

/** The user the page acts as (the impersonated user while impersonating). */
export async function requireUser() {
  const ctx = await getSessionContext();
  if (!ctx.hasSession) {
    redirect("/login");
  }
  if (!ctx.user) {
    // JWT still present but account was removed or sessions revoked — clear the session.
    redirect("/api/auth/logout");
  }
  return ctx.user;
}

/** The user an API request acts as (the impersonated user while impersonating). */
export async function getApiUser() {
  return (await getSessionContext()).user;
}
