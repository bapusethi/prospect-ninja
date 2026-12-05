import type { Metadata } from "next";
import { AppNav } from "@/components/AppNav";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import { getSessionContext, requireUser } from "@/lib/session";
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
  const user = await requireUser();
  const { impersonating } = await getSessionContext();
  const draftCount = await countDraftQueue(user.id);
  const nav = (
    <AppNav
      userLabel={user.email}
      badges={{ "/drafts": draftCount }}
    >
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
