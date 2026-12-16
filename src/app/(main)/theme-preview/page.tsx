import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { auth } from "@/auth";
import { ThemePreview } from "@/components/theme/ThemePreview";
import { isAdminEmail } from "@/lib/adminEmails";
import { appTheme } from "@/lib/theme";

export const metadata: Metadata = { title: "Themes" };

/** Compare the APP_THEME options. Open to anyone in development; admins only in production. */
export default async function ThemePreviewPage() {
  if (process.env.NODE_ENV === "production") {
    const session = await auth();
    if (!isAdminEmail(session?.user?.email)) {
      notFound();
    }
  }
  return <ThemePreview current={appTheme()} />;
}
