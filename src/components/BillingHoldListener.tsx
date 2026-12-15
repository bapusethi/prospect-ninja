"use client";

import { useEffect } from "react";

/**
 * Spec 006, PAY-6: when any /api/v1 call answers 402 `billing_required`, show
 * the hold screen instead of a generic error. The page reloads (the server
 * renders the hold screen) and the caller's promise never settles, so no error
 * toast flashes first. The server is the gate; this is only presentation.
 */
export function BillingHoldListener() {
  useEffect(() => {
    const original = window.fetch;
    let reloading = false;
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await original(...args);
      if (response.status !== 402) {
        return response;
      }
      const input = args[0];
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        window.location.href,
      );
      if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/v1/")) {
        return response;
      }
      const body = (await response.clone().json().catch(() => null)) as { code?: string } | null;
      if (body?.code !== "billing_required") {
        return response;
      }
      if (!reloading) {
        reloading = true;
        window.location.reload();
      }
      return new Promise<Response>(() => {});
    };
    return () => {
      window.fetch = original;
    };
  }, []);
  return null;
}
