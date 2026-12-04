import { Banner } from "@/components/Banner";
import { formatTimeUntil } from "@/lib/dates";
import type { ApprovalUsage as Usage } from "@/modules/limits/approvals";
import styles from "./ApprovalUsage.module.css";

/** Today's approval count and, at the limit, why Approve is disabled (spec 001, DAL-7). */
export function ApprovalUsage({ usage }: { usage: Usage }) {
  const full = usage.remaining === 0;
  const until = formatTimeUntil(usage.resetsAt);
  return (
    <>
      {full ? (
        <Banner tone="warn">
          You&apos;ve approved {usage.limit} of {usage.limit} messages today, the
          daily limit. Approving is paused until 00:00 UTC (in {until}). You can
          still edit, regenerate and skip drafts, and retry messages that are
          already approved.
        </Banner>
      ) : null}
      <p className={styles.usage}>
        Approvals today:{" "}
        <span className={`${styles.count} ${full ? styles.full : ""}`}>
          {usage.used} / {usage.limit}
        </span>{" "}
        · resets 00:00 UTC (in {until})
      </p>
    </>
  );
}
