"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import styles from "./AppNav.module.css";
import {
  IconChart,
  IconHistory,
  IconLayoutDashboard,
  IconListChecks,
  IconLogOut,
  IconMegaphone,
  IconMessage,
  IconNinjaMark,
  IconPanelLeft,
  IconSettings,
  IconUser,
  IconUsers,
} from "./icons";

const primaryLinks = [
  { href: "/dashboard", label: "Dashboard", Icon: IconLayoutDashboard },
  { href: "/targeting", label: "Campaigns", Icon: IconMegaphone },
  { href: "/prospects", label: "Prospects", Icon: IconUsers },
  { href: "/drafts", label: "Draft Queue", Icon: IconListChecks },
  { href: "/inbox", label: "Inbox", Icon: IconMessage },
];

const secondaryLinks = [
  { href: "/analytics", label: "Analytics", Icon: IconChart },
  { href: "/history", label: "Activity History", Icon: IconHistory },
  { href: "/settings", label: "Settings", Icon: IconSettings },
];

const STORAGE_KEY = "pn-sidebar-collapsed";

export function AppNav({
  children,
  userLabel,
  badges = {},
}: {
  children: React.ReactNode;
  userLabel: string;
  /** Counts shown next to nav links, keyed by href. */
  badges?: Record<string, number>;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(STORAGE_KEY) === "1");
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  function isActive(href: string) {
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  const current =
    [...primaryLinks, ...secondaryLinks].find(({ href }) => isActive(href))?.label ??
    pageLabel(pathname);

  function renderLinks(
    links: typeof primaryLinks,
    section?: string,
  ) {
    return (
      <>
        {section ? <div className={styles.sectionLabel}>{section}</div> : null}
        {links.map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={href}
            className={`${styles.link} ${isActive(href) ? styles.active : ""}`}
            title={label}
          >
            <span className={styles.linkIcon}>
              <Icon size={18} />
            </span>
            <span className={styles.linkLabel}>{label}</span>
            {badges[href] ? (
              <span className={styles.linkBadge}>{badges[href]}</span>
            ) : null}
          </Link>
        ))}
      </>
    );
  }

  return (
    <div
      className={`${styles.shell} ${collapsed ? styles.shellCollapsed : ""}`}
      suppressHydrationWarning
    >
      <div className={styles.mobileBar}>
        <div className={styles.mobileBrand}>
          <IconNinjaMark size={26} />
          <span>
            Prospect Ninja<span className={styles.brandDot}>.</span>
          </span>
        </div>
        <button
          type="button"
          className={styles.menuBtn}
          aria-label={mobileOpen ? "Close menu" : "Open menu"}
          onClick={() => setMobileOpen((open) => !open)}
        >
          <IconPanelLeft size={18} />
        </button>
      </div>

      {mobileOpen ? (
        <button
          type="button"
          className={styles.mobileOverlay}
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}

      <aside
        className={`${styles.sidebar} ${mobileOpen ? styles.sidebarOpen : ""}`}
      >
        <div className={styles.brandRow}>
          <Link href="/dashboard" className={styles.brand} title="Prospect Ninja">
            <IconNinjaMark size={26} />
            <span className={styles.brandName}>
              Prospect Ninja<span className={styles.brandDot}>.</span>
            </span>
          </Link>
        </div>

        <nav className={styles.nav} aria-label="Primary">
          {renderLinks(primaryLinks, "Workspace")}
          {renderLinks(secondaryLinks, "Insights")}
        </nav>

        <div className={styles.user}>
          <div className={styles.userMeta}>
            <span className={styles.avatar}>
              {userLabel.slice(0, 1).toUpperCase() || <IconUser size={16} />}
            </span>
            <span className={styles.userText}>
              <span className={styles.userEmail}>{userLabel}</span>
              <span className={styles.userRole}>Signed in</span>
            </span>
          </div>
          {/* POST form, not <Link>: Link prefetches its href, which would sign the user out. */}
          <form action="/api/auth/logout" method="post">
            <button className={styles.signOut} type="submit" title="Sign out">
              <IconLogOut size={15} />
              <span>Sign out</span>
            </button>
          </form>
        </div>
      </aside>

      <div className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.crumbs}>
            <button
              type="button"
              className={styles.topbarToggle}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              onClick={toggleCollapsed}
            >
              <IconPanelLeft size={16} />
            </button>
            <span className={styles.topbarDivider} />
            <span className={styles.crumbMuted}>Workspace</span>
            <span className={styles.crumbSep}>/</span>
            <span>{current}</span>
          </div>
          <span className={styles.topbarRight}>
            <span className={styles.statusDot} />
            Your outreach workspace
          </span>
        </header>
        <div className={styles.content}>{children}</div>
      </div>
    </div>
  );
}

/** Breadcrumb label for pages that aren't in the nav, e.g. /billing → "Billing". */
function pageLabel(pathname: string): string {
  const segment = pathname.split("/").filter(Boolean)[0] ?? "";
  const label = segment.replaceAll("-", " ");
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Dashboard";
}
