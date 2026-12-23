import { env } from "@/lib/env";

/**
 * Minimal client for the Unipile API v2.
 * Docs: https://developer.unipile.com/v2.0
 *
 * Every call goes to https://api.unipile.com/v2 with the `X-API-KEY` header.
 * Account-scoped calls put the user's linked account id (acc_...) in the path.
 */

const BASE_URL = "https://api.unipile.com/v2";
const TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;
/** Longest wait between retries, even when Unipile's Retry-After asks for more. */
const MAX_RETRY_WAIT_MS = 10_000;

/**
 * How long a 429 asks us to wait: the Retry-After header (seconds), or the
 * error title ("We only allow 100 requests. Retry in 4 hours.").
 */
export function retryAfterMs(header: string | null, body: string): number | undefined {
  const seconds = Number.parseInt(header ?? "", 10);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const match = body.match(/retry in (\d+)\s*(second|minute|hour|day)s?/i);
  if (!match) {
    return undefined;
  }
  const unit = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[
    match[2].toLowerCase() as "second" | "minute" | "hour" | "day"
  ];
  return Number(match[1]) * unit;
}

/** LinkedIn Classic's primary inbox; the only inbox allowed to start chats. */
const LINKEDIN_INBOX = "CLASSIC_PRIMARY";

export class UnipileError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
    /** For a 429: how long Unipile asked us to wait, when it said. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "UnipileError";
  }

  /** LinkedIn's request limit for this account is used up for now. */
  get isRateLimited(): boolean {
    return this.status === 429;
  }

  /** LinkedIn (403) or Unipile's own limiter (429) refuses more of this for now; nothing was done. */
  get isLimitReached(): boolean {
    return this.isRateLimited || (this.status === 403 && /usage_limit_reached/i.test(this.body ?? ""));
  }

  /** A clear "no": the request was not carried out. After a timeout or a 5xx it may have been. */
  get isRefused(): boolean {
    return this.status !== undefined && this.status >= 400 && this.status < 500 && this.status !== 408;
  }

  /** The LinkedIn session behind the account is gone and must be re-authenticated. */
  get needsReconnect(): boolean {
    return /disconnected|invalid_credentials|expired_credentials|checkpoint|requires authentication/i.test(
      this.body ?? "",
    );
  }
}

export type UnipileAccount = {
  object?: "Account";
  id: string;
  /** e.g. "linkedin" */
  provider?: string;
  name?: string;
  /** running | errored | disconnected | degraded | partial */
  status?: string;
};

export type UnipileUserProfile = {
  object?: string;
  /** Provider user id used for messaging and relation requests. */
  id?: string;
  public_identifier?: string;
  first_name?: string;
  last_name?: string;
  specifics?: {
    /** SELF | FIRST_DEGREE | SECOND_DEGREE | THIRD_DEGREE | OUT_OF_NETWORK */
    network_distance?: string;
    member_id?: string;
    relation_request_status?: string;
  };
};

export type UnipilePost = {
  object?: "Post";
  id?: string;
  text?: string | null;
  /** ISO 8601 UTC. */
  created_at?: string;
  share_url?: string;
  /** True when the user reposted someone else's post without adding a quote. */
  is_repost?: boolean;
  quoted_post?: { text?: string | null } | null;
};

/** One result of LinkedIn Classic people search. */
export type UnipileSearchPerson = {
  object?: "PeopleSearchResult";
  /** Provider user id, usable for messaging and relation requests. */
  id: string;
  member_id?: string;
  display_name: string;
  public_identifier?: string;
  profile_url?: string;
  location?: string;
  headline?: string;
  industry?: string;
  network_distance?: string | number;
  keywords_match?: string;
};

export type UnipileSearchPage<T> = {
  data: T[];
  total_count?: number;
  next_cursor?: string;
};

/** Body of LinkedIn Classic people search. Filter ids come from `searchParameters`. */
export type UnipilePeopleSearchBody = {
  keywords?: string;
  location?: string[];
  industry?: string[];
  network_distance?: number[];
  advanced_keywords?: {
    first_name?: string;
    last_name?: string;
    /** LinkedIn boolean syntax: `"CEO" OR "Founder" NOT "Intern"`. */
    title?: string;
    company?: string;
    school?: string;
  };
};

export type UnipileSearchParameterType = "LOCATION" | "INDUSTRY" | "COMPANY" | "JOB_TITLE";

export type UnipileSearchParameter = {
  object?: "SearchParameter";
  id: string;
  name: string;
};

export type UnipileAuthLinkInput = {
  redirectUri: string;
  expiresOn: Date;
  state: string;
  /** Set to re-authenticate an existing account instead of linking a new one. */
  reconnectAccountId?: string;
};

export function isUnipileConfigured(): boolean {
  return Boolean(env.unipileApiKey);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function accountPath(accountId: string) {
  return `/${encodeURIComponent(accountId)}`;
}

async function request<T>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  json?: unknown,
  options: { retryOnFailure?: boolean } = {},
): Promise<T> {
  // Reads (and read-only POSTs such as search) may be retried; sends may not.
  const safeToRetry = method === "GET" || options.retryOnFailure === true;
  const apiKey = env.unipileApiKey;
  if (!apiKey) {
    throw new UnipileError("UNIPILE_API_KEY is not set.");
  }
  const headers: Record<string, string> = {
    "X-API-KEY": apiKey,
    Accept: "application/json",
  };
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let lastError: UnipileError | undefined;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        method,
        headers,
        body: json === undefined ? undefined : JSON.stringify(json),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      lastError = new UnipileError(
        `Unipile request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      // Sends are not idempotent; only retry network failures on reads.
      if (safeToRetry && attempt < MAX_RETRIES) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw lastError;
    }

    const text = await res.text();
    if (res.ok) {
      return (text ? JSON.parse(text) : {}) as T;
    }

    const wait = res.status === 429 ? retryAfterMs(res.headers.get("Retry-After"), text) : undefined;
    lastError = new UnipileError(
      `Unipile ${method} ${path.split("?")[0]} failed with ${res.status}: ${text.slice(0, 300)}`,
      res.status,
      text,
      wait,
    );
    // 429 means the request was not processed, so a retry is safe for any method,
    // unless Unipile asks for a long wait (an account limit): retrying now only
    // spends more of the limit, so fail and let the caller reschedule.
    const retryable =
      (res.status === 429 && (wait === undefined || wait <= MAX_RETRY_WAIT_MS)) ||
      (safeToRetry && res.status >= 500);
    if (retryable && attempt < MAX_RETRIES) {
      await sleep(wait ?? 1000 * 2 ** attempt);
      continue;
    }
    throw lastError;
  }
  throw lastError ?? new UnipileError("Unipile request failed after retries.");
}

export const unipileClient = {
  /**
   * Creates a one-time Hosted Auth link. After login Unipile redirects to
   * `redirectUri?account_id=acc_...&provider=linkedin&state=<state>`, or with
   * `error_type`, `error_title`, `error_detail` on failure.
   */
  async createAuthLink(input: UnipileAuthLinkInput): Promise<string> {
    const common = {
      expires_on: input.expiresOn.toISOString(),
      redirect_uri: input.redirectUri,
      state: input.state,
    };
    const result = await request<{ link?: string }>(
      "POST",
      "/auth/link",
      input.reconnectAccountId
        ? { ...common, account_id: input.reconnectAccountId }
        : { ...common, providers: "linkedin" },
    );
    if (!result.link) {
      throw new UnipileError("Unipile did not return a Hosted Auth link.");
    }
    return result.link;
  },

  listAccounts() {
    return request<{ items?: UnipileAccount[] }>("GET", "/accounts");
  },

  getAccount(accountId: string) {
    return request<UnipileAccount>("GET", `/accounts${accountPath(accountId)}`);
  },

  deleteAccount(accountId: string) {
    return request<{ success?: boolean }>(
      "DELETE",
      `/accounts${accountPath(accountId)}`,
    );
  },

  /** `identifier` is a LinkedIn public identifier (the /in/<slug> part) or a provider user id. */
  getProfile(accountId: string, identifier: string) {
    return request<UnipileUserProfile>(
      "GET",
      `${accountPath(accountId)}/users/${encodeURIComponent(identifier)}`,
    );
  },

  /**
   * Latest posts (and reposts) by a user, newest first. `userId` is the
   * provider user id from `getProfile`.
   */
  async getUserPosts(accountId: string, userId: string, limit = 10) {
    const result = await request<{ data?: UnipilePost[]; items?: UnipilePost[] }>(
      "GET",
      `${accountPath(accountId)}/users/${encodeURIComponent(userId)}/posts?limit=${limit}`,
    );
    return result.data ?? result.items ?? [];
  },

  /** Starts (or reuses) a 1:1 chat and sends `text`. 1st-degree connections only. */
  startChat(accountId: string, userId: string, text: string) {
    return request<{
      chat_id?: string;
      message_id?: string | string[] | null;
    }>(
      "POST",
      `${accountPath(accountId)}/inboxes/${LINKEDIN_INBOX}/chats/send`,
      { users_ids: userId, text },
    );
  },

  /**
   * LinkedIn Classic people search. Pages with `cursor` (the previous page's
   * `next_cursor`), sent with the same body; `limit`/`offset` are not supported.
   * The search is read-only, so it uses POST but is safe to retry.
   */
  async searchPeople(
    accountId: string,
    body: UnipilePeopleSearchBody,
    cursor?: string,
  ): Promise<UnipileSearchPage<UnipileSearchPerson>> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const result = await request<Partial<UnipileSearchPage<UnipileSearchPerson>>>(
      "POST",
      `${accountPath(accountId)}/linkedin/search/people${query}`,
      body,
      { retryOnFailure: true },
    );
    return {
      data: result.data ?? [],
      total_count: result.total_count,
      next_cursor: result.next_cursor || undefined,
    };
  },

  /** Looks up LinkedIn ids for search filters (e.g. LOCATION "Melbourne"). */
  async searchParameters(
    accountId: string,
    type: UnipileSearchParameterType,
    keywords: string,
    limit = 5,
  ): Promise<UnipileSearchParameter[]> {
    const params = new URLSearchParams({ type, keywords, limit: String(limit) });
    const result = await request<{ data?: UnipileSearchParameter[] }>(
      "GET",
      `${accountPath(accountId)}/linkedin/search/parameters?${params}`,
    );
    return result.data ?? [];
  },

  /** Sends a connection request with an optional note. */
  sendRelationRequest(accountId: string, userId: string, message: string) {
    return request<{ id?: string }>(
      "POST",
      `${accountPath(accountId)}/users/me/relation-requests`,
      { user_id: userId, message },
    );
  },
};
