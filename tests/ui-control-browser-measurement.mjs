import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const viewport = { width: 360, height: 800 };
const selectors = {
  primaryButton: "#import-contact",
  secondaryButton: "#paste-contact",
  backButton: "#add-contact-screen-back",
  textInput: "#contact-name",
  optionalTextInput: "#response-display-name",
  textarea: "#contact-package",
  checkbox: "#save-response-display-name",
  select: "#cross-browser-select-fixture"
};

async function measure(name, browserType) {
  const browser = await browserType.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport, screen: viewport, deviceScaleFactor: 2, hasTouch: true });
    const page = await context.newPage();
    await page.route("**/js/**", route => route.abort());
    await page.goto(baseURL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.evaluate(async () => {
      const screen = document.querySelector("#add-contact-screen");
      screen.classList.remove("hidden");
      Object.assign(screen.style, { display: "block", position: "relative", inset: "auto", height: "auto", minHeight: "0", overflow: "visible" });
      document.querySelector("#contact-invitation-details").classList.remove("hidden");
      const responseSection = document.querySelector("#response-display-name-section");
      responseSection.classList.remove("hidden");
      responseSection.style.display = "block";
      const checkboxLabel = document.querySelector("#save-response-display-name-label");
      checkboxLabel.classList.remove("hidden");
      checkboxLabel.style.display = "flex";
      const checkbox = document.querySelector("#save-response-display-name");
      checkbox.style.display = "inline-grid";
      const button = document.querySelector("#import-contact");
      button.disabled = true;
      const originalSelect = document.querySelector("#peer-contact");
      const fixture = document.createElement("div");
      fixture.id = "cross-browser-select-fixture-host";
      fixture.style.cssText = "display:block;position:relative;width:100%;max-width:328px;margin:8px 0";
      const select = originalSelect.cloneNode(true);
      select.id = "cross-browser-select-fixture";
      select.className = "";
      select.removeAttribute("tabindex");
      fixture.append(select);
      screen.querySelector(".add-contact-screen-content").append(fixture);
      await document.fonts.ready;
    });
    const controls = await page.evaluate(selectors => Object.fromEntries(Object.entries(selectors).map(([key, selector]) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error("Missing control: " + selector);
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return [key, {
        selector, fontFamily: cs.fontFamily.replaceAll('"', ""), fontSize: cs.fontSize,
        lineHeight: cs.lineHeight, fontWeight: cs.fontWeight, letterSpacing: cs.letterSpacing,
        padding: cs.padding, borderWidth: cs.borderTopWidth, borderStyle: cs.borderTopStyle, borderColor: cs.borderTopColor, borderRadius: cs.borderRadius,
        color: cs.color, backgroundColor: cs.backgroundColor, opacity: cs.opacity,
        appearance: cs.appearance,
        rect: { width: +r.width.toFixed(2), height: +r.height.toFixed(2) }
      }];
    })), selectors);
    for (const [key, control] of Object.entries(controls)) {
      assert.ok(control.rect.width > 0 && control.rect.height > 0, name + ": " + key + " must be rendered in the visible fixture");
    }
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
assert.equal(chromiumResult.controls.primaryButton.opacity, "1");
assert.equal(firefoxResult.controls.primaryButton.opacity, "1");
