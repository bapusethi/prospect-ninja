import styles from "@/app/(main)/(app)/(active)/inbox/inbox.module.css";
import { INBOX_STATUS_LABELS, NEEDS_REPLY_LABEL, type InboxStatus } from "@/modules/inbox/constants";

/** A person's status pill, marked when the AI set it, and Needs your reply (spec 012, CLS-5). */
export function InboxTags({
  status,
  statusSource,
  needsReply = false,
}: {
  status: InboxStatus | null;
  statusSource: "user" | "ai" | null;
  needsReply?: boolean;
}) {
  return (
    <>
      {status ? (
        <span className={`${styles.pill} ${styles[`pill_${status}`]}`}>
          {INBOX_STATUS_LABELS[status]}
          {statusSource === "ai" ? " · AI" : null}
        </span>
      ) : null}
      {needsReply ? <span className={`${styles.pill} ${styles.pill_needs_reply}`}>{NEEDS_REPLY_LABEL}</span> : null}
    </>
  );
}
