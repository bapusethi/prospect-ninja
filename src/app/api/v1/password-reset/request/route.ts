import { after, NextResponse } from "next/server";
import { jsonError } from "@/lib/http";
import {
  allowResetRequestFromIp,
  clientIp,
  requestPasswordReset,
  resetRequestSchema,
} from "@/modules/auth/passwordReset";

// Nodemailer needs TCP sockets (spec 005, PWR-1).
export const runtime = "nodejs";

/** Spec 005, PWR-2/3/8. Always 202 unless the body is malformed or the IP is limited. */
export async function POST(request: Request) {
  const ip = clientIp(request.headers);
  if (!allowResetRequestFromIp(ip)) {
    return jsonError("Too many requests. Try again later.", 429);
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Malformed JSON body.", 400);
  }
  const parsed = resetRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Enter a valid email address.", 400);
  }
  try {
    const send = await requestPasswordReset(parsed.data.email, ip);
    if (send) {
      after(send);
    }
  } catch (error) {
    console.error(
      "[password-reset] request failed:",
      error instanceof Error ? error.message : error,
    );
    return jsonError("Could not process the request. Try again in a moment.", 503);
  }
  return NextResponse.json({ ok: true }, { status: 202 });
}
