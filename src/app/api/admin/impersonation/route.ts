import { NextResponse } from "next/server";
import { isAdminEmail } from "@/lib/adminEmails";
import { getSessionContext } from "@/lib/session";
import {
  IMPERSONATION_COOKIE,
  impersonationCookieOptions,
} from "@/modules/impersonation/cookie";
import {
  ImpersonationError,
  startImpersonation,
} from "@/modules/impersonation/service";

/** Spec 002: start (POST) and stop (DELETE) impersonating a user. */

export async function POST(request: Request) {
  const ctx = await getSessionContext();
  let body: { userId?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    // Treated as a missing userId below.
  }
  try {
    const { target, cookieValue } = await startImpersonation(ctx, body.userId);
    const response = NextResponse.json({
      userId: target.id,
      email: target.email,
      name: target.name,
    });
    response.cookies.set(IMPERSONATION_COOKIE, cookieValue, impersonationCookieOptions());
    return response;
  } catch (error) {
    if (error instanceof ImpersonationError) {
      return NextResponse.json(
        { error: error.message, ...(error.code ? { code: error.code } : {}) },
        { status: error.status },
      );
    }
    throw error;
  }
}

export async function DELETE() {
  const { realUser } = await getSessionContext();
  if (!realUser) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isAdminEmail(realUser.email)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const response = NextResponse.json({ ended: true });
  response.cookies.set(IMPERSONATION_COOKIE, "", {
    ...impersonationCookieOptions(),
    expires: new Date(0),
  });
  return response;
}
