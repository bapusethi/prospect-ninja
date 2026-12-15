import type { ModelName, ModelOptions, NextAdminOptions } from "@premieroctet/next-admin";
import { Prisma } from "@prisma/client";
import { UNIPILE_PROVIDER } from "@/modules/integrations/unipileAuth";
import {
  activeBillingUserWhere,
  getBillingState,
  paidUserWhere,
  unpaidUserWhere,
} from "@/modules/billing/state";

function toDate(value: unknown): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(value as string | Date);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Linked = an account still exists at Unipile, so it is still billed (PAY-7). */
const linkedInLinked = {
  connections: { some: { provider: UNIPILE_PROVIDER, externalAccountId: { not: null } } },
} satisfies Prisma.UserWhereInput;

/** Spec 006, PAY-8: filter the user list by billing state; computed per request. */
async function billingFilters() {
  const now = new Date();
  const onHold: Prisma.UserWhereInput = {
    AND: [unpaidUserWhere(now), { freePeriodEndsAt: { lte: now } }],
  };
  const active = (await activeBillingUserWhere(now)) ?? {};
  return [
    { name: "Free", group: "billing", value: { AND: [unpaidUserWhere(now), { freePeriodEndsAt: { gt: now } }] } },
    { name: "Paid", group: "billing", value: paidUserWhere(now) },
    { name: "On hold", group: "billing", value: onHold },
    { name: "On hold + LinkedIn linked", group: "billing", value: { AND: [onHold, linkedInLinked] } },
    { name: "Not on hold", group: "billing", value: active },
    { name: "LinkedIn linked", group: "linkedin", value: linkedInLinked },
  ];
}

/**
 * Per-model overrides. next-admin lists only the models in `options.model`
 * once it has any entry, so every model is listed below with these merged in.
 */
const overrides: ModelOptions<ModelName> = {
  // Spec 006, PAY-8: billing columns and filters. Change billing from the
  // Billing panel on the user page, so every change is logged.
  User: {
    list: {
      display: [
        "email",
        "name",
        "createdAt",
        {
          key: "billingState",
          label: "Billing state",
          dependsOn: ["email", "freePeriodEndsAt", "subscriptionStatus", "pastDueSince"],
          formatter: ({ row }) =>
            row
              ? getBillingState(
                  {
                    email: String(row.email ?? ""),
                    freePeriodEndsAt: toDate(row.freePeriodEndsAt),
                    subscriptionStatus: (row.subscriptionStatus as string | null) ?? null,
                    pastDueSince: toDate(row.pastDueSince),
                  },
                  new Date(),
                )
              : "",
        },
        "freePeriodEndsAt",
        {
          key: "linkedInLinked",
          label: "LinkedIn linked",
          dependsOn: ["connections.provider", "connections.externalAccountId"],
          formatter: ({ row }) => {
            const connections = (row?.connections ?? []) as Array<{ provider?: string; externalAccountId?: string | null }>;
            return connections.some((c) => c.provider === UNIPILE_PROVIDER && c.externalAccountId) ? "Yes" : "No";
          },
        },
      ],
      filters: [billingFilters],
    },
    edit: {
      fields: {
        freePeriodEndsAt: { disabled: true, helperText: "Change it from the Billing panel, so it is logged." },
        stripeCustomerId: { disabled: true },
        stripeSubscriptionId: { disabled: true },
        subscriptionStatus: { disabled: true },
        cancelAtPeriodEnd: { disabled: true },
        currentPeriodEnd: { disabled: true },
        pastDueSince: { disabled: true },
      },
    },
  },
  BillingEvent: {
    title: "Billing events",
    permissions: [],
    list: { display: ["userId", "type", "actorUserId", "oldEndsAt", "newEndsAt", "note", "createdAt"] },
  },
  BillingSettings: {
    title: "Billing settings",
    permissions: [],
  },
  // Spec 004, PRM-1: prompt versions are immutable, and activation goes
  // through /admin/prompts. Both tables are read-only here.
  SystemPromptVersion: {
    title: "Prompt versions",
    permissions: [],
    list: { display: ["key", "version", "note", "createdAt"] },
  },
  ActiveSystemPrompt: {
    title: "Active prompts",
    permissions: [],
  },
};

const options: NextAdminOptions = {
  title: "My awesome admin",

  model: Object.fromEntries(
    Object.values(Prisma.ModelName).map((name) => [name, overrides[name as ModelName] ?? {}]),
  ) as ModelOptions<ModelName>,

  pages: {
    "/prompts": { title: "Prompt playground", icon: "SparklesIcon" },
  },
};

export default options;
