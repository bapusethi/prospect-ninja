import { getApiUser } from "@/lib/session";

/** Lowercased emails from ADMIN_EMAILS (comma or whitespace separated). */
function adminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS ?? "")
      .split(/[\s,]+/)
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email) && adminEmails().has(email!.toLowerCase());
}

/**
 * The signed-in user and whether they may use /admin. The email is read from
 * the database (via getApiUser), so removing someone from ADMIN_EMAILS takes
 * effect on their next request. With ADMIN_EMAILS empty, nobody is an admin.
 */
export async function getAdminAccess() {
  const user = await getApiUser();
  return { user, isAdmin: Boolean(user && isAdminEmail(user.email)) };
}
