import Link from "next/link";
import type { ReactNode } from "react";
import { appUrl, MARKETING, pageStatus, type PageStatus } from "@/config/marketing";
import styles from "./marketing.module.css";
import { SiteHeader } from "./SiteHeader";

/** Header, footer and draft notice. Links only to pages that can be opened. */
export function MarketingShell({ status, children }: { status: PageStatus; children: ReactNode }) {
  const shown = (page: Parameters<typeof pageStatus>[0]) => pageStatus(page) !== "hidden";
  const home = shown("home");
  const nav = [
    home && { href: "/#how-it-works", label: "How it works" },
    shown("pricing") && { href: "/pricing", label: "Pricing" },
    home && { href: "/#questions", label: "Questions" },
  ].filter((link) => link !== false);
  const legal = [
    shown("privacy") && { href: "/privacy", label: "Privacy Policy" },
    shown("terms") && { href: "/terms", label: "Terms and Conditions" },
  ].filter((link) => link !== false);

  return (
    <div className={styles.site}>
      <SiteHeader
        brand={MARKETING.brand}
        links={nav}
        loginHref={appUrl("/login")}
        registerHref={appUrl("/register")}
      />
      <main className={styles.main}>
        {status === "draft" ? (
          <p className={styles.draft}>Draft for review. This page is not approved and isn&apos;t public.</p>
        ) : null}
        {children}
      </main>
      <footer className={styles.footer}>
        <div className={`${styles.wrap} ${styles.footerRow}`}>
          <span className={styles.footerBrand}>{MARKETING.brand}</span>
          <nav className={styles.footerLinks} aria-label="Footer">
            {[...nav, ...legal].map((link) => (
              <Link key={link.href} href={link.href}>
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
