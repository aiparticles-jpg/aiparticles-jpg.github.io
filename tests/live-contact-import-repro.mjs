import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";

const baseURL = process.env.VOICELINK_BASE_URL || "https://aiparticles-jpg.github.io/";
const baselineInvitationFlow = await readFile(new URL("../js/pairwise-invitation-flow-v2.mjs", import.meta.url), "utf8");
const timeout = 45000;
const browser = await chromium.launch({ headless: true });
const events = [];
const contexts = [];
function record(label, event) { events.push({ label, ...event }); }

async function ready(page) {
  await page.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true", null, { timeout });
}
async function createInvitation(page, name) {
  if (await page.locator("#invitation-screen").isVisible().catch(() => false)) {
    await page.locator("#invitation-screen-back").click();
    await page.locator("#more-contacts-screen").waitFor({ state: "visible", timeout });
  } else {
    await page.locator("#add-contact-fab").click();
  }
  await page.locator("#more-contacts-contact-name").fill(name);
  await page.locator("#more-contacts-create-invite").click();
  await page.locator("#invitation-screen").waitFor({ state: "visible", timeout });
  const url = (await page.locator("#invite-url").innerText()).trim();
  assert.match(url, /^https:\/\//, "the app must create a real HTTPS invitation");
  return url;
}
async function acceptInvitation(page, url, name) {
  await page.goto(baseURL, { waitUntil: "domcontentloaded" });
  await ready(page);
  await page.locator("#add-contact-fab").click();
  await page.locator("#more-contacts-add-by-invitation").click();
  await page.locator("#add-by-invitation-screen").waitFor({ state: "visible", timeout });
  await page.locator("#contact-package").fill(url);
  try {
    await page.waitForFunction(() => {
      const add = document.querySelector("#add-contact-screen");
      const entryError = document.querySelector("#contact-package-status");
      return (add && !add.classList.contains("hidden")) || (entryError && entryError.textContent.trim());
    }, null, { timeout });
  } catch (error) {
    const state = await page.evaluate(() => ({
      url: location.href,
      booted: document.documentElement.dataset.voicelinkBooted,
      addScreenClass: document.querySelector("#add-contact-screen")?.className,
      entryScreenClass: document.querySelector("#add-by-invitation-screen")?.className,
      packageValue: document.querySelector("#contact-package")?.value,
      packageError: document.querySelector("#contact-package-status")?.textContent,
      qrStatus: document.querySelector("#qr-status")?.textContent
    }));
    throw new Error("Pasted invitation did not reach the name stage: " + JSON.stringify({ state, events }) + "; " + error.message);
  }
  const addScreen = page.locator("#add-contact-screen");
  if (await addScreen.isVisible()) {
    await page.locator("#contact-name").fill(name);
    await page.waitForFunction(() => {
      const button = document.querySelector("#import-contact");
      const nameStatus = document.querySelector("#contact-name-status")?.textContent || "";
      return (button && !button.disabled) || nameStatus.trim();
    }, null, { timeout });
    const beforeClick = await page.evaluate(() => ({
      disabled: document.querySelector("#import-contact")?.disabled,
      nameStatus: document.querySelector("#contact-name-status")?.textContent,
      packageStatus: document.querySelector("#contact-package-status")?.textContent
    }));
    if (beforeClick.disabled) {
      throw new Error("Add Contact was disabled before click: " + JSON.stringify({ beforeClick, events }));
    }
    await page.locator("#import-contact").click();
    await page.waitForFunction(() => {
      const status = document.querySelector("#import-contact-status")?.textContent || "";
      const list = document.querySelector("#contacts-list-items");
      return status.trim() || (list?.querySelectorAll(".contact-list-item").length || 0) > 0;
    }, null, { timeout });
  }
}
async function waitForContact(page, name) {
  await page.waitForFunction(expected => {
    return [...document.querySelectorAll("#contacts-list-items .contact-list-item")]
      .some(node => (node.innerText || "").includes(expected));
  }, name, { timeout });
}

try {
  const creatorContext = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: "block" });
  const recipientContext = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: "block" });
  contexts.push(creatorContext, recipientContext);
  const creator = await creatorContext.newPage();
  const recipient = await recipientContext.newPage();

  for (const [label, page] of [["creator", creator], ["recipient", recipient]]) {
    // Run the original pre-fix invitation resolver while keeping the real deployed
    // app shell, Supabase Auth, Edge Functions, and IndexedDB implementation.
    await page.route("**/js/pairwise-invitation-flow-v2.mjs*", route =>
      route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: baselineInvitationFlow }));
    page.on("pageerror", error => record(label, { type: "pageerror", message: error.message }));
    page.on("console", message => { if (message.type() === "error") record(label, { type: "console", message: message.text() }); });
    page.on("response", async response => {
      if (!response.url().includes("/functions/v1/redeem-pairwise-invitation")) return;
      let data = null;
      try { data = await response.json(); } catch {}
      record(label, { type: "redeem-response", status: response.status(), ok: data?.ok, error: data?.error,
        pair_created: data?.pair_created, has_surrogate: typeof data?.contact_surrogate === "string",
        has_creator_public_key: typeof data?.creator_public_key === "string" });
    });
  }

  await Promise.all([creator.goto(baseURL, { waitUntil: "domcontentloaded" }), recipient.goto(baseURL, { waitUntil: "domcontentloaded" })]);
  await Promise.all([ready(creator), ready(recipient)]);

  // Establish a real server-side pair and let both browsers save their local contact.
  const firstInvite = await createInvitation(creator, "Первый контакт");
  await acceptInvitation(recipient, firstInvite, "Создатель");
  await waitForContact(recipient, "Создатель");
  await waitForContact(creator, "Первый контакт");

  // Keep the recipient's anonymous Auth identity but remove only its local address book.
  await recipient.close();
  const reset = await recipientContext.newPage();
  await reset.route("**/js/bootstrap.js*", route => route.abort());
  await reset.goto(baseURL, { waitUntil: "domcontentloaded" });
  await reset.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase("voicelink-local-pairwise-v2");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error("IndexedDB deletion failed"));
      request.onblocked = () => reject(new Error("IndexedDB remains open after closing the recipient app"));
    });
  });
  await reset.close();

  // Same two Auth identities, same server pair, a fresh invitation, and no local contact at recipient.
  const secondInvite = await createInvitation(creator, "Повторное приглашение");
  const retry = await recipientContext.newPage();
  retry.on("pageerror", error => record("recipient-retry", { type: "pageerror", message: error.message }));
  retry.on("response", async response => {
    if (!response.url().includes("/functions/v1/redeem-pairwise-invitation")) return;
    let data = null;
    try { data = await response.json(); } catch {}
    record("recipient-retry", { type: "redeem-response", status: response.status(), ok: data?.ok, error: data?.error,
      pair_created: data?.pair_created, has_surrogate: typeof data?.contact_surrogate === "string",
      has_creator_public_key: typeof data?.creator_public_key === "string" });
  });
  await acceptInvitation(retry, secondInvite, "Создатель снова");

  const finalState = await retry.evaluate(() => ({
    addScreenVisible: !document.querySelector("#add-contact-screen")?.classList.contains("hidden"),
    nameError: document.querySelector("#contact-name-status")?.textContent || "",
    addError: document.querySelector("#import-contact-status")?.textContent || "",
    invitationError: document.querySelector("#contact-package-status")?.textContent || "",
    contactCount: document.querySelectorAll("#contacts-list-items .contact-list-item").length
  }));
  const reproduced = /Не удалось добавить контакт|Не удалось открыть контакт|локальн.*отсутств/i.test(
    [finalState.nameError, finalState.addError, finalState.invitationError].join(" ")
  );
  console.log(JSON.stringify({ result: reproduced ? "REPRODUCED" : "NOT_REPRODUCED", finalState, events }, null, 2));
  assert.equal(reproduced, true, "the original missing-local-contact failure was not reproduced");
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser.close();
}
