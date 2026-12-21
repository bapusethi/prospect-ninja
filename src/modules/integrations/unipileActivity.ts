import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  getUnipileConnection,
  markNeedsReconnect,
  UNIPILE_STATUS,
} from "@/modules/integrations/unipileAuth";
import {
  isUnipileConfigured,
  UnipileError,
  unipileClient,
  type UnipilePost,
} from "@/modules/integrations/unipileClient";
import { linkedinPublicIdentifier } from "@/modules/integrations/unipileProvider";

export type RecentPost = {
  /** ISO date (YYYY-MM-DD). */
  date: string;
  text: string;
  /** Shared someone else's post rather than writing it. */
  isRepost: boolean;
  url?: string;
};

export type RecentPostsResult = {
  posts: RecentPost[];
  /** True when Unipile (LinkedIn) was called, false when served from cache or skipped. */
  fetchedLive: boolean;
};

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const FETCH_LIMIT = 10;
const MAX_POSTS = 5;
const MAX_POST_CHARS = 500;

type ProspectForActivity = {
  id: string;
  isDemo: boolean;
  linkedinUrl: string;
  linkedinProviderId: string | null;
  recentPosts: Prisma.JsonValue | null;
  recentPostsFetchedAt: Date | null;
};

// Split by code point so emoji are never cut in half (see ai/output.ts).
function truncate(value: string): string {
  const chars = Array.from(value);
  if (chars.length <= MAX_POST_CHARS) {
    return value;
  }
  return `${chars.slice(0, MAX_POST_CHARS - 1).join("").trimEnd()}…`;
}

function toRecentPosts(items: UnipilePost[], now: number): RecentPost[] {
  const posts: Array<RecentPost & { time: number }> = [];
  for (const item of items) {
    // A plain repost has no text of its own; use the shared post's text.
    const text = item.text?.trim() || item.quoted_post?.text?.trim() || "";
    const time = item.created_at ? Date.parse(item.created_at) : NaN;
    if (!text || !Number.isFinite(time) || now - time > MAX_AGE_MS) {
      continue;
    }
    posts.push({
      date: new Date(time).toISOString().slice(0, 10),
      text: truncate(text),
      isRepost: Boolean(item.is_repost),
      url: item.share_url,
      time,
    });
  }
  return posts
    .sort((a, b) => b.time - a.time)
    .slice(0, MAX_POSTS)
    .map((post) => ({
      date: post.date,
      text: post.text,
      isRepost: post.isRepost,
      url: post.url,
    }));
}

/**
 * The member's posts from the last 90 days, newest first (at most 5). Throws
 * when Unipile fails, so callers can tell "no posts" from "could not check".
 */
export async function fetchRecentPosts(
  accountId: string,
  providerId: string,
  now = Date.now(),
): Promise<RecentPost[]> {
  const items = await unipileClient.getUserPosts(accountId, providerId, FETCH_LIMIT);
  return toRecentPosts(items, now);
}

/** Posts cached on a prospect, without calling LinkedIn. */
export function cachedPosts(value: Prisma.JsonValue | null): RecentPost[] {
  return Array.isArray(value) ? (value as unknown as RecentPost[]) : [];
}

/**
 * The prospect's recent LinkedIn posts, read through the user's linked Unipile
 * account and cached on the prospect for 7 days. Never throws: drafting goes
 * ahead without activity when LinkedIn isn't linked or the fetch fails.
 *
 * `anyCacheAge`: use cached posts however old they are; LinkedIn is called
 * only when the prospect's posts were never fetched (used when regenerating).
 */
export async function getRecentPostsForProspect(
  userId: string,
  prospect: ProspectForActivity,
  options: { anyCacheAge?: boolean } = {},
): Promise<RecentPostsResult> {
  const skipped = { posts: [], fetchedLive: false };
  if (prospect.isDemo || !isUnipileConfigured()) {
    return skipped;
  }

  const now = Date.now();
  if (
    prospect.recentPostsFetchedAt &&
    (options.anyCacheAge || now - prospect.recentPostsFetchedAt.getTime() < CACHE_TTL_MS)
  ) {
    return { posts: cachedPosts(prospect.recentPosts), fetchedLive: false };
  }

  const connection = await getUnipileConnection(userId);
  const accountId = connection?.externalAccountId;
  if (connection?.status !== UNIPILE_STATUS.connected || !accountId) {
    return skipped;
  }

  try {
    let providerId = prospect.linkedinProviderId;
    if (!providerId) {
      const identifier = linkedinPublicIdentifier(prospect.linkedinUrl);
      if (!identifier) {
        return skipped;
      }
      const profile = await unipileClient.getProfile(accountId, identifier);
      providerId = profile.id ?? null;
      if (!providerId) {
        return { posts: [], fetchedLive: true };
      }
    }

    const posts = await fetchRecentPosts(accountId, providerId, now);

    // Cache an empty list too, so a prospect who doesn't post isn't re-fetched.
    await prisma.prospect.update({
      where: { id: prospect.id },
      data: {
        linkedinProviderId: providerId,
        recentPosts: posts as unknown as Prisma.InputJsonValue,
        recentPostsFetchedAt: new Date(now),
      },
    });
    return { posts, fetchedLive: true };
  } catch (error) {
    console.error(
      "[unipile activity] could not fetch posts:",
      error instanceof Error ? error.message : error,
    );
    if (error instanceof UnipileError && error.needsReconnect) {
      await markNeedsReconnect(userId, error.message).catch(() => {});
    }
    return { posts: [], fetchedLive: true };
  }
}
