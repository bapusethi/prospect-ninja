import {
  UnipileError,
  unipileClient,
  type UnipileUserProfile,
} from "@/modules/integrations/unipileClient";
import type {
  LinkedInProvider,
  SendInput,
  SendResult,
} from "@/modules/integrations/types";
import {
  invitationAccepted,
  invitationRefused,
  releaseInvitation,
  reserveInvitation,
  type SendWait,
} from "@/modules/limits/invitations";
import { getLinkedinLimits } from "@/modules/limits/linkedinAccount";

/** Extracts the public identifier from a profile URL such as linkedin.com/in/jane-doe-123/. */
export function linkedinPublicIdentifier(url: string): string | null {
  const match = url.match(/linkedin\.com\/in\/([^/?#]+)/i);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function isFirstDegree(profile: UnipileUserProfile): boolean {
  return profile.specifics?.network_distance === "FIRST_DEGREE";
}

function failure(error: unknown, resolvedProviderId?: string): SendResult {
  if (error instanceof UnipileError) {
    return {
      ok: false,
      simulated: false,
      resolvedProviderId,
      needsReconnect: error.needsReconnect,
      error: error.needsReconnect
        ? "Your LinkedIn session expired. Reconnect LinkedIn in Settings, then send again."
        : error.message,
    };
  }
  return {
    ok: false,
    simulated: false,
    resolvedProviderId,
    error: error instanceof Error ? error.message : "Unipile send failed.",
  };
}

function waiting(wait: SendWait, resolvedProviderId?: string): SendResult {
  return { ok: false, simulated: false, resolvedProviderId, wait, error: "Waiting for a connection request limit." };
}

/** Sends from one user's linked LinkedIn account (their Unipile account_id). */
export function createUnipileProvider(accountId: string, userId: string): LinkedInProvider {
  /** Sends a connection request within the account's limits (spec 010, PLN-8). */
  async function sendInvitation(
    providerId: string,
    note: string,
    approvedAt: Date | null,
  ): Promise<SendResult> {
    const reserved = await reserveInvitation(accountId, userId, approvedAt);
    if ("wait" in reserved) {
      return waiting(reserved.wait, providerId);
    }
    let invite: { id?: string };
    try {
      invite = await unipileClient.sendRelationRequest(accountId, providerId, note);
    } catch (error) {
      if (error instanceof UnipileError && error.isLimitReached) {
        const { retryAfterMs } = error;
        return waiting(
          await invitationRefused(accountId, userId, { retryAfterMs, day: reserved.day }),
          providerId,
        );
      }
      if (error instanceof UnipileError && error.isRefused) {
        await releaseInvitation(accountId, reserved.day);
      }
      // Otherwise it may have gone out, so the request stays counted.
      return failure(error, providerId);
    }
    try {
      await invitationAccepted(accountId);
    } catch (error) {
      // It was sent: a problem with the bookkeeping must not report it as failed.
      console.error("Failed to clear the account's request block", error);
    }
    return {
      ok: true,
      simulated: false,
      kind: "invitation",
      providerMessageId: invite.id,
      resolvedProviderId: providerId,
    };
  }

  return {
    id: "unipile",
    label: "LinkedIn via Unipile",
    isConfigured: true,
    async discoverProspects() {
      throw new Error("Prospect discovery does not use Unipile.");
    },
    async sendMessage({ prospect, body, linkedinProviderId, approvedAt }: SendInput) {
      const identifier =
        linkedinPublicIdentifier(prospect.linkedinUrl) ?? linkedinProviderId;
      if (!identifier) {
        return {
          ok: false,
          simulated: false,
          error: "This prospect has no LinkedIn profile URL to send to.",
        };
      }

      let profile: UnipileUserProfile;
      try {
        profile = await unipileClient.getProfile(accountId, identifier);
      } catch (error) {
        if (error instanceof UnipileError && error.isRateLimited) {
          // No profile, no send: wait as long as Unipile asks.
          return waiting(
            await invitationRefused(accountId, userId, { retryAfterMs: error.retryAfterMs }),
          );
        }
        return failure(error);
      }
      const providerId = profile.id ?? linkedinProviderId ?? undefined;
      if (!providerId) {
        return {
          ok: false,
          simulated: false,
          error: "Unipile could not resolve this LinkedIn profile.",
        };
      }

      try {
        if (isFirstDegree(profile)) {
          const chat = await unipileClient.startChat(accountId, providerId, body);
          const messageId = Array.isArray(chat.message_id)
            ? chat.message_id[0]
            : chat.message_id;
          return {
            ok: true,
            simulated: false,
            kind: "message",
            providerMessageId: messageId ?? chat.chat_id,
            resolvedProviderId: providerId,
          };
        }

        if (profile.specifics?.relation_request_status === "PENDING") {
          return {
            ok: false,
            simulated: false,
            resolvedProviderId: providerId,
            retryable: true,
            error:
              "A connection request to this person is already pending on LinkedIn. Send again once they accept.",
          };
        }

        const { noteMaxChars } = await getLinkedinLimits(userId);
        if (Array.from(body).length > noteMaxChars) {
          return {
            ok: false,
            simulated: false,
            resolvedProviderId: providerId,
            retryable: true,
            error: `Not connected on LinkedIn, so this goes out as a connection request. Its note must be ${noteMaxChars} characters or fewer. Shorten the message and approve it again.`,
          };
        }
        return await sendInvitation(providerId, body, approvedAt ?? null);
      } catch (error) {
        if (error instanceof UnipileError && error.isLimitReached) {
          return {
            ok: false,
            simulated: false,
            resolvedProviderId: providerId,
            retryable: true,
            error: "LinkedIn isn't accepting more messages from your account right now. Try again later.",
          };
        }
        return failure(error, providerId);
      }
    },
    getStatus() {
      return { provider: "unipile", label: this.label, configured: true };
    },
  };
}
