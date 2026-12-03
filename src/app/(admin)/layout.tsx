import type { Metadata } from "next";
import "../../../nextAdminCss.css";

export const metadata: Metadata = {
  title: "Prospect Ninja Admin",
};

/**
 * Root layout for /admin, separate from the app's (main) layout so next-admin's
 * Tailwind styles never load on app pages. Moving between the two root layouts
 * is a full page load, which drops the other side's CSS.
 */
export default function AdminRootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // next-admin uses next-themes for dark mode, which sets a class on <html>.
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
