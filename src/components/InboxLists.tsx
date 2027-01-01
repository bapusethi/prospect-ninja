"use client";

/**
 * The inbox's long lists. They are client components on purpose: as server
 * components, Next.js 15.5 never finishes navigating to or refreshing a page
 * with a few dozen rows (the click does nothing), but plain row data is fine.
 * Dates arrive formatted, so the server's and browser's time zones can't differ.
 */
import Link from "next/link";
import styles from "@/app/(main)/(app)/(active)/inbox/inbox.module.css";
import { EmptyState } from "@/components/EmptyState";
import { IconInbox } from "@/components/icons";
import { InboxProfileLink } from "@/components/InboxProfileLink";
import { InboxReplyActions } from "@/components/InboxReplyActions";
import { InboxTags } from "@/components/InboxTags";
import { INBOX_STATUS_LABELS, NEEDS_REPLY, NO_CAMPAIGN_LABEL } from "@/modules/inbox/constants";
import type {
  InboxConnection,
  InboxTab,
  InboxThreadMessage,
  InboxThreadSummary,
} from "@/modules/inbox/service";

type ThreadRow = InboxThreadSummary & { lastLabel: string };
type ConnectionRow = InboxConnection & { sentLabel: string | null; connectedLabel: string };
type MessageRow = InboxThreadMessage & { atLabel: string };

export function ThreadList({
  threads,
  tab,
}: {
  threads: ThreadRow[];
  tab: Exclude<InboxTab, "connected"> | undefined;
}) {
  if (threads.length === 0 && tab === NEEDS_REPLY) {
    return (
      <EmptyState
        icon={<IconInbox size={22} />}
        title="Nobody is waiting for your reply"
        description="Campaign conversations show up here when the prospect needs an answer from you."
      />
    );
  }
  if (threads.length === 0) {
    return (
      <EmptyState
        icon={<IconInbox size={22} />}
        title={tab && tab !== NEEDS_REPLY ? `No conversations marked ${INBOX_STATUS_LABELS[tab]}` : "No conversations yet"}
        description={
          tab
            ? "Mark a conversation with this status and it shows up here."
            : "When someone messages your linked LinkedIn account, the conversation shows up here."
        }
      />
    );
  }
  return (
    <ul className={styles.threadList}>
      {threads.map((thread) => (
        <li key={thread.threadId}>
          {/* No prefetch: it would send one request per visible thread. */}
          <Link href={`/inbox/${thread.threadId}`} prefetch={false} className={styles.threadRow}>
            <span className={styles.avatar} aria-hidden>
              {thread.initials}
            </span>
            <span className={styles.threadBody}>
              <span className={styles.threadTop}>
                <span className={styles.threadName}>{thread.name}</span>
                <InboxTags
                  status={thread.status}
                  statusSource={thread.statusSource}
                  needsReply={thread.needsReply}
                />
                <time className={styles.threadTime} dateTime={thread.lastAt.toISOString()}>
                  {thread.lastLabel}
                </time>
              </span>
              <span className={`${styles.threadCampaign} ${thread.campaignId ? "" : styles.noCampaign}`}>
                {thread.campaignName ?? NO_CAMPAIGN_LABEL}
              </span>
              {thread.headline ? <span className={styles.threadHeadline}>{thread.headline}</span> : null}
              <span className={styles.threadPreview}>
                {thread.lastFromMe ? <span className={styles.threadYou}>You: </span> : null}
                {thread.lastText}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ConnectionList({ connections }: { connections: ConnectionRow[] }) {
  if (connections.length === 0) {
    return (
      <EmptyState
        icon={<IconInbox size={22} />}
        title="No accepted connections yet"
        description="When someone accepts your LinkedIn connection request, they show up here."
      />
    );
  }
  return (
    <div className={styles.list}>
      {connections.map((connection) => (
        <ConnectionCard key={connection.eventId} connection={connection} />
      ))}
    </div>
  );
}

function ConnectionCard({ connection }: { connection: ConnectionRow }) {
  const meta = [
    connection.campaignName ?? NO_CAMPAIGN_LABEL,
    connection.sentLabel ? `Sent ${connection.sentLabel}` : null,
    `Connected ${connection.connectedLabel}`,
  ].filter(Boolean);

  return (
    <article className={styles.card}>
      <div className={styles.head}>
        <div className={styles.person}>
          <span className={styles.avatar} aria-hidden>
            {connection.initials}
          </span>
          <div>
            <div className={styles.name}>{connection.name}</div>
            {connection.headline ? <div className={styles.headline}>{connection.headline}</div> : null}
          </div>
        </div>
        <InboxProfileLink name={connection.name} profileUrl={connection.profileUrl} />
      </div>

      <div className={styles.meta}>
        {meta.map((item, index) => (
          <span key={item}>
            {index > 0 ? "· " : ""}
            {item}
          </span>
        ))}
        <InboxTags status={connection.status} statusSource={connection.statusSource} />
      </div>

      {connection.threadId ? (
        <p className={styles.connected}>
          {connection.firstName} accepted your connection request and has messaged you.{" "}
          <Link href={`/inbox/${connection.threadId}`} className={styles.inlineLink}>
            View conversation
          </Link>
        </p>
      ) : (
        <p className={styles.connected}>
          {connection.firstName} accepted your connection request. Send a 1:1 message to start the conversation.
        </p>
      )}

      <InboxReplyActions
        key={connection.status ?? "none"}
        eventId={connection.eventId}
        kind="connection"
        firstName={connection.firstName}
        status={connection.status}
      />
    </article>
  );
}

/** One conversation, oldest message first. */
export function MessageList({
  name,
  firstName,
  messages,
}: {
  name: string;
  firstName: string;
  messages: MessageRow[];
}) {
  return (
    <ol className={styles.messages} aria-label={`Conversation with ${name}`}>
      {messages.map((message) =>
        message.direction === "connection" ? (
          <li key={message.id} className={styles.systemLine}>
            {firstName} accepted your connection request ·{" "}
            <time dateTime={message.at.toISOString()}>{message.atLabel}</time>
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
              {message.direction === "out" ? "You" : firstName} ·{" "}
              <time dateTime={message.at.toISOString()}>{message.atLabel}</time>
            </div>
          </li>
        ),
      )}
    </ol>
  );
}
