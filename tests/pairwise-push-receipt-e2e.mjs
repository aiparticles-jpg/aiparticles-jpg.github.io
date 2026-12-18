import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { chromium } from "playwright";

const PROJECT_REF = "lcmccpecmtnqknthtijl";
const SUPABASE_ORIGIN = `https://${PROJECT_REF}.supabase.co`;
const PAGE_URL = process.env.VOICELINK_PAIRWISE_URL ||
  "https://aiparticles-jpg.github.io/pairwise-v1-test.html";
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;

assert.equal(new URL(SUPABASE_URL || "https://invalid.example").origin, SUPABASE_ORIGIN,
  "SUPABASE_URL must point to the VoiceLink production project.");
assert.ok(SUPABASE_PUBLISHABLE_KEY?.startsWith("sb_publishable_"),
  "SUPABASE_PUBLISHABLE_KEY is missing or invalid.");
const dbUrl = new URL(SUPABASE_DB_URL || "postgres://invalid");
assert.ok(["postgres:", "postgresql:"].includes(dbUrl.protocol), "SUPABASE_DB_URL is invalid.");
assert.ok(dbUrl.hostname.endsWith(".pooler.supabase.com"), "SUPABASE_DB_URL must use the Supabase session pooler.");
assert.equal(decodeURIComponent(dbUrl.username), "postgres." + PROJECT_REF,
  "SUPABASE_DB_URL points to another project.");
assert.equal(dbUrl.port, "5432", "SUPABASE_DB_URL must use port 5432.");

const db = new Client({
  connectionString: SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000
});
const users = [];
const contexts = [];
const profileDirs = [];
const failures = [];

function addPageDiagnostics(page, label) {
  page.on("pageerror", error => failures.push(label + " pageerror: " + (error.stack || error.message)));
  page.on("console", message => {
    if (message.type() === "error" && !/OneSignal|PushManager|push service|server responded with a status of 404/i.test(message.text())) {
      failures.push(label + " console: " + message.text());
    }
  });
  page.on("requestfailed", request => {
    if (/signal-backend-9tai|supabase\.co|onesignal|jsdelivr/i.test(request.url())) {
      failures.push(label + " requestfailed: " + request.url() + " :: " + (request.failure()?.errorText || "unknown"));
    }
  });
  page.on("response", response => {
    if (/onesignal/i.test(response.url()) && response.status() >= 400) {
      failures.push(label + " OneSignal HTTP " + response.status() + ": " + response.url());
    }
  });
}

async function createUser(label) {
  // A non-persistent BrowserContext is incognito in Chromium; Push API is disabled there.
  // Each participant therefore gets a separate real on-disk browser profile.
  const profileDir = await mkdtemp(join(tmpdir(), "voicelink-push-" + label.toLowerCase() + "-"));
  profileDirs.push(profileDir);
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    ignoreHTTPSErrors: true,
    serviceWorkers: "allow",
    permissions: ["notifications"],
    args: [
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding"
    ]
  });
  contexts.push(context);
  await context.grantPermissions(["notifications"], { origin: new URL(PAGE_URL).origin });
  const page = await context.newPage();
  addPageDiagnostics(page, label);
  await page.goto(PAGE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await context.grantPermissions(["notifications"], { origin: new URL(PAGE_URL).origin });
  const permission = await page.evaluate(() => Notification.permission);
  assert.equal(permission, "granted", label + " browser notification permission is " + permission);
  await page.waitForFunction(() => !!navigator.serviceWorker && !!navigator.serviceWorker.ready,
    null, { timeout: 30000 });
  await page.waitForFunction(() =>
    /анонимная сессия готова/i.test(document.querySelector("#identity")?.textContent || ""),
    null, { timeout: 60000 });
  const userId = await page.evaluate(() => {
    const raw = localStorage.getItem("voicelink-supabase-auth-v1");
    try { return JSON.parse(raw || "null")?.user?.id?.toLowerCase() || null; }
    catch { return null; }
  });
  assert.match(userId || "", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    label + " has no anonymous Supabase Auth user.");
  users.push(userId);
  console.log(`PASS ${label}: independent anonymous session ${userId.slice(0, 8)}…`);
  return { context, page, userId };
}

async function enableDevice(user, label) {
  await user.page.locator("#enable-push").click();
  await user.page.waitForFunction(() => {
    const status = document.querySelector("#status")?.textContent || "";
    return /серверная регистрация устройства подтверждены.*тихий приём push включён|^Ошибка:/i.test(status);
  }, null, { timeout: 90000 });
  const status = await user.page.locator("#status").innerText();
  assert.match(status, /серверная регистрация устройства подтверждены.*тихий приём push включён/i,
    label + " could not register device and arm receiver: " + status);
  console.log(`PASS ${label}: real OneSignal subscription registered, attested, and silent receiver armed.`);
}

async function refreshAndWait(user, label) {
  await user.page.locator("#refresh-contacts").click();
  await user.page.waitForFunction(() => /Обновлено:/i.test(
    document.querySelector("#status")?.textContent || ""), null, { timeout: 45000 });
  await user.page.waitForFunction(() => {
    const button = [...document.querySelectorAll("#contacts button")]
      .find(item => item.textContent.includes("Отправить тестовый push"));
    return !!button && !button.disabled;
  }, null, { timeout: 45000 });
  console.log(`PASS ${label}: pairwise contact and directional encrypted permission loaded.`);
}

async function sendAndAssert(sender, receiver, direction) {
  const send = sender.page.locator("#contacts button").filter({ hasText: "Отправить тестовый push" }).first();
  await send.click();
  await sender.page.waitForFunction(() => /Тестовый push отправлен/i.test(
    document.querySelector("#status")?.textContent || ""), null, { timeout: 30000 });
  const senderStatus = await sender.page.locator("#status").innerText();
  const callId = senderStatus.match(/call_id:\s*([0-9a-f-]{36})/i)?.[1];
  assert.ok(callId, direction + ": sender did not expose the unique test call_id.");
  await receiver.page.waitForFunction(id => {
    const status = document.querySelector("#status")?.textContent || "";
    return status.includes("PUSH ПОЛУЧЕН Service Worker") && status.includes(id);
  }, callId, { timeout: 90000 });
  const receiverStatus = await receiver.page.locator("#status").innerText();
  assert.ok(receiverStatus.includes(callId), direction + ": receiver acknowledged a different push.");
  assert.match(receiverStatus, /showNotification не вызывался/i,
    direction + ": test push was not confirmed as silent.");
  console.log(`PASS ${direction}: recipient Service Worker persisted and acknowledged call_id ${callId}; no notification was shown.`);
}

try {
  await db.connect();
  const userA = await createUser("A");
  const userB = await createUser("B");
  await Promise.all([enableDevice(userA, "A"), enableDevice(userB, "B")]);

  await userA.page.locator("#create-invite").click();
  await userA.page.waitForFunction(() => !!document.querySelector("#invite-result a[href]"),
    null, { timeout: 45000 });
  const invitationUrl = await userA.page.locator("#invite-result a[href]").getAttribute("href");
  assert.ok(invitationUrl, "Pairwise invitation URL was not created.");
  const parsedInvite = new URL(invitationUrl);
  assert.equal(parsedInvite.origin, new URL(PAGE_URL).origin, "Invitation URL has unexpected origin.");
  assert.ok(parsedInvite.searchParams.has("invite"), "Invitation URL has no package.");
  console.log("PASS: A created a pairwise invitation package.");

  await userB.page.goto(invitationUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
  await userB.page.waitForFunction(() => !!document.querySelector("#invite-input")?.value,
    null, { timeout: 15000 });
  await userB.page.locator("#redeem-invite").click();
  await userB.page.waitForFunction(() => /оба направления push-разрешений сохранены/i.test(
    document.querySelector("#status")?.textContent || ""), null, { timeout: 90000 });
  console.log("PASS: B redeemed invitation; both directional push permissions were issued.");

  await Promise.all([refreshAndWait(userA, "A"), refreshAndWait(userB, "B")]);
  await sendAndAssert(userA, userB, "A → B");
  await sendAndAssert(userB, userA, "B → A");
  assert.deepEqual(failures, [], "Browser contexts reported unexpected runtime errors.");
  console.log("ALL PAIRWISE PUSH RECEIPT E2E CHECKS PASSED. Both directions reached the recipient Service Worker without displaying notifications.");
} catch (error) {
  for (const [index, context] of contexts.entries()) {
    try {
      const pages = context.pages();
      for (const page of pages) {
        try {
          console.error("Browser diagnostic", index, await page.evaluate(async () => ({
            status: document.querySelector("#status")?.textContent || "",
            identity: document.querySelector("#identity")?.textContent || "",
            device: document.querySelector("#device")?.textContent || "",
            readyState: document.readyState,
            serviceWorkerController: !!navigator.serviceWorker?.controller,
            registrations: await navigator.serviceWorker?.getRegistrations().then(items => items.map(item => ({
              scope: item.scope,
              active: item.active?.state || null,
              scriptURL: item.active?.scriptURL || null
            }))).catch(error => [{ error: String(error) }]),
            oneSignalResources: performance.getEntriesByType("resource")
              .filter(item => /onesignal/i.test(item.name))
              .map(item => ({ name: item.name, duration: item.duration, transferSize: item.transferSize }))

          })).catch(error => ({ diagnosticError: String(error) })));
        } catch {}
      }
    } catch {}
  }
  if (failures.length) console.error("Browser failures:\n" + failures.join("\n"));
  throw error;
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  for (const profileDir of profileDirs) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  if (users.length) {
    const cleanup = await db.query("delete from auth.users where id = any($1::uuid[])", [users]);
    console.log("Cleanup: removed", cleanup.rowCount, "temporary anonymous Auth users.");
  }
  await db.end().catch(() => {});
}
