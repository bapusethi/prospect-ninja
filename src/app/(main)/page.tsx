import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { HomeContent } from "@/components/marketing/HomeContent";
import { MarketingShell } from "@/components/marketing/MarketingShell";
import { marketingMetadata } from "@/components/marketing/metadata";
import { pageStatus } from "@/config/marketing";

export function generateMetadata(): Metadata {
  return marketingMetadata(
    "home",
    "LinkedIn outreach you approve",
    "Find prospects on LinkedIn, get a personal draft for each one, and approve every message before it's sent.",
  );
}

/** Spec 011, WEB-1: the public home page, or the login page while it isn't approved. */
export default async function HomePage() {
  const session = await auth();
  if (session?.user) {
    redirect("/dashboard");
  }
  const status = pageStatus("home");
  if (status === "hidden") {
    redirect("/login");
  }
  return (
    <MarketingShell status={status}>
      <HomeContent showPricing={pageStatus("pricing") !== "hidden"} />
    </MarketingShell>
  );
}
