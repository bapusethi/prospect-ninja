import type { ReactNode } from "react";
import styles from "./Badge.module.css";

export function Badge({
  status,
  children,
}: {
  status: string;
  children?: ReactNode;
}) {
  const className = styles[status as keyof typeof styles] ?? styles.draft;
  const text = status.replaceAll("_", " ");
  const label = children ?? text.charAt(0).toUpperCase() + text.slice(1);
  return <span className={`${styles.badge} ${className}`}>{label}</span>;
}
