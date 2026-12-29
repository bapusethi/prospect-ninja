import { z } from "zod";
import { linkedinAccountLimits } from "@/config/linkedinAccounts";
import { prisma } from "@/lib/db";

/** Spec 011, FLA-1: whether a user has a paid LinkedIn account. Only an admin changes it. */

export async function isLinkedinPremium(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { linkedinPremium: true } });
  return user?.linkedinPremium ?? true;
}

/** What LinkedIn allows the user's account (FLA-2). */
export async function getLinkedinLimits(userId: string) {
  const premium = await isLinkedinPremium(userId);
  return { premium, ...linkedinAccountLimits(premium) };
}

const linkedinTypeSchema = z.object({
  premium: z.boolean({ error: "premium must be true or false." }),
});

/** Sets the type; callers check that an admin asks. Null when there is no such user. */
export async function setLinkedinPremium(userId: string, input: unknown) {
  const { premium } = linkedinTypeSchema.parse(input);
  const { count } = await prisma.user.updateMany({ where: { id: userId }, data: { linkedinPremium: premium } });
  return count > 0 ? { premium } : null;
}
