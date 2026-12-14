import dns from "node:dns";

dns.setDefaultResultOrder("ipv4first");

// Spec 005, PWR-5: warn at startup when EMAIL_FROM isn't on the AUTH_URL domain.
void import("@/lib/email").then(({ warnIfEmailFromMismatch }) => warnIfEmailFromMismatch());
