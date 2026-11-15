import { expect, type Page, test } from "@playwright/test";
import { buttonVariants } from "../src/components/ui/button";
import { people } from "../src/model";
import { referenceRoleThemes } from "../src/shell/role-theme";

async function contrast(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("Canvas unavailable");
      const chain: Element[] = [];
      for (let node: Element | null = element; node; node = node.parentElement)
        chain.unshift(node);
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 1, 1);
      for (const node of chain) {
        ctx.fillStyle = getComputedStyle(node).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
      }
      const bg = ctx.getImageData(0, 0, 1, 1).data;
      ctx.fillStyle = getComputedStyle(element).color;
      ctx.fillRect(0, 0, 1, 1);
      const fg = ctx.getImageData(0, 0, 1, 1).data;
      const luminance = (rgb: Uint8ClampedArray) => {
        const linear = Array.from(rgb)
          .slice(0, 3)
          .map((v) => {
            const c = v / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
        return (
          (linear[0] ?? 0) * 0.2126 +
          (linear[1] ?? 0) * 0.7152 +
          (linear[2] ?? 0) * 0.0722
        );
      };
      const a = luminance(bg),
        b = luminance(fg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
}

for (const person of people) {
  for (const theme of ["light", "dark"]) {
    test(`${person.id} ${theme}: rendered contrast, neutral surfaces and portal identity`, async ({
      page,
    }, testInfo) => {
      await page.addInitScript(
        ({ id, theme }) => {
          localStorage.setItem(
            "webcg-mockup-v1",
            JSON.stringify({
              person: id,
              workspace: "news",
              themes: { [id]: theme },
              menus: {},
              sidebarHidden: {},
            }),
          );
        },
        { id: person.id, theme },
      );
      await page.goto("/playout/");
      await expect(page.locator("html")).toHaveAttribute(
        "data-role-theme",
        referenceRoleThemes[person.roles[0] ?? "production"],
      );
      await expect(
        page.locator('.nav-item[aria-current="page"]'),
      ).toBeVisible();
      const ratios: Record<string, number> = {};
      for (const selector of [
        '.nav-item[aria-current="page"]',
        ".person-switch small",
        ".person-switch b",
        ".person-switch .avatar",
        ".workspace-mark",
        ".workspace-name small",
        ".sidebar .nav-label",
        '.sidebar .nav-item:not([aria-current="page"])',
        ".app-footer",
      ]) {
        ratios[selector] = await contrast(page, selector);
        expect(ratios[selector], selector).toBeGreaterThanOrEqual(4.5);
      }
      // Use the shared Button variants for every palette, including roles with
      // no create permission. This probe never invokes a product operation.
      await page.locator(".page-heading").evaluate(
        (el, className) => {
          const host = document.createElement("div");
          host.dataset.paletteProbe = "";
          const button = document.createElement("button");
          button.type = "button";
          button.dataset.slot = "button";
          button.dataset.variant = "default";
          button.className = className;
          button.textContent = "색 대비 검사";
          host.append(button);
          el.append(host);
        },
        buttonVariants({ variant: "default", size: "default" }),
      );
      const button = page.locator("[data-palette-probe] button");
      await button.evaluate((el) =>
        el.setAttribute("data-contrast-target", ""),
      );
      expect(
        await button.evaluate((el) => getComputedStyle(el).backgroundColor),
      ).toBe(
        await page
          .locator('.nav-item[aria-current="page"]')
          .evaluate((el) => getComputedStyle(el).color),
      );
      ratios.button = await contrast(page, "[data-contrast-target]");
      expect(ratios.button).toBeGreaterThanOrEqual(4.5);
      await button.hover();
      await page.waitForTimeout(200);
      ratios.hover = await contrast(page, "[data-contrast-target]");
      expect(ratios.hover).toBeGreaterThanOrEqual(4.5);
      await page.locator("[data-palette-probe]").evaluate((el) => el.remove());
      const active = page.locator('.nav-item[aria-current="page"]');
      await active.focus();
      await expect(active).toBeFocused();
      expect(
        await active.evaluate((el) => getComputedStyle(el).outlineStyle),
      ).toBe("solid");
      await expect(page.locator(".app-header")).toHaveCSS(
        "background-image",
        "none",
      );
      await expect(page.locator(".sidebar")).toHaveCSS(
        "background-color",
        theme === "light" ? "rgb(241, 242, 244)" : "rgb(30, 32, 38)",
      );
      expect(
        await page
          .locator(".app-header")
          .evaluate((el) => getComputedStyle(el, "::before").height),
      ).toBe("3px");
      const primary = await page
        .locator("body")
        .evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--role-primary"),
        );
      await page
        .getByRole("button", { name: "작업공간 선택", exact: true })
        .click();
      expect(
        await page
          .getByRole("menu")
          .evaluate((el) =>
            getComputedStyle(el).getPropertyValue("--role-primary"),
          ),
      ).toBe(primary);
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("button", { name: "작업공간 선택", exact: true }),
      ).toBeFocused();
      for (const width of [1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 1000 });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.screenshot({
        path: `../../.local/v2/role-theme/${person.id}-${theme}.png`,
      });
      await testInfo.attach("contrast-ratios", {
        body: JSON.stringify(ratios, null, 2),
        contentType: "application/json",
      });
    });
  }
}

test("role switching updates portals; forced colors retain selection", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  for (const person of people) {
    await page.getByRole("button", { name: "예시 사용자 전환" }).click();
    await page.getByRole("menuitem", { name: new RegExp(person.name) }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-role-theme",
      referenceRoleThemes[person.roles[0] ?? "production"],
    );
  }
  await page.emulateMedia({ forcedColors: "active" });
  const selected = page.locator('.nav-item[aria-current="page"]');
  await expect(selected).toHaveCSS("outline-style", "solid");
  await expect(selected).toHaveCSS("outline-width", "2px");
});
