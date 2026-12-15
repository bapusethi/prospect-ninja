import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { isPrismaUnavailable, prisma } from "@/lib/db";
import { apiBillingGate } from "@/modules/billing/gate";
import { getBillingInfo, type BillingInfo } from "@/modules/billing/state";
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

/**
 * Spec 006 (PAY-6): pages and API routes that still work while the effective
 * user is on hold. This is the explicit allow-list: the only callers that pass
 * `allowOnHold: true` are
 *   - /billing and /settings (pages; every other app page sits in the (active)
 *     route group, whose layout shows the hold screen), and the app layout;
 *   - GET /api/v1/billing, POST /api/v1/billing/checkout, POST /api/v1/billing/portal;
 *   - the Settings APIs: GET/POST /api/v1/integrations, GET/DELETE
 *     /api/v1/integrations/unipile (status and disconnecting LinkedIn).
 * scripts/test-billing.ts fails if any other route passes it.
 */
export type BillingGateOptions = { allowOnHold?: boolean };

/**
 * Billing for the effective user, once per render (banner, hold screen).
 * Null when the database is unreachable: the page then renders as before.
 */
export const getRequestBilling = cache(async (): Promise<BillingInfo | null> => {
  const { user } = await getSessionContext();
  if (!user) {
    return null;
  }
  try {
    return await getBillingInfo(user.id);
  } catch (error) {
    if (isPrismaUnavailable(error)) {
      return null;
    }
    throw error;
  }
});

/**
 * The user the page acts as (the impersonated user while impersonating).
 * Gated by default: an on-hold user is sent to /billing. Normally the (active)
 * layout has already shown the hold screen; this catches client navigations
 * that don't re-render that layout.
 */
export async function requireUser(options: BillingGateOptions = {}) {
  const ctx = await getSessionContext();
  if (!ctx.hasSession) {
    redirect("/login");
  }
  if (!ctx.user) {
    // JWT still present but account was removed or sessions revoked — clear the session.
    redirect("/api/auth/logout");
  }
  if (!options.allowOnHold && (await getRequestBilling())?.state === "on_hold") {
    redirect("/billing");
  }
  return ctx.user;
}

export type ApiUserResult =
  | { user: SessionUser; response: null }
  | { user: null; response: NextResponse };

/**
 * The user an API request acts as (the impersonated user while impersonating),
 * or the response to return instead: 401 signed out, 402 `billing_required` on
 * hold (PAY-6). Admins impersonating a held user get the 402 too.
 */
export async function getApiUser(options: BillingGateOptions = {}): Promise<ApiUserResult> {
  const { user } = await getSessionContext();
  if (!user) {
    return { user: null, response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }) };
  }
  const blocked = await apiBillingGate(user, options);
  if (blocked) {
    return { user: null, response: blocked };
  }
  return { user, response: null };
}
