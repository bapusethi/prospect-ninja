import type { InvitationUsage as Usage } from "@/modules/limits/invitations";
import styles from "./ApprovalUsage.module.css";

function Count({ used, limit }: { used: number; limit: number }) {
  return (
    <span className={`${styles.count} ${used >= limit ? styles.full : ""}`}>
      {used} / {limit}
    </span>
  );
}

/** Connection requests used today and this week (spec 010, PLN-8). */
export function InvitationUsage({ usage }: { usage: Usage }) {
  return (
    <p className={styles.usage}>
      Connection requests today: <Count {...usage.day} /> · last 7 days: <Count {...usage.week} />. Requests you
      send on LinkedIn yourself aren&apos;t counted here.
    </p>
  );
}
