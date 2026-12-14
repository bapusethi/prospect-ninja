import "server-only";
import nodemailer from "nodemailer";
import { resolveAuthUrl } from "@/lib/auth-env";

/**
 * Transactional email over SMTP (spec 005, PWR-1). Resend in production:
 * smtp.resend.com:465, user "resend", password = API key.
 * SMTP credentials are read only here (INV-8).
 */

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function authUrlHostname(): string {
  return new URL(resolveAuthUrl()).hostname;
}

/** `EMAIL_FROM`, or `Prospect Ninja <no-reply@{AUTH_URL hostname}>` (PWR-5). */
export function emailFrom(): string {
  return optional("EMAIL_FROM") ?? `Prospect Ninja <no-reply@${authUrlHostname()}>`;
}

function addressDomain(from: string): string | undefined {
  const match = /@([^>\s]+)>?\s*$/.exec(from);
  return match?.[1]?.toLowerCase();
}

/** Logs a warning when EMAIL_FROM is on a different domain than AUTH_URL (PWR-5). */
export function warnIfEmailFromMismatch(): void {
  const configured = optional("EMAIL_FROM");
  if (!configured) {
    return;
  }
  const fromDomain = addressDomain(configured);
  const authDomain = authUrlHostname().toLowerCase();
  if (fromDomain !== authDomain) {
    console.warn(
      `[email] EMAIL_FROM domain (${fromDomain ?? "unparseable"}) differs from the AUTH_URL domain (${authDomain}). Reset emails should be sent from the AUTH_URL domain.`,
    );
  }
}

function isProduction(): boolean {
  return process.env.VERCEL_ENV === "production";
}

/**
 * Sends one email. Throws on SMTP failure; callers log and swallow (PWR-3).
 * With no SMTP_HOST: logs the message in development, and an error without
 * the body in production (PWR-1).
 */
export async function sendEmail(message: EmailMessage): Promise<void> {
  const host = optional("SMTP_HOST");
  if (!host) {
    if (isProduction()) {
      console.error("[email] SMTP_HOST is not set; email not sent.");
      return;
    }
    console.log(
      `[email] SMTP_HOST not set; not sending.\n  To: ${message.to}\n  Subject: ${message.subject}\n\n${message.text}`,
    );
    return;
  }

  const port = Number(optional("SMTP_PORT") ?? "465");
  const user = optional("SMTP_USER");
  const pass = optional("SMTP_PASS");
  // A new transport per call: serverless, so no pooling (spec 005 §7).
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: user && pass ? { user, pass } : undefined,
  });
  try {
    const info = await transport.sendMail({
      from: emailFrom(),
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    // The server's reply, never the recipient address (spec 005 §7).
    console.log(
      `[email] SMTP accepted ${info.accepted.length}, rejected ${info.rejected.length}; messageId ${info.messageId}; response: ${info.response}`,
    );
  } catch (error) {
    const smtp = error as { code?: string; command?: string; responseCode?: number; response?: string };
    console.error(
      `[email] SMTP error: code ${smtp.code ?? "?"}, command ${smtp.command ?? "?"}, responseCode ${smtp.responseCode ?? "?"}; response: ${smtp.response ?? (error instanceof Error ? error.message : String(error))}`,
    );
    throw error;
  } finally {
    transport.close();
  }
}
