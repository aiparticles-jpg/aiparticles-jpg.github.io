import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";
import { readFile } from "node:fs/promises";

const baseURL = process.env.VOICELINK_BASE_URL || "https://aiparticles-jpg.github.io/";
const baselineInvitationFlow = await readFile(new URL("../js/pairwise-invitation-flow-v2.mjs", import.meta.url), "utf8");
const prePushPermissionIdentityClient = await readFile(new URL("./fixtures/pairwise-identity-client-pre-push-permission-fix.mjs", import.meta.url), "utf8");
const timeout = 45000;
const chromeBrowser = await chromium.launch({ headless: true });
const firefoxBrowser = await firefox.launch({ headless: true });
const events = [];
const contexts = [];
let usePreFixPermissionValidation = false;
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
      const nameError = document.querySelector("#contact-name-status");
      return (add && !add.classList.contains("hidden")) || (contact && !contact.classList.contains("hidden")) ||
        (entryError && entryError.textContent.trim()) || (nameError && nameError.textContent.trim());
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
    const preAddStatus = await page.locator("#contact-name-status").textContent().catch(() => "");
    if (/локальн.*данн.*отсутств/i.test(preAddStatus)) return { outcome: "LOCAL_STATE_MISSING", nameStatus: preAddStatus };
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
    if (beforeClick.disabled) return { outcome: "ADD_DISABLED", ...beforeClick };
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
    return await page.evaluate(() => ({ outcome: "ADD_FLOW_FINISHED",
      nameStatus: document.querySelector("#contact-name-status")?.textContent || "",
      addError: document.querySelector("#import-contact-status")?.textContent || "",
      packageError: document.querySelector("#contact-package-status")?.textContent || "" }));
  }
  return { outcome: "ADD_SCREEN_NOT_OPENED" };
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
    ignoreHTTPSErrors: true,
    userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36",
    viewport: { width: 393, height: 873 }, deviceScaleFactor: 2.75
  });
  contexts.push(creatorContext, recipientContext);
  await Promise.all([creatorContext.grantPermissions(["notifications"], { origin: baseURL }), recipientContext.grantPermissions(["notifications"], { origin: baseURL })]);
  const creator = await creatorContext.newPage();
  const recipient = await recipientContext.newPage();

  for (const [label, page] of [["creator", creator], ["recipient", recipient]]) {
    // Run the original pre-fix invitation resolver while keeping the real deployed
    // app shell, Supabase Auth, Edge Functions, and IndexedDB implementation.
    // Push is optional for invitation creation. Keep the real app, Supabase Auth,
    // Edge Functions, invitation resolver, and IndexedDB; isolate only OneSignal
    // so its external refresh-user operation cannot stall this protocol scenario.
    if (label === "creator" || label === "recipient") {
      // Test-only UUIDs. The real Render /v2/register path signs and encrypts
      // the target, and writes it to pairwise_meta while contact import runs.
      const fakeSubscriptionId = label === "creator"
        ? "e0c2b8d4-0a71-4f19-8b6e-72d1b4a9c503"
        : "a1d9c5f2-7b63-4e20-9a4c-5f8d2e1b7c06";
      await page.route("**/js/onesignal.js*", route => route.fulfill({
        status: 200, contentType: "text/javascript; charset=utf-8",
        body: `export async function loginOneSignalUser(){return true;}
export async function getOneSignalPushDiagnostics(){return {permission:"granted",optedIn:true};}
export async function getOneSignalSubscriptionId(){return "${fakeSubscriptionId}";}
export async function prepareOneSignalPushSubscription(callback=()=>{}){callback("${fakeSubscriptionId}");return true;}
export async function enableOneSignalPush(){return true;}`
      }));
    }
    if (label === "recipient") {
      await page.route("**/js/pairwise-identity-client.mjs*", route => usePreFixPermissionValidation
        ? route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: prePushPermissionIdentityClient })
        : route.continue());
    }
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
  await recipient.addInitScript(() => {
    try { Object.defineProperty(Notification, "permission", { configurable: true, get: () => "granted" }); } catch {}
  });
  await Promise.all([ready(creator), ready(recipient)]);
  for (const [label, page] of [["creator", creator], ["recipient", recipient]]) {
    const permission = await page.evaluate(async () => {
      const notification = typeof Notification === "undefined" ? "unsupported" : Notification.permission;
      const api = await navigator.permissions.query({ name: "notifications" }).then(value => value.state).catch(() => "unavailable");
      return { notification, permissionsApi: api };
    });
    record(label, { type: "notification-permission", ...permission });
  }

  // Recreate the diagnostic starting state: Chrome keeps two real contacts and
  // eight issued invitations; Firefox starts with an empty profile and creates the
  // invitation being investigated.
  for (let index = 1; index <= 2; index++) {
    const seedContext = await firefoxBrowser.newContext({
      ignoreHTTPSErrors: true,
      userAgent: "Mozilla/5.0 (Android 15; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0",
      viewport: { width: 396, height: 880 }, deviceScaleFactor: 2.727
    });
    contexts.push(seedContext);
    const seedPage = await seedContext.newPage();
    await seedPage.route("**/js/onesignal.js*", route => route.fulfill({
      status: 200, contentType: "text/javascript; charset=utf-8",
      body: `export async function loginOneSignalUser(){return true;}
export async function getOneSignalPushDiagnostics(){return {permission:"denied",optedIn:false};}
export async function getOneSignalSubscriptionId(){return null;}
export async function prepareOneSignalPushSubscription(){return true;}
export async function enableOneSignalPush(){return false;}`
    }));
    await seedPage.route("**/js/pairwise-invitation-flow-v2.mjs*", route =>
      route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: baselineInvitationFlow }));
    await seedPage.goto(baseURL, { waitUntil: "domcontentloaded" });
    await ready(seedPage);
    const seedInvite = await createInvitation(seedPage, "Исходный контакт " + index);
    await acceptInvitation(recipient, seedInvite, "Старый контакт " + index);
    await waitForContact(recipient, "Старый контакт " + index);
    record("chrome-seed", { type: "existing-contact-created", index });
    await seedContext.close();
  }

  await returnToMainScreen(recipient);
  for (let index = 1; index <= 6; index++) {
    await createInvitation(recipient, "Старое приглашение " + index);
  }
  await returnToMainScreen(recipient);
  const startingState = await recipient.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicelink-local-pairwise-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const counts = await new Promise((resolve, reject) => {
      const tx = db.transaction(["pairwise_contacts", "invitations"], "readonly");
      const contacts = tx.objectStore("pairwise_contacts").getAll();
      const invitations = tx.objectStore("invitations").getAll();
      tx.oncomplete = () => resolve({
        contacts: contacts.result.length,
        issuedPairwiseInvitations: invitations.result.filter(item => item.kind === "pairwise").length
      });
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return counts;
  });
  record("chrome-starting-state", { type: "local-state-counts", ...startingState });

  // Recreate the preceding incomplete attempts from the old Firefox identity.
  // The first redemption commits on Supabase but its response is lost; the next
  // two invitations resolve to that server pair while Chrome has no local half.
  const oldCreatorContext = await firefoxBrowser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: "Mozilla/5.0 (Android 15; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0",
    viewport: { width: 396, height: 880 }, deviceScaleFactor: 2.727
  });
  contexts.push(oldCreatorContext);
  const oldCreator = await oldCreatorContext.newPage();
  await oldCreator.route("**/js/onesignal.js*", route => route.fulfill({
    status: 200, contentType: "text/javascript; charset=utf-8",
    body: `export async function loginOneSignalUser(){return true;}
export async function getOneSignalPushDiagnostics(){return {permission:"denied",optedIn:false};}
export async function getOneSignalSubscriptionId(){return null;}
export async function prepareOneSignalPushSubscription(){return true;}
export async function enableOneSignalPush(){return false;}`
  }));
  await oldCreator.route("**/js/pairwise-invitation-flow-v2.mjs*", route =>
    route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: baselineInvitationFlow }));
  await oldCreator.goto(baseURL, { waitUntil: "domcontentloaded" });
  await ready(oldCreator);

  let dropOldCreatorRedemption = true;
  await recipient.route("**/functions/v1/redeem-pairwise-invitation", async route => {
    const requestBody = route.request().postDataJSON?.() || {};
    if (!dropOldCreatorRedemption || requestBody.preview === true || requestBody.revoke === true) return route.continue();
    dropOldCreatorRedemption = false;
    const response = await route.fetch();
    let data = null;
    try { data = await response.json(); } catch {}
    record("recipient", { type: "old-redemption-response-lost-after-commit",
      status: response.status(), ok: data?.ok === true,
      pair_created: typeof data?.pair_created === "boolean" ? data.pair_created : null,
      has_surrogate: typeof data?.contact_surrogate === "string" });
    await route.abort("failed");
  });

  const attempts = [];
  const oldInvite1 = await createInvitation(oldCreator, "Старая попытка 1");
  const oldResult1 = await acceptInvitation(recipient, oldInvite1, "Старая попытка 1");
  const oldState1 = await recipient.evaluate(() => ({
    nameError: document.querySelector("#contact-name-status")?.textContent || "",
    addError: document.querySelector("#import-contact-status")?.textContent || "",
    debugTail: (document.querySelector("#debug-log")?.textContent || "").slice(-3500)
  }));
  attempts.push({ step: "old_identity_attempt_1_response_lost", accept: oldResult1, state: oldState1 });

  const oldInvite2 = await createInvitation(oldCreator, "Старая попытка 2");
  const oldResult2 = await acceptInvitation(recipient, oldInvite2, "Старая попытка 2");
  const oldState2 = await recipient.evaluate(() => ({
    nameError: document.querySelector("#contact-name-status")?.textContent || "",
    addError: document.querySelector("#import-contact-status")?.textContent || ""
  }));
  attempts.push({ step: "old_identity_attempt_2", accept: oldResult2, state: oldState2 });

  const oldInvite3 = await createInvitation(oldCreator, "Старая попытка 3");
  const oldResult3 = await acceptInvitation(recipient, oldInvite3, "Старая попытка 3");
  const oldState3 = await recipient.evaluate(() => ({
    nameError: document.querySelector("#contact-name-status")?.textContent || "",
    addError: document.querySelector("#import-contact-status")?.textContent || ""
  }));
  attempts.push({ step: "old_identity_attempt_3", accept: oldResult3, state: oldState3 });
  await oldCreatorContext.close();

  // Firefox's old profile is now gone. The clean replacement identity creates
  // the final invitation, while Chrome retains its contacts and invitation list.
  const targetInvite = await createInvitation(creator, "Новый контакт Firefox");
  // Reopen Chrome with the stale cached client version that predates support for
  // the v2.push_permission ciphertext returned by the real redemption endpoint.
  usePreFixPermissionValidation = true;
  const targetResult = await acceptInvitation(recipient, targetInvite, "Новый контакт Firefox");
  const targetState = await recipient.evaluate(() => ({
    addScreenVisible: !document.querySelector("#add-contact-screen")?.classList.contains("hidden"),
    nameError: document.querySelector("#contact-name-status")?.textContent || "",
    addError: document.querySelector("#import-contact-status")?.textContent || "",
    invitationError: document.querySelector("#contact-package-status")?.textContent || "",
    contactNames: [...document.querySelectorAll("#contacts-list-items .contact-list-name")].map(node => node.textContent),
    debugTail: (document.querySelector("#debug-log")?.textContent || "").slice(-7000)
  }));
  attempts.push({ step: "new_clean_firefox_identity_after_old_incomplete_attempts",
    accept: targetResult, state: targetState, startingState });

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
  const otherFailure = /Не удалось открыть контакт|локальн.*отсутств/i.test(messages) || /Не удалось открыть контакт|локальн.*отсутств/i.test([targetState.nameError,targetState.addError,targetState.invitationError].join(" "));
  const succeeded = finalState.contactNames.includes("Новый контакт Firefox");
  console.log(JSON.stringify({
    result: reproduced ? "ORIGINAL_ERROR_REPRODUCED" : otherFailure ? "DIFFERENT_FAILURE" : succeeded ? "CONTACT_ADDED" : "INCOMPLETE",
    attempts, finalState, events
  }, null, 2));
  assert.ok(reproduced || succeeded || otherFailure, "the staged scenario did not reach a classified outcome");
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await firefoxBrowser.close().catch(() => {});
  await chromeBrowser.close().catch(() => {});
}
