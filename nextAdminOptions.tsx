import type { ModelName, ModelOptions, NextAdminOptions } from "@premieroctet/next-admin";
import { Prisma } from "@prisma/client";
import { PLANS, PLAN_IDS } from "@/config/plans";
import { BulkFreePeriodDialog } from "@/components/admin/BulkFreePeriodDialog";
import { UNIPILE_PROVIDER } from "@/modules/integrations/unipileAuth";
import { bestOfLabel, latestBestOf } from "@/modules/ai/bestOf";
import {
  activeBillingUserWhere,
  freePeriodOpenWhere,
  noFreePeriodEndWhere,
  getBillingState,
  onHoldUserWhere,
  paidUserWhere,
  unpaidUserWhere,
} from "@/modules/billing/state";
import { chosenPlan, chosenPlanWhere, planStartsAt, type PlanRow } from "@/modules/billing/plans";

function toDate(value: unknown): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(value as string | Date);
  return Number.isNaN(date.getTime()) ? null : date;
}

type BillingCell = {
  freePeriodEndsAt?: unknown;
  subscriptionStatus?: string | null;
  pastDueSince?: unknown;
} | null;

/** The billing columns a User row needs (from its UserBilling row). */
const billingDependsOn = ["billing.freePeriodEndsAt", "billing.subscriptionStatus", "billing.pastDueSince"] as const;

/** The plan columns a User row needs (spec 010, PLN-10). */
const planDependsOn = [
  "billing.plan",
  "billing.planOverride",
  "billing.previousPlan",
  "billing.planChangedAt",
] as const;

/** "Growth", "Growth (admin)" or "Growth (from 00:00 UTC)". */
function planLabel(row: { billing?: unknown } | undefined): string {
  const billing = (row?.billing ?? null) as (Omit<PlanRow, "planChangedAt"> & { planChangedAt?: unknown }) | null;
  const plan = billing && { ...billing, planChangedAt: toDate(billing.planChangedAt) };
  const notes = [
    plan?.planOverride ? "admin" : "",
    planStartsAt(plan, new Date()) ? "from 00:00 UTC" : "",
  ].filter(Boolean);
  return PLANS[chosenPlan(plan)].name + (notes.length > 0 ? ` (${notes.join(", ")})` : "");
}

function rowBilling(row: { email?: unknown; billing?: unknown } | undefined) {
  const billing = (row?.billing ?? null) as BillingCell;
  return {
    email: String(row?.email ?? ""),
    freePeriodEndsAt: toDate(billing?.freePeriodEndsAt),
    subscriptionStatus: billing?.subscriptionStatus ?? null,
    pastDueSince: toDate(billing?.pastDueSince),
  };
}

/** Linked = an account still exists at Unipile, so it is still billed (PAY-7). */
const linkedInLinked = {
  connections: { some: { provider: UNIPILE_PROVIDER, externalAccountId: { not: null } } },
} satisfies Prisma.UserWhereInput;

/** Spec 006, PAY-8: filter the user list by billing state; computed per request. */
async function billingFilters() {
  const now = new Date();
  const onHold = onHoldUserWhere(now);
  return [
    { name: "Free", group: "billing", value: { AND: [unpaidUserWhere(now), freePeriodOpenWhere(now)] } },
    { name: "Paid", group: "billing", value: paidUserWhere(now) },
    { name: "On hold", group: "billing", value: onHold },
    { name: "On hold + LinkedIn linked", group: "billing", value: { AND: [onHold, linkedInLinked] } },
    { name: "Not on hold", group: "billing", value: activeBillingUserWhere(now) ?? {} },
    { name: "No end date (not billed)", group: "billing", value: noFreePeriodEndWhere },
    ...PLAN_IDS.map((plan) => ({ name: `Plan: ${PLANS[plan].name}`, group: "plan", value: chosenPlanWhere(plan) })),
    { name: "LinkedIn linked", group: "linkedin", value: linkedInLinked },
    // Spec 011, FLA-1.
    { name: "LinkedIn: Premium", group: "linkedinType", value: { linkedinPremium: true } },
    { name: "LinkedIn: Non-premium", group: "linkedinType", value: { linkedinPremium: false } },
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
    edit: {
      fields: {
        // Changed in the LinkedIn panel; a second control here could save an old value over it.
        linkedinPremium: { disabled: true, helperText: "Change it in the LinkedIn type panel." },
      },
    },
    list: {
      display: [
        "email",
        "name",
        "createdAt",
        {
          key: "billingState",
          label: "Billing state",
          dependsOn: ["email", ...billingDependsOn],
          formatter: ({ row }) => (row ? getBillingState(rowBilling(row), new Date()) : ""),
        },
        {
          key: "plan",
          label: "Plan",
          dependsOn: [...planDependsOn],
          formatter: ({ row }) => planLabel(row),
        },
        {
          key: "freePeriodEnds",
          label: "Free period ends",
          dependsOn: [...billingDependsOn],
          formatter: ({ row }) => {
            const end = rowBilling(row).freePeriodEndsAt;
            return end ? end.toISOString().replace("T", " ").slice(0, 16) + " UTC" : "No end date";
          },
        },
        {
          key: "linkedInLinked",
          label: "LinkedIn linked",
          dependsOn: ["connections.provider", "connections.externalAccountId"],
          formatter: ({ row }) => {
            const connections = (row?.connections ?? []) as Array<{ provider?: string; externalAccountId?: string | null }>;
            return connections.some((c) => c.provider === UNIPILE_PROVIDER && c.externalAccountId) ? "Yes" : "No";
          },
        },
        {
          key: "linkedinType",
          label: "LinkedIn type",
          dependsOn: ["linkedinPremium"],
          formatter: ({ row }) => (row?.linkedinPremium === false ? "Non-premium" : "Premium"),
        },
      ],
      filters: [billingFilters],
    },
    // Spec 006, PAY-8: the same end date for many users, e.g. to start
    // billing for existing users (PAY-2).
    actions: [
      {
        type: "dialog",
        id: "set-free-period-end",
        title: "Set free period end…",
        icon: "CalendarDaysIcon",
        component: <BulkFreePeriodDialog />,
      },
    ],
  },
  BillingEvent: {
    title: "Billing events",
    permissions: [],
    list: { display: ["userId", "type", "actorUserId", "oldEndsAt", "newEndsAt", "note", "createdAt"] },
  },
  // Read-only: change billing from the Billing panel on /admin/user/{id}
  // (logged as BillingEvents) or through Stripe.
  UserBilling: {
    title: "User billing",
    permissions: [],
    list: {
      display: [
        "user",
        "plan",
        "planOverride",
        "freePeriodEndsAt",
        "subscriptionStatus",
        "cancelAtPeriodEnd",
        "currentPeriodEnd",
        "pastDueSince",
        "stripeCustomerId",
        "updatedAt",
      ],
    },
  },
  // Spec 008, BO3-6: the winning draft's judge score, from the latest
  // `generated` audit event. All candidates are on the message's detail page.
  OutreachMessage: {
    list: {
      display: [
        "prospect",
        "campaign",
        "status",
        {
          key: "judgeScore",
          label: "Judge score",
          dependsOn: ["auditEvents.action", "auditEvents.metadata", "auditEvents.createdAt"],
          formatter: ({ row }) =>
            bestOfLabel(latestBestOf((row as { auditEvents?: Parameters<typeof latestBestOf>[0] })?.auditEvents)),
        },
        "body",
        "aiModel",
        "createdAt",
      ],
    },
  },
  // Spec 012: written by the tagging job only.
  InboxThreadClassification: {
    title: "Inbox AI tags",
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
