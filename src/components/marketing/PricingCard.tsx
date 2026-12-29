import { IconCheck } from "@/components/icons";
import { appUrl, MARKETING, priceLabel } from "@/config/marketing";
import { PLANS } from "@/config/plans";
import { ButtonLink } from "./ButtonLink";
import styles from "./marketing.module.css";

const FEATURES = [
  "LinkedIn search from your own account",
  `Up to ${PLANS.starter.prospectsPerCampaignPerDay} new prospects a day for each campaign`,
  "AI match scores with reasons",
  "Personalised drafts for you to edit and approve",
  `Up to ${PLANS.starter.connectionRequestsPerUserPerDay} approvals a day`,
  "An inbox for replies and accepted connections",
];

/** WEB-3. Render only when pricing isn't hidden. */
export function PricingCard() {
  const { pricing } = MARKETING;
  return (
    <div className={`${styles.card} ${styles.priceCard}`}>
      <div className={styles.priceMain}>
        <p className={styles.price}>
          <strong>{priceLabel(pricing)}</strong> a month
        </p>
        <p>Starts with a {pricing.pilotDays}-day free pilot.</p>
        {pricing.approved && pricing.currency ? null : (
          <p className={styles.unconfirmed}>Proposed price. Amount, currency and pilot still to be confirmed.</p>
        )}
        <ButtonLink href={appUrl("/register")} size="large">
          Start your free pilot
        </ButtonLink>
      </div>
      <ul className={styles.features}>
        {FEATURES.map((feature) => (
          <li key={feature}>
            <IconCheck size={18} />
            {feature}
          </li>
        ))}
      </ul>
    </div>
  );
}
