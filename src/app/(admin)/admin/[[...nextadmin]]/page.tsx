 import { PromisePageProps } from "@premieroctet/next-admin";
import { getNextAdminProps } from "@premieroctet/next-admin/appRouter";
import { NextAdmin } from "@premieroctet/next-admin/adapters/next";
import PageLoader from "@premieroctet/next-admin/pageLoader";
import prisma from "../../../../../prisma";
import options from "../../../../../nextAdminOptions";
import { notFound, redirect } from "next/navigation";
import { getAdminAccess } from "@/lib/admin";

export default async function AdminPage(props: PromisePageProps) {
  const { user, isAdmin } = await getAdminAccess();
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

  return (
    <NextAdmin pageLoader={<PageLoader />} {...nextAdminProps} />
  );
}
