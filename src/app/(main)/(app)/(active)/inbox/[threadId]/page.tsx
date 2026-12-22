import Link from "next/link";
import { notFound } from "next/navigation";
import { Banner } from "@/components/Banner";
import { InboxProfileLink } from "@/components/InboxProfileLink";
import { InboxReplyActions } from "@/components/InboxReplyActions";
import {
  DATABASE_UNREACHABLE_MESSAGE,
  isPrismaUnavailable,
} from "@/lib/db-errors";
import { requireUser } from "@/lib/session";
import { INBOX_STATUS_LABELS, NO_CAMPAIGN_LABEL } from "@/modules/inbox/constants";
import { getInboxThread, type InboxThread } from "@/modules/inbox/service";
import styles from "../inbox.module.css";

const timeFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export default async function InboxThreadPage({
  params,
}: {
  params: Promise<{ threadId: string }>;
}) {
  const user = await requireUser();
  const { threadId } = await params;
  let thread: InboxThread | null = null;
  try {
    thread = await getInboxThread(user.id, threadId);
  } catch (error) {
    if (!isPrismaUnavailable(error)) {
      throw error;
    }
    return <Banner tone="error">{DATABASE_UNREACHABLE_MESSAGE}</Banner>;
  }
  if (!thread) {
    notFound();
  }

  return (
    <>
      <Link href={thread.connectionOnly ? "/inbox?status=connected" : "/inbox"} className={styles.backLink}>
        ← Back to inbox
      </Link>

      <article className={styles.card}>
        <div className={styles.head}>
          <div className={styles.person}>
            <span className={styles.avatar} aria-hidden>
              {thread.initials}
            </span>
            <div>
              <h1 className={styles.name}>{thread.name}</h1>
              {thread.headline ? <div className={styles.headline}>{thread.headline}</div> : null}
            </div>
          </div>
          <InboxProfileLink name={thread.name} profileUrl={thread.profileUrl} />
        </div>

        <div className={styles.meta}>
          <span className={thread.campaignId ? undefined : styles.noCampaign}>
            {thread.campaignName ?? NO_CAMPAIGN_LABEL}
          </span>
          {thread.status ? (
            <span className={`${styles.pill} ${styles[`pill_${thread.status}`]}`}>
              {INBOX_STATUS_LABELS[thread.status]}
            </span>
          ) : null}
        </div>

        <ol className={styles.messages} aria-label={`Conversation with ${thread.name}`}>
          {thread.messages.map((message) =>
            message.direction === "connection" ? (
              <li key={message.id} className={styles.systemLine}>
                {thread.firstName} accepted your connection request ·{" "}
                <time dateTime={message.at.toISOString()}>{timeFormat.format(message.at)}</time>
              </li>
            ) : (
              <li
                key={message.id}
                className={`${styles.bubbleRow} ${message.direction === "out" ? styles.bubbleRowOut : ""}`}
              >
                <div className={`${styles.bubble} ${message.direction === "out" ? styles.bubbleOut : ""}`}>
                  {message.label ? <div className={styles.bubbleLabel}>{message.label}</div> : null}
                  <p className={styles.bubbleText}>{message.text}</p>
                </div>
                <div className={styles.bubbleMeta}>
                  {message.direction === "out" ? "You" : thread.firstName} ·{" "}
                  <time dateTime={message.at.toISOString()}>{timeFormat.format(message.at)}</time>
                </div>
              </li>
            ),
          )}
        </ol>

        <InboxReplyActions
          key={thread.status ?? "none"}
          eventId={thread.eventId}
          kind={thread.connectionOnly ? "connection" : "message"}
          firstName={thread.firstName}
          status={thread.status}
          refreshOnSend
        />
      </article>
    </>
  );
}
