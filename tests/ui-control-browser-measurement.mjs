import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const viewport = { width: 360, height: 800 };
const selectors = {
  backButton: "#add-contact-screen-back",
  pasteButton: "#paste-contact",
  textarea: "#contact-package",
  primaryButton: "#import-contact"
};

async function measure(name, browserType) {
  const browser = await browserType.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport, screen: viewport, deviceScaleFactor: 2, hasTouch: true,
      isMobile: true
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      if ("Notification" in window) {
        Object.defineProperty(Notification, "permission", { configurable: true, get: () => "denied" });
        Notification.requestPermission = async () => "denied";
      }
    });
    await page.goto(baseURL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.locator("#add-contact-fab").waitFor({ state: "visible", timeout: 20000 });
    await page.locator("#add-contact-fab").click();
    await page.locator("#add-contact-screen").waitFor({ state: "visible", timeout: 10000 });
    await page.evaluate(() => document.fonts.ready);
    const controls = await page.evaluate(selectors => Object.fromEntries(Object.entries(selectors).map(([key, selector]) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error("Missing control: " + selector);
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === "none" || r.width === 0 || r.height === 0) {
        throw new Error(key + " is not visible in the real Add Contact screen");
      }
      return [key, {
        selector, fontFamily: cs.fontFamily.replaceAll('"', ""), fontSize: cs.fontSize,
        lineHeight: cs.lineHeight, fontWeight: cs.fontWeight, letterSpacing: cs.letterSpacing,
        padding: cs.padding, borderWidth: cs.borderTopWidth, borderStyle: cs.borderTopStyle,
        borderColor: cs.borderTopColor, borderRadius: cs.borderRadius,
        color: cs.color, backgroundColor: cs.backgroundColor, opacity: cs.opacity,
        appearance: cs.appearance,
        rect: { x: +r.x.toFixed(2), y: +r.y.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) }
      }];
    })), selectors);
    assert.equal(controls.primaryButton.opacity, "1", name + ": disabled Add button must remain legible");
    await page.screenshot({ path: `artifacts/add-contact-${name.toLowerCase()}.png`, fullPage: true });
    await context.close();
    return { browser: name, viewport, deviceScaleFactor: 2, controls };
  } finally { await browser.close(); }
}

const results = await Promise.all([measure("Chromium", chromium), measure("Firefox", firefox)]);
console.log(JSON.stringify(results, null, 2));
const [chromiumResult, firefoxResult] = results;
for (const key of Object.keys(selectors)) {
  const a = chromiumResult.controls[key], b = firefoxResult.controls[key];
  for (const property of ["fontFamily", "fontSize", "lineHeight", "fontWeight", "letterSpacing", "padding", "borderWidth", "borderStyle", "borderColor", "borderRadius", "rect.width", "rect.height"]) {
    const get = (object, path) => path.split(".").reduce((value, part) => value[part], object);
    assert.equal(get(a, property), get(b, property), key + ": " + property + " differs between Chromium and Firefox");
  }
}
