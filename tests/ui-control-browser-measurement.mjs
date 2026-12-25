import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const viewport = { width: 360, height: 800 };
const selectors = {
  disabledPrimaryButton: "#import-contact",
  textInput: "#contact-name",
  textarea: "#contact-package",
  checkbox: "#save-response-display-name",
  select: "select"
};

function contrast(foreground, background) {
  const rgb = value => {
    const match = value.match(/[\\d.]+/g);
    if (!match || match.length < 3) return null;
    return match.slice(0, 3).map(Number).map(channel => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  };
  const fg = rgb(foreground), bg = rgb(background);
  if (!fg || !bg) return null;
  const lum = c => 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2];
  const a = lum(fg), b = lum(bg);
  return Number(((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)).toFixed(2));
}

async function measure(name, browserType) {
  const browser = await browserType.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport, screen: viewport, deviceScaleFactor: 2, hasTouch: true
    });
    const page = await context.newPage();
    await page.goto(baseURL, { waitUntil: "networkidle", timeout: 30000 }).catch(async () => {
      await page.goto(baseURL, { waitUntil: "domcontentloaded", timeout: 30000 });
    });
    await page.evaluate(async () => {\n      document.querySelectorAll(".hidden").forEach(el => el.classList.remove("hidden"));\n      if (document.fonts?.ready) await document.fonts.ready;\n    });
    const result = await page.evaluate(({ selectors }) => {
      const describe = selector => {
        const el = document.querySelector(selector);
        if (!el) return null;
        if (selector === "#import-contact") el.disabled = true;
        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return {
          selector,
          tag: el.tagName,
          disabled: "disabled" in el ? el.disabled : null,
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          lineHeight: cs.lineHeight,
          fontWeight: cs.fontWeight,
          padding: cs.padding,
          border: cs.border,
          color: cs.color,
          backgroundColor: cs.backgroundColor,
          opacity: cs.opacity,
          appearance: cs.appearance,
          rect: { x: +rect.x.toFixed(2), y: +rect.y.toFixed(2), width: +rect.width.toFixed(2), height: +rect.height.toFixed(2) }
        };
      };
      return Object.fromEntries(Object.entries(selectors).map(([key, selector]) => [key, describe(selector)]));
    }, { selectors });
    for (const [key, item] of Object.entries(result)) {
      if (key !== "select" && !item) throw new Error(`Missing ${key} (${selectors[key]})`);
    }
    const disabled = result.disabledPrimaryButton;
    const pageContrast = await page.evaluate(({ foreground, background }) => {
      const parse = value => value.match(/[\\d.]+/g)?.slice(0,3).map(Number) || null;
      const lin = v => { const c=v/255; return c<=.04045?c/12.92:((c+.055)/1.055)**2.4 };
      const l = rgb => .2126*lin(rgb[0])+.7152*lin(rgb[1])+.0722*lin(rgb[2]);
      const f=parse(foreground), b=parse(background);
      if(!f||!b)return null;
      const x=l(f),y=l(b);return +((Math.max(x,y)+.05)/(Math.min(x,y)+.05)).toFixed(2);
    }, { foreground: disabled.color, background: disabled.backgroundColor });
    result.disabledPrimaryButton.textContrast = pageContrast;
    result.disabledPrimaryButton.effectiveTextOpacity = disabled.opacity;
    await context.close();
    return { browser: name, viewport, deviceScaleFactor: 2, controls: result };
  } finally {
    await browser.close();
  }
}

const results = await Promise.all([
  measure("Chromium", chromium),
  measure("Firefox", firefox)
]);
console.log(JSON.stringify(results, null, 2));

const byBrowser = Object.fromEntries(results.map(item => [item.browser, item.controls]));
for (const key of Object.keys(selectors)) {
  if (!byBrowser.Chromium[key] || !byBrowser.Firefox[key]) continue;
  const a = byBrowser.Chromium[key], b = byBrowser.Firefox[key];
  assert.equal(a.fontFamily.replaceAll(String.fromCharCode(34), ""), b.fontFamily.replaceAll(String.fromCharCode(34), ""), `${key}: font-family differs`);
  assert.equal(a.fontSize, b.fontSize, `${key}: font-size differs`);
  assert.equal(a.lineHeight, b.lineHeight, `${key}: line-height differs`);
  assert.equal(a.rect.width, b.rect.width, `${key}: width differs`);
  assert.equal(a.rect.height, b.rect.height, `${key}: height differs`);
}
