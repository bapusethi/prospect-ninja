import { AIProviderImpl } from "../src/modules/ai/aiProviderImpl";

async function main() {
  const draft = await new AIProviderImpl().generate({
    prospectName: "Amina Cole",
    firstName: "Amina",
    lastName: "Sethi",
    companySize: "10",
    location: "Sydney",
    industry: "IT",
    senderName: "Bapu",
    jobTitle: "CEO",
    companyName: "Acme SaaS",
    campaignName: "AI draft QA",
    icpTitles: ["CEO"],
    icpIndustries: ["SaaS"],
    icpLocations: ["Australia"],
    productService: "Human-approved LinkedIn outreach for B2B teams.",
    messageType: "connection_request",
  });
  console.log(JSON.stringify(draft, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
