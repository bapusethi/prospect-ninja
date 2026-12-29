import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

/**
 * Spec 011. By default this checks that unapproved pages stay hidden. To check
 * the drafts too, run it against the dev server with MARKETING_SHOW_DRAFTS=true
 * (a production build ignores that setting). When a page is approved, move its
 * check from "hidden" to a published one.
 */
const drafts = process.env.MARKETING_SHOW_DRAFTS === "true" && !process.env.CI;

test.describe("unapproved pages", () => {
  test.skip(drafts, "Drafts are on.");

  test("/ still goes to the login page", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  for (const path of ["/pricing", "/privacy", "/terms"]) {
    test(`${path} is a 404 without draft content`, async ({ request }) => {
      const response = await request.get(path);
      expect(response.status()).toBe(404);
      expect(await response.text()).not.toMatch(/\$99|free pilot|TO CONFIRM|Privacy Policy|Terms and Conditions/);
    });
  }
});

test.describe("drafts", () => {
  test.skip(!drafts, "Set MARKETING_SHOW_DRAFTS=true to check drafts.");

  test("the home page has every section and leads to sign-up and login", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    for (const name of ["How it works", "Built for early-stage B2B founders", "One simple plan", "Questions founders ask"]) {
      await expect(page.getByRole("heading", { name })).toBeVisible();
    }
    await expect(page.locator("#how-it-works li")).toHaveCount(3);
    // Three steps, three audiences and the questions each have their illustration, at one size per section.
    const pictures = page.locator("main svg[viewBox='0 0 360 240']");
    await expect(pictures).toHaveCount(7);
    const sizes = await pictures.evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().height)));
    expect(new Set(sizes.slice(0, 3)).size).toBe(1);
    expect(new Set(sizes.slice(3, 6)).size).toBe(1);

    const question = page.getByText("Will it send anything without my approval?");
    await question.click();
    await expect(page.getByText("Every campaign message needs your approval")).toBeVisible();

    await page.getByRole("link", { name: "Log in" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/");
    await page.getByRole("link", { name: "Start your free pilot" }).first().click();
    await expect(page).toHaveURL(/\/register$/);
  });

  for (const path of ["/", "/pricing", "/privacy", "/terms"]) {
    test(`${path} is marked as a draft and fits a phone`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.goto(path);
      await expect(page.getByText("Draft for review.")).toBeVisible();
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll("main *, header *, footer *")].filter(
          // The backdrop is larger than the screen on purpose, and clipped.
          (element) => !element.closest("[data-backdrop]") && element.getBoundingClientRect().right > window.innerWidth + 1,
        ).length,
      );
      expect(overflow).toBe(0);
    });
  }

  test("the phone menu opens, closes with Escape and leads to a page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const menu = page.getByRole("navigation", { name: "Mobile" });
    await expect(menu).toBeHidden();
    // The button only works once the page's JavaScript has loaded.
    await expect(async () => {
      await page.getByRole("button", { name: "Open menu" }).click({ timeout: 1000 });
      await expect(menu).toBeVisible({ timeout: 1000 });
    }).toPass();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.getByRole("button", { name: "Open menu" }).click();
    await menu.getByRole("link", { name: "Pricing" }).click();
    await expect(page).toHaveURL(/\/pricing$/);
    await expect(menu).toBeHidden();
  });

  test("the hero example can be paused and stepped through", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Pause the example" }).click();
    const accepted = page.getByText("Priya accepted your request");
    await page.getByRole("button", { name: "Discover", exact: true }).click();
    await expect(accepted).toBeHidden();
    await expect(page.getByText("Nothing sent yet")).toBeVisible();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(accepted).toBeVisible();
    await expect(page.getByRole("button", { name: "Play the example" })).toBeVisible();
  });

  test("nothing is invisible before it is scrolled to, and the example never changes size", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Pause the example" }).click();
    const heights = new Set<number>();
    for (const name of ["Discover", "Draft", "Approve", "Connect"]) {
      await page.getByRole("button", { name, exact: true }).click();
      heights.add(await page.locator("figure").evaluate((element) => (element as HTMLElement).offsetHeight));
    }
    expect(heights.size).toBe(1);
    const faded = await page.evaluate(() =>
      [...document.querySelectorAll("main h1, main h2, main h3, main p, main dt, main dd, main li, main summary")]
        .filter((element) => !element.closest("details:not([open]) > p"))
        .filter((element) => !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
        .map((element) => element.textContent),
    );
    expect(faded).toEqual([]);
  });

  test("the navigation marks the section being read", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.locator("[aria-current]")).toHaveCount(0);
    await page.locator("#questions").evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expect(nav.getByRole("link", { name: "Questions" })).toHaveAttribute("aria-current", "true");
    await page.goto("/pricing");
    await expect(nav.getByRole("link", { name: "Pricing" })).toHaveAttribute("aria-current", "page");
  });

  test("the background and the figures move, and the page around them holds still", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Pause the example" }).click();
    await page.locator("#how-it-works").evaluate((element) => element.scrollIntoView({ behavior: "instant" }));
    await page.waitForTimeout(1500);
    const measure = () =>
      page.evaluate(() => {
        const read = (selector: string) =>
          [...document.querySelectorAll(selector)].map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return [x, y, width, height].map(Math.round).join();
          });
        const turned = (selector: string) => [...document.querySelectorAll(selector)].map((element) => getComputedStyle(element).transform).join();
        return {
          page: read("header, main section, main h2, #how-it-works h3, #how-it-works p, #how-it-works li, #how-it-works li svg"),
          grid: turned("[data-backdrop] span"),
          figures: [1, 2, 3].map((step) => turned(`#how-it-works li:nth-child(${step}) svg g`)),
        };
      });
    const before = await measure();
    await page.waitForTimeout(1300);
    const after = await measure();
    expect(after.page).toEqual(before.page);
    expect(after.grid).not.toBe(before.grid);
    after.figures.forEach((figure, index) => expect(figure).not.toBe(before.figures[index]));
  });

  test("nothing moves or hides with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open menu" })).toBeHidden();
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await expect(page.locator("[data-reveal]")).toHaveCount(0);
    await expect(page.locator("[data-stage]")).toHaveAttribute("data-stage", "3");
  });

  test("a signed-in user goes from / to the dashboard", async ({ page }) => {
    const email = `e2e-marketing-${Date.now()}@example.com`;
    try {
      await page.goto("/register");
      await page.getByLabel("Name").fill("E2E User");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill("e2e-password-123");
      await page.getByRole("button", { name: "Create account" }).click();
      await expect(page).toHaveURL(/\/connect-linkedin$/);
      await page.goto("/");
      await expect(page).toHaveURL(/\/dashboard$/);
    } finally {
      const prisma = new PrismaClient();
      await prisma.user.deleteMany({ where: { email } });
      await prisma.$disconnect();
    }
  });
});
