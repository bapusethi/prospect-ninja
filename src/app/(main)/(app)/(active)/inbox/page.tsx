import Link from "next/link";
import { Banner } from "@/components/Banner";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { InboxCampaignFilter } from "@/components/InboxCampaignFilter";
import { InboxProfileLink } from "@/components/InboxProfileLink";
import { InboxReplyActions } from "@/components/InboxReplyActions";
import { PageHeader } from "@/components/PageHeader";
import { IconInbox } from "@/components/icons";
import {
  DATABASE_UNREACHABLE_MESSAGE,
  isPrismaUnavailable,
} from "@/lib/db-errors";
import { requireUser } from "@/lib/session";
import {
  INBOX_STATUS_LABELS,
  INBOX_STATUSES,
  isInboxStatus,
  NO_CAMPAIGN_LABEL,
} from "@/modules/inbox/constants";
import {
  listInbox,
  type InboxConnection,
  type InboxTab,
  type InboxThreadSummary,
} from "@/modules/inbox/service";
import styles from "./inbox.module.css";

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "numeric",
  day: "numeric",
  year: "numeric",
});

const TABS = [
  { key: "all", label: "All" },
  ...INBOX_STATUSES.map((status) => ({
    key: status,
    label: INBOX_STATUS_LABELS[status],
  })),
  { key: "connected", label: "Connected" },
] as const;

/** Inbox URL for a tab, keeping the campaign filter. */
function inboxHref(tab: InboxTab | "all", campaign: string | null): string {
  const query = new URLSearchParams();
  if (tab !== "all") {
    query.set("status", tab);
  }
  if (campaign) {
    query.set("campaignId", campaign);
  }
  const search = query.toString();
  return search ? `/inbox?${search}` : "/inbox";
}

function parseTab(value: string | undefined): InboxTab | undefined {
  if (value === "connected") {
    return value;
  }
  return isInboxStatus(value) ? value : undefined;
}

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; campaignId?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = parseTab(params.status);
  const activeTab = tab ?? "all";
  let result: Awaited<ReturnType<typeof listInbox>> | null = null;
  try {
    result = await listInbox(user.id, tab, params.campaignId);
  } catch (error) {
    if (!isPrismaUnavailable(error)) {
      throw error;
    }
  }

  return (
    <>
      <PageHeader
        kicker="Every reply, one place"
        title="Inbox"
        description="Conversations and accepted connections from LinkedIn, ready for your next move."
      />

      {!result ? <Banner tone="error">{DATABASE_UNREACHABLE_MESSAGE}</Banner> : null}

      {result && !result.connected ? (
        <EmptyState
          icon={<IconInbox size={22} />}
          title="Link LinkedIn to see replies"
          description="Replies arrive here once your LinkedIn account is linked through Unipile."
          action={
            <Link href="/connect-linkedin">
              <Button type="button">Connect LinkedIn</Button>
            </Link>
          }
        />
      ) : null}

      {result?.connected ? (
        <>
          <div className={styles.filterBar}>
            <InboxCampaignFilter campaigns={result.campaigns} value={result.campaign ?? ""} />
          </div>
          <nav className={styles.tabs} aria-label="Inbox view">
            {TABS.map((item) => (
              <Link
                key={item.key}
                href={inboxHref(item.key, result.campaign)}
                className={`${styles.tab} ${item.key === activeTab ? styles.tabActive : ""}`}
                aria-current={item.key === activeTab ? "page" : undefined}
              >
                {item.label}
                <span className={styles.count}>{result.counts[item.key]}</span>
              </Link>
            ))}
          </nav>

          {result.campaign &&
          (tab === "connected" ? result.connections : result.threads).length === 0 ? (
            <EmptyState
              icon={<IconInbox size={22} />}
              title={tab === "connected" ? "No connections match" : "No conversations match"}
              description="Nothing here for the selected campaign."
              action={
                <Link href={inboxHref(activeTab, null)} className={styles.inlineLink}>
                  Clear campaign filter
                </Link>
              }
            />
          ) : tab === "connected" ? (
            <ConnectionList connections={result.connections} />
          ) : (
            <ThreadList threads={result.threads} tab={tab} />
          )}
        </>
      ) : null}
    </>
  );
}

function ThreadList({
  threads,
  tab,
}: {
  threads: InboxThreadSummary[];
  tab: Exclude<InboxTab, "connected"> | undefined;
}) {
  if (threads.length === 0) {
    return (
      <EmptyState
        icon={<IconInbox size={22} />}
        title={tab ? `No conversations marked ${INBOX_STATUS_LABELS[tab]}` : "No conversations yet"}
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
          <Link href={`/inbox/${thread.threadId}`} className={styles.threadRow}>
            <span className={styles.avatar} aria-hidden>
              {thread.initials}
            </span>
            <span className={styles.threadBody}>
              <span className={styles.threadTop}>
                <span className={styles.threadName}>{thread.name}</span>
                {thread.status ? (
                  <span className={`${styles.pill} ${styles[`pill_${thread.status}`]}`}>
                    {INBOX_STATUS_LABELS[thread.status]}
                  </span>
                ) : null}
                <time className={styles.threadTime} dateTime={thread.lastAt.toISOString()}>
                  {dateFormat.format(thread.lastAt)}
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

function ConnectionList({ connections }: { connections: InboxConnection[] }) {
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

function ConnectionCard({ connection }: { connection: InboxConnection }) {
  const meta = [
    connection.campaignName ?? NO_CAMPAIGN_LABEL,
    connection.sentAt ? `Sent ${dateFormat.format(connection.sentAt)}` : null,
    `Connected ${dateFormat.format(connection.connectedAt)}`,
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
        {connection.status ? (
          <span className={`${styles.pill} ${styles[`pill_${connection.status}`]}`}>
            {INBOX_STATUS_LABELS[connection.status]}
          </span>
        ) : null}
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
