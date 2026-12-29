import type { Metadata } from "next";
import { LegalPage } from "@/components/marketing/LegalPage";
import { marketingMetadata } from "@/components/marketing/metadata";

// What is shown depends on environment variables: read them per request, not at build time.
export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  return marketingMetadata("privacy", "Privacy Policy", "How Prospects37 handles personal information.");
}

export default function PrivacyPage() {
  return <LegalPage id="privacy" />;
}
