import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MarketingShell } from "@/components/marketing/MarketingShell";
import { marketingMetadata } from "@/components/marketing/metadata";
import styles from "@/components/marketing/marketing.module.css";
import { PricingCard } from "@/components/marketing/PricingCard";
import { pageStatus } from "@/config/marketing";

// What is shown depends on environment variables: read them per request, not at build time.
export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  return marketingMetadata("pricing", "Pricing", "What Prospects37 costs and what's included.");
}

/** Spec 011, WEB-3. */
export default function PricingPage() {
  const status = pageStatus("pricing");
  if (status === "hidden") {
    notFound();
  }
  return (
    <MarketingShell status={status}>
      <div className={`${styles.wrap} ${styles.page}`}>
        <div className={styles.centred}>
          <h1 className={styles.pageTitle}>Pricing</h1>
          <p className={styles.text}>One plan with everything you need to run LinkedIn outreach yourself.</p>
        </div>
        <div className={styles.body}>
          <PricingCard />
        </div>
      </div>
    </MarketingShell>
  );
}
