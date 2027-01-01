import Link from "next/link";
import { Banner } from "@/components/Banner";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";
import { InboxCampaignFilter } from "@/components/InboxCampaignFilter";
import { ConnectionList, ThreadList } from "@/components/InboxLists";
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
  NEEDS_REPLY,
  NEEDS_REPLY_LABEL,
} from "@/modules/inbox/constants";
import {
  listInbox,
  type InboxTab,
} from "@/modules/inbox/service";
import styles from "./inbox.module.css";

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "numeric",
  day: "numeric",
  year: "numeric",
});

const TABS = [
  { key: "all", label: "All" },
  { key: NEEDS_REPLY, label: NEEDS_REPLY_LABEL },
  ...INBOX_STATUSES.map((status) => ({
    key: status,
    label: INBOX_STATUS_LABELS[status],
  })),
  { key: "connected", label: "Connected" },
] as const;

/** Inbox URL for a tab, keeping the campaign filter. */
function inboxHref(tab: InboxTab | "all", selected: string[]): string {
  const query = new URLSearchParams();
  if (tab !== "all") {
    query.set("status", tab);
  }
  for (const id of selected) {
    query.append("campaignId", id);
  }
  const search = query.toString();
  return search ? `/inbox?${search}` : "/inbox";
}

function parseTab(value: string | undefined): InboxTab | undefined {
  if (value === "connected" || value === NEEDS_REPLY) {
    return value;
  }
  return isInboxStatus(value) ? value : undefined;
}

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; campaignId?: string | string[] }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = parseTab(params.status);
  const activeTab = tab ?? "all";
  let result: Awaited<ReturnType<typeof listInbox>> | null = null;
  try {
    result = await listInbox(user.id, tab, [params.campaignId ?? []].flat());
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
            <InboxCampaignFilter campaigns={result.campaigns} selected={result.selected} />
          </div>
          <nav className={styles.tabs} aria-label="Inbox view">
            {TABS.map((item) => (
              <Link
                key={item.key}
                href={inboxHref(item.key, result.selected)}
                prefetch={false}
                className={`${styles.tab} ${item.key === activeTab ? styles.tabActive : ""}`}
                aria-current={item.key === activeTab ? "page" : undefined}
              >
                {item.label}
                <span className={styles.count}>{result.counts[item.key]}</span>
              </Link>
            ))}
          </nav>

          {result.selected.length > 0 &&
          (tab === "connected" ? result.connections : result.threads).length === 0 ? (
            <EmptyState
              icon={<IconInbox size={22} />}
              title={tab === "connected" ? "No connections match" : "No conversations match"}
              description="Nothing here for the selected campaigns."
              action={
                <Link href={inboxHref(activeTab, [])} className={styles.inlineLink}>
                  Clear campaign filter
                </Link>
              }
            />
          ) : tab === "connected" ? (
            <ConnectionList
              connections={result.connections.map((connection) => ({
                ...connection,
                sentLabel: connection.sentAt ? dateFormat.format(connection.sentAt) : null,
                connectedLabel: dateFormat.format(connection.connectedAt),
              }))}
            />
          ) : (
            <ThreadList
              threads={result.threads.map((thread) => ({
                ...thread,
                lastLabel: dateFormat.format(thread.lastAt),
              }))}
              tab={tab}
            />
          )}
        </>
      ) : null}
    </>
  );
}
