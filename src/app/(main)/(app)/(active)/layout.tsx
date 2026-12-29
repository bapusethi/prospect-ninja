import { HoldScreen } from "@/components/HoldScreen";
import { getRequestBilling, requireUser } from "@/lib/session";

/**
 * Spec 006, PAY-5/PAY-6: every app page in this group is replaced by the hold
 * screen while the effective user (including an impersonated one) is on hold.
 * /billing and /settings live outside the group: that is the allow-list.
 * The page is not rendered at all, so none of its data is loaded.
 */
export default async function ActiveLayout({ children }: { children: React.ReactNode }) {
  const billing = await getRequestBilling();
  if (billing?.state === "on_hold") {
    const user = await requireUser({ allowOnHold: true });
    return <HoldScreen billing={billing} userId={user.id} />;
  }
  return children;
}
