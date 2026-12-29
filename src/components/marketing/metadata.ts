import type { Metadata } from "next";
import { MARKETING, pageStatus, type MarketingPage } from "@/config/marketing";

/** Page metadata: none for a hidden page, `noindex` for a draft (WEB-2). */
export function marketingMetadata(page: MarketingPage, title: string, description: string): Metadata {
  const status = pageStatus(page);
  if (status === "hidden") {
    return {};
  }
  return {
    title: page === "home" ? `${MARKETING.brand}: ${title}` : `${title} | ${MARKETING.brand}`,
    description,
    ...(status === "draft" ? { robots: { index: false, follow: false } } : {}),
  };
}
