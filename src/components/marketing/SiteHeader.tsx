"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { IconNinjaMark } from "@/components/icons";
import { ButtonLink } from "./ButtonLink";
import styles from "./marketing.module.css";

export type SiteLink = { href: string; label: string };

/** The section a link stands for on the home page: "/#questions" and "/pricing" → "questions", "pricing". */
const sectionId = (href: string) => href.split("#")[1] ?? href.slice(1);

/**
 * The floating navigation bar. Runs in the browser, so it gets its links as
 * props: importing the settings here would put unapproved content in the bundle.
 */
export function SiteHeader({
  brand,
  links,
  loginHref,
  registerHref,
}: {
  brand: string;
  links: SiteLink[];
  loginHref: string;
  registerHref: string;
}) {
  const pathname = usePathname();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pill, setPill] = useState<CSSProperties>({ opacity: 0 });
  const nav = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // On the home page, the link of the section in the middle of the screen is active.
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setSection((current) =>
            entry.isIntersecting ? entry.target.id : current === entry.target.id ? null : current,
          );
        }
      },
      { rootMargin: "-45% 0px -54% 0px" },
    );
    if (pathname === "/") {
      document.querySelectorAll("main section[id]").forEach((element) => observer.observe(element));
    }
    return () => {
      observer.disconnect();
      setSection(null);
    };
  }, [pathname]);

  const active = links.find((link) => link.href === pathname || sectionId(link.href) === section)?.href ?? null;
  const target = hovered ?? active;

  // One pill slides between the links, to the hovered one or back to the active one.
  useEffect(() => {
    const link = [...(nav.current?.querySelectorAll("a") ?? [])].find((a) => a.getAttribute("href") === target);
    setPill((current) =>
      link ? { opacity: 1, width: link.offsetWidth, transform: `translateX(${link.offsetLeft}px)` } : { ...current, opacity: 0 },
    );
  }, [target]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!header.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const items = links.map((link) => (
    <Link
      key={link.href}
      href={link.href}
      aria-current={pathname === link.href ? "page" : link.href === active ? "true" : undefined}
      onPointerEnter={() => setHovered(link.href)}
      onClick={() => setOpen(false)}
    >
      {link.label}
    </Link>
  ));

  return (
    <header ref={header} className={styles.header} data-scrolled={scrolled} data-open={open}>
      <div className={styles.bar}>
        <Link href="/" className={styles.logo} onClick={() => setOpen(false)}>
          <IconNinjaMark size={28} />
          {brand}
        </Link>
        <nav ref={nav} className={styles.nav} aria-label="Main" onPointerLeave={() => setHovered(null)}>
          <span className={styles.pill} style={pill} aria-hidden />
          {items}
        </nav>
        <div className={styles.headerActions}>
          <ButtonLink href={loginHref} variant="quiet">
            Log in
          </ButtonLink>
          <span className={styles.desktopOnly}>
            <ButtonLink href={registerHref} variant="ink">
              Get started
            </ButtonLink>
          </span>
          <button
            ref={toggle}
            type="button"
            className={styles.menuButton}
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((value) => !value)}
          >
            <span />
            <span />
          </button>
        </div>
      </div>
      <nav id="site-menu" className={styles.menu} aria-label="Mobile">
        {items}
        <ButtonLink href={registerHref} variant="ink" size="large">
          Get started
        </ButtonLink>
      </nav>
    </header>
  );
}
