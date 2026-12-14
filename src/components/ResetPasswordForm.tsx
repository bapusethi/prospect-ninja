"use client";

import { useActionState } from "react";
import Link from "next/link";
import {
  resetPasswordAction,
  type ResetPasswordState,
} from "@/app/actions/auth";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { Field, TextInput } from "@/components/Field";
import styles from "./AuthForm.module.css";

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(
    async (_prev: ResetPasswordState, formData: FormData) =>
      resetPasswordAction(formData),
    undefined,
  );

  if (state?.tokenError) {
    return (
      <div className={styles.page}>
        <Card className={styles.card}>
          <p className={styles.brand}>Prospect Ninja</p>
          <h1 className={styles.title}>Reset password</h1>
          <p className={styles.error}>{state.tokenError}</p>
          <p className={styles.footer}>
            <Link href="/forgot-password">Request a new link</Link>
          </p>
        </Card>
      </div>
    );
  }

  const fieldErrors = state?.fieldErrors;
  return (
    <div className={styles.page}>
      <Card className={styles.card}>
        <p className={styles.brand}>Prospect Ninja</p>
        <h1 className={styles.title}>Set a new password</h1>
        <p className={styles.sub}>
          This signs you out on every device. You&apos;ll sign in again with the
          new password.
        </p>
        {state?.error ? <p className={styles.error}>{state.error}</p> : null}
        <form action={action}>
          {/* The token travels in the POST body (PWR-6). */}
          <input type="hidden" name="token" value={token} />
          <Field label="New password" hint="8 to 72 characters.">
            <TextInput
              name="password"
              type="password"
              required
              minLength={8}
              maxLength={72}
              autoComplete="new-password"
            />
          </Field>
          {fieldErrors?.password ? (
            <p className={styles.error}>{fieldErrors.password}</p>
          ) : null}
          <Field label="Confirm password">
            <TextInput
              name="confirm"
              type="password"
              required
              minLength={8}
              maxLength={72}
              autoComplete="new-password"
            />
          </Field>
          {fieldErrors?.confirm ? (
            <p className={styles.error}>{fieldErrors.confirm}</p>
          ) : null}
          <Button type="submit" block disabled={pending}>
            {pending ? "Saving…" : "Set new password"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
