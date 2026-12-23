"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { WAIT_REASON, waitText } from "@/modules/limits/invitationText";

export type RequestLimitNumbers = { perDay: number; perWeek: number };

const noSubscription = () => () => {};

/** When a waiting message is tried again: UTC on the server, then the user's own time zone. */
function formatWhen(value: string, dateOnly: boolean, inUtc: boolean): string {
  const date = new Intl.DateTimeFormat(inUtc ? "en-AU" : undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(dateOnly ? {} : { hour: "numeric", minute: "2-digit" }),
    ...(inUtc ? { timeZone: "UTC" } : {}),
  }).format(new Date(value));
  return inUtc && !dateOnly ? `${date} UTC` : date;
}

/** Why an approved message hasn't gone out, and when the app will send it (spec 010, PLN-8). */
export function SendStateNote({
  reason,
  sendAfter,
  limits,
}: {
  reason: string | null;
  /** ISO time. */
  sendAfter: string | null;
  limits: RequestLimitNumbers;
}) {
  const inBrowser = useSyncExternalStore(noSubscription, () => true, () => false);
  const when = sendAfter ? formatWhen(sendAfter, reason === WAIT_REASON.weekly, !inBrowser) : "";
  return (
    <>
      {waitText(reason, when, limits)}
      {reason === WAIT_REASON.gaveUp ? (
        <>
          {" "}
          <Link href="/send">Open the Send page</Link>
        </>
      ) : null}
    </>
  );
}

/** Reloads the page's data every so often while messages are being sent in the background. */
export function RefreshWhileSending({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(() => router.refresh(), 20_000);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
