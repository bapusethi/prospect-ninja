/** Spec 002: admins can act as a normal user, with a tamper-proof cookie. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readImpersonation } from "@/modules/impersonation/cookie";
import { ImpersonationError, resolveEffectiveUser, startImpersonation, type SessionUser } from "@/modules/impersonation/service";
import { createUser, deleteCreatedUsers, hasDatabase } from "./support/db";

describe.skipIf(!hasDatabase)("admin impersonation", () => {
  let admin: SessionUser;
  let target: SessionUser;
  let plain: SessionUser;

  beforeAll(async () => {
    admin = await createUser("imp-admin");
    target = await createUser("imp-target");
    plain = await createUser("imp-plain");
    process.env.ADMIN_EMAILS = admin.email;
  });
  afterAll(async () => {
    delete process.env.ADMIN_EMAILS;
    await deleteCreatedUsers();
  });

  it("refuses a user who isn't an admin", async () => {
    const attempt = startImpersonation({ realUser: plain, impersonating: null }, target.id);

    await expect(attempt).rejects.toBeInstanceOf(ImpersonationError);
    await expect(attempt).rejects.toMatchObject({ status: 404 });
  });

  it("refuses impersonating yourself", async () => {
    await expect(startImpersonation({ realUser: admin, impersonating: null }, admin.id)).rejects.toMatchObject({
      status: 400,
    });
  });

  it("lets an admin act as a normal user", async () => {
    const { target: started, cookieValue } = await startImpersonation({ realUser: admin, impersonating: null }, target.id);
    const resolved = await resolveEffectiveUser(admin, cookieValue);

    expect(started.id).toBe(target.id);
    expect(resolved.user.id).toBe(target.id);
    expect(resolved.impersonating?.email).toBe(target.email);
  });

  it("ignores a tampered cookie", async () => {
    const { cookieValue } = await startImpersonation({ realUser: admin, impersonating: null }, target.id);
    const [adminId, , signature] = cookieValue.split(".");
    const swapped = `${adminId}.${plain.id}.${signature}`;

    expect(readImpersonation(swapped)).toBeNull();
    expect((await resolveEffectiveUser(admin, swapped)).user.id).toBe(admin.id);
    expect((await resolveEffectiveUser(admin, "garbage")).user.id).toBe(admin.id);
  });
});
