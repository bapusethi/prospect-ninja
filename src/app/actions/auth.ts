"use server";

import { AuthError } from "next-auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { signIn } from "@/auth";
import { isPrismaUnavailable } from "@/lib/db";
import {
  allowResetRequestFromIp,
  allowResetSubmitFromIp,
  clientIp,
  newPasswordSchema,
  RESET_REQUEST_MESSAGE,
  requestPasswordReset,
  resetPassword,
  resetRequestSchema,
  ResetTokenError,
} from "@/modules/auth/passwordReset";
import { registerUser } from "@/modules/auth/register";

function authConfigErrorMessage() {
  return "Server auth is misconfigured. In Vercel, set AUTH_SECRET (32+ characters) and AUTH_URL to this deployment URL.";
}

export async function loginAction(formData: FormData) {
  return signInAndRedirect(formData, "/dashboard");
}

// Not exported: server actions accept any client arguments, so the redirect
// target must stay server-chosen.
async function signInAndRedirect(
  formData: FormData,
  redirectTo: "/dashboard" | "/connect-linkedin",
) {
  try {
    const result = await signIn("credentials", {
      email: String(formData.get("email") ?? ""),
      password: String(formData.get("password") ?? ""),
      redirect: false,
    });
    if (result?.error === "Configuration") {
      return { error: authConfigErrorMessage() };
    }
    if (result?.error) {
      return { error: "Invalid email or password." };
    }
  } catch (error) {
    if (error instanceof AuthError) {
      const kind = String((error as { type?: string }).type ?? "");
      if (kind === "Configuration" || /server configuration|AUTH_SECRET/i.test(error.message)) {
        return { error: authConfigErrorMessage() };
      }
      return { error: "Invalid email or password." };
    }
    if (isPrismaUnavailable(error)) {
      return { error: "Database is temporarily unavailable. Try again in a moment." };
    }
    throw error;
  }
  const rawCallback = String(formData.get("callbackUrl") ?? "").trim();
  const callbackPath =
    redirectTo === "/dashboard" &&
    rawCallback.startsWith("/") &&
    !rawCallback.startsWith("//")
      ? rawCallback
      : redirectTo;
  redirect(callbackPath);
}

export async function registerAction(formData: FormData) {
  try {
    await registerUser({
      name: String(formData.get("name") ?? ""),
      email: String(formData.get("email") ?? ""),
      password: String(formData.get("password") ?? ""),
      plan: formData.get("plan") ?? undefined,
    });
  } catch (error) {
    if (isPrismaUnavailable(error)) {
      return { error: "Database is temporarily unavailable. Try again in a moment." };
    }
    return {
      error: error instanceof Error ? error.message : "Could not register.",
    };
  }
  // New users go straight to linking their LinkedIn account (they can skip it).
  return signInAndRedirect(formData, "/connect-linkedin");
}

export async function logoutAction() {
  redirect("/api/auth/logout");
}

const DB_UNAVAILABLE = "Database is temporarily unavailable. Try again in a moment.";

export type ForgotPasswordState = { error?: string; message?: string } | undefined;

/** Spec 005, PWR-2/3/8. Same message whether or not the email has an account. */
export async function forgotPasswordAction(
  formData: FormData,
): Promise<ForgotPasswordState> {
  const ip = clientIp(await headers());
  if (!allowResetRequestFromIp(ip)) {
    return { error: "Too many requests. Try again later." };
  }
  const parsed = resetRequestSchema.safeParse({ email: formData.get("email") ?? "" });
  if (!parsed.success) {
    return { error: "Enter a valid email address." };
  }
  try {
    const send = await requestPasswordReset(parsed.data.email, ip);
    if (send) {
      // After the response, so SMTP latency doesn't reveal real accounts (PWR-3).
      after(send);
    }
  } catch (error) {
    if (isPrismaUnavailable(error)) {
      return { error: DB_UNAVAILABLE };
    }
    throw error;
  }
  return { message: RESET_REQUEST_MESSAGE };
}

export type ResetPasswordState =
  | {
      error?: string;
      tokenError?: string;
      fieldErrors?: { password?: string; confirm?: string };
    }
  | undefined;

/** Spec 005, PWR-6. On success redirects to /login?reset=1 (not signed in). */
export async function resetPasswordAction(
  formData: FormData,
): Promise<ResetPasswordState> {
  const ip = clientIp(await headers());
  if (!allowResetSubmitFromIp(ip)) {
    return { error: "Too many attempts. Try again later." };
  }
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");

  const passwordCheck = newPasswordSchema.safeParse(password);
  if (!passwordCheck.success) {
    return { fieldErrors: { password: passwordCheck.error.issues[0]?.message } };
  }
  if (password !== confirm) {
    return { fieldErrors: { confirm: "Passwords don't match." } };
  }

  try {
    await resetPassword({ token, password });
  } catch (error) {
    if (error instanceof ResetTokenError) {
      return { tokenError: error.message };
    }
    if (isPrismaUnavailable(error)) {
      return { error: DB_UNAVAILABLE };
    }
    throw error;
  }
  redirect("/login?reset=1");
}
