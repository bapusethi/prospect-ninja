import type { CampaignInput } from "@/modules/campaigns/schema";

/** Database tests are skipped, not failed, when DATABASE_URL isn't set. */
export const hasDatabase = process.env.VITEST_NO_DATABASE !== "1";

let counter = 0;

/** A unique email for a test user. */
export function testEmail(label: string) {
  counter += 1;
  return `vitest-${label}-${Date.now()}-${counter}@example.com`;
}

export function campaignInput(name: string, overrides: Partial<CampaignInput["icp"]> = {}): CampaignInput {
  return {
    name,
    description: "Campaign created by a Vitest test.",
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
      tone: "professional",
      ...overrides,
    },
  };
}

/** Creates users and deletes them (and everything they own) after the file. */
export async function createUser(label: string, data: { email?: string; billing?: object } = {}) {
  const { prisma } = await import("@/lib/db");
  const user = await prisma.user.create({
    data: {
      email: data.email ?? testEmail(label),
      name: `Test ${label}`,
      passwordHash: "test-hash",
      ...(data.billing ? { billing: { create: data.billing } } : {}),
    },
    select: { id: true, email: true, name: true },
  });
  createdUserIds.push(user.id);
  return user;
}

export const createdUserIds: string[] = [];

export async function deleteCreatedUsers() {
  if (createdUserIds.length === 0) {
    return;
  }
  const { prisma } = await import("@/lib/db");
  await prisma.messageAuditEvent.deleteMany({ where: { actorUserId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  createdUserIds.length = 0;
  await prisma.$disconnect();
}
