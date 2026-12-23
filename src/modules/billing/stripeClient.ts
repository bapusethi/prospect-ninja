import { stripeConfig } from "./config";

/** The Stripe REST client (specs 006 and 010). Server-only: it holds the secret key (INV-8). */

const STRIPE_API = "https://api.stripe.com/v1";

export class BillingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "BillingApiError";
  }
}

export class StripeRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "StripeRequestError";
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Swapped out by scripts/test-billing.ts so no request reaches Stripe. */
export const stripeTransport: { fetch: FetchLike } = {
  fetch: (url, init) => fetch(url, init),
};

export type StripeParams = Record<string, string | number | boolean | undefined>;

export async function stripeRequest<T>(
  method: "GET" | "POST",
  path: string,
  params: StripeParams = {},
  options: { timeoutMs?: number } = {},
): Promise<T> {
  const { secretKey } = stripeConfig();
  if (!secretKey) {
    throw new StripeRequestError("STRIPE_SECRET_KEY is not set.", 500);
  }
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      body.set(key, String(value));
    }
  }
  const response = await stripeTransport.fetch(`${STRIPE_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: method === "POST" ? body.toString() : undefined,
    ...(options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!response.ok) {
    throw new StripeRequestError(data.error?.message ?? `Stripe returned ${response.status}.`, response.status);
  }
  return data as T;
}
