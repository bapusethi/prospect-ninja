import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";
import { ensureAuthUrlEnv } from "@/lib/auth-env";

ensureAuthUrlEnv();

export default NextAuth(authConfig).auth;

export const config = {
  matcher: [
    "/dashboard",
    "/dashboard/:path*",
    "/targeting",
    "/targeting/:path*",
    "/prospects",
    "/prospects/:path*",
    "/studio",
    "/studio/:path*",
    "/inbox",
    "/inbox/:path*",
    "/leads",
    "/leads/:path*",
    "/outreach",
    "/outreach/:path*",
    "/approval",
    "/approval/:path*",
    "/drafts",
    "/drafts/:path*",
    "/send",
    "/send/:path*",
    "/analytics",
    "/analytics/:path*",
    "/history",
    "/history/:path*",
    "/settings",
    "/settings/:path*",
    "/billing",
    "/billing/:path*",
    "/connect-linkedin/:path*",
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/api/v1/:path*",
  ],
};
