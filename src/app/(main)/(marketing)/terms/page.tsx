import type { Metadata } from "next";
import { LegalPage } from "@/components/marketing/LegalPage";
import { marketingMetadata } from "@/components/marketing/metadata";

// What is shown depends on environment variables: read them per request, not at build time.
export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  return marketingMetadata("terms", "Terms and Conditions", "The terms for using Prospects37.");
}

export default function TermsPage() {
  return <LegalPage id="terms" />;
}
