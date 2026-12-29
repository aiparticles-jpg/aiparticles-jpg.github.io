import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";
import { readFile } from "node:fs/promises";

const baseURL = process.env.VOICELINK_BASE_URL || "https://aiparticles-jpg.github.io/";
const baselineInvitationFlow = await readFile(new URL("../js/pairwise-invitation-flow-v2.mjs", import.meta.url), "utf8");
const timeout = 45000;
const chromeBrowser = await chromium.launch({ headless: true });
const firefoxBrowser = await firefox.launch({ headless: true });
const events = [];
const contexts = [];
function record(label, event) { events.push({ label, ...event }); }

async function ready(page) {
  await page.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true", null, { timeout });
}
async function createInvitation(page, name) {
  if (await page.locator("#invitation-screen").isVisible().catch(() => false)) {
    await page.locator("#invitation-screen-back").click();
    await page.locator("#invitation-screen").waitFor({ state: "hidden", timeout });
  }
  if (!(await page.locator("#more-contacts-screen").isVisible().catch(() => false))) {
    const beforeOpen = await page.evaluate(() => Object.fromEntries(
      ["contact-screen","contact-delete-screen","contact-edit-screen","invitation-screen","more-contacts-screen","add-by-invitation-screen","add-contact-screen"]
        .map(id => [id, document.getElementById(id)?.className ?? "missing"])
    ));
    if (!await page.locator("#add-contact-fab").isVisible().catch(() => false)) {
      throw new Error("Add-contact button is not visible before opening invite flow: " + JSON.stringify(beforeOpen));
    }
    await page.locator("#add-contact-fab").click();
    try {
      await page.locator("#more-contacts-screen").waitFor({ state: "visible", timeout });
    } catch (error) {
      const afterOpen = await page.evaluate(() => Object.fromEntries(
        ["contact-screen","contact-delete-screen","contact-edit-screen","invitation-screen","more-contacts-screen","add-by-invitation-screen","add-contact-screen"]
          .map(id => [id, document.getElementById(id)?.className ?? "missing"])
      ));
      throw new Error("More contacts screen did not open after clicking add-contact: " + JSON.stringify({beforeOpen,afterOpen}) + "; " + error.message);
    }
  }
  await page.locator("#more-contacts-contact-name").fill(name);
  const createButton = page.locator("#more-contacts-create-invite");
  await createButton.click();
  try {
    await page.locator("#invitation-screen").waitFor({ state: "visible", timeout });
  } catch (error) {
    const failureState = await page.evaluate(() => ({
      screens: Object.fromEntries(["more-contacts-screen","invitation-screen","own-invitation-screen","contact-screen","contact-delete-screen"].map(id => [id, document.getElementById(id)?.className ?? "missing"])),
      invitationStatus: document.querySelector("#more-contacts-invitation-status")?.textContent ?? "",
      invitationScreenStatus: document.querySelector("#invitation-screen-status")?.textContent ?? "",
      createButtonDisabled: document.querySelector("#more-contacts-create-invite")?.disabled,
      contactName: document.querySelector("#more-contacts-contact-name")?.value,
      createButtonText: document.querySelector("#more-contacts-create-invite")?.textContent
    }));
    throw new Error("Invitation creation did not open its result screen: " + JSON.stringify({failureState, events}) + "; " + error.message);
  }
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
      const contact = document.querySelector("#contact-screen");
      return (add && !add.classList.contains("hidden")) || (contact && !contact.classList.contains("hidden")) || (entryError && entryError.textContent.trim());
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
  if (await page.locator("#contact-screen").isVisible().catch(() => false)) return { outcome: "EXISTING_CONTACT_OPENED" };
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
    await page.waitForFunction(expectedName => {
      const statuses = [
        document.querySelector("#import-contact-status")?.textContent || "",
        document.querySelector("#contact-name-status")?.textContent || "",
        document.querySelector("#contact-package-status")?.textContent || ""
      ].join(" ").trim();
      const names = [...document.querySelectorAll("#contacts-list-items .contact-list-name")]
        .map(node => node.textContent.trim());
      return statuses || names.includes(expectedName);
    }, name, { timeout });
  }
  return { outcome: "ADD_FLOW_FINISHED" };
}
async function waitForContact(page, name) {
  await page.waitForFunction(expected => {
    return [...document.querySelectorAll("#contacts-list-items .contact-list-item")]
      .some(node => (node.innerText || "").includes(expected));
  }, name, { timeout });
}
async function returnToMainScreen(page) {
  // Close each actual overlay in reverse navigation order, using its user-facing back control.
  if (await page.locator("#invitation-screen").isVisible().catch(() => false)) {
    await page.locator("#invitation-screen-back").click();
    await page.locator("#invitation-screen").waitFor({ state: "hidden", timeout });
  }
  if (await page.locator("#contact-screen").isVisible().catch(() => false)) {
    await page.locator("#contact-screen-back").click();
    await page.locator("#contact-screen").waitFor({ state: "hidden", timeout });
  }
  if (await page.locator("#add-contact-screen").isVisible().catch(() => false)) {
    await page.locator("#add-contact-screen-back").click();
  }
  if (await page.locator("#add-by-invitation-screen").isVisible().catch(() => false)) {
    await page.locator("#add-by-invitation-screen-back").click();
  }
  if (await page.locator("#more-contacts-screen").isVisible().catch(() => false)) {
    await page.locator("#more-contacts-screen-back").click();
    await page.locator("#more-contacts-screen").waitFor({ state: "hidden", timeout });
  }
  await page.locator("#contacts-list-items .contact-list-item").first().waitFor({ state: "visible", timeout });
}

try {
  // Match the real cross-browser sequence: Chrome and Firefox use separate engines and Auth identities.
  // Notifications are explicitly granted in the headless run so OneSignal's real registration path can finish.
  // Firefox is the side that creates the invitation; Chrome is the accepting side.
  const creatorContext = await firefoxBrowser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: "Mozilla/5.0 (Android 15; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0",
    viewport: { width: 396, height: 880 }, deviceScaleFactor: 2.727
  });
  const recipientContext = await chromeBrowser.newContext({
    ignoreHTTPSErrors: true, serviceWorkers: "block",
    userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36",
    viewport: { width: 393, height: 873 }, deviceScaleFactor: 2.75
  });
  contexts.push(creatorContext, recipientContext);
  await Promise.all([creatorContext.grantPermissions(["notifications"]), recipientContext.grantPermissions(["notifications"])]);
  const creator = await creatorContext.newPage();
  const recipient = await recipientContext.newPage();

  for (const [label, page] of [["creator", creator], ["recipient", recipient]]) {
    // Run the original pre-fix invitation resolver while keeping the real deployed
    // app shell, Supabase Auth, Edge Functions, and IndexedDB implementation.
    // Push is optional for invitation creation. Keep the real app, Supabase Auth,
    // Edge Functions, invitation resolver, and IndexedDB; isolate only OneSignal
    // so its external refresh-user operation cannot stall this protocol scenario.
    await page.route("**/js/onesignal.js*", route => route.fulfill({
      status: 200,
      contentType: "text/javascript; charset=utf-8",
      body: `export async function loginOneSignalUser(){return true;}
export async function getOneSignalPushDiagnostics(){return {permission:"denied",optedIn:false};}
export async function getOneSignalSubscriptionId(){return null;}
export async function prepareOneSignalPushSubscription(){return true;}
export async function enableOneSignalPush(){return false;}`
    }));
    await page.route("**/js/pairwise-invitation-flow-v2.mjs*", route =>
      route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: baselineInvitationFlow }));
    page.on("pageerror", error => record(label, { type: "pageerror", message: error.message }));
    page.on("requestfailed", request => record(label, { type: "requestfailed",
      url: new URL(request.url()).pathname, error: request.failure()?.errorText || "request_failed" }));
    page.on("console", message => { if (message.type() === "error") record(label, { type: "console", message: message.text() }); });
    page.on("response", async response => {
      const url = new URL(response.url());
      if (!url.pathname.includes("/functions/v1/")) return;
      let data = null;
      try { data = await response.json(); } catch {}
      record(label, { type: "edge-response", function: url.pathname.split("/").pop(),
        status: response.status(), ok: typeof data?.ok === "boolean" ? data.ok : null,
        error: typeof data?.error === "string" ? data.error : null,
        pair_created: typeof data?.pair_created === "boolean" ? data.pair_created : null,
        has_surrogate: typeof data?.contact_surrogate === "string",
        has_creator_public_key: typeof data?.creator_public_key === "string" });
    });
  }

  await Promise.all([creator.goto(baseURL, { waitUntil: "domcontentloaded" }), recipient.goto(baseURL, { waitUntil: "domcontentloaded" })]);
  await Promise.all([ready(creator), ready(recipient)]);

  // Establish a real server-side pair and let both browsers save their local contact.
  const firstInvite = await createInvitation(creator, "Первый контакт");
  await acceptInvitation(recipient, firstInvite, "Создатель");
  await waitForContact(creator, "Первый контакт");
  await waitForContact(recipient, "Создатель");

  // Return from the import flow to the visible contact list before deleting through the UI.
  await returnToMainScreen(creator);

  // Delete the contact in Firefox through the actual VoiceLink UI. Do not wipe IndexedDB.
  await creator.locator("#contacts-list-items .contact-list-item").filter({ hasText: "Первый контакт" }).click();
  await creator.locator("#contact-screen").waitFor({ state: "visible", timeout });
  await creator.locator("#contact-screen-menu summary").click();
  await creator.locator("#open-contact-delete").click();
  await creator.locator("#contact-delete-screen").waitFor({ state: "visible", timeout });
  await creator.locator("#confirm-delete-contact").click();
  await creator.waitForFunction(() =>
    document.querySelectorAll("#contacts-list-items .contact-list-item").length === 0 &&
    document.querySelector("#contact-screen")?.classList.contains("hidden"), null, { timeout });
  record("firefox-after-delete", { type: "ui-contact-deleted" });
  await recipient.waitForTimeout(2500);

  // Repeat the real delete -> invite -> accept lifecycle several times with the
  // same two browser identities and their accumulated local state. This exercises
  // the history of incomplete/retried pairings rather than a single clean retry.
  const attempts = [];
  for (let index = 1; index <= 4; index++) {
    const creatorName = index === 1 ? "Первый контакт" : index === 2 ? "Повторное приглашение" : `Повторная попытка ${index - 1}`;
    if (await creator.locator("#contacts-list-items .contact-list-item").filter({ hasText: creatorName }).count()) {
      await returnToMainScreen(creator);
      await creator.locator("#contacts-list-items .contact-list-item").filter({ hasText: creatorName }).click();
      await creator.locator("#contact-screen").waitFor({ state: "visible", timeout });
      await creator.locator("#contact-screen-menu summary").click();
      await creator.locator("#open-contact-delete").click();
      await creator.locator("#contact-delete-screen").waitFor({ state: "visible", timeout });
      await creator.locator("#confirm-delete-contact").click();
      await creator.waitForFunction(name => ![...document.querySelectorAll("#contacts-list-items .contact-list-item")]
        .some(node => (node.innerText || "").includes(name)), creatorName, { timeout });
      record("firefox-retry-" + index, { type: "ui-contact-deleted", name: creatorName });
    }
    const inviteName = index === 1 ? "Повторное приглашение" : `Повторная попытка ${index}`;
    const recipientName = index === 1 ? "Создатель снова" : `Создатель снова ${index}`;
    const invite = await createInvitation(creator, inviteName);
    const acceptResult = await acceptInvitation(recipient, invite, recipientName);
    const state = await recipient.evaluate(expectedName => ({
      addScreenVisible: !document.querySelector("#add-contact-screen")?.classList.contains("hidden"),
      contactScreenVisible: !document.querySelector("#contact-screen")?.classList.contains("hidden"),
      activeContactName: document.querySelector("#contact-screen-header")?.textContent?.trim() || "",
      nameError: document.querySelector("#contact-name-status")?.textContent || "",
      addError: document.querySelector("#import-contact-status")?.textContent || "",
      invitationError: document.querySelector("#contact-package-status")?.textContent || "",
      contactNames: [...document.querySelectorAll("#contacts-list-items .contact-list-name")].map(node => node.textContent),
      expectedAdded: [...document.querySelectorAll("#contacts-list-items .contact-list-name")].some(node => node.textContent.trim() === expectedName)
    }), recipientName);
    attempts.push({ index, acceptResult, ...state });
    record("recipient-retry-" + index, { type: "retry-result", expectedName: recipientName,
      added: state.expectedAdded, errors: [state.nameError,state.addError,state.invitationError].filter(Boolean) });
    if (!state.expectedAdded && !state.contactScreenVisible && ![state.nameError,state.addError,state.invitationError].some(Boolean)) {
      throw new Error("Retry " + index + " did not produce a contact or a visible error: " + JSON.stringify({state,events}));
    }
    if (/Не удалось добавить контакт\. Повторите попытку\./i.test([state.nameError,state.addError,state.invitationError].join(" "))) break;
    if (state.expectedAdded) await waitForContact(creator, inviteName);
  }

  const finalState = await recipient.evaluate(() => ({
    addScreenVisible: !document.querySelector("#add-contact-screen")?.classList.contains("hidden"),
    nameError: document.querySelector("#contact-name-status")?.textContent || "",
    addError: document.querySelector("#import-contact-status")?.textContent || "",
    invitationError: document.querySelector("#contact-package-status")?.textContent || "",
    contactCount: document.querySelectorAll("#contacts-list-items .contact-list-item").length,
    contactNames: [...document.querySelectorAll("#contacts-list-items .contact-list-name")].map(node => node.textContent)
  }));
  const messages = [finalState.nameError, finalState.addError, finalState.invitationError].join(" ");
  const reproduced = /Не удалось добавить контакт\. Повторите попытку\./i.test(messages);
  const otherFailure = /Не удалось открыть контакт|локальн.*отсутств/i.test(messages);
  const succeeded = finalState.contactNames.includes("Создатель снова");
  console.log(JSON.stringify({
    result: reproduced ? "ORIGINAL_ERROR_REPRODUCED" : succeeded ? "CONTACT_ADDED" : otherFailure ? "DIFFERENT_FAILURE" : "INCOMPLETE",
    attempts, finalState, events
  }, null, 2));
  assert.ok(reproduced || succeeded || otherFailure, "the staged scenario did not reach a classified outcome");
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await firefoxBrowser.close().catch(() => {});
  await chromeBrowser.close().catch(() => {});
}
