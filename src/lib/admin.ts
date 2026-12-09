import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/session";

export { isAdminEmail } from "@/lib/adminEmails";
import { isAdminEmail } from "@/lib/adminEmails";

/**
 * The signed-in user and whether they may use /admin. Always the real user,
 * never the one an admin is impersonating (spec 002, IMP-2). The email is read
 * from the database, so removing someone from ADMIN_EMAILS takes effect on
 * their next request. With ADMIN_EMAILS empty, nobody is an admin.
 */
export async function getAdminAccess() {
  const { realUser: user, impersonating } = await getSessionContext();
  return {
    user,
    isAdmin: Boolean(user && isAdminEmail(user.email)),
    impersonating,
  };
}

/**
 * Guard for admin API routes: the admin user, or the response to return
 * (401 signed out, 404 for non-admins, so /api/admin stays hidden).
 */
export async function requireAdminApi() {
  const { user, isAdmin } = await getAdminAccess();
  if (!user) {
    return { user: null, response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }) };
  }
  if (!isAdmin) {
    return { user: null, response: NextResponse.json({ error: "Not found." }, { status: 404 }) };
  }
  return { user, response: null };
}
