# Stripe and billing setup

How to set up Stripe and the billing environment variables for **development** (Stripe test mode, on your machine) and **production** (Stripe live mode, on Vercel). For how billing behaves, see the *Billing* section of the [README](../README.md) and [spec 006](../specs/006-payment-firewall.md).

## How it fits together

- Users pick a plan, **Starter** (AUD $99/month) or **Growth**, and pay through **Stripe Checkout**, and manage their card, invoices and cancellation in the **Stripe Customer Portal**. Card details never reach our servers.
- Stripe tells the app what happened through **webhooks** sent to `/api/webhooks/stripe`. The webhooks are the source of truth: a user counts as paid only once the webhook has arrived.
- A user is billed only if they have a **free period end date**. New sign-ups get one (sign-up + 7 days) when `BILLING_ENFORCED=true`. Admins give existing users one in `/admin`.
- Each plan is its own Stripe **product**. The product a user subscribes to decides their plan, and the prices shown in the app are read from Stripe. Limits are in `src/config/plans.ts`.
- Without `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` and `STRIPE_WEBHOOK_SECRET`, billing is off for everyone: no banners, no holds, no emails.

## Environment variables

| Variable | Required | Development | Production |
| --- | --- | --- | --- |
| `STRIPE_SECRET_KEY` | For billing | Test key, `sk_test_…` | Live key, `sk_live_…` |
| `STRIPE_PRICE_ID` | For billing | The Starter price in test mode, `price_…` | The Starter price in live mode, `price_…` (a different ID) |
| `STRIPE_PRICE_ID_GROWTH` | No | The Growth price in test mode, `price_…` | The Growth price in live mode. **Leave it unset until spec 010 part 3 (sending limits) is live.** Without it, Growth isn't offered |
| `STRIPE_WEBHOOK_SECRET` | For billing | Printed by `stripe listen`, `whsec_…` | Signing secret of the production webhook endpoint, `whsec_…` |
| `BILLING_ENFORCED` | No (default `false`) | `true` to test new sign-ups being billed | `true` once you're ready to bill new sign-ups |
| `FREE_PERIOD_DAYS` | No (default `7`) | Leave unset | Leave unset |
| `PAYMENT_GRACE_DAYS` | No (default `30`) | Leave unset | Leave unset |

Billing also uses these existing settings:

- **`AUTH_URL`.** Stripe sends users back to `{AUTH_URL}/billing` after Checkout and the Portal. Use `http://localhost:3000` in development, and the public domain in production.
- **`ADMIN_EMAILS`.** Admins are never billed. Only admins can open the Billing panel and run the bulk end-date action.
- **`SMTP_*`.** Billing emails (reminder, hold, payment failed and so on) go out over the SMTP setup used for password reset. With `SMTP_HOST` empty, they're printed in the server output instead of sent.

All of these are server-only. Never commit them, and never expose them in client code.

**Test mode and live mode are separate.** Stripe keeps a separate product, price, Customer Portal configuration and webhook endpoint for each mode. Do the dashboard steps once in test mode for development, and again in live mode for production.

---

## Development (Stripe test mode)

### 1. Set up Stripe

In the [Stripe dashboard](https://dashboard.stripe.com), switch on **Test mode** (top right).

1. **Create the Starter product and price.**
   1. Go to **Product catalogue → Add product**.
   2. Name it `Prospect Ninja Starter` and choose **Recurring**, **AUD 99.00**, **Monthly**. Save.
   3. Open the product and copy the **price ID** under *Pricing* (`price_…`). This is `STRIPE_PRICE_ID`. Use the price ID, not the product ID (`prod_…`).

   Then **create the Growth product** the same way, as a **separate product** (`Prospect Ninja Growth`) with its own monthly price. Its price ID is `STRIPE_PRICE_ID_GROWTH`. Don't add the Growth price to the Starter product: the app tells plans apart by product.
2. **Configure the Customer Portal.** Go to **Settings → Billing → Customer portal** and turn on:
   - customers can update their **payment methods**;
   - **invoice history** is shown;
   - customers can **cancel subscriptions**, at the **end of the billing period**.

   Leave **switching plans** off: how paying users change plan isn't decided yet (spec 010, PLN-6).

   Then click **Save**. Until the portal is saved, **Manage billing** in the app fails.
3. **Copy the secret key.** Go to **Developers → API keys** and copy the **Secret key** (`sk_test_…`). This is `STRIPE_SECRET_KEY`.

### 2. Forward webhooks with the Stripe CLI

```bash
brew install stripe/stripe-cli/stripe
stripe login
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

`stripe listen` prints a webhook signing secret (`whsec_…`). This is `STRIPE_WEBHOOK_SECRET`. Keep the command running while you test: without it, Checkout succeeds at Stripe but the app never hears about it.

### 3. Add the variables to `.env.local`

```bash
BILLING_ENFORCED="true"
STRIPE_SECRET_KEY="sk_test_…"
STRIPE_PRICE_ID="price_…"           # Starter
STRIPE_PRICE_ID_GROWTH="price_…"    # Growth
STRIPE_WEBHOOK_SECRET="whsec_…"   # from stripe listen
AUTH_URL="http://localhost:3000"
```

Leave `SMTP_HOST` empty if you don't want test emails actually sent. Then restart the dev server (`npm run dev`).

### 4. Try it

1. Register a new account and pick a plan to try. With `BILLING_ENFORCED=true`, it gets 7 free days and a **Free period: 7 days left** banner.
2. Go to **Billing**, choose a plan and pay with a test card:

| Card number | Result |
| --- | --- |
| `4242 4242 4242 4242` | Payment succeeds |
| `4000 0000 0000 0341` | Card is saved, but later charges fail. Use it to test the failed-payment banner and the 30-day grace |
| `4000 0000 0000 9995` | Declined at Checkout (insufficient funds) |

Use any future expiry date, any CVC and any postcode.

- **During the free period,** the card is saved and you're charged when the free period ends. The banner disappears.
- **To charge now instead of at the end of the free period:**
  ```bash
  stripe subscriptions update sub_… --trial-end now
  ```
  The `sub_…` ID is under **Customers** in the Stripe dashboard. With the `…0341` card, that charge fails: you get the *We couldn't charge your card* banner and the payment-failed email.
- **To test the hold,** use the user's **Billing** panel in `/admin/user/{id}` and **Set date** to yesterday. The app then shows the hold screen until you pay.
- **To cancel,** use **Billing → Manage billing → Cancel**. You keep access until the end of the paid period.

The hourly emails (reminder 2 days before the end, hold started, grace ending) are sent by the `billing/sweep` Inngest job. To see them locally, run the Inngest dev server (`npx inngest-cli@latest dev`) alongside `npm run dev`. Everything else works without it.

---

## Production (Stripe live mode)

### 1. Set up Stripe in live mode

Switch **Test mode** off, then:

1. **Create the products and prices** as in development, and copy the live **price IDs**. If you already have the AUD $99 product, keep it: it is Starter, and its subscribers become Starter users.
2. **Configure the Customer Portal** as in development: payment methods, invoice history, cancel at the end of the billing period, no plan switching. Click **Save**.
3. **Set the failed-payment retries.**
   1. Go to **Settings → Billing → Revenue recovery → Retries**.
   2. Retry failed payments for **1 month**.
   3. When all retries fail, **cancel the subscription**.

   The app puts the user on hold 30 days after the first failed charge whatever Stripe does. This setting makes Stripe stop retrying at about the same time.
4. **Add the webhook endpoint.**
   1. Go to **Developers → Webhooks → Add endpoint**.
   2. Endpoint URL: `https://YOUR-DOMAIN/api/webhooks/stripe` (your `AUTH_URL` + `/api/webhooks/stripe`). Use the production domain, not a Vercel preview URL.
   3. Select exactly these events:
      - `checkout.session.completed`
      - `customer.subscription.created`
      - `customer.subscription.updated`
      - `customer.subscription.deleted`
      - `invoice.paid`
      - `invoice.payment_failed`
   4. Save, then click **Reveal** under *Signing secret* and copy it (`whsec_…`).
5. **Copy the live secret key** from **Developers → API keys** (`sk_live_…`). Store it somewhere safe: the dashboard may only show it once.

### 2. Set the Vercel environment variables

In the Vercel project, under **Settings → Environment Variables**, environment **Production**:

| Variable | Value |
| --- | --- |
| `STRIPE_SECRET_KEY` | `sk_live_…` |
| `STRIPE_PRICE_ID` | the live Starter `price_…` |
| `STRIPE_PRICE_ID_GROWTH` | the live Growth `price_…`, once the sending limits are live |
| `STRIPE_WEBHOOK_SECRET` | the endpoint's signing secret, `whsec_…` |
| `BILLING_ENFORCED` | `true` |

Also check that `AUTH_URL` is the production domain, `ADMIN_EMAILS` lists your admins, and the `SMTP_*` variables are set so billing emails are delivered.

The hourly billing emails need Inngest to be connected to the production deployment, the same as for scheduled discovery.

Don't put live keys in **Preview** or **Development** environments. Use test keys there, or leave the `STRIPE_*` variables unset so billing stays off.

### 3. Deploy and check

1. Redeploy so the new variables take effect.
2. Sign up with a fresh account. It should show **Free period: 7 days left**, and choosing a plan on **Billing** should open Stripe Checkout.

3. After the first real payment, open the webhook endpoint in Stripe: every delivery should show a **200** response. If your dashboard offers **Send test event**, you can check this earlier: any test event should get a **200**, and the app ignores it because no user matches.

From now on, every new sign-up has a 7-day free period and is billed.

### 4. Start billing existing users

Existing users have no end date, so they aren't billed until you give them one.

1. In `/admin/user`, apply the filter **No end date (not billed)**.
2. Tick the users, then choose **Set free period end…**. Pick a date (for example a week from today), add an optional note, and confirm.
3. Each user gets a *"Prospect Ninja is moving to a paid plan"* email with their date, straight away. Resend's free tier sends at most 100 emails a day, so do no more than about 90 users a day.

### Changing a price or a user's plan

- **Raise a price:** add the new price to the **same product**, then update the environment variable and redeploy. Existing subscribers stay on their old price and keep their plan.
- **Move a paying user to the other plan:** change the product on their subscription in the Stripe dashboard. The app follows within seconds, and the new limits start at the next 00:00 UTC.
- **Give someone Growth without charging for it:** use the **Billing** panel in `/admin/user/{id}`. That changes limits only.

### Turning billing off

- **Stop billing new sign-ups:** set `BILLING_ENFORCED=false` and redeploy. Users who already have an end date are still billed.
- **Stop billing everyone at once:** remove the `STRIPE_*` variables and redeploy. Everyone becomes exempt, and nobody can be put on hold. Their dates and subscriptions are kept, so restoring the variables brings everything back as it was.

  While the variables are removed, the app can't verify Stripe's webhooks and refuses them with **400**. Stripe retries failed deliveries for up to 3 days, so restore the variables within that time. Otherwise, subscription changes made in the meantime (for example a cancellation) won't reach the app.

---

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| The Billing page says *Billing is not enabled* | `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` or `STRIPE_WEBHOOK_SECRET` is missing, the user has no end date, or the user is an admin |
| Growth isn't offered | `STRIPE_PRICE_ID_GROWTH` isn't set, or the app wasn't redeployed after setting it |
| The plan form shows no prices | The app can't read a price from Stripe. The server log has the reason after `[billing] could not read the … price` |
| Paid, but the plan didn't change | The subscription is for a product the app doesn't know. The log says `unknown product (prod_…)`. Check both price IDs |
| Choosing a plan says *Stripe is unavailable* | Stripe rejected the request. The server log has the reason after `[billing] Stripe request failed`: often a product ID used instead of a price ID, or a test price used with a live key (or the other way round) |
| **Manage billing** says *Stripe is unavailable* | The Customer Portal isn't saved in this mode (test or live) |
| Paid in Stripe, but the app still shows the banner or hold screen | The webhook isn't arriving. Check Stripe's webhook deliveries: a **404** means a wrong URL (it must end in `/api/webhooks/stripe`); a **400** means `STRIPE_WEBHOOK_SECRET` doesn't match this endpoint's signing secret. Locally, check that `stripe listen` is running |
| Webhook deliveries return **500** | The app hit an error processing the event; Stripe retries automatically. Check the server logs |
| Users aren't getting reminder or hold emails | The `billing/sweep` Inngest job isn't running, or `SMTP_*` isn't configured |
