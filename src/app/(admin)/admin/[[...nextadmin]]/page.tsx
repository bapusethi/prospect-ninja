 import { PromisePageProps } from "@premieroctet/next-admin";
import { getNextAdminProps } from "@premieroctet/next-admin/appRouter";
import { NextAdmin } from "@premieroctet/next-admin/adapters/next";
import PageLoader from "@premieroctet/next-admin/pageLoader";
import prisma from "../../../../../prisma";
import options from "../../../../../nextAdminOptions";
import { notFound, redirect } from "next/navigation";
import { getAdminAccess } from "@/lib/admin";
import { prisma as db } from "@/lib/db";
import { ImpersonateButton } from "@/components/ImpersonateButton";
import { BillingPanel } from "@/components/admin/BillingPanel";
import panelStyles from "@/components/admin/BillingPanel.module.css";
import { InboxTagsPanel } from "@/components/admin/InboxTagsPanel";
import { LinkedinTypePanel } from "@/components/admin/LinkedinTypePanel";
import { JudgePanel } from "@/components/admin/JudgePanel";
import { latestBestOf } from "@/modules/ai/bestOf";
import { TestUnipileConnectionButton } from "@/components/TestUnipileConnectionButton";
import { UNIPILE_PROVIDER } from "@/modules/integrations/unipileAuth";
import { impersonationBlockReason } from "@/modules/impersonation/service";

export default async function AdminPage(props: PromisePageProps) {
  const { user, isAdmin, impersonating } = await getAdminAccess();
  if (!user) {
    redirect("/login?callbackUrl=/admin");
  }
  // Signed in but not in ADMIN_EMAILS: hide that /admin exists.
  if (!isAdmin) {
    notFound();
  }

  const params = await props.params;
  const searchParams = await props.searchParams;

  const nextAdminProps = await getNextAdminProps({
    params: params.nextadmin,
    searchParams,
    basePath: "/admin",
    apiBasePath: "/api/admin",
    prisma,
    options
  });

  const impersonateTarget = await userDetailTarget(params.nextadmin);
  const unipileConnectionId = await unipileConnectionDetailTarget(params.nextadmin);
  const outreachMessage = await outreachMessageDetailTarget(params.nextadmin);
  let disabledReason: string | null = null;
  if (impersonateTarget) {
    disabledReason = impersonationBlockReason(user, impersonateTarget);
    if (!disabledReason && impersonating) {
      disabledReason = `Stop impersonating ${impersonating.email} first.`;
    }
  }

  return (
    <>
      {impersonateTarget ? (
        <>
          <div className={panelStyles.stack}>
            <BillingPanel userId={impersonateTarget.id} />
            <LinkedinTypePanel userId={impersonateTarget.id} premium={impersonateTarget.linkedinPremium} />
            <InboxTagsPanel userId={impersonateTarget.id} />
          </div>
          <ImpersonateButton
            userId={impersonateTarget.id}
            email={impersonateTarget.email}
            disabledReason={disabledReason}
          />
        </>
      ) : null}
      {unipileConnectionId ? (
        <TestUnipileConnectionButton connectionId={unipileConnectionId} />
      ) : null}
      {outreachMessage ? (
        <JudgePanel record={latestBestOf(outreachMessage.auditEvents)} storedBody={outreachMessage.body} />
      ) : null}
      <NextAdmin pageLoader={<PageLoader />} {...nextAdminProps} />
    </>
  );
}

/** `[model, id]` on a record detail page, or null on lists and "new" pages. */
function detailSegments(param: string | string[] | undefined) {
  const segments = typeof param === "string" ? [param] : param;
  if (!segments || segments.length !== 2 || segments[1] === "new") {
    return null;
  }
  return { model: segments[0].toLowerCase(), id: segments[1] };
}

/** Spec 008, BO3-6: the message and its `generated` events on /admin/outreachMessage/{id}. */
async function outreachMessageDetailTarget(param: string | string[] | undefined) {
  const detail = detailSegments(param);
  if (detail?.model !== "outreachmessage") {
    return null;
  }
  return db.outreachMessage.findUnique({
    where: { id: detail.id },
    select: {
      body: true,
      auditEvents: {
        where: { action: "generated" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { action: true, metadata: true, createdAt: true },
      },
    },
  });
}

/** The row id on /admin/integrationConnection/{id} when it's a Unipile row, else null. */
async function unipileConnectionDetailTarget(param: string | string[] | undefined) {
  const detail = detailSegments(param);
  if (detail?.model !== "integrationconnection") {
    return null;
  }
  const row = await db.integrationConnection.findUnique({
    where: { id: detail.id },
    select: { id: true, provider: true },
  });
  return row?.provider === UNIPILE_PROVIDER ? row.id : null;
}

/** The user on /admin/user/{id} (spec 002, IMP-6), or null on any other page. */
async function userDetailTarget(param: string | string[] | undefined) {
  const segments = typeof param === "string" ? [param] : param;
  if (!segments || segments.length !== 2) {
    return null;
  }
  const [model, id] = segments;
  if (model.toLowerCase() !== "user" || id === "new") {
    return null;
  }
  return db.user.findUnique({
    where: { id },
    select: { id: true, email: true, linkedinPremium: true },
  });
}
