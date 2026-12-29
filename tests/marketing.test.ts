/** Spec 011: nothing unconfirmed on the public website is shown by accident. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIENCE, callToAction, EXAMPLE, LEAD, QUESTIONS, STEPS } from "@/components/marketing/homeCopy";
import { hasUnconfirmedText, LEGAL_DOCS } from "@/components/marketing/legalContent";
import { marketingMetadata } from "@/components/marketing/metadata";
import { appUrl, MARKETING, type MarketingPage, type MarketingSettings, pageStatus, priceLabel } from "@/config/marketing";

const PAGES: MarketingPage[] = ["home", "pricing", "privacy", "terms"];

const allApproved: MarketingSettings = {
  ...MARKETING,
  home: { approved: true },
  pricing: { ...MARKETING.pricing, approved: true, currency: null },
  privacy: { approved: true },
  terms: { approved: true },
};

beforeEach(() => {
  vi.stubEnv("MARKETING_SHOW_DRAFTS", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("APP_BASE_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("WEB-2 approval switches", () => {
  const unapproved: MarketingSettings = {
    ...allApproved,
    home: { approved: false },
    pricing: { ...allApproved.pricing, approved: false, currency: "AUD" },
    privacy: { approved: false },
    terms: { approved: false },
  };

  it("hides every unapproved page", () => {
    expect(PAGES.map((page) => pageStatus(page, unapproved))).toEqual(Array(4).fill("hidden"));
  });

  it("shows drafts outside production, with noindex", () => {
    vi.stubEnv("MARKETING_SHOW_DRAFTS", "true");
    expect(PAGES.map((page) => pageStatus(page, unapproved))).toEqual(Array(4).fill("draft"));
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NODE_ENV", "production");
    expect(pageStatus("pricing", unapproved)).toBe("draft");
  });

  it.each([
    ["Vercel production", "production", "production"],
    ["Vercel production, whatever NODE_ENV says", "production", "development"],
    ["a production build outside Vercel", "", "production"],
  ])("ignores the drafts setting in %s", (_name, vercelEnv, nodeEnv) => {
    vi.stubEnv("MARKETING_SHOW_DRAFTS", "true");
    vi.stubEnv("VERCEL_ENV", vercelEnv);
    vi.stubEnv("NODE_ENV", nodeEnv);
    expect(PAGES.map((page) => pageStatus(page, unapproved))).toEqual(Array(4).fill("hidden"));
  });
});

describe("WEB-3 and WEB-5 approval isn't enough while a fact is missing", () => {
  it("publishes pricing only with a currency", () => {
    expect(pageStatus("home", allApproved)).toBe("published");
    expect(pageStatus("pricing", allApproved)).toBe("hidden");
    const pricing = { ...allApproved.pricing, currency: "AUD" };
    expect(pageStatus("pricing", { ...allApproved, pricing })).toBe("published");
    expect(priceLabel(pricing)).toBe("AUD $99");
  });

  it.each(["privacy", "terms"] as const)("keeps %s hidden while it has a marker", (id) => {
    const expected = hasUnconfirmedText(LEGAL_DOCS[id]) ? "hidden" : "published";
    expect(pageStatus(id, allApproved)).toBe(expected);
  });

  it("finds a marker anywhere in a document", () => {
    const doc = { title: "T", intro: "I", updated: "1 January 2027", sections: [{ heading: "H", items: ["ok"] }] };
    expect(hasUnconfirmedText(doc)).toBe(false);
    expect(hasUnconfirmedText({ ...doc, sections: [{ heading: "H", items: ["[TO CONFIRM: x]"] }] })).toBe(true);
  });
});

describe("WEB-1 home page", () => {
  it("names no price or pilot while pricing is hidden", () => {
    const copy = JSON.stringify([LEAD, EXAMPLE, STEPS, AUDIENCE, QUESTIONS, callToAction(false)]);
    expect(copy).not.toMatch(/\$\d|pilot|free|trial|a month/i);
    expect(callToAction(true)).toMatch(/pilot/);
  });
});

describe("page metadata", () => {
  it("is empty for a hidden page and noindex for a draft", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    if (pageStatus("terms") === "hidden") {
      expect(marketingMetadata("terms", "Terms", "d")).toEqual({});
    }
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("MARKETING_SHOW_DRAFTS", "true");
    if (pageStatus("terms") === "draft") {
      expect(marketingMetadata("terms", "Terms", "d").robots).toEqual({ index: false, follow: false });
    }
  });
});

describe("WEB-4 login and sign-up links", () => {
  it("uses this site when APP_BASE_URL is empty", () => {
    expect([appUrl("/login"), appUrl("/register")]).toEqual(["/login", "/register"]);
  });

  it("uses the origin of a valid APP_BASE_URL", () => {
    vi.stubEnv("APP_BASE_URL", "https://app.example.com/ignored/");
    expect(appUrl("/login")).toBe("https://app.example.com/login");
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
    expect(appUrl("/login")).toBe("http://localhost:3000/login");
  });

  it.each(["app.example.com", "http://app.example.com", "javascript:alert(1)"])("ignores %s", (value) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("APP_BASE_URL", value);
    expect(appUrl("/login")).toBe("/login");
    expect(log).toHaveBeenCalledOnce();
  });
});
