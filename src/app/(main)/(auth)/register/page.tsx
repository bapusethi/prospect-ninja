import { RegisterForm } from "@/components/RegisterForm";
import { signUpPlans } from "@/modules/billing/config";

// The plans depend on environment variables: read them per request, not at build time.
export const dynamic = "force-dynamic";

export default function RegisterPage() {
  return <RegisterForm plans={signUpPlans()} />;
}
