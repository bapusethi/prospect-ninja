import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { PLAN_IDS, type PlanId } from "@/config/plans";
import { DAY_MS, freePeriodDays, newUsersGetFreePeriod, signUpPlans } from "@/modules/billing/config";
import { ensureDefaultConnection } from "@/modules/integrations/service";

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().email().transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(72),
  /** The plan to try free (spec 010, PLN-4). */
  plan: z.enum(PLAN_IDS as [PlanId, ...PlanId[]], { message: "Choose a plan from the list." }).optional(),
});

export async function registerUser(input: unknown) {
  const data = registerSchema.parse(input);
  // Ignored when sign-ups don't choose a plan: otherwise anyone could give
  // themselves Growth limits without ever being billed.
  const plans = signUpPlans();
  const plan = plans.length > 0 ? data.plan : undefined;
  if (plan && !plans.includes(plan)) {
    throw new Error("That plan isn't available.");
  }
  const existing = await prisma.user.findUnique({
    where: { email: data.email },
  });
  if (existing) {
    throw new Error("An account with this email already exists.");
  }
  const passwordHash = await bcrypt.hash(data.password, 12);
  const user = await prisma.user.create({
    data: {
      name: data.name,
      email: data.email,
      passwordHash,
      // Spec 006, PAY-1: with BILLING_ENFORCED=true, 7 days free from sign-up.
      // Otherwise no end date: not billed until an admin sets one (PAY-2).
      ...(newUsersGetFreePeriod()
        ? { billing: { create: { freePeriodEndsAt: new Date(Date.now() + freePeriodDays() * DAY_MS), plan } } }
        : {}),
    },
  });
  await ensureDefaultConnection(user.id);
  return { id: user.id, email: user.email, name: user.name };
}
