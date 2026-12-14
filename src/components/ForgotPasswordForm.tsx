"use client";

import { useActionState } from "react";
import Link from "next/link";
import {
  forgotPasswordAction,
  type ForgotPasswordState,
} from "@/app/actions/auth";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { Field, TextInput } from "@/components/Field";
import styles from "./AuthForm.module.css";

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(
    async (_prev: ForgotPasswordState, formData: FormData) =>
      forgotPasswordAction(formData),
    undefined,
  );

  return (
    <div className={styles.page}>
      <Card className={styles.card}>
        <p className={styles.brand}>Prospect Ninja</p>
        <h1 className={styles.title}>Forgot password</h1>
        {state?.message ? (
          <p className={styles.notice} role="status">
            {state.message}
          </p>
        ) : (
          <>
            <p className={styles.sub}>
              Enter your account email and we&apos;ll send you a link to set a
              new password.
            </p>
            {state?.error ? <p className={styles.error}>{state.error}</p> : null}
            <form action={action}>
              <Field label="Email">
                <TextInput
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                />
              </Field>
              <Button type="submit" block disabled={pending}>
                {pending ? "Sending…" : "Send reset link"}
              </Button>
            </form>
          </>
        )}
        <p className={styles.footer}>
          <Link href="/login">Back to sign in</Link>
        </p>
      </Card>
    </div>
  );
}
