import { ForgotPasswordForm } from "@/components/ForgotPasswordForm";

// The reset email is sent with Nodemailer, which needs Node.js (spec 005, PWR-1).
export const runtime = "nodejs";

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />;
}
