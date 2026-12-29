"use client";

import { useState } from "react";
import { LINKEDIN_ACCOUNTS } from "@/config/linkedinAccounts";
import { PLANS, type PlanId } from "@/config/plans";
import type { PlanOption } from "@/modules/billing/prices";
import { Button } from "./Button";
import { openStripe } from "./BillingButtons";
import styles from "./PlanForm.module.css";

export type PlanFormProps = {
  plans: PlanOption[];
  /** The plan they are trying, or last had. Highlighted. */
  ownPlan: PlanId;
  hadSubscription: boolean;
  /** `free`: can also switch plan without a card. `on_hold`: charged at once. */
  state: "free" | "on_hold";
  /** First charge for a `free` user, already formatted. */
  firstChargeOn: string | null;
  /** The user's LinkedIn type (spec 011, FLA-7). */
  linkedinPremium: boolean;
};

/** Spec 010, PLN-4 and PLN-5: pick a plan and pay for it on Stripe's page. */
export function PlanForm({ plans, ownPlan, hadSubscription, state, firstChargeOn, linkedinPremium }: PlanFormProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // If their plan is no longer sold, highlight the first one instead.
  const selected = plans.some((plan) => plan.id === ownPlan) ? ownPlan : plans[0]?.id;

  /** Every action leaves the page, so the buttons stay busy unless it fails. */
  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
      setBusy(null);
    }
  }

  async function switchPlan(plan: PlanId) {
    const response = await fetch("/api/v1/billing/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan }),
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? "Could not switch plan. Try again.");
    }
    // A full reload: router.refresh() sometimes left the old plan on the page.
    window.location.reload();
  }

  return (
    <div>
      <div className={styles.grid}>
        {plans.map(({ id, limits, price }) => {
          const isSelected = id === selected;
          return (
            <section key={id} className={`${styles.plan} ${isSelected ? styles.selected : ""}`} aria-label={limits.name}>
              <div className={styles.head}>
                <h3 className={styles.name}>{limits.name}</h3>
                {id === ownPlan ? (
                  <span className={styles.tag}>
                    {state === "on_hold" && hadSubscription ? "Your previous plan" : "Your trial plan"}
                  </span>
                ) : null}
              </div>
              {price ? <span className={styles.price}>{price.label}</span> : null}
              <ul className={styles.limits}>
                <li>{limits.prospectsPerCampaignPerDay} new prospects a day per campaign</li>
                <li>{limits.connectionRequestsPerUserPerDay} connection requests a day</li>
              </ul>
              <div className={styles.actions}>
                <Button
                  type="button"
                  variant={isSelected ? "primary" : "secondary"}
                  block
                  disabled={busy !== null}
                  onClick={() => void run(`pay:${id}`, () => openStripe("/api/v1/billing/checkout", { plan: id }))}
                >
                  {busy === `pay:${id}` ? "Opening Stripe…" : `Choose ${limits.name}`}
                </Button>
                {state === "free" && id !== ownPlan ? (
                  <Button
                    type="button"
                    variant="ghost"
                    block
                    disabled={busy !== null}
                    onClick={() => void run(`try:${id}`, () => switchPlan(id))}
                  >
                    {busy === `try:${id}` ? "Switching…" : `Try ${limits.name} free instead`}
                  </Button>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.notes}>
        {plans.some((plan) => !plan.price) ? (
          <p>We couldn&apos;t load every price just now. Stripe shows the price before you pay.</p>
        ) : null}
        {state === "free" ? (
          <p>
            Choosing a plan adds your card. {firstChargeOn ? `You won't be charged until ${firstChargeOn}. ` : ""}
            If you change plan, the new limits start at the next 00:00 UTC.
          </p>
        ) : (
          <p>You&apos;ll be charged today, and your plan starts as soon as the payment goes through.</p>
        )}
        {linkedinPremium ? (
          <p>
            Connection requests include a note, so you need a paid LinkedIn account (Premium, Sales Navigator or
            Recruiter). LinkedIn allows free accounts only about 5 a month.
          </p>
        ) : (
          <p>
            Your LinkedIn account is set as free. With a free account, about{" "}
            {LINKEDIN_ACCOUNTS.free.requestsWithNotePerMonth} connection requests a month can include a note, of up to{" "}
            {LINKEDIN_ACCOUNTS.free.noteMaxChars} characters.
          </p>
        )}
      </div>
    </div>
  );
}

/** PLN-4: which plan to try free, on the sign-up form. No card needed. */
export function SignUpPlanChoice({
  plans,
  value,
  onChange,
}: {
  plans: PlanId[];
  value: PlanId;
  onChange: (plan: PlanId) => void;
}) {
  return (
    <fieldset className={styles.choices}>
      <legend>Plan to try free</legend>
      {plans.map((id) => (
        <label key={id} className={styles.choice}>
          <input type="radio" name="plan" value={id} checked={value === id} onChange={() => onChange(id)} />
          <span>
            {PLANS[id].name}
            <small>
              {PLANS[id].prospectsPerCampaignPerDay} new prospects a day per campaign,{" "}
              {PLANS[id].connectionRequestsPerUserPerDay} connection requests a day
            </small>
          </span>
        </label>
      ))}
      <small style={{ color: "var(--muted)" }}>No card needed. You can switch during the free period.</small>
    </fieldset>
  );
}
