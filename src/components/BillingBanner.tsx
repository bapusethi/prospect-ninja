import Link from "next/link";
import { billingBanner } from "@/modules/billing/banner";
import type { BillingInfo } from "@/modules/billing/state";
import styles from "./BillingBanner.module.css";

function formatDay(iso: string): string {
  return new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso));
}

/**
 * Spec 006, PAY-5: free-period countdown, or the failed-payment warning.
 * Nothing for paid (without a failed payment), exempt or on-hold users.
 */
export function BillingBanner({ billing }: { billing: BillingInfo | null }) {
  const banner = billingBanner(billing);
  if (!banner) {
    return null;
  }
  if (banner.kind === "free") {
    const days = `${banner.daysLeft} ${banner.daysLeft === 1 ? "day" : "days"} left`;
    return (
      <div className={`${styles.banner} ${styles[banner.tone]}`} role="status">
        <span>
          Free period: <strong>{days}</strong>
        </span>
        <span aria-hidden>·</span>
        <Link className={styles.link} href="/billing">
          Choose a plan
        </Link>
      </div>
    );
  }
  return (
    <div className={`${styles.banner} ${styles.warn}`} role="alert">
      <span>
        We couldn&apos;t charge your card. Update it by <strong>{formatDay(banner.graceEndsAt)}</strong> to keep your
        account active.
      </span>
      <Link className={styles.link} href="/billing">
        Update card
      </Link>
    </div>
  );
}
