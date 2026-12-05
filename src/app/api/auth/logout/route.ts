import { NextRequest, NextResponse } from "next/server";
import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";
import { ensureAuthUrlEnv } from "@/lib/auth-env";
import { IMPERSONATION_COOKIE } from "@/modules/impersonation/cookie";

ensureAuthUrlEnv();

const { signOut } = NextAuth(authConfig);

const SESSION_COOKIES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
  "authjs.callback-url",
  "__Secure-authjs.callback-url",
  "authjs.csrf-token",
  "__Host-authjs.csrf-token",
  // Logging out ends impersonation (spec 002, IMP-4).
  IMPERSONATION_COOKIE,
];

function clearAuthCookies(response: NextResponse) {
  for (const name of SESSION_COOKIES) {
    response.cookies.set(name, "", {
      expires: new Date(0),
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: name.startsWith("__Secure-") || name.startsWith("__Host-"),
    });
  }
}

async function clearSession(request: NextRequest) {
  try {
    await signOut({ redirect: false });
  } catch {
    // Cookie clearing below still signs the browser out.
  }

  const response = NextResponse.redirect(new URL("/login", request.url), 303);
  clearAuthCookies(response);
  return response;
}

function isPrefetch(request: NextRequest): boolean {
  const h = request.headers;
  return (
    h.get("next-router-prefetch") === "1" ||
    h.get("purpose") === "prefetch" ||
    h.get("sec-purpose")?.includes("prefetch") === true
  );
}

export async function GET(request: NextRequest) {
  // Never sign out on a prefetch — only on a real navigation.
  if (isPrefetch(request)) {
    return new NextResponse(null, { status: 204 });
  }
  return clearSession(request);
}

export async function POST(request: NextRequest) {
  return clearSession(request);
}
