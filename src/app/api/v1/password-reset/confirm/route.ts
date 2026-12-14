import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { isPrismaUnavailable } from "@/lib/db";
import { jsonError } from "@/lib/http";
import {
  allowResetSubmitFromIp,
  clientIp,
  resetPassword,
  ResetTokenError,
} from "@/modules/auth/passwordReset";

export const runtime = "nodejs";

/** Spec 005, PWR-6/7. */
export async function POST(request: Request) {
  if (!allowResetSubmitFromIp(clientIp(request.headers))) {
    return jsonError("Too many attempts. Try again later.", 429);
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Malformed JSON body.", 400);
  }
  try {
    await resetPassword(body as { token: string; password: string });
  } catch (error) {
    if (error instanceof ResetTokenError) {
      return NextResponse.json(
        { error: error.code, message: error.message },
        { status: 400 },
      );
    }
    if (error instanceof ZodError) {
      return NextResponse.json(
        {
          error: "validation",
          message: error.issues.map((issue) => issue.message).join(" "),
        },
        { status: 400 },
      );
    }
    if (isPrismaUnavailable(error)) {
      return jsonError("Database is temporarily unavailable.", 503);
    }
    throw error;
  }
  return NextResponse.json({ ok: true });
}
