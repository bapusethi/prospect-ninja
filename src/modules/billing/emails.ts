import { Prisma } from "@prisma/client";
import { resolveAuthUrl } from "@/lib/auth-env";
import { prisma } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { PRICE_LABEL } from "./config";

/**
 * Spec 006 (PAY-10) billing emails, sent over the SMTP setup from spec 005.
 * Each send is claimed as a BillingEvent with a unique key first, so no email
 * is sent twice, even by two sweeps at once.
 */

export type BillingEmailTemplate =
  | { kind: "launch"; freePeriodEndsAt: Date }
  | { kind: "reminder"; freePeriodEndsAt: Date }
  | { kind: "hold"; subscriptionEnded: boolean }
  | { kind: "payment_failed"; graceEndsAt: Date }
  | { kind: "grace_ending"; graceEndsAt: Date }
  | { kind: "extended"; days: number; freePeriodEndsAt: Date };

export type BillingEmailType =
  | "launch_email_sent"
  | "reminder_sent"
  | "hold_email_sent"
  | "grace_ending_sent"
  | "payment_failed_sent";

function formatDay(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" }).format(date);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderBillingEmail(
  template: BillingEmailTemplate,
  name: string,
): { subject: string; text: string; html: string } {
  const billing = new URL("/billing", resolveAuthUrl()).toString();
  let subject: string;
  let lines: string[];
  switch (template.kind) {
    case "launch":
      subject = "Prospect Ninja is moving to a paid plan";
      lines = [
        `Prospect Ninja now costs ${PRICE_LABEL}.`,
        `You have a free period until ${formatDay(template.freePeriodEndsAt)}: nothing changes until then, and you don't need a card yet.`,
        `Add a card any time before then to keep your campaigns running. You won't be charged until your free period ends.`,
      ];
      break;
    case "reminder":
      subject = "Your Prospect Ninja free period ends soon";
      lines = [
        `Your free period ends on ${formatDay(template.freePeriodEndsAt)}. Add a card to keep your campaigns running — ${PRICE_LABEL}.`,
      ];
      break;
    case "hold":
      subject = "Your Prospect Ninja account is on hold";
      lines = [
        template.subscriptionEnded ? "Your subscription has ended." : "Your free period has ended.",
        `Your campaigns are paused and your data is safe. Add a card — ${PRICE_LABEL} — to continue where you left off.`,
      ];
      break;
    case "payment_failed":
      subject = "We couldn't charge your card";
      lines = [
        `We couldn't charge your card for Prospect Ninja. Update it by ${formatDay(template.graceEndsAt)} to keep your account active.`,
      ];
      break;
    case "grace_ending":
      subject = "Update your card to keep Prospect Ninja active";
      lines = [
        `We still couldn't charge your card. Update it by ${formatDay(template.graceEndsAt)}, or your campaigns will be paused.`,
      ];
      break;
    case "extended":
      subject = "You have more free days of Prospect Ninja";
      lines = [
        `You have ${template.days} more ${template.days === 1 ? "day" : "days"} of Prospect Ninja free.`,
        `Your free period now ends on ${formatDay(template.freePeriodEndsAt)}.`,
      ];
      break;
  }
  const greeting = name ? `Hi ${name},` : "Hi,";
  const text = [greeting, "", ...lines, "", `Billing: ${billing}`, "", "— Prospect Ninja"].join("\n");
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    `<p><a href="${escapeHtml(billing)}">Open billing</a></p>`,
    `<p>— Prospect Ninja</p>`,
  ].join("\n");
  return { subject, text, html };
}

/**
 * Sends one billing email. With `type` and `key` it is sent at most once ever:
 * the key is claimed as a BillingEvent first and released if the send fails, so
 * the next sweep tries again. Returns true when an email was sent.
 */
export async function sendBillingEmail(input: {
  user: { id: string; email: string; name: string };
  template: BillingEmailTemplate;
  type?: BillingEmailType;
  key?: string;
  data?: Prisma.InputJsonValue;
}): Promise<boolean> {
  const { user, template, type, key } = input;
  let claimId: string | null = null;
  if (type && key) {
    try {
      const claim = await prisma.billingEvent.create({
        data: {
          userId: user.id,
          type,
          externalId: key,
          newEndsAt: "freePeriodEndsAt" in template ? template.freePeriodEndsAt : null,
          data: input.data,
        },
        select: { id: true },
      });
      claimId = claim.id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return false;
      }
      throw error;
    }
  }
  try {
    await sendEmail({ to: user.email, ...renderBillingEmail(template, user.name) });
    return true;
  } catch (error) {
    if (claimId) {
      await prisma.billingEvent.delete({ where: { id: claimId } }).catch(() => undefined);
    }
    console.error(`[billing] ${template.kind} email failed for user ${user.id}`);
    if (type) {
      throw error;
    }
    return false;
  }
}
