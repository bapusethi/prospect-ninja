"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { registerAction } from "@/app/actions/auth";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { Field, TextInput } from "@/components/Field";
import { SignUpPlanChoice } from "@/components/PlanForm";
import { DEFAULT_PLAN, type PlanId } from "@/config/plans";
import styles from "./AuthForm.module.css";

/** `plans`: the plans to choose from for the free period, or none to not ask (spec 010, PLN-4). */
export function RegisterForm({ plans = [] }: { plans?: PlanId[] }) {
  const [plan, setPlan] = useState<PlanId>(plans[0] ?? DEFAULT_PLAN);
  // React resets the form's inputs when sign-up fails (say, the email is taken).
  // A new key per attempt redraws the plan choice, so it still shows their pick.
  const [attempt, setAttempt] = useState(0);
  const [state, action, pending] = useActionState(
    async (_prev: { error?: string } | undefined, formData: FormData) => {
      const result = await registerAction(formData);
      setAttempt((count) => count + 1);
      return result;
    },
    undefined,
  );

  return (
    <div className={styles.page}>
      <Card className={styles.card}>
        <p className={styles.brand}>Prospect Ninja</p>
        <h1 className={styles.title}>Create account</h1>
        <p className={styles.sub}>
          Prospect Ninja starts with a labelled demo LinkedIn provider. No
          scraping.
        </p>
        {state?.error ? <p className={styles.error}>{state.error}</p> : null}
        <form action={action}>
          <Field label="Name">
            <TextInput name="name" required minLength={2} />
          </Field>
          <Field label="Email">
            <TextInput name="email" type="email" required autoComplete="email" />
          </Field>
          <Field label="Password" hint="At least 8 characters.">
            <TextInput
              name="password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
            />
          </Field>
          {plans.length > 1 ? <SignUpPlanChoice key={attempt} plans={plans} value={plan} onChange={setPlan} /> : null}
          <Button type="submit" block disabled={pending}>
            {pending ? "Creating…" : "Create account"}
          </Button>
        </form>
        <p className={styles.footer}>
          Already registered? <Link href="/login">Sign in</Link>
        </p>
      </Card>
    </div>
  );
}
