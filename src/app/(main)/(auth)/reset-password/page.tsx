import Link from "next/link";
import { Card } from "@/components/Card";
import styles from "@/components/AuthForm.module.css";
import { ResetPasswordForm } from "@/components/ResetPasswordForm";
import { isPrismaUnavailable } from "@/lib/db";
import { checkResetToken, ResetTokenError } from "@/modules/auth/passwordReset";

export const runtime = "nodejs";

/** Spec 005, PWR-6. The token is checked on load; a bad one gets no form. */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";

  let problem: string | null = null;
  try {
    await checkResetToken(token);
  } catch (error) {
    if (error instanceof ResetTokenError) {
      problem = error.message;
    } else if (isPrismaUnavailable(error)) {
      problem = "Database is temporarily unavailable. Try again in a moment.";
    } else {
      throw error;
    }
  }

  if (problem) {
    return (
      <div className={styles.page}>
        <Card className={styles.card}>
          <p className={styles.brand}>Prospect Ninja</p>
          <h1 className={styles.title}>Reset password</h1>
          <p className={styles.error}>{problem}</p>
          <p className={styles.footer}>
            <Link href="/forgot-password">Request a new link</Link>
          </p>
        </Card>
      </div>
    );
  }

  return <ResetPasswordForm token={token} />;
}
