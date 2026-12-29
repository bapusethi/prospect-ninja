import Link from "next/link";
import type { ReactNode } from "react";
import { IconArrowRight } from "@/components/icons";
import styles from "./marketing.module.css";

/** A link that looks like a button. Goes through Next only for pages on this site. */
export function ButtonLink({
  href,
  variant = "primary",
  size = "normal",
  children,
}: {
  href: string;
  /** primary: the orange call to action. ink: charcoal. secondary: outlined. quiet: text only. */
  variant?: "primary" | "ink" | "secondary" | "quiet";
  size?: "normal" | "large";
  children: ReactNode;
}) {
  const className = [styles.button, styles[variant], size === "large" ? styles.large : ""].join(" ");
  const content = (
    <>
      {children}
      {variant === "primary" ? <IconArrowRight size={18} /> : null}
    </>
  );
  return href.startsWith("/") ? (
    <Link href={href} className={className}>
      {content}
    </Link>
  ) : (
    <a href={href} className={className}>
      {content}
    </a>
  );
}
