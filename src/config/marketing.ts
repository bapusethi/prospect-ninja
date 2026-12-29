import { LEGAL_DOCS, type LegalDocId, hasUnconfirmedText } from "@/components/marketing/legalContent";

/**
 * Spec 011: the public website's settings and approval switches. This is the
 * only place they live. Set `approved: true` only once the named person has
 * confirmed that page; the change then goes out with the next deploy.
 */
export type MarketingSettings = {
  brand: string;
  home: { approved: boolean };
  pricing: {
    approved: boolean;
    /** Display only: Stripe's Starter price is what is charged, so the two must match. */
    monthlyPrice: number;
    /** ISO code. Pricing can't be published while this is null. */
    currency: string | null;
    /** Display only: must match FREE_PERIOD_DAYS, which sets the real free period. */
    pilotDays: number;
  };
  privacy: { approved: boolean };
  terms: { approved: boolean };
};

export const MARKETING: MarketingSettings = {
  brand: "Prospects37",
  home: { approved: false },
  // Proposed, not final: waiting for Aditya to confirm the amount, currency and pilot.
  pricing: { approved: false, monthlyPrice: 99, currency: null, pilotDays: 7 },
  // Waiting for Aditya's approval and a legal review.
  privacy: { approved: false },
  terms: { approved: false },
};

export type MarketingPage = "home" | "pricing" | LegalDocId;
export type PageStatus = "published" | "draft" | "hidden";

/** Outside Vercel, a production build counts as production, so drafts stay hidden by default. */
function isProduction(): boolean {
  const vercelEnv = process.env.VERCEL_ENV;
  return vercelEnv ? vercelEnv === "production" : process.env.NODE_ENV === "production";
}

/** WEB-2: drafts show only when asked for, and never in production. */
export function draftsVisible(): boolean {
  return process.env.MARKETING_SHOW_DRAFTS === "true" && !isProduction();
}

/** WEB-2: approval alone isn't enough while a page still has an unconfirmed fact. */
function isPublishable(page: MarketingPage, settings: MarketingSettings): boolean {
  if (!settings[page].approved) {
    return false;
  }
  if (page === "home") {
    return true;
  }
  if (page === "pricing") {
    return settings.pricing.currency !== null;
  }
  return !hasUnconfirmedText(LEGAL_DOCS[page]);
}

export function pageStatus(page: MarketingPage, settings: MarketingSettings = MARKETING): PageStatus {
  if (isPublishable(page, settings)) {
    return "published";
  }
  return draftsVisible() ? "draft" : "hidden";
}

/** "$99", or "AUD $99" once the currency is confirmed. */
export function priceLabel({ monthlyPrice, currency }: MarketingSettings["pricing"]): string {
  return `${currency ? `${currency} ` : ""}$${monthlyPrice}`;
}

/** The origin in APP_BASE_URL, or null when it is empty or not an https (or localhost) address. */
function appOrigin(): string | null {
  const value = process.env.APP_BASE_URL?.trim();
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value);
    const local = url.protocol === "http:" && url.hostname === "localhost";
    if (url.protocol === "https:" || local) {
      return url.origin;
    }
  } catch {
    // Reported below.
  }
  console.error("[marketing] APP_BASE_URL is not a valid https address; using this site's own login.");
  return null;
}

/** WEB-4: the login or sign-up page, on this site unless APP_BASE_URL names another. */
export function appUrl(path: "/login" | "/register"): string {
  return `${appOrigin() ?? ""}${path}`;
}
