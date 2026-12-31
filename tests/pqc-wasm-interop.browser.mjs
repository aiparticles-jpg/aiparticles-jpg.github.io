import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const browserType = process.env.PQC_BROWSER === "firefox" ? firefox : chromium;
const browser = await browserType.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.stack || error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(new URL("tests/pqc-wasm-interop.html", baseURL).href, { waitUntil: "networkidle" });
  await page.locator("#run").click();
  await page.waitForFunction(() => document.querySelectorAll("#results li").length === 2, null, { timeout: 120000 });
  const rows = await page.locator("#results li").evaluateAll(items => items.map(item => ({
    status: item.querySelector("strong")?.textContent || "",
    detail: item.querySelector("pre")?.textContent || ""
  })));
  const environment = await page.locator("#environment").textContent();
  assert.equal(rows.length, 2, "Expected ML-KEM and ML-DSA interoperability checks.");
  assert.ok(rows.every(row => row.status.startsWith("PASS")), JSON.stringify({ environment, rows }, null, 2));
  assert.deepEqual(errors, [], "Browser emitted uncaught errors: " + errors.join("\n"));
  console.log(JSON.stringify({ environment, rows }, null, 2));
} finally {
  await browser.close();
}
