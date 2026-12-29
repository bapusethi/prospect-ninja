/**
 * Spec 011, WEB-5: first drafts of the legal pages. Not legal advice and not
 * approved. Any fact nobody has confirmed is marked with TO_CONFIRM, and a
 * document containing one can't be published (src/config/marketing.ts).
 *
 * The data-handling statements describe what the code does. If that changes,
 * change them too.
 */
export type LegalDocId = "privacy" | "terms";

export type LegalSection = { heading: string; paragraphs?: string[]; items?: string[] };

export type LegalDoc = { title: string; intro: string; updated: string; sections: LegalSection[] };

const MARKER = "[TO CONFIRM";
const confirm = (what: string) => `${MARKER}: ${what}]`;

const COMPANY = confirm("registered company name and number");
const ADDRESS = confirm("business address");
const EMAIL = confirm("contact email");

export const LEGAL_DOCS: Record<LegalDocId, LegalDoc> = {
  privacy: {
    title: "Privacy Policy",
    updated: confirm("effective date"),
    intro:
      "This policy explains what personal information Prospects37 handles, why, and who it is shared with. It covers people who use Prospects37 and people our users look for or contact on LinkedIn.",
    sections: [
      {
        heading: "Who we are",
        paragraphs: [
          `Prospects37 (also shown as Prospect Ninja inside the app) is operated by ${COMPANY}, ${ADDRESS}. Contact us about privacy at ${EMAIL}.`,
        ],
      },
      {
        heading: "Information about people who use Prospects37",
        items: [
          "Account details: your name, email address and a hashed version of your password. We don't store the password itself.",
          "Your work in the app: campaigns, product descriptions, leads you add or import, drafts, approvals and message history.",
          "Your LinkedIn connection: an account identifier, display name and connection status from Unipile. We don't receive or store your LinkedIn password.",
          "Billing: your plan, subscription status and Stripe customer reference. Stripe collects your card details; we don't store them.",
          "Technical information, such as your IP address, used to limit repeated sign-in and sign-up attempts and handled by our hosting provider.",
        ],
      },
      {
        heading: "Information about people our users look for or contact",
        paragraphs: [
          "If you have never signed up, we may still hold information about you because a user's campaign found your LinkedIn profile, or because a user added you as a lead.",
        ],
        items: [
          "LinkedIn profile information, such as your name, headline, job title, company, location, industry, summary and profile link.",
          "Recent LinkedIn posts, used to judge relevance and personalise a message.",
          "An AI-generated score and reasons describing how well your profile fits a user's campaign.",
          "Messages between you and a user, and whether you accepted their connection request.",
          "Details a user enters or imports, which can include your email address, phone number and notes.",
        ],
      },
      {
        heading: "How we use information",
        items: [
          "To find and score LinkedIn profiles that match a user's campaign.",
          "To draft messages, which a user reviews and approves before they are sent.",
          "To show replies and accepted connections.",
          "To run accounts, billing, security and support. Our administrators can access a user's account for these purposes.",
        ],
        paragraphs: [`Our legal basis for this use: ${confirm("legal bases, with legal advice, including for people who have not signed up")}.`],
      },
      {
        heading: "Who we share it with",
        paragraphs: ["We use these providers to run the service:"],
        items: [
          "Unipile: LinkedIn search, sending and replies.",
          "OpenAI or Anthropic: scoring profiles and drafting messages. Campaign details, profile information and recent posts are sent to them.",
          "Stripe: payments.",
          "Vercel and Supabase: hosting and database.",
          "Inngest: background jobs.",
          `Email delivery: ${confirm("email provider in use")}.`,
          `Countries where information is stored or processed: ${confirm("hosting and provider regions")}.`,
        ],
      },
      {
        heading: "Cookies and local storage",
        paragraphs: [
          "We use cookies that are needed to sign you in and keep your session secure, and local storage to remember a display preference. We don't currently use advertising or analytics cookies.",
        ],
      },
      {
        heading: "How long we keep it",
        paragraphs: [
          `Retention periods: ${confirm("periods for accounts, prospect profiles, messages and stored LinkedIn events")}.`,
        ],
      },
      {
        heading: "Your choices and rights",
        paragraphs: [
          `You can ask for a copy of your information, or ask us to correct or delete it, by contacting ${EMAIL}. This applies whether or not you have an account. We may need to confirm who you are first.`,
          `How deletion requests are handled, and how quickly: ${confirm("deletion process and response time")}.`,
          `If you're unhappy with our response, you can complain to ${confirm("privacy regulator")}.`,
        ],
      },
      {
        heading: "Changes to this policy",
        paragraphs: ["We'll post changes on this page and update the date at the top."],
      },
    ],
  },
  terms: {
    title: "Terms and Conditions",
    updated: confirm("effective date"),
    intro: "These terms apply when you use Prospects37. By creating an account, you agree to them.",
    sections: [
      {
        heading: "Who we are",
        paragraphs: [`Prospects37 is operated by ${COMPANY}, ${ADDRESS}. Contact us at ${EMAIL}.`],
      },
      {
        heading: "The service",
        paragraphs: [
          "Prospects37 helps you find people on LinkedIn, drafts messages with AI, and sends the messages you approve from your own LinkedIn account. Campaign messages are not sent without your approval.",
          "We don't guarantee any number of prospects, replies, meetings or sales.",
        ],
      },
      {
        heading: "Your account",
        items: [
          "Give accurate details and keep your password private.",
          "You're responsible for what happens in your account.",
          `Who may use the service: ${confirm("minimum age and business-use requirement")}.`,
        ],
      },
      {
        heading: "LinkedIn",
        paragraphs: [
          "You connect your LinkedIn account through Unipile, a third-party provider. Prospects37 is not affiliated with or endorsed by LinkedIn.",
          "LinkedIn sets its own rules, including on third-party tools, and may limit or suspend accounts. You're responsible for deciding whether your use is allowed. Our daily and weekly limits don't guarantee that LinkedIn won't act on your account.",
        ],
      },
      {
        heading: "Your messages and acceptable use",
        paragraphs: ["AI drafts can be wrong. Check each message before you approve it; you're responsible for what is sent. You must not use Prospects37 to:"],
        items: [
          "send unlawful, misleading, harassing or discriminatory messages;",
          "break privacy, marketing or anti-spam laws;",
          "upload information about people that you have no right to use;",
          "interfere with the service or try to access someone else's account.",
        ],
      },
      {
        heading: "Pilot, fees and cancellation",
        paragraphs: [
          `Free pilot: ${confirm("length and conditions")}. Subscription price, currency and tax: ${confirm("final pricing")}.`,
          "Payments are handled by Stripe and subscriptions renew until cancelled. If you cancel, your subscription ends at the end of the period you've paid for.",
          `Refunds: ${confirm("refund policy")}.`,
        ],
      },
      {
        heading: "Your content",
        paragraphs: [
          "You keep ownership of the content you add. You allow us to process it to provide the service, including sending it to the providers named in our Privacy Policy.",
        ],
      },
      {
        heading: "Suspension and ending these terms",
        paragraphs: [
          "You can stop using Prospects37 at any time. We may suspend an account that breaks these terms, puts the service or others at risk, or has not been paid for.",
        ],
      },
      {
        heading: "Liability",
        paragraphs: [
          `Limits on our liability: ${confirm("liability terms, with legal advice")}. Nothing in these terms removes rights you have by law that can't be excluded.`,
        ],
      },
      {
        heading: "Governing law and changes",
        paragraphs: [
          `These terms are governed by the laws of ${confirm("governing law and courts")}.`,
          `We may update these terms. How we'll tell you about important changes: ${confirm("notice method and period")}.`,
        ],
      },
    ],
  },
};

export function hasUnconfirmedText(doc: LegalDoc): boolean {
  return JSON.stringify(doc).includes(MARKER);
}
