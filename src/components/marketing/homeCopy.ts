/**
 * Spec 011, WEB-1: the home page's wording. It must not name a price or a pilot:
 * the page can be public before pricing is. Only callToAction may, when pricing shows.
 */
export const LEAD =
  "Describe who you want to reach. Prospects37 finds them on LinkedIn and drafts a personal message to each one. Nothing is sent until you approve it.";

/** The hero's illustration. Invented people, and labelled as such. */
export const EXAMPLE = {
  search: { query: "Operations leaders at logistics software companies" },
  people: [
    { name: "Priya", role: "Head of Operations, freight software", score: 92 },
    { name: "Tom", role: "Operations Manager, parcel tracking", score: 71 },
    { name: "Elena", role: "Marketing Lead, retail", score: 34 },
  ],
  draft: {
    label: "Draft for Priya",
    before: "Hi Priya, your post on",
    sourced: "onboarding carriers by spreadsheet",
    after: "rang true. We're building a tool that takes that step off ops teams. Open to connecting?",
    source: "From a recent post",
  },
  waiting: "Nothing sent yet",
  accepted: "Priya accepted your request",
  stages: ["Discover", "Draft", "Approve", "Connect"],
  caption: "An example. These people aren't real.",
};

export const STEPS = [
  {
    title: "Describe your customer",
    text: "Write who you want to reach in plain English. Each day we search LinkedIn, score the matches and explain each score.",
  },
  {
    title: "Review the drafts",
    text: "AI writes a personal message for each prospect, based on their profile and recent posts. Edit it, regenerate it or skip it.",
  },
  {
    title: "Approve and send",
    text: "Approved messages go out from your own LinkedIn account. Replies and accepted connections come back to one inbox.",
  },
];

export const AUDIENCE = [
  { title: "You're finding your first customers", text: "You need conversations now, and you don't have a sales team yet." },
  { title: "You're still learning who buys", text: "Run a campaign for each type of customer and see who replies." },
  { title: "Your name is on every message", text: "You want help with the research and writing, and the final say on what goes out." },
];

export const QUESTIONS = [
  {
    question: "Will it send anything without my approval?",
    answer: "No. Every campaign message needs your approval, and if you edit one after approving it, you approve it again.",
  },
  {
    question: "Do you need my LinkedIn password?",
    answer: "Not in Prospects37. You connect your account through Unipile, and we never receive or store your LinkedIn password.",
  },
  {
    question: "Could LinkedIn restrict my account?",
    answer: "It's possible. LinkedIn has its own rules about third-party tools and can limit accounts. We cap daily and weekly connection requests and space out bulk sends, but no tool can promise there's no risk.",
  },
  {
    question: "How does it reach people I'm not connected to?",
    answer: "It sends a connection request with your message as the note, up to 300 characters. People you're already connected to get a direct message.",
  },
  {
    question: "Does it send follow-ups?",
    answer: "Not automatically. When someone replies, you can answer them from the inbox.",
  },
];

export function callToAction(showPricing: boolean): string {
  return showPricing ? "Start your free pilot" : "Create your account";
}
