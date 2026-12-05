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
