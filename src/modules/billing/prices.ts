import { PLANS, isPlanId, type PlanId, type PlanLimits } from "@/config/plans";
import { offeredPlans, planPriceId } from "./config";
import { BillingApiError, stripeRequest } from "./stripeClient";

/**
 * Spec 010: each plan's price and product, read from Stripe. Only the price IDs
 * are configured (STRIPE_PRICE_ID, STRIPE_PRICE_ID_GROWTH).
 */

const CACHE_MS = 10 * 60 * 1000;
/** Pages wait for this, so give up quickly and show the plans without prices. */
const TIMEOUT_MS = 4000;

type StripePrice = {
  id: string;
  product: string | { id: string };
  unit_amount: number | null;
  currency: string;
  recurring?: { interval: string; interval_count?: number } | null;
};

/** The price on a subscription item: enough to tell which plan it is. */
export type SubscriptionPrice = Pick<StripePrice, "id"> & Partial<Pick<StripePrice, "product">>;

export type PlanPrice = { amount: number; currency: string; interval: string; label: string };
export type PlanOption = { id: PlanId; limits: PlanLimits; price: PlanPrice | null };

const cache = new Map<string, { price: StripePrice; expires: number }>();

/** For tests. */
export function clearPriceCache() {
  cache.clear();
}

async function readPrice(priceId: string): Promise<StripePrice> {
  const cached = cache.get(priceId);
  if (cached && cached.expires > Date.now()) {
    return cached.price;
  }
  const price = await stripeRequest<StripePrice>(
    "GET",
    `/prices/${encodeURIComponent(priceId)}`,
    {},
    { timeoutMs: TIMEOUT_MS },
  );
  cache.set(priceId, { price, expires: Date.now() + CACHE_MS });
  return price;
}

function productId(product: StripePrice["product"] | undefined): string | undefined {
  return typeof product === "string" ? product : product?.id;
}

/** "AUD $99/month". Whole amounts have no cents. */
export function priceLabel(price: Pick<StripePrice, "currency" | "recurring"> & { unit_amount: number }): string {
  const currency = price.currency.toUpperCase();
  const format = { style: "currency", currency, currencyDisplay: "narrowSymbol" } as const;
  const digits = new Intl.NumberFormat("en-AU", format).resolvedOptions().maximumFractionDigits ?? 2;
  const amount = price.unit_amount / 10 ** digits;
  const text = new Intl.NumberFormat("en-AU", {
    ...format,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : digits,
  }).format(amount);
  const { interval = "month", interval_count: count = 1 } = price.recurring ?? {};
  return `${currency} ${text}/${count > 1 ? `${count} ${interval}s` : interval}`;
}

/** The plans on sale, for the plan form. A price Stripe can't give is null (PLN-5). */
export function getPlanOptions(): Promise<PlanOption[]> {
  return Promise.all(
    offeredPlans().map(async (id) => {
      let price: PlanPrice | null = null;
      try {
        const found = await readPrice(planPriceId(id)!);
        if (found.unit_amount !== null) {
          price = {
            amount: found.unit_amount,
            currency: found.currency,
            interval: found.recurring?.interval ?? "month",
            label: priceLabel({ ...found, unit_amount: found.unit_amount }),
          };
        }
      } catch (error) {
        console.error(`[billing] could not read the ${id} price:`, error instanceof Error ? error.message : error);
      }
      return { id, limits: PLANS[id], price };
    }),
  );
}

/** A plan from a request body. 400 unless it is a plan on sale. */
export function parseOfferedPlan(value: unknown): PlanId {
  if (!isPlanId(value)) {
    throw new BillingApiError("Choose a plan.", 400, "invalid_plan");
  }
  if (!planPriceId(value)) {
    throw new BillingApiError("That plan isn't available.", 400, "invalid_plan");
  }
  return value;
}

/**
 * PLN-3: the plan a subscription's price belongs to. Matched by product, so
 * subscribers on an older price of the same product keep their plan. Null (and
 * logged) for an unknown product. Throws when Stripe can't be read, so the
 * webhook fails and Stripe sends it again.
 */
export async function planForSubscriptionPrice(
  subscriptionId: string,
  price: SubscriptionPrice | undefined,
): Promise<PlanId | null> {
  const plans = offeredPlans();
  const exact = plans.find((plan) => price && planPriceId(plan) === price.id);
  if (exact) {
    return exact;
  }
  const product = productId(price?.product);
  if (product) {
    const products = await Promise.all(
      plans.map(async (plan) => productId((await readPrice(planPriceId(plan)!)).product)),
    );
    const index = products.indexOf(product);
    if (index >= 0) {
      return plans[index];
    }
  }
  console.error(`[billing] subscription ${subscriptionId} is for an unknown product (${product ?? "none"}): plan unchanged`);
  return null;
}
