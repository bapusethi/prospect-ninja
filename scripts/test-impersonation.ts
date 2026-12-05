/**
 * Spec 002 — admin impersonation (IMP-1, IMP-2, IMP-4, IMP-5).
 * Offline: demo discovery, demo drafts.
 */
import { prisma } from "../src/lib/db";
import { env } from "../src/lib/env";
import { createCampaign, listCampaigns } from "../src/modules/campaigns/service";
import type { CampaignInput } from "../src/modules/campaigns/schema";
import { getApprovalUsage } from "../src/modules/limits/approvals";
import { MESSAGE_STATUS } from "../src/modules/outreach/constants";
import { approveMessage, generateDraftsForCampaign } from "../src/modules/outreach/service";
import { discoverForCampaign } from "../src/modules/prospects/service";
import { readImpersonation, signImpersonation } from "../src/modules/impersonation/cookie";
import {
  ImpersonationError,
  resolveEffectiveUser,
  startImpersonation,
  type SessionUser,
} from "../src/modules/impersonation/service";

const campaignInput = (name: string): CampaignInput => ({
  name,
  description: "Campaign used to verify admin impersonation.",
  isActive: true,
  dailyDiscoverLimit: 15,
  icp: {
    jobTitles: ["CEO", "Founder", "CTO"],
    industries: ["SaaS", "FinTech"],
    locations: ["Australia", "United States", "United Kingdom"],
    companySize: "11-50",
    keywords: [],
    exclusions: [],
    productService: "Human-approved LinkedIn outreach for B2B teams.",
    outreachObjective: "Share how teams keep outreach human-approved.",
    tone: "professional",
  },
});

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${label}`);
  }
  console.log(`  ok  ${label}`);
}

async function expectError(
  run: () => Promise<unknown>,
  status: number,
  label: string,
  code?: string,
) {
  try {
    await run();
  } catch (error) {
    check(
      error instanceof ImpersonationError &&
        error.status === status &&
        (code === undefined || error.code === code),
      `${label} (${status}${code ? ` ${code}` : ""})`,
    );
    return;
  }
  throw new Error(`FAILED: ${label} (no error thrown)`);
}

async function createUser(label: string, suffix: string): Promise<SessionUser> {
  return prisma.user.create({
    data: {
      email: `imp-${label}-${suffix}@example.com`,
      name: `Imp ${label}`,
      passwordHash: "test-hash",
    },
    select: { id: true, email: true, name: true },
  });
}

async function main() {
  env.aiProvider = "demo";
  env.openaiApiKey = undefined;
  env.rocketreachApiKey = undefined;
  env.unipileApiKey = undefined;
  process.env.AUTH_SECRET ??= "test-impersonation-secret";

  const suffix = Date.now().toString();
  const admin = await createUser("admin", suffix);
  const otherAdmin = await createUser("admin2", suffix);
  const target = await createUser("target", suffix);
  const plain = await createUser("plain", suffix);
  const userIds = [admin.id, otherAdmin.id, target.id, plain.id];
  const savedAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = `${admin.email}, ${otherAdmin.email.toUpperCase()}`;

  try {
    console.log("IMP-1: who may impersonate whom");
    const none = { realUser: admin, impersonating: null };
    await expectError(
      () => startImpersonation({ realUser: null, impersonating: null }, target.id),
      401,
      "no session is refused",
    );
    await expectError(
      () => startImpersonation({ realUser: plain, impersonating: null }, target.id),
      404,
      "non-admin is refused",
    );
    await expectError(() => startImpersonation(none, admin.id), 400, "self is refused");
    await expectError(() => startImpersonation(none, otherAdmin.id), 400, "another admin is refused");
    await expectError(() => startImpersonation(none, "missing-user"), 400, "unknown user is refused");
    await expectError(() => startImpersonation(none, undefined), 400, "missing userId is refused");
    await expectError(
      () => startImpersonation({ realUser: admin, impersonating: target }, plain.id),
      409,
      "starting while impersonating is refused",
      "impersonation_active",
    );
    const started = await startImpersonation(none, target.id);
    check(started.target.id === target.id, "admin can impersonate a normal user");
    const cookie = started.cookieValue;

    console.log("IMP-2: acting as the user");
    const resolved = await resolveEffectiveUser(admin, cookie);
    check(resolved.user.id === target.id, "effective user is the target");
    check(resolved.impersonating?.email === target.email, "impersonating carries the target");
    check((await resolveEffectiveUser(admin, undefined)).user.id === admin.id, "no cookie: real user");

    const adminCampaign = await createCampaign(admin.id, campaignInput("Admin own"));
    const targetCampaign = await createCampaign(target.id, campaignInput("Target"));
    const seen = await listCampaigns(resolved.user.id);
    check(
      seen.some((c) => c.id === targetCampaign.id) && !seen.some((c) => c.id === adminCampaign.id),
      "campaigns are the target's only",
    );

    await discoverForCampaign(resolved.user.id, targetCampaign.id);
    await generateDraftsForCampaign(resolved.user.id, targetCampaign.id);
    const draft = await prisma.outreachMessage.findFirstOrThrow({
      where: { campaign: { userId: target.id }, status: MESSAGE_STATUS.draft },
    });
    const before = (await getApprovalUsage(target.id)).used;
    await approveMessage(resolved.user.id, draft.id);
    check((await getApprovalUsage(target.id)).used === before + 1, "approval counts for the target");
    check((await getApprovalUsage(admin.id)).used === 0, "admin's own approvals are untouched");

    console.log("IMP-5: binding and tamper-proofing");
    check(readImpersonation(cookie)?.targetUserId === target.id, "genuine cookie reads back");
    const [a, , sig] = cookie.split(".");
    const swapped = `${a}.${plain.id}.${sig}`;
    check(readImpersonation(swapped) === null, "cookie with a swapped target is rejected");
    check((await resolveEffectiveUser(admin, swapped)).user.id === admin.id, "tampered cookie: real user");
    check((await resolveEffectiveUser(admin, "garbage")).user.id === admin.id, "garbage cookie: real user");
    check(
      (await resolveEffectiveUser(otherAdmin, cookie)).user.id === otherAdmin.id,
      "cookie used by another admin: real user",
    );
    check(
      (await resolveEffectiveUser(plain, signImpersonation(plain.id, target.id))).user.id === plain.id,
      "cookie signed for a non-admin: real user",
    );
    check(
      (await resolveEffectiveUser(admin, signImpersonation(admin.id, otherAdmin.id))).user.id === admin.id,
      "cookie naming another admin: real user",
    );

    console.log("IMP-4: ending");
    process.env.ADMIN_EMAILS = otherAdmin.email;
    check((await resolveEffectiveUser(admin, cookie)).user.id === admin.id, "admin removed: real user");
    process.env.ADMIN_EMAILS = `${admin.email},${otherAdmin.email}`;
    check((await resolveEffectiveUser(admin, cookie)).user.id === target.id, "admin restored: target again");
    await prisma.messageAuditEvent.deleteMany({ where: { actorUserId: target.id } });
    await prisma.user.delete({ where: { id: target.id } });
    check((await resolveEffectiveUser(admin, cookie)).user.id === admin.id, "target deleted: real user");

    console.log("All impersonation checks passed.");
  } finally {
    process.env.ADMIN_EMAILS = savedAdminEmails;
    await prisma.messageAuditEvent.deleteMany({ where: { actorUserId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
