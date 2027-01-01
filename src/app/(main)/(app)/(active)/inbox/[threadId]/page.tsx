import Link from "next/link";
import { notFound } from "next/navigation";
import { Banner } from "@/components/Banner";
import { MessageList } from "@/components/InboxLists";
import { InboxProfileLink } from "@/components/InboxProfileLink";
import { InboxReplyActions } from "@/components/InboxReplyActions";
import { InboxTags } from "@/components/InboxTags";
import {
  DATABASE_UNREACHABLE_MESSAGE,
  isPrismaUnavailable,
} from "@/lib/db-errors";
import { requireUser } from "@/lib/session";
import { NO_CAMPAIGN_LABEL } from "@/modules/inbox/constants";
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
          <InboxTags status={thread.status} statusSource={thread.statusSource} needsReply={thread.needsReply} />
        </div>

        {thread.aiReason && (thread.statusSource === "ai" || thread.needsReply) ? (
          <p className={styles.aiReason}>AI: {thread.aiReason}</p>
        ) : null}

        <MessageList
          name={thread.name}
          firstName={thread.firstName}
          messages={thread.messages.map((message) => ({
            ...message,
            atLabel: timeFormat.format(message.at),
          }))}
        />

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
