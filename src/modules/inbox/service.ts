import type { Prisma } from "@prisma/client";
import { NEEDS_REPLY, NO_CAMPAIGN, type InboxStatus } from "@/modules/inbox/constants";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import {
  assertUnipileConfigured,
  getUnipileConnection,
  markNeedsReconnect,
} from "@/modules/integrations/unipileAuth";
import { UnipileError, unipileClient } from "@/modules/integrations/unipileClient";
import { linkedinPublicIdentifier } from "@/modules/integrations/unipileProvider";

/**
 * Inbox = inbound LinkedIn messages and accepted connection requests, read
 * straight from recorded Unipile `message.new` / `relation.new` webhooks
 * (WebhookEvent) for the user's linked account.
 * Triage status (Interested / Not now / Meeting booked) lives in LeadReplyStatus,
 * one row per user + LinkedIn member, so all of a member's replies share it.
 * The AI's tags (spec 012) live in InboxThreadClassification and are written by
 * modules/inbox/classification.ts; the user's own status beats them.
 */

const MAX_EVENTS = 200;
/** LinkedIn's message length limit. */
export const MAX_REPLY_CHARS = 8000;

type MessageSender = {
  id?: unknown;
  display_name?: unknown;
  first_name?: unknown;
  last_name?: unknown;
  description?: unknown;
  profile_url?: unknown;
  public_picture_url?: unknown;
};

/** relation.new payload: a UserRelation, `user` is the new connection. */
type RelationPayload = {
  id?: unknown;
  created_at?: unknown;
  user?: MessageSender;
};

type MessagePayload = {
  id?: unknown;
  text?: unknown;
  chat_id?: unknown;
  timestamp?: unknown;
  is_sender?: unknown;
  is_event?: unknown;
  is_deleted?: unknown;
  attachments?: unknown;
  sender?: MessageSender;
};

/** Who an inbox thread or connection is with, enriched from a matching prospect. */
export type InboxPerson = {
  name: string;
  firstName: string;
  initials: string;
  headline: string | null;
  profileUrl: string | null;
  /** The matching prospect; name, campaign and sent time come from it. */
  prospectId: string | null;
  /** From the prospect, else filled in by the script (spec 009); null for no campaign. */
  campaignId: string | null;
  campaignName: string | null;
  sentAt: Date | null;
  /** The user's choice, else Interested when the AI said so (spec 012, CLS-4). */
  status: InboxStatus | null;
  /** Who set `status`; null without one. */
  statusSource: "user" | "ai" | null;
  /** The prospect is waiting for our answer (CLS-3). */
  needsReply: boolean;
  /** The AI's one-sentence reason for its tags, or null when it has none. */
  aiReason: string | null;
};

/** One conversation with a LinkedIn member: every message they sent and we sent, in one place. */
export type InboxThreadSummary = InboxPerson & {
  /** URL-safe encoding of the member's LinkedIn provider id; see threadIdFor. */
  threadId: string;
  /** Newest inbound event from this member; used for status and reply. */
  eventId: string;
  lastText: string;
  lastAt: Date;
  /** True when the newest message in the thread is one we sent. */
  lastFromMe: boolean;
  /** Messages they sent us. */
  inboundCount: number;
};

/** Someone who accepted our connection request. */
export type InboxConnection = InboxPerson & {
  /** relation.new event id; used for status and the first message. */
  eventId: string;
  connectedAt: Date;
  /** Set when this member has also messaged us. */
  threadId: string | null;
};

export type InboxThreadMessage = {
  id: string;
  /** in: they wrote. out: we wrote. connection: they accepted our request. */
  direction: "in" | "out" | "connection";
  text: string;
  at: Date;
  /** Set for our campaign message, which may have gone out as a connection note. */
  label: string | null;
};

export type InboxThread = InboxPerson & {
  threadId: string;
  /** Newest inbound event from this member; used for status and reply. */
  eventId: string;
  /** True when they only accepted our request and have not written yet. */
  connectionOnly: boolean;
  /** Their newest message's id (see messageKey); null when they have not written yet. */
  lastInboundId: string | null;
  /** True when the newest message in the thread is one we sent. */
  lastFromMe: boolean;
  messages: InboxThreadMessage[];
};

export type InboxTab = InboxStatus | typeof NEEDS_REPLY | "connected";
export type InboxCounts = Record<InboxTab | "all", number>;

/** Thread ids are the member's LinkedIn provider id, base64url-encoded for the URL. */
export function threadIdFor(memberId: string): string {
  return Buffer.from(memberId, "utf8").toString("base64url");
}

function memberIdFromThreadId(threadId: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(threadId)) {
    return null;
  }
  const memberId = Buffer.from(threadId, "base64url").toString("utf8");
  // Reject ids that don't round-trip (not produced by threadIdFor).
  return memberId && threadIdFor(memberId) === threadId ? memberId : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function payloadOf(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const payload = (raw as { payload?: unknown }).payload;
  return payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
}

function messageOf(raw: unknown): MessagePayload | null {
  return payloadOf(raw) as MessagePayload | null;
}

function relationOf(raw: unknown): RelationPayload | null {
  return payloadOf(raw) as RelationPayload | null;
}

/**
 * Inbound message.new (is_sender = false) or any relation.new.
 * Messages the linked account sent itself have is_sender = true.
 */
function inboundEventsWhere(accountId: string) {
  return {
    provider: "unipile",
    externalAccountId: accountId,
    ...verifiedFilter(),
    OR: [
      { event: "message.new", payload: { path: ["payload", "is_sender"], equals: false } },
      { event: "relation.new" },
    ],
  };
}

/** message.new events the linked account sent itself (the counterparty is only known by chat_id). */
function outboundEventsWhere(accountId: string, chatIds?: string[]) {
  return {
    provider: "unipile",
    externalAccountId: accountId,
    ...verifiedFilter(),
    event: "message.new",
    AND: [
      { payload: { path: ["payload", "is_sender"], equals: true } },
      ...(chatIds
        ? [{ OR: chatIds.map((chatId) => ({ payload: { path: ["payload", "chat_id"], equals: chatId } })) }]
        : []),
    ],
  };
}

function initialsOf(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  const letters = (parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "");
  return letters.toUpperCase() || "?";
}

/** Only accept events whose signature checked out, unless verification is off. */
function verifiedFilter() {
  return env.unipileWebhookVerify ? { verified: true } : {};
}

function emptyCounts(): InboxCounts {
  return { all: 0, interested: 0, not_now: 0, meeting_booked: 0, needs_reply: 0, connected: 0 };
}

type StoredEvent = { id: string; event: string | null; payload: unknown; receivedAt: Date };

/** A parsed webhook event, before it is matched to a person. */
type ParsedItem = {
  eventId: string;
  /** Unipile's message id, the same when a webhook is delivered twice; the event id if missing. */
  messageId: string;
  kind: "message" | "connection";
  direction: "in" | "out";
  /** The other member; null for outbound messages (only chatId is known). */
  memberId: string | null;
  member: MessageSender;
  chatId: string | null;
  text: string;
  at: Date;
};

/**
 * Parses webhook events newest first, dropping Unipile retry duplicates (same
 * message / relation delivered twice), system events and deleted messages.
 */
function parseEvents(events: StoredEvent[]): ParsedItem[] {
  const seen = new Set<string>();
  const items: ParsedItem[] = [];
  for (const event of events) {
    if (event.event === "relation.new") {
      const relation = relationOf(event.payload);
      const memberId = str(relation?.user?.id);
      const key = `relation:${memberId}`;
      if (!relation || !memberId || seen.has(key)) {
        continue;
      }
      seen.add(key);
      const createdAt = str(relation.created_at);
      items.push({
        eventId: event.id,
        messageId: event.id,
        kind: "connection",
        direction: "in",
        memberId,
        member: relation.user ?? {},
        chatId: null,
        text: "Accepted your connection request.",
        at: createdAt ? new Date(createdAt) : event.receivedAt,
      });
      continue;
    }

    const message = messageOf(event.payload);
    if (!message || message.is_event === true || message.is_deleted === true) {
      continue;
    }
    const outbound = message.is_sender === true;
    const senderId = str(message.sender?.id);
    if (!outbound && !senderId) {
      continue;
    }
    const messageId = str(message.id) ?? event.id;
    const key = `message:${messageId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const hasAttachments = Array.isArray(message.attachments) && message.attachments.length > 0;
    const timestamp = str(message.timestamp);
    items.push({
      eventId: event.id,
      messageId,
      kind: "message",
      direction: outbound ? "out" : "in",
      memberId: outbound ? null : senderId,
      member: outbound ? {} : (message.sender ?? {}),
      chatId: str(message.chat_id),
      text: str(message.text) ?? (hasAttachments ? "(Sent an attachment)" : "(No text)"),
      at: timestamp ? new Date(timestamp) : event.receivedAt,
    });
  }
  return items;
}

type MessageKey = Pick<ParsedItem, "messageId" | "at">;

/** Later, with ties broken by id so every reader picks the same newest message. */
function isNewer(a: MessageKey, b: MessageKey): boolean {
  const diff = a.at.getTime() - b.at.getTime();
  return diff > 0 || (diff === 0 && a.messageId > b.messageId);
}

/**
 * The sender details to use for each member: the first (newest) item's, with the
 * profile URL taken from an older item when the newest one has none.
 */
function collectMembers(
  items: ParsedItem[],
  members: Map<string, MessageSender> = new Map(),
): Map<string, MessageSender> {
  for (const { memberId, member } of items) {
    if (!memberId) {
      continue;
    }
    const known = members.get(memberId);
    if (!known) {
      members.set(memberId, member);
    } else if (!str(known.profile_url) && str(member.profile_url)) {
      members.set(memberId, { ...known, profile_url: member.profile_url });
    }
  }
  return members;
}

const prospectSelect = {
  id: true,
  linkedinProviderId: true,
  fullName: true,
  firstName: true,
  headline: true,
  jobTitle: true,
  companyName: true,
  linkedinUrl: true,
  discoveredAt: true,
  campaign: { select: { id: true, name: true } },
  messages: { select: { sentAt: true }, take: 1 },
} satisfies Prisma.ProspectSelect;

type MatchedProspect = Prisma.ProspectGetPayload<{ select: typeof prospectSelect }>;

/** Lowercased `/in/<identifier>` part of a LinkedIn profile URL. */
function profileKey(url: unknown): string | null {
  const value = str(url);
  return (value && linkedinPublicIdentifier(value)?.toLowerCase()) || null;
}

/** Most recently messaged first, then most recently discovered. */
function newestProspectFirst(a: MatchedProspect, b: MatchedProspect): number {
  const sent = (p: MatchedProspect) => p.messages[0]?.sentAt?.getTime() ?? 0;
  return sent(b) - sent(a) || b.discoveredAt.getTime() - a.discoveredAt.getTime();
}

/** The user's prospect behind each member: by provider id, else by profile URL (spec 009, ICT-1). */
async function matchProspects(
  userId: string,
  members: Map<string, MessageSender>,
): Promise<Map<string, MatchedProspect>> {
  const matched = new Map<string, MatchedProspect>();
  const byId = await prisma.prospect.findMany({
    where: { userId, linkedinProviderId: { in: [...members.keys()] } },
    select: prospectSelect,
  });
  for (const prospect of byId.sort(newestProspectFirst)) {
    if (prospect.linkedinProviderId && !matched.has(prospect.linkedinProviderId)) {
      matched.set(prospect.linkedinProviderId, prospect);
    }
  }

  const unmatched = new Map<string, string>();
  for (const [memberId, sender] of members) {
    const key = profileKey(sender.profile_url);
    if (key && !matched.has(memberId)) {
      unmatched.set(memberId, key);
    }
  }
  if (unmatched.size === 0) {
    return matched;
  }
  // Stored URLs vary in case, encoding and trailing parts, so compare identifiers here.
  const wanted = new Set(unmatched.values());
  const urls = await prisma.prospect.findMany({
    where: { userId, linkedinProviderId: null, isDemo: false },
    select: { id: true, linkedinUrl: true },
  });
  const ids = urls.filter((row) => wanted.has(profileKey(row.linkedinUrl) ?? "")).map((row) => row.id);
  if (ids.length === 0) {
    return matched;
  }
  const byUrl = new Map<string, MatchedProspect>();
  const candidates = await prisma.prospect.findMany({
    where: { userId, id: { in: ids } },
    select: prospectSelect,
  });
  for (const prospect of candidates.sort(newestProspectFirst)) {
    const key = profileKey(prospect.linkedinUrl)!;
    if (!byUrl.has(key)) {
      byUrl.set(key, prospect);
    }
  }
  for (const [memberId, key] of unmatched) {
    const prospect = byUrl.get(key);
    if (prospect) {
      matched.set(memberId, prospect);
    }
  }
  return matched;
}

/** Display details for each member, preferring our prospect record over the webhook payload. */
async function loadPeople(
  userId: string,
  members: Map<string, MessageSender>,
): Promise<Map<string, InboxPerson>> {
  const memberIds = [...members.keys()];
  if (memberIds.length === 0) {
    return new Map();
  }
  const [prospectByMember, statuses, tags, classifications] = await Promise.all([
    matchProspects(userId, members),
    prisma.leadReplyStatus.findMany({
      where: { userId, linkedinProviderId: { in: memberIds } },
      select: { linkedinProviderId: true, status: true },
    }),
    prisma.inboxThreadCampaign.findMany({
      where: { userId, linkedinProviderId: { in: memberIds }, campaign: { userId } },
      select: { linkedinProviderId: true, campaign: { select: { id: true, name: true } } },
    }),
    prisma.inboxThreadClassification.findMany({
      where: { userId, linkedinProviderId: { in: memberIds } },
      select: {
        linkedinProviderId: true,
        interested: true,
        needsReply: true,
        reason: true,
        interestDismissedAt: true,
      },
    }),
  ]);
  const statusByMember = new Map(statuses.map((s) => [s.linkedinProviderId, s.status]));
  const tagByMember = new Map(tags.map((t) => [t.linkedinProviderId, t.campaign]));
  const aiByMember = new Map(classifications.map((c) => [c.linkedinProviderId, c]));

  const people = new Map<string, InboxPerson>();
  for (const [memberId, sender] of members) {
    const prospect = prospectByMember.get(memberId);
    // A real match beats the campaign filled in by the script.
    const campaign = prospect?.campaign ?? tagByMember.get(memberId);
    // The AI's tags only count while the thread has a campaign (spec 012, CLS-1).
    const ai = campaign ? aiByMember.get(memberId) : undefined;
    const ownStatus = statusByMember.get(memberId) ?? null;
    const aiInterested = Boolean(ai?.interested && !ai.interestDismissedAt);
    const name =
      prospect?.fullName ||
      str(sender.display_name) ||
      [str(sender.first_name), str(sender.last_name)].filter(Boolean).join(" ") ||
      "LinkedIn member";
    const firstName = prospect?.firstName || str(sender.first_name) || name.split(" ")[0];
    const roleAtCompany =
      prospect?.jobTitle && prospect.companyName
        ? `${prospect.jobTitle} at ${prospect.companyName}`
        : null;
    people.set(memberId, {
      name,
      firstName,
      initials: initialsOf(name),
      headline: roleAtCompany ?? prospect?.headline ?? str(sender.description),
      profileUrl: prospect?.linkedinUrl ?? str(sender.profile_url),
      prospectId: prospect?.id ?? null,
      campaignId: campaign?.id ?? null,
      campaignName: campaign?.name ?? null,
      sentAt: prospect?.messages[0]?.sentAt ?? null,
      status: ownStatus ?? (aiInterested ? "interested" : null),
      statusSource: ownStatus ? "user" : aiInterested ? "ai" : null,
      needsReply: ai?.needsReply ?? false,
      aiReason: ai?.reason || null,
    });
  }
  return people;
}

/**
 * The inbox for the user's linked account: one thread per LinkedIn member who
 * has written to us (newest activity first), plus everyone who accepted our
 * connection request. `tab` narrows threads to a status or to those that need a
 * reply, or selects the connections list. `selected` (campaign ids and/or NO_CAMPAIGN)
 * narrows threads, connections and counts to any of those; ids the user doesn't
 * own are ignored, and an empty selection means everything. Counts cover every tab.
 */
export async function listInbox(
  userId: string,
  tab?: InboxTab,
  selected: string[] = [],
): Promise<{
  connected: boolean;
  /** Every campaign the user can filter by, newest first. */
  campaigns: { id: string; name: string }[];
  /** The campaign filter in effect; empty shows everything, with or without a campaign. */
  selected: string[];
  threads: InboxThreadSummary[];
  connections: InboxConnection[];
  counts: InboxCounts;
}> {
  const connection = await getUnipileConnection(userId);
  const accountId = connection?.externalAccountId;
  if (!accountId) {
    return {
      connected: false,
      campaigns: [],
      selected: [],
      threads: [],
      connections: [],
      counts: emptyCounts(),
    };
  }

  const select = { id: true, event: true, payload: true, receivedAt: true } as const;
  const [campaigns, inboundEvents, outboundEvents] = await Promise.all([
    prisma.campaign.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.webhookEvent.findMany({
      where: inboundEventsWhere(accountId),
      orderBy: { receivedAt: "desc" },
      take: MAX_EVENTS,
      select,
    }),
    prisma.webhookEvent.findMany({
      where: outboundEventsWhere(accountId),
      orderBy: { receivedAt: "desc" },
      take: MAX_EVENTS,
      select,
    }),
  ]);
  const wanted = new Set(selected);
  const filter = [NO_CAMPAIGN, ...campaigns.map((row) => row.id)].filter((id) => wanted.has(id));
  const filterSet = new Set(filter);
  const inFilter = (person: InboxPerson) =>
    filterSet.size === 0 || filterSet.has(person.campaignId ?? NO_CAMPAIGN);
  const inbound = parseEvents(inboundEvents);
  const outbound = parseEvents(outboundEvents);

  // Group inbound messages by member; remember which chats belong to whom.
  type Group = { latest: ParsedItem; count: number; chatIds: Set<string> };
  const groups = new Map<string, Group>();
  const relations = new Map<string, ParsedItem>();
  for (const item of inbound) {
    const memberId = item.memberId!;
    if (item.kind === "connection") {
      relations.set(memberId, item);
      continue;
    }
    const group = groups.get(memberId);
    if (!group) {
      groups.set(memberId, { latest: item, count: 1, chatIds: new Set(item.chatId ? [item.chatId] : []) });
      continue;
    }
    group.count += 1;
    if (item.at > group.latest.at) {
      group.latest = item;
    }
    if (item.chatId) {
      group.chatIds.add(item.chatId);
    }
  }

  // Newest message we sent in each chat, so the preview shows our last word too.
  const latestOutboundByChat = new Map<string, ParsedItem>();
  for (const item of outbound) {
    const current = item.chatId ? latestOutboundByChat.get(item.chatId) : undefined;
    if (item.chatId && (!current || item.at > current.at)) {
      latestOutboundByChat.set(item.chatId, item);
    }
  }

  const people = await loadPeople(userId, collectMembers(inbound));

  const threads: InboxThreadSummary[] = [];
  for (const [memberId, group] of groups) {
    const person = people.get(memberId)!;
    if (!inFilter(person)) {
      continue;
    }
    let last: ParsedItem = group.latest;
    for (const chatId of group.chatIds) {
      const sent = latestOutboundByChat.get(chatId);
      if (sent && sent.at > last.at) {
        last = sent;
      }
    }
    threads.push({
      ...person,
      threadId: threadIdFor(memberId),
      eventId: group.latest.eventId,
      lastText: last.text,
      lastAt: last.at,
      lastFromMe: last.direction === "out",
      // Our reply ends the wait, even before the background job has recorded it.
      needsReply: person.needsReply && last.direction !== "out",
      inboundCount: group.count,
    });
  }
  threads.sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());

  const connections: InboxConnection[] = [...relations]
    .filter(([memberId]) => inFilter(people.get(memberId)!))
    .map(([memberId, item]) => ({
      ...people.get(memberId)!,
      eventId: item.eventId,
      connectedAt: item.at,
      threadId: groups.has(memberId) ? threadIdFor(memberId) : null,
    }));
  connections.sort((a, b) => b.connectedAt.getTime() - a.connectedAt.getTime());

  const counts = emptyCounts();
  counts.connected = connections.length;
  for (const thread of threads) {
    counts.all += 1;
    if (thread.status) {
      counts[thread.status] += 1;
    }
    if (thread.needsReply) {
      counts.needs_reply += 1;
    }
  }

  return {
    connected: true,
    campaigns,
    selected: filter,
    threads:
      !tab || tab === "connected"
        ? threads
        : threads.filter((thread) => (tab === NEEDS_REPLY ? thread.needsReply : thread.status === tab)),
    connections,
    counts,
  };
}

/**
 * The whole conversation with one LinkedIn member, oldest first: their messages,
 * ours in the same chats, our campaign message, and when they accepted our
 * connection request. Null when the thread id is invalid or the member has never
 * reached the user's linked account (so foreign ids read as not found).
 */
export async function getInboxThread(userId: string, threadId: string): Promise<InboxThread | null> {
  const memberId = memberIdFromThreadId(threadId);
  if (!memberId) {
    return null;
  }
  const connection = await getUnipileConnection(userId);
  const accountId = connection?.externalAccountId;
  if (!accountId) {
    return null;
  }

  const select = { id: true, event: true, payload: true, receivedAt: true } as const;
  const inboundEvents = await prisma.webhookEvent.findMany({
    where: {
      ...inboundEventsWhere(accountId),
      AND: [
        {
          OR: [
            { payload: { path: ["payload", "sender", "id"], equals: memberId } },
            { payload: { path: ["payload", "user", "id"], equals: memberId } },
          ],
        },
      ],
    },
    orderBy: { receivedAt: "desc" },
    take: MAX_EVENTS,
    select,
  });
  // The JSON filters narrow the query; parsing re-checks the member exactly.
  const inbound = parseEvents(inboundEvents).filter((item) => item.memberId === memberId);
  if (inbound.length === 0) {
    return null;
  }

  const chatIds = [...new Set(inbound.map((item) => item.chatId).filter((id): id is string => !!id))];
  const outbound = chatIds.length
    ? parseEvents(
        await prisma.webhookEvent.findMany({
          where: outboundEventsWhere(accountId, chatIds),
          orderBy: { receivedAt: "desc" },
          take: MAX_EVENTS,
          select,
        }),
      )
    : [];

  const newest = inbound.reduce((a, b) => (b.at > a.at ? b : a));
  const latestMessage = inbound.find((item) => item.kind === "message");
  const people = await loadPeople(userId, collectMembers([latestMessage ?? newest, ...inbound]));
  const person = people.get(memberId)!;

  const messages: InboxThreadMessage[] = [...inbound, ...outbound].map((item) => ({
    id: item.eventId,
    direction: item.kind === "connection" ? "connection" : item.direction,
    text: item.text,
    at: item.at,
    label: null,
  }));

  // Our campaign message, unless it also came back as an outbound chat message.
  const campaignMessage = person.prospectId
    ? await prisma.outreachMessage.findFirst({
        where: { prospectId: person.prospectId, prospect: { userId }, sentAt: { not: null } },
        select: { id: true, body: true, sentAt: true },
      })
    : null;
  if (
    campaignMessage?.sentAt &&
    !outbound.some((item) => item.text.trim() === campaignMessage.body.trim())
  ) {
    messages.push({
      id: `campaign:${campaignMessage.id}`,
      direction: "out",
      text: campaignMessage.body,
      at: campaignMessage.sentAt,
      label: person.campaignName ? `Campaign message · ${person.campaignName}` : "Campaign message",
    });
  }
  messages.sort((a, b) => a.at.getTime() - b.at.getTime());

  const lastInbound = inbound
    .filter((item) => item.kind === "message")
    .reduce<ParsedItem | null>((best, item) => (!best || isNewer(item, best) ? item : best), null);
  const lastFromMe = messages.some(
    (message) => message.direction === "out" && (!lastInbound || message.at > lastInbound.at),
  );

  return {
    ...person,
    lastInboundId: lastInbound?.messageId ?? null,
    lastFromMe,
    needsReply: person.needsReply && !lastFromMe,
    threadId,
    eventId: (latestMessage ?? newest).eventId,
    connectionOnly: !latestMessage,
    messages,
  };
}

export type FilledThread = { threadId: string; name: string; lastAt: Date };

/** Events read per query by readAllThreads. */
const READ_BATCH = 500;

/**
 * Everyone who has written to the account, across all stored messages, with
 * their newest message. People who only accepted a connection request have no
 * thread, so they are left out.
 */
async function readAllThreads(accountId: string) {
  const members = new Map<string, MessageSender>();
  const last = new Map<string, MessageKey>();
  let cursor: string | undefined;
  for (;;) {
    const events: StoredEvent[] = await prisma.webhookEvent.findMany({
      where: { ...inboundEventsWhere(accountId), event: "message.new" },
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      take: READ_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, event: true, payload: true, receivedAt: true },
    });
    const items = parseEvents(events);
    collectMembers(items, members);
    for (const { memberId, messageId, at } of items) {
      const known = last.get(memberId!);
      if (!known || isNewer({ messageId, at }, known)) {
        last.set(memberId!, { messageId, at });
      }
    }
    if (events.length < READ_BATCH) {
      return { members, last };
    }
    cursor = events[events.length - 1].id;
  }
}

export type CampaignThread = FilledThread & { memberId: string; campaignId: string; lastInboundId: string };

/** Every thread of the account that has a campaign, across all stored messages, newest first (spec 012). */
export async function listCampaignThreads(userId: string, accountId: string) {
  const { members, last } = await readAllThreads(accountId);
  const people = await loadPeople(userId, members);
  const threads: CampaignThread[] = [];
  for (const [memberId, person] of people) {
    if (person.campaignId) {
      const { messageId, at } = last.get(memberId)!;
      threads.push({
        memberId,
        campaignId: person.campaignId,
        threadId: threadIdFor(memberId),
        name: person.name,
        lastAt: at,
        lastInboundId: messageId,
      });
    }
  }
  threads.sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
  return { threads, threadIds: new Set([...members.keys()].map(threadIdFor)) };
}

/** The members who have written to the account in this chat. */
export async function membersOfChat(accountId: string, chatId: string): Promise<string[]> {
  const events = await prisma.webhookEvent.findMany({
    where: {
      ...inboundEventsWhere(accountId),
      event: "message.new",
      AND: [{ payload: { path: ["payload", "chat_id"], equals: chatId } }],
    },
    orderBy: { receivedAt: "desc" },
    take: MAX_EVENTS,
    select: { id: true, event: true, payload: true, receivedAt: true },
  });
  return [...new Set(parseEvents(events).map((item) => item.memberId!))];
}

/**
 * Gives every thread that has no campaign (spec 009, ICT-1) the campaign chosen
 * by the operator, across all stored messages. Threads with a campaign are left
 * alone. Writes only with `apply`; returns the threads it tagged or would tag.
 * Used by scripts/tag-inbox-campaign.ts.
 */
export async function fillMissingCampaigns(
  userId: string,
  campaignId: string,
  { threadIds = [], apply = false }: { threadIds?: string[]; apply?: boolean } = {},
): Promise<{ campaignName: string; threads: FilledThread[] }> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
    select: { name: true },
  });
  if (!campaign) {
    throw new Error("Campaign not found for this user.");
  }
  const accountId = (await getUnipileConnection(userId))?.externalAccountId;
  if (!accountId) {
    throw new Error("This user has no linked LinkedIn account.");
  }

  const { members, last } = await readAllThreads(accountId);

  const wanted = new Set(threadIds);
  const known = new Set([...members.keys()].map(threadIdFor));
  const missing = [...wanted].filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw new Error(`Not a thread in this user's inbox: ${missing.join(", ")}`);
  }

  const people = await loadPeople(userId, members);
  const targets = [...people].filter(
    ([memberId, person]) =>
      person.campaignId === null && (wanted.size === 0 || wanted.has(threadIdFor(memberId))),
  );
  if (apply && targets.length > 0) {
    await prisma.inboxThreadCampaign.createMany({
      data: targets.map(([linkedinProviderId]) => ({ userId, linkedinProviderId, campaignId })),
      skipDuplicates: true,
    });
  }
  return {
    campaignName: campaign.name,
    threads: targets
      .map(([memberId, person]) => ({
        threadId: threadIdFor(memberId),
        name: person.name,
        lastAt: last.get(memberId)!.at,
      }))
      .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime()),
  };
}

/**
 * Loads an inbound message or accepted-connection event that belongs to the
 * user's linked account, and returns the LinkedIn member it is about.
 * Scoping by account means one user can never act on another user's messages.
 */
async function findOwnInboundMessage(userId: string, eventId: string) {
  const connection = await getUnipileConnection(userId);
  const accountId = connection?.externalAccountId;
  if (!accountId) {
    throw new Error("Link your LinkedIn account first.");
  }
  const event = await prisma.webhookEvent.findFirst({
    where: { id: eventId, ...inboundEventsWhere(accountId) },
    select: { event: true, payload: true },
  });
  const senderId =
    event?.event === "relation.new"
      ? str(relationOf(event?.payload)?.user?.id)
      : str(messageOf(event?.payload)?.sender?.id);
  if (!event || !senderId) {
    throw new Error("Message not found.");
  }
  return { accountId, senderId };
}

/**
 * Sets (or clears, with null) the status for the member who sent this message.
 * Clearing also turns off the AI's Interested for good (spec 012, CLS-4).
 */
export async function setInboxStatus(userId: string, eventId: string, status: InboxStatus | null) {
  const { senderId } = await findOwnInboundMessage(userId, eventId);
  const key = { userId_linkedinProviderId: { userId, linkedinProviderId: senderId } };
  if (status === null) {
    const interestDismissedAt = new Date();
    await prisma.$transaction([
      prisma.leadReplyStatus.deleteMany({ where: { userId, linkedinProviderId: senderId } }),
      prisma.inboxThreadClassification.upsert({
        where: key,
        create: { userId, linkedinProviderId: senderId, interestDismissedAt },
        update: { interestDismissedAt },
      }),
    ]);
    return null;
  }
  await prisma.leadReplyStatus.upsert({
    where: key,
    create: { userId, linkedinProviderId: senderId, status },
    update: { status },
  });
  return status;
}

/**
 * Sends `text` to the member behind an inbox item (a reply's author, or a new
 * connection) as a 1:1 LinkedIn message.
 */
export async function sendInboxReply(userId: string, eventId: string, rawText: string) {
  const text = rawText.trim();
  if (!text) {
    throw new Error("Write a reply first.");
  }
  if (Array.from(text).length > MAX_REPLY_CHARS) {
    throw new Error(`Replies must be ${MAX_REPLY_CHARS} characters or fewer.`);
  }

  assertUnipileConfigured();
  const { accountId, senderId } = await findOwnInboundMessage(userId, eventId);

  try {
    // startChat reuses the existing 1:1 chat with this member.
    await unipileClient.startChat(accountId, senderId, text);
  } catch (error) {
    if (error instanceof UnipileError && error.needsReconnect) {
      await markNeedsReconnect(userId, error.message);
      throw new Error("Your LinkedIn session expired. Reconnect LinkedIn and try again.");
    }
    throw new Error(
      error instanceof Error ? `Could not send the reply: ${error.message}` : "Could not send the reply.",
    );
  }
}
