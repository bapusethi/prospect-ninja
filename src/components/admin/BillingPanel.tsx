"use client";

import { useCallback, useEffect, useState } from "react";
import { PLANS, PLAN_IDS, type PlanId } from "@/config/plans";
import styles from "./BillingPanel.module.css";

/** Specs 006 (PAY-7, PAY-8) and 010 (PLN-10): billing and plan for one user, on /admin/user/{id}. */

type Panel = {
  billing: {
    state: "exempt" | "paid" | "free" | "on_hold";
    freePeriodEndsAt: string | null;
    daysLeft: number | null;
    subscriptionStatus: string | null;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string | null;
    graceEndsAt: string | null;
  } | null;
  daysOnHold: number | null;
  pastDueSince: string | null;
  stripeCustomerUrl: string | null;
  unipile: { linked: boolean; status: string; displayName: string | null; lastError: string | null };
  plan: {
    effective: PlanId;
    chosen: PlanId;
    override: PlanId | null;
    source: "admin" | "stripe" | "trial" | "default";
    startsAt: string | null;
    paysFor: PlanId | null;
  };
  events: Array<{
    id: string;
    type: string;
    actorUserId: string | null;
    oldEndsAt: string | null;
    newEndsAt: string | null;
    note: string | null;
    data: { oldPlan?: PlanId; newPlan?: PlanId; override?: PlanId | null; source?: "stripe" | "user" } | null;
    createdAt: string;
  }>;
};

const STATE_LABEL = { exempt: "Exempt", paid: "Paid", free: "Free", on_hold: "On hold" } as const;

const PLAN_SOURCE_LABEL = {
  admin: "set by admin",
  stripe: "from Stripe",
  trial: "chosen for trial",
  default: "default",
} as const;

function fmt(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

function tomorrowInput(): string {
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function BillingPanel({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [note, setNote] = useState("");
  const [date, setDate] = useState(tomorrowInput);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/admin/billing/${encodeURIComponent(userId)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      setMessage({ ok: false, text: data.error ?? "Could not load billing." });
      return;
    }
    setPanel(data as Panel);
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function post(path: string, body: Record<string, unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/admin/billing/${encodeURIComponent(userId)}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, note: note.trim() || undefined }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error ?? "Request failed.");
      }
      setNote("");
      setMessage({ ok: true, text: done });
      await load();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(false);
    }
  }

  function setUntil() {
    // End of the chosen day, UTC. A past date ends the free period (PAY-8).
    const until = new Date(`${date}T23:59:59.000Z`);
    void post("free-period", { until: until.toISOString() }, `Free period now ends ${until.toLocaleString()}.`);
  }

  function setPlan(plan: PlanId | null) {
    void post(
      "plan",
      { plan },
      `${plan ? `Plan set to ${PLANS[plan].name}` : "Following Stripe"}. New limits start at the next 00:00 UTC.`,
    );
  }

  function deactivate() {
    const ok = window.confirm(
      "Deactivate this user?\n\nThey are put on hold at once and their LinkedIn account is unlinked at Unipile. Their data is kept, and they must link LinkedIn again if they come back.",
    );
    if (ok) {
      void post("deactivate", {}, "User deactivated and unlinked.");
    }
  }

  const billing = panel?.billing;
  const paid = billing?.state === "paid";

  return (
    <div className={styles.panel}>
      <button type="button" className={styles.header} onClick={() => setOpen((value) => !value)}>
        <span>
          Billing{" "}
          {billing ? <span className={`${styles.state} ${styles[billing.state]}`}>{STATE_LABEL[billing.state]}</span> : null}
          {panel?.unipile.linked ? <span className={styles.hint}> · LinkedIn linked</span> : null}
        </span>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open ? (
        <div className={styles.body}>
          {!panel ? (
            <span className={styles.hint}>Loading…</span>
          ) : (
            <>
              <div className={styles.grid}>
                <span className={styles.label}>Plan</span>
                <span>
                  {PLANS[panel.plan.effective].name}
                  {panel.plan.startsAt
                    ? ` · ${PLANS[panel.plan.chosen].name} from ${fmt(panel.plan.startsAt)}`
                    : ""}
                  {` (${PLAN_SOURCE_LABEL[panel.plan.source]})`}
                </span>
                <span className={styles.label}>Free period ends</span>
                <span>
                  {billing?.freePeriodEndsAt ? fmt(billing.freePeriodEndsAt) : "No end date: not billed"}
                  {billing?.state === "free" && billing.daysLeft !== null ? ` (${billing.daysLeft} days left)` : ""}
                  {panel.daysOnHold !== null ? ` (on hold ${panel.daysOnHold} days)` : ""}
                </span>
                <span className={styles.label}>Subscription</span>
                <span>
                  {billing?.subscriptionStatus ?? "none"}
                  {billing?.cancelAtPeriodEnd ? " (cancels at period end)" : ""}
                  {billing?.currentPeriodEnd ? ` · period ends ${fmt(billing.currentPeriodEnd)}` : ""}
                </span>
                <span className={styles.label}>Past due since</span>
                <span>
                  {fmt(panel.pastDueSince)}
                  {billing?.graceEndsAt ? ` · grace ends ${fmt(billing.graceEndsAt)}` : ""}
                </span>
                <span className={styles.label}>Stripe</span>
                <span>
                  {panel.stripeCustomerUrl ? (
                    <a href={panel.stripeCustomerUrl} target="_blank" rel="noreferrer">
                      Customer
                    </a>
                  ) : (
                    "No customer"
                  )}
                </span>
                <span className={styles.label}>Unipile</span>
                <span>
                  {panel.unipile.linked ? "Linked (billed)" : "Not linked"} · {panel.unipile.status}
                  {panel.unipile.displayName ? ` · ${panel.unipile.displayName}` : ""}
                  {panel.unipile.lastError ? ` · ${panel.unipile.lastError}` : ""}
                </span>
              </div>

              {panel.plan.paysFor ? (
                <span className={styles.hint}>
                  They pay for {PLANS[panel.plan.paysFor].name} but are set to {PLANS[panel.plan.chosen].name}. Stripe
                  still charges the {PLANS[panel.plan.paysFor].name} price.
                </span>
              ) : null}
              {paid ? (
                <span className={styles.hint}>
                  They are paying, so the free period only matters if they stop paying.
                </span>
              ) : null}

              <textarea
                className={`${styles.input} ${styles.note}`}
                placeholder="Note (optional, saved with the change)"
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className={styles.row}>
                {PLAN_IDS.map((plan) => (
                  <button
                    key={plan}
                    type="button"
                    className={styles.button}
                    disabled={busy || panel.plan.override === plan}
                    onClick={() => setPlan(plan)}
                  >
                    {PLANS[plan].name}
                  </button>
                ))}
                <button
                  type="button"
                  className={styles.button}
                  disabled={busy || panel.plan.override === null}
                  onClick={() => setPlan(null)}
                >
                  Follow Stripe
                </button>
                <span className={styles.hint}>Changes limits from the next 00:00 UTC, not what they pay.</span>
              </div>
              <div className={styles.row}>
                {[7, 14, 30].map((days) => (
                  <button
                    key={days}
                    type="button"
                    className={styles.button}
                    disabled={busy}
                    onClick={() => void post("free-period", { days }, `Added ${days} days.`)}
                  >
                    +{days} days
                  </button>
                ))}
              </div>
              <div className={styles.row}>
                <input
                  className={styles.input}
                  type="date"
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                />
                <button type="button" className={styles.button} disabled={busy || !date} onClick={setUntil}>
                  Set date…
                </button>
                <span className={styles.hint}>Up to a year ahead; a past date ends it now.</span>
              </div>
              <div className={styles.row}>
                <button
                  type="button"
                  className={`${styles.button} ${styles.danger}`}
                  disabled={busy || paid}
                  onClick={deactivate}
                >
                  Deactivate user
                </button>
                <span className={styles.hint}>
                  {paid ? "Cancel their subscription in Stripe first." : "On hold now, and unlinks LinkedIn at Unipile."}
                </span>
              </div>
              {message ? <span className={message.ok ? styles.ok : styles.error}>{message.text}</span> : null}

              <div>
                <strong>Last 20 billing events</strong>
                {panel.events.length === 0 ? (
                  <p className={styles.hint}>None yet.</p>
                ) : (
                  <ul className={styles.events}>
                    {panel.events.map((event) => (
                      <li key={event.id}>
                        <div>
                          <strong>{event.type}</strong> · {fmt(event.createdAt)}
                        </div>
                        {event.newEndsAt || event.oldEndsAt ? (
                          <div className={styles.hint}>
                            {fmt(event.oldEndsAt)} → {fmt(event.newEndsAt)}
                          </div>
                        ) : null}
                        {event.type === "plan_changed" && event.data?.oldPlan && event.data.newPlan ? (
                          <div className={styles.hint}>
                            {PLANS[event.data.oldPlan].name} → {PLANS[event.data.newPlan].name}
                            {event.data.source === "stripe"
                              ? " (Stripe)"
                              : event.data.source === "user"
                                ? " (chosen by the user)"
                                : event.data.override
                                  ? ""
                                  : " (follow Stripe)"}
                          </div>
                        ) : null}
                        {event.actorUserId ? <div className={styles.hint}>by {event.actorUserId}</div> : null}
                        {event.note ? <div>{event.note}</div> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
