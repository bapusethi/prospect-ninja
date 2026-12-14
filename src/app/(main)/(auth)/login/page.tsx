import { LoginForm } from "@/components/LoginForm";
import { RESET_SUCCESS_MESSAGE } from "@/modules/auth/passwordReset";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; callbackUrl?: string; reset?: string }>;
}) {
  const params = await searchParams;
  const configError =
    params.error === "Configuration"
      ? "Server auth is misconfigured. In Vercel, set AUTH_SECRET (32+ characters) and AUTH_URL to this deployment URL."
      : undefined;
  const callbackUrl =
    params.callbackUrl &&
    params.callbackUrl.startsWith("/") &&
    !params.callbackUrl.startsWith("//")
      ? params.callbackUrl
      : undefined;
  const notice = params.reset === "1" ? RESET_SUCCESS_MESSAGE : undefined;
  return (
    <LoginForm
      configError={configError}
      callbackUrl={callbackUrl}
      notice={notice}
    />
  );
}
