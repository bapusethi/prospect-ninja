"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Select } from "@/components/Field";
import {
  IconLinkedIn,
  IconRefresh,
  IconSend,
  IconSkipForward,
} from "@/components/icons";
import { type RequestLimitNumbers, SendStateNote } from "@/components/SendStateNote";
import { SEND_STATE_LABEL, type SendState } from "@/modules/limits/invitationText";
import { MESSAGE_STATUS } from "@/modules/outreach/constants";
import styles from "./DraftQueue.module.css";

export type DraftCardData = {
  id: string;
  body: string;
  status: string;
  prospectId: string;
  prospectName: string;
  role: string;
  linkedinUrl: string;
  campaignName: string;
  isDemo: boolean;
  /** Where an approved message is on its way out (spec 010). */
  sendState: SendState;
  sendAfter: string | null;
  sendWaitReason: string | null;
  /** Why the last send since it was approved didn't go through. */
  problem: string | null;
};

/** Why an approved card is still here: waiting for a limit, given up, or a failed send. */
export function CardSendNote({ draft, limits }: { draft: DraftCardData; limits: RequestLimitNumbers }) {
  if (draft.sendState === "waiting") {
    return (
      <p className={styles.note}>
        <SendStateNote reason={draft.sendWaitReason} sendAfter={draft.sendAfter} limits={limits} />
      </p>
    );
  }
  if (draft.sendState === "gave_up") {
    return (
      <p className={styles.error}>
        <SendStateNote reason={draft.sendWaitReason} sendAfter={null} limits={limits} />
      </p>
    );
  }
  return draft.sendState === null && draft.problem ? (
    <p className={styles.error}>Last try didn&apos;t go through: {draft.problem}</p>
  ) : null;
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

export async function post(path: string, method = "POST", payload?: unknown) {
  const response = await fetch(path, {
    method,
    headers: payload ? { "Content-Type": "application/json" } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? "Request failed.");
  }
  return data;
}

/** Avatar, name/role and LinkedIn link, plus the campaign/status line. */
export function ProspectCardHeader({
  draft,
  leading,
}: {
  draft: DraftCardData;
  /** Rendered before the avatar, e.g. a selection checkbox. */
  leading?: React.ReactNode;
}) {
  return (
    <>
      <div className={styles.head}>
        {leading}
        <span className={styles.avatar}>{initials(draft.prospectName)}</span>
        <div className={styles.who}>
          <Link href={`/prospects/${draft.prospectId}`} className={styles.name}>
            {draft.prospectName}
          </Link>
          <div className={styles.role}>{draft.role || "—"}</div>
        </div>
        <a
          href={draft.linkedinUrl}
          target="_blank"
          rel="noreferrer"
          className={styles.channel}
          title="Open LinkedIn profile"
        >
          <IconLinkedIn size={20} />
        </a>
      </div>

      <div className={styles.meta}>
        <span>
          {draft.campaignName} · LinkedIn
          {draft.isDemo ? " · Demo data" : ""}
        </span>
        {draft.sendState === "sending" || draft.sendState === "waiting" ? (
          <Badge status={draft.sendState}>{SEND_STATE_LABEL[draft.sendState]}</Badge>
        ) : (
          <Badge status={draft.status} />
        )}
      </div>
    </>
  );
}

export function DraftCard({
  draft,
  selected,
  onToggleSelected,
  disabled = false,
  approvalLimitReached = false,
  limits,
  noteLimit,
}: {
  draft: DraftCardData;
  limits: RequestLimitNumbers;
  /** Characters LinkedIn allows in the user's connection notes (spec 011). */
  noteLimit: number;
  selected: boolean;
  onToggleSelected: () => void;
  /** Locks the card while a bulk send is running. */
  disabled?: boolean;
  /** No approvals left today: new approvals are off, Retry still works (DAL-7). */
  approvalLimitReached?: boolean;
}) {
  const router = useRouter();
  const [text, setText] = useState(draft.body);
  const [pending, setPending] = useState<null | "approve" | "regenerate" | "skip">(null);
  const [error, setError] = useState<string | null>(null);
  const busy = pending !== null || disabled;
  const dirty = text.trim() !== draft.body.trim();
  const length = Array.from(text).length;

  async function run(kind: "approve" | "regenerate" | "skip", action: () => Promise<unknown>) {
    setPending(kind);
    setError(null);
    try {
      await action();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setPending(null);
    }
  }

  // Approved but still here means an earlier send didn't go through.
  const alreadyApproved = draft.status === MESSAGE_STATUS.approved && !dirty;
  const approveBlocked = approvalLimitReached && !alreadyApproved;
  // The app sends it by itself; editing it takes it out of the queue.
  const onItsWay =
    !dirty && (draft.sendState === "sending" || draft.sendState === "waiting") ? draft.sendState : null;

  function approve() {
    void run("approve", async () => {
      // Save the edit first so the approved body is exactly what's on screen.
      // Editing clears approval, so an edited message is always re-approved.
      if (dirty) {
        await post(`/api/v1/messages/${draft.id}`, "PATCH", { body: text });
      }
      if (!alreadyApproved) {
        await post(`/api/v1/messages/${draft.id}/approve`);
      }
      const data = (await post(`/api/v1/messages/${draft.id}/send`)) as {
        message?: { status: string };
      };
      if (data.message?.status === MESSAGE_STATUS.demoRecorded) {
        window.alert("Not sent — demo provider. The attempt was recorded only.");
      }
    });
  }

  const approveLabel =
    pending === "approve"
      ? "Approving…"
      : onItsWay
        ? SEND_STATE_LABEL[onItsWay]
        : alreadyApproved
          ? "Retry"
          : dirty
            ? "Save & approve"
            : "Approve";

  function regenerate() {
    if (dirty && !window.confirm("Discard your unsaved edits and regenerate?")) {
      return;
    }
    void run("regenerate", async () => {
      const data = (await post(`/api/v1/messages/${draft.id}/generate`, "POST", {
        replaceExisting: true,
      })) as { message?: { body: string } };
      if (data.message?.body) {
        setText(data.message.body);
      }
    });
  }

  function skip() {
    void run("skip", () => post(`/api/v1/messages/${draft.id}/reject`));
  }

  return (
    <article className={`${styles.card} ${selected ? styles.cardSelected : ""}`}>
      <ProspectCardHeader
        draft={draft}
        leading={
          <input
            type="checkbox"
            className={styles.check}
            checked={selected}
            onChange={onToggleSelected}
            disabled={busy || onItsWay !== null}
            aria-label={`Select message for ${draft.prospectName}`}
          />
        }
      />

      <textarea
        className={styles.textarea}
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={busy}
        aria-label={`Draft for ${draft.prospectName}`}
      />

      <div className={styles.footer}>
        <Button
          type="button"
          onClick={approve}
          disabled={busy || approveBlocked || onItsWay !== null}
          title={
            approveBlocked
              ? "Daily approval limit reached. Approving resumes at 00:00 UTC."
              : undefined
          }
        >
          <span className={styles.iconBtn}>
            <IconSend size={15} />
            {approveLabel}
          </span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={regenerate}
          disabled={busy}
        >
          <span className={styles.iconBtn}>
            <IconRefresh size={15} />
            {pending === "regenerate" ? "Regenerating…" : "Regenerate"}
          </span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={skip}
          disabled={busy}
          title="Skip: reject this draft and remove it from the queue"
          aria-label="Skip draft"
        >
          <IconSkipForward size={16} />
        </Button>
        <span
          className={`${styles.chars} ${length > noteLimit ? styles.over : ""}`}
          title={`Connection-request notes are limited to ${noteLimit} characters`}
        >
          {length}/{noteLimit}
        </span>
      </div>
      {error ? <p className={styles.error}>{error}</p> : <CardSendNote draft={draft} limits={limits} />}
    </article>
  );
}

export function CampaignFilter({
  campaigns,
  basePath,
}: {
  campaigns: Array<{ id: string; name: string }>;
  basePath: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const current = searchParams.get("campaignId") ?? "";

  return (
    <Select
      className={styles.filter}
      value={current}
      aria-label="Filter by campaign"
      onChange={(event) => {
        const value = event.target.value;
        router.push(value ? `${basePath}?campaignId=${value}` : basePath);
      }}
    >
      <option value="">All campaigns</option>
      {campaigns.map((campaign) => (
        <option key={campaign.id} value={campaign.id}>
          {campaign.name}
        </option>
      ))}
    </Select>
  );
}

/**
 * Toolbar, selection and card grid for the Draft queue. The bulk button sends
 * the selected cards, or the whole queue when nothing is selected.
 */
export function DraftQueueBoard({
  drafts,
  campaigns,
  campaignId,
  approvalsLeft,
  limits,
  noteLimit,
}: {
  drafts: Array<DraftCardData & { key: string }>;
  campaigns: Array<{ id: string; name: string }>;
  campaignId?: string;
  /** Approvals left today (spec 001). */
  approvalsLeft: number;
  /** Connection request limits, for the texts. */
  limits: RequestLimitNumbers;
  noteLimit: number;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [linkToSend, setLinkToSend] = useState(false);

  // Drop ids that left the queue (sent, skipped, filtered out) after a refresh.
  // Messages the app is already sending, or will send, need nothing from the user.
  const open = drafts.filter((draft) => draft.sendState !== "sending" && draft.sendState !== "waiting");
  const selected = open.filter((draft) => picked.has(draft.id)).map((d) => d.id);
  const allSelected = open.length > 0 && selected.length === open.length;
  const count = selected.length || open.length;

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleAll() {
    setPicked(allSelected ? new Set() : new Set(open.map((draft) => draft.id)));
  }

  async function sendBulk() {
    const scope = selected.length ? `${count} selected` : `all ${count}`;
    if (
      !window.confirm(
        `Approve and send ${scope} ${count === 1 ? "message" : "messages"} on LinkedIn as they are saved? Unsaved edits on this page are not included.`,
      )
    ) {
      return;
    }
    setPending(true);
    setNote(null);
    setLinkToSend(false);
    try {
      const data = (await post("/api/v1/messages/approve-all", "POST", {
        campaignId,
        ...(selected.length ? { ids: selected } : {}),
      })) as {
        result?: {
          queued?: number;
          waiting?: number;
          notQueued?: number;
          sent: number;
          simulated: number;
          failed: unknown[];
          limitSkipped?: number;
          usage?: { limit: number };
        };
      };
      const queued = data.result?.queued ?? 0;
      const waiting = data.result?.waiting ?? 0;
      const notQueued = data.result?.notQueued ?? 0;
      const sent = data.result?.sent ?? 0;
      const simulated = data.result?.simulated ?? 0;
      const failed = data.result?.failed.length ?? 0;
      const limitSkipped = data.result?.limitSkipped ?? 0;
      setLinkToSend(notQueued > 0);
      setNote(
        [
          queued || waiting
            ? `${queued} sending${waiting ? `, ${waiting} waiting for your LinkedIn limit` : ""}. They go out one at a time in the background, so you can leave this page.`
            : "",
          notQueued
            ? `${notQueued} approved but not sent: background sending isn't available right now. Send them from the Send page.`
            : "",
          sent || !(queued || waiting || notQueued || simulated || failed || limitSkipped) ? `Sent ${sent}.` : "",
          simulated ? `${simulated} recorded only (demo provider).` : "",
          failed ? `${failed} could not be sent.` : "",
          limitSkipped
            ? `${limitSkipped} not approved: daily limit${data.result?.usage ? ` of ${data.result.usage.limit}` : ""} reached (resets 00:00 UTC).`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
      setPicked(new Set());
      router.refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Bulk send failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <div className={styles.toolbar}>
        <label className={styles.selectAll}>
          <input
            type="checkbox"
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = selected.length > 0 && !allSelected;
            }}
            onChange={toggleAll}
            disabled={pending || open.length === 0}
            aria-label="Select all messages"
          />
          <span className={styles.count}>
            {selected.length
              ? `${selected.length} of ${open.length} selected`
              : `${open.length} ${open.length === 1 ? "message" : "messages"} to review`}
            {open.length < drafts.length ? ` · ${drafts.length - open.length} on the way` : ""}
          </span>
        </label>
        <div className={styles.toolbarActions}>
          <CampaignFilter campaigns={campaigns} basePath="/drafts" />
          <Button
            type="button"
            onClick={sendBulk}
            disabled={pending || open.length === 0 || approvalsLeft === 0}
            title={
              approvalsLeft === 0
                ? "Daily approval limit reached. Approving resumes at 00:00 UTC."
                : undefined
            }
          >
            <span className={styles.iconBtn}>
              <IconSend size={15} />
              {pending
                ? "Approving…"
                : selected.length
                  ? `Approve (${selected.length})`
                  : "Approve all"}
            </span>
          </Button>
        </div>
      </div>
      {note ? (
        <p className={styles.bulkNote}>
          {note} {linkToSend ? <Link href="/send">Open the Send page</Link> : null}
        </p>
      ) : null}

      {drafts.length > 0 ? (
        <div className={styles.grid}>
          {drafts.map(({ key, ...draft }) => (
            <DraftCard
              key={key}
              draft={draft}
              selected={picked.has(draft.id)}
              onToggleSelected={() => toggle(draft.id)}
              disabled={pending}
              approvalLimitReached={approvalsLeft === 0}
              limits={limits}
              noteLimit={noteLimit}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}
