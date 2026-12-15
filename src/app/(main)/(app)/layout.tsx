import type { Metadata } from "next";
import { AppNav } from "@/components/AppNav";
import { BillingBanner } from "@/components/BillingBanner";
import { BillingHoldListener } from "@/components/BillingHoldListener";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import { getRequestBilling, getSessionContext, requireUser } from "@/lib/session";
import { countDraftQueue } from "@/modules/outreach/service";

/** While impersonating, prefix the tab title with who you're viewing as (IMP-3). */
export async function generateMetadata(): Promise<Metadata> {
  const { impersonating } = await getSessionContext();
  if (!impersonating) {
    return {};
  }
  const prefix = `[As ${impersonating.email}]`;
  return { title: { template: `${prefix} %s`, default: `${prefix} Prospect Ninja` } };
}

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The hold check itself is in (active)/layout.tsx: /billing and /settings
  // sit outside that group and stay open on hold (spec 006, PAY-5).
  const user = await requireUser({ allowOnHold: true });
  const { impersonating } = await getSessionContext();
  const [draftCount, billing] = await Promise.all([countDraftQueue(user.id), getRequestBilling()]);
  const nav = (
    <AppNav
      userLabel={user.email}
      badges={{ "/drafts": draftCount }}
    >
      <BillingHoldListener />
      <BillingBanner billing={billing} />
      {children}
    </AppNav>
  );
  if (!impersonating) {
    return nav;
  }
  return (
    <div style={{ "--impersonation-offset": "40px" } as React.CSSProperties}>
      <ImpersonationBanner name={impersonating.name} email={impersonating.email} />
      {nav}
    </div>
  );
}
