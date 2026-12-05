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
        <ImpersonateButton
          userId={impersonateTarget.id}
          email={impersonateTarget.email}
          disabledReason={disabledReason}
        />
      ) : null}
      <NextAdmin pageLoader={<PageLoader />} {...nextAdminProps} />
    </>
  );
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
    select: { id: true, email: true },
  });
}
