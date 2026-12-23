import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

const email = `e2e-campaign-${Date.now()}@example.com`;

test.afterAll(async () => {
  const prisma = new PrismaClient();
  // Also deletes the user's campaigns.
  await prisma.user.deleteMany({ where: { email } });
  await prisma.$disconnect();
});

test("a new user can add a campaign", async ({ page }) => {
  const name = "E2E SaaS founders";
  const description = "Find founders of small SaaS companies in Australia.";
  const product = "Human-approved LinkedIn outreach for B2B teams.";

  await page.goto("/register");
  await page.getByLabel("Name").fill("E2E User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("e2e-password-123");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/connect-linkedin$/);

  await page.goto("/targeting");
  await expect(page.getByText("No campaigns yet")).toBeVisible();
  await page.getByRole("link", { name: "New campaign" }).click();
  await expect(page.getByRole("heading", { name: "New campaign" })).toBeVisible();

  await page.getByLabel("Campaign name").fill(name);
  await page.getByLabel("Campaign description").fill(description);
  await page.getByLabel("Product or service description").fill(product);
  await page.getByLabel("Preferred message tone").selectOption("friendly");
  await page.getByRole("button", { name: "Create campaign" }).click();

  await expect(page).toHaveURL(/\/targeting\?created=1$/);
  await expect(page.getByText("Campaign created. It now appears on your dashboard.")).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toContainText(description);
  await expect(row).toContainText(/active/i);

  // The saved campaign has the values that were entered.
  await row.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByLabel("Campaign name")).toHaveValue(name);
  await expect(page.getByLabel("Campaign description")).toHaveValue(description);
  await expect(page.getByLabel("Product or service description")).toHaveValue(product);
  await expect(page.getByLabel("Preferred message tone")).toHaveValue("friendly");
  await expect(page.getByLabel("Campaign is active")).toBeChecked();
});
